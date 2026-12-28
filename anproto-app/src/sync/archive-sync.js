import { validInteraction } from '../../../shared/client/interactions.js'
import { replyParentId } from '../messages.js'
import { isMessageHash } from '../../../shared/client/protocol.js'
import { createTipDiscovery } from './gossip-tips.js'
import { createPeerRecords, socialChainLink } from './peer-records.js'
import { recordPageLimit, reconcilePage } from './reconcile-page.js'

const batchSize = 8

export function createArchiveSync({ endpoint, verify, store, onRecord, loadRecord, lookupIndex, isDeleted, followReplies = false, fetchImpl = fetch }) {
  let hydrating = false
  let initialized = false
  let cursor
  let indexEntries
  let priorityPosts
  const replies = new Map()
  const peer = createPeerRecords({
    verify, isDeleted, chainLink: socialChainLink,
    async onRecord(record, lookupVersion) {
      await onRecord?.(record)
      priorityPosts?.set(record.id, record)
      if (indexEntries && lookupVersion !== 1) indexEntries.push(...lookupIndex.entries(record))
      if (!followReplies || socialChainLink(record) === undefined || record.parsed.edit) return
      const parent = validInteraction(record.parsed) ? record.parsed.target : replyParentId(record)
      if (parent && parent !== record.id) replies.set(record.id, { record, parent })
    },
    async persist(record, proof) {
      if (hydrating) return
      if (lookupIndex) await lookupIndex.write(proof)
      else await store.set(record.id, record)
    },
  })

  async function warmLookup({ id, kind }, signal) {
    if (!lookupIndex || !isMessageHash(id)) return false
    priorityPosts = new Map()
    async function read(ids) {
      const missing = [...new Set(ids)].filter(id => !peer.has(id))
      for (let offset = 0; offset < missing.length; offset += batchSize) {
        signal.throwIfAborted()
        const records = await Promise.all(missing.slice(offset, offset + batchSize)
          .map(async id => {
            const envelope = await store.get(id).catch(() => null)
            return envelope?.id === id ? envelope : null
          }))
        for (const record of records) {
          signal.throwIfAborted()
          if (record) await peer.ingest(record).catch(() => {})
        }
      }
    }
    try {
      if (kind !== 'message') await read(await lookupIndex.ids('author', id))
      if (kind !== 'author') {
        await read([id])
        let current = priorityPosts.get(id)
        for (let depth = 0; current && depth < 8; depth++) {
          const parent = replyParentId(current)
          const [replies, edits] = await Promise.all([
            lookupIndex.ids('reply', current.id, depth ? 8 : 20),
            lookupIndex.ids('edit', current.id, 4),
          ])
          await read([...replies, ...edits, ...(parent ? [parent] : [])])
          if (!parent || parent === current.id) break
          current = priorityPosts.get(parent)
        }
      }
      return priorityPosts.size > 0
    } finally {
      priorityPosts = undefined
    }
  }

  async function hydrate(legacy, signal, { lookup, onPreview } = {}) {
    if (initialized) return
    hydrating = true
    if (lookupIndex) indexEntries = []
    async function flushIndex() {
      if (!indexEntries?.length) return
      const entries = indexEntries.splice(0)
      await lookupIndex.save(entries).catch(() => {})
    }
    let deadline = performance.now() + 8
    async function replay(records) {
      for (const record of records) {
        signal.throwIfAborted()
        await peer.ingest(record).catch(() => {})
        if (performance.now() >= deadline) {
          await new Promise(resolve => setTimeout(resolve, 0))
          deadline = performance.now() + 8
        }
      }
    }
    try {
      if (lookup && await warmLookup(lookup, signal)) {
        onPreview?.()
        await new Promise(resolve => setTimeout(resolve, 0))
      }
      // Primary record keys are strings; derived index keys are arrays.
      const recordKeys = lookupIndex ? IDBKeyRange.bound('', '\uffff') : undefined
      for await (const page of store.valuePages?.(64, recordKeys) ?? [await store.values()]) {
        await replay(page)
        await flushIndex()
      }
      signal.throwIfAborted()
    } finally {
      hydrating = false
      indexEntries = undefined
    }
    await replay((typeof legacy === 'function' ? await legacy() : legacy) ?? [])
    initialized = true
  }

  const discover = createTipDiscovery(peer)

  async function request(params, signal, source = endpoint) {
    const url = new URL(source)
    url.search = params
    const response = await fetchImpl(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    })
    if (!response.ok) throw Error(`Record sync unavailable (${response.status})`)
    return response.json()
  }

  function validIds(ids) {
    return Array.isArray(ids) && ids.length <= recordPageLimit && ids.every(isMessageHash)
  }

  async function retrieve(ids, signal, onPage) {
    const missing = [...new Set(ids)].filter(id => !peer.has(id))
    let complete = true
    for (let offset = 0; offset < missing.length; offset += batchSize) {
      const wanted = missing.slice(offset, offset + batchSize)
      const batch = new URLSearchParams()
      for (const id of wanted) batch.append('id', id)
      // One batch for every signed record type. WebSocket/WebRTC lookup
      // remains a fallback for a record the HTTP archive cannot deliver.
      const response = await request(batch, signal).catch(error => {
        signal.throwIfAborted()
        if (!loadRecord) throw error
        return { records: [] }
      })
      const records = response.records
      if (!Array.isArray(records) || records.length > wanted.length) throw Error('Invalid record sync batch')
      const byId = new Map(records.map(record => [record?.id, record]))
      if (loadRecord) await Promise.all(wanted.filter(id => !byId.has(id)).map(async id => {
        const record = await loadRecord(id, signal)
        if (record) byId.set(id, record)
      }))
      const unresolved = await reconcilePage(peer, wanted, id => byId.get(id), { signal })
      if (unresolved.length) complete = false
      onPage()
    }
    return complete
  }

  async function refresh(signal, onPage = () => {}) {
    if (!cursor && peer.ids().next().done) {
      const { ids } = await request(new URLSearchParams({ recent: '1' }), signal)
      if (!validIds(ids)) throw Error('Invalid recent record list')
      await retrieve([...ids].reverse(), signal, onPage)
    }
    let next = cursor
    let retryFrom
    let retry = false
    do {
      const params = new URLSearchParams()
      if (next) params.set('cursor', next)
      const page = await request(params, signal)
      if (!validIds(page.ids) || typeof page.cursor !== 'string' ||
          !/^[0-9a-f-]{36}:\d+$/.test(page.cursor) || typeof page.more !== 'boolean' ||
          typeof page.reset !== 'boolean' ||
          (page.more && (!page.ids.length || page.cursor === next))) {
        throw Error('Invalid record sync page')
      }
      // A reset invalidates only this relay's pagination token. Records
      // already verified in this reader's own store remain available.
      if (page.reset) {
        cursor = undefined
        retry = false
        next = undefined
      }
      if (!await retrieve(page.ids, signal, onPage) && !retry) {
        retryFrom = next
        retry = true
      }
      next = page.cursor
      if (!retry) cursor = next
      if (!page.more) break
    } while (!signal.aborted)
    signal.throwIfAborted()
    if (retry) {
      cursor = retryFrom
      throw Error('Some signed records could not be retrieved. Sync will retry.')
    }
  }

  async function refreshTips(authors, signal, source = {}) {
    const recordsURL = source.recordsURL ?? endpoint
    const tipsURL = source.tipsURL ?? new URL('/gossip/heads/v2', endpoint)
    async function readRecord(id, requestSignal) {
      if (loadRecord) return loadRecord(id, requestSignal)
      const { records } = await request(new URLSearchParams({ id }), requestSignal, recordsURL)
      return records?.find(record => record?.id === id)
    }
    let tipError
    await discover(String(tipsURL), authors, (wanted, requestSignal, after) => {
      const params = new URLSearchParams()
      for (const author of wanted) params.append('author', author)
      if (after) params.set('after', after)
      return request(params, requestSignal, tipsURL)
    }, readRecord, signal).catch(error => {
      signal.throwIfAborted()
      tipError = error
    })

    async function resolve(id, constraints) {
      const envelope = peer.envelope(id) ?? await readRecord(id, signal)
      signal.throwIfAborted()
      if (envelope?.id !== id) throw Error('Missing reply record')
      await peer.ingest(envelope, constraints)
    }

    // Rotate unavailable links and leave newly discovered parents for the
    // next pass, so recursive replies cannot consume an entire refresh.
    const count = Math.min(replies.size, batchSize)
    const queue = replies.entries()
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted()
      const [key, { record, parent }] = queue.next().value
      const declared = record.parsed.replyto ?? record.parsed.replyTo
      const author = isMessageHash(declared) ? declared : undefined
      replies.delete(key)
      try {
        await resolve(parent, { author })
        const revision = record.parsed.replyRevision ?? record.parsed.quoteRevision
        if (isMessageHash(revision) && revision !== parent) {
          await resolve(revision, { author: peer.author(parent), editOf: parent })
        }
      } catch {
        replies.set(key, { record, parent })
        signal.throwIfAborted()
      }
    }
    if (tipError) throw tipError
  }

  return { hydrate, refresh, refreshTips, ensureRecords: (ids, signal) => retrieve(ids, signal, () => {}) }
}
