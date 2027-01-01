import { isProfileBackground } from '../author-profiles.js'
import { isGitAuthorUpdate } from '../author-chain.js'
import { an } from '../../vendor/anproto/an.js'
import { readRecordSyncPage } from '../../vendor/apds/record-sync.js'

// Transport and storage contracts contain exact signed artifacts. All untrusted
// backend records are checked before reaching APDS or a renderer.
export const createArtifactSession = ({ protocol, store, endpoint, apdsSocial = false, legacyImageURL = null, fetchImpl = fetch, receive = async () => {}, beforeDeliver = async () => {} }) => {
  const listeners = new Set()
  const changed = () => { for (const listener of listeners) listener() }
  const missingImages = new Map()
  let cursor
  let pulling
  let stopped = false
  let lastError = null
  let controller = new AbortController()
  const request = async (url, options = {}) => {
    const response = await fetchImpl(url, { ...options, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
    if (!response.ok) throw Error(`Application backend unavailable (${response.status})`)
    return await response.json()
  }
  const verify = async record => {
    if (!record || typeof record.signature !== 'string' || typeof record.content !== 'string' || record.signature.length > 512 || record.content.length > 2 * 1024 * 1024) throw Error('Invalid artifact')
    const opened = await an.open(record.signature)
    if (!/^\d{13}/.test(opened) || opened.substring(13) !== await an.hash(record.content) || record.id !== await an.hash(record.signature)) throw Error('Artifact verification failed')
    return Number(opened.slice(0, 13))
  }
  const flush = async () => {
    await protocol.put('hashlog', JSON.stringify(await protocol.getHashLog()))
    await protocol.put('openedlog', JSON.stringify(await protocol.getOpenedLog()))
  }
  const ingest = async (record, { flushLogs = true } = {}) => {
    await verify(record)
    if (stopped) throw Error('Application session stopped')
    const existing = await protocol.get(record.id)
    if (protocol.commitRecord) await protocol.commitRecord(record)
    else {
      await protocol.make(record.content)
      await protocol.add(record.signature)
    }
    if (legacyImageURL) {
      const parsed = await protocol.parseYaml(record.content)
      const hashes = new Set([parsed?.image, ...[...(parsed?.body || '').matchAll(/!\[[^\]]*\]\(([A-Za-z0-9+/]{43}=)\)/g)].map(match => match[1])].filter(value => /^[A-Za-z0-9+/]{43}=$/.test(value || '')))
      for (const hash of hashes) if (!await protocol.get(hash)) missingImages.set(hash, record.id)
    }
    if (flushLogs) await flush()
    if (!existing) {
      await receive(record.signature)
      changed()
    }
  }
  // Image availability is independent of the archive cursor. Failed requests
  // stay queued for a later refresh, including otherwise empty archive pages.
  const retryImages = async () => {
    await Promise.all([...missingImages].slice(0, 8).map(async ([hash, post]) => {
      if (stopped) return
      try {
        if (!await protocol.get(hash)) {
          const url = new URL(legacyImageURL)
          url.searchParams.set('hash', hash)
          const { source } = await request(url)
          if (typeof source !== 'string' || !source.startsWith('data:image/') || await an.hash(source) !== hash) throw Error('Historical image verification failed')
          if (stopped) return
          await protocol.make(source)
          await receive(source)
          changed()
        }
        missingImages.delete(hash)
      } catch {
        // Rotate failures so an unavailable image cannot starve later images.
        missingImages.delete(hash); missingImages.set(hash, post)
      }
    }))
  }
  const pending = async () => await store.get('outbox') || []
  const deliver = async record => {
    if ((await protocol.parseYaml(record.content))?.type?.startsWith?.('git-')) throw Error('Archive the pending Git record before posting.')
    // The exact record is already in the durable outbox. Commit it locally,
    // then overlap the expensive full-history log write with network delivery.
    // Retain the outbox until BOTH the logs and the exact backend receipt succeed.
    await ingest(record, { flushLogs: false })
    const send = async () => {
      await beforeDeliver(record)
      const saved = await request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(record) })
      if (saved.saved !== true || saved.id !== record.id) throw Error('Backend did not confirm the exact artifact')
      if (saved.relayed === false) throw Error(saved.relayError || 'Saved on this backend; relay confirmation pending. Retry pending publication.')
    }
    // Settle both branches before returning; a retry must not race an earlier
    // still-running delivery or write.
    const results = await Promise.allSettled([send(), flush()])
    for (const result of results) if (result.status === 'rejected') throw result.reason
    await store.set('outbox', (await pending()).filter(item => item.id !== record.id))
    return { ...record, saved: true, relayed: true }
  }
  return {
    pending, flush, ingest,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    get error() { return lastError },
    async publish(body, metadata = {}, onStaged, profileFallback = {}, localReceiptKey) {
      if (metadata.type?.startsWith?.('git-')) throw Error('Use the APDS CLI to publish Git records.')
      // A private draft revision and its signed Social outbox entry must survive a crash together.
      if (localReceiptKey) {
        const previousId = await store.get(localReceiptKey)
        if (previousId) {
          const queued = (await pending()).find(row => row.id === previousId)
          if (!queued) return { id: previousId, saved: true, relayed: true }
          await verify(queued)
          if (queued.signature.slice(0,44) !== await protocol.pubkey()) throw Error('Pending post belongs to another identity')
          return deliver(queued)
        }
      }
      if ((await pending()).length) throw Error('Retry the pending publication before signing another post.')
      const keypair = await protocol.keypair()
      if (!keypair) throw Error('Create or import an identity first.')
      const author = keypair.substring(0,44)
      const history = (await protocol.query?.(author) || []).filter(row => row.author === author)
        .sort((a, b) => Number(b.ts) - Number(a.ts) || String(a.hash).localeCompare(String(b.hash)))
      const inherited = {}
      const candidates = []
      let latestSocial
      for (const row of history) {
        const parsed = await protocol.parseYaml(row.text || '')
        if (!parsed) continue
        if (typeof parsed.type === 'string' && parsed.type.startsWith('git-')) {
          if (!isGitAuthorUpdate(parsed)) continue
          const signature = await protocol.get(row.hash)
          if (typeof signature !== 'string' || signature.slice(0, 44) !== author) continue
          let ts
          try { ts = await verify({ id: row.hash, signature, content: row.text }) }
          catch { continue }
          candidates.push({ row: { hash: row.hash, ts }, previous: parsed.authorPrevious })
          for (const field of ['name', 'image']) {
            if (!Object.hasOwn(inherited, field) && typeof parsed[field] === 'string') inherited[field] = parsed[field]
          }
          continue
        }
        latestSocial ||= row.hash
        if (typeof parsed.body === 'string') candidates.push({ row, previous: parsed.previous })
        for (const field of ['name', 'image', 'bio', 'links', 'image_original', 'image_crop']) {
          if (Object.hasOwn(inherited, field) || !Object.hasOwn(parsed, field)) continue
          if (['name', 'image'].includes(field) && typeof parsed[field] !== 'string') continue
          inherited[field] = parsed[field]
        }
        // A cover and its framing metadata must come from the same standalone
        // signed record. Never revive an older crop after a clear or replacement.
        if (!Object.hasOwn(inherited, 'background') && !parsed.edit && !parsed.reply && !parsed.replyHash &&
            !parsed.replyto && !parsed.replyTo && !parsed.type &&
            (isProfileBackground(parsed.background) || parsed.background === '')) {
          inherited.background = parsed.background
          inherited.background_original = parsed.background && isProfileBackground(parsed.background_original) ? parsed.background_original : ''
          inherited.background_crop = inherited.background_original && parsed.background_crop ? parsed.background_crop : null
        }
      }
      const referenced = new Set(candidates.map(item => item.previous))
      const tip = candidates.filter(item => !referenced.has(item.row.hash))
        .sort((a, b) => Number(b.row.ts) - Number(a.row.ts) || (a.row.hash < b.row.hash ? -1 : 1))[0]
      let previous = tip?.row.hash || await protocol.get('previous')
      if (previous && (await protocol.get(previous))?.substring(0,44) !== author) previous = null
      if (!apdsSocial) previous ||= latestSocial
      for (const field of ['name', 'image']) {
        if (Object.hasOwn(inherited, field) || Object.hasOwn(metadata, field)) continue
        const value = profileFallback[field] || await protocol.get(field)
        if (typeof value === 'string' && value.trim()) inherited[field] = value
      }
      const content = await protocol.createYaml({ ...inherited, ...metadata, ...(previous ? { previous } : {}) }, body)
      const signature = await an.sign(await an.hash(content), keypair)
      const record = { id: await an.hash(signature), signature, content }
      // The outbox is durable before author-chain state, ingestion or delivery.
      if (localReceiptKey) await store.setMany([['outbox', [record]], [localReceiptKey, record.id]])
      else await store.set('outbox', [record])
      await protocol.put('previous', record.id)
      if (onStaged) {
        // Rendering is best-effort; a UI callback must never block delivery.
        try { await onStaged(record) } catch { /* Already durable in the outbox. */ }
      }
      try { return await deliver(record) }
      catch (error) { return { ...record, saved: true, relayed: false, error: error.message } }
    },
    async recover() {
      for (const record of await pending()) {
        await verify(record)
        if (record.signature.substring(0,44) !== await protocol.pubkey()) throw Error('Pending artifact belongs to another identity')
        await protocol.put('previous', record.id)
        await ingest(record)
      }
    },
    async retry() {
      const results = []
      for (const record of await pending()) {
        await verify(record)
        if (record.signature.substring(0,44) !== await protocol.pubkey()) throw Error('Pending artifact belongs to another identity')
        await protocol.put('previous', record.id)
        results.push(await deliver(record))
      }
      return results
    },
    pull() {
      if (pulling) return pulling
      pulling = (async () => {
        let more = true
        while (more && !stopped) {
          const page = await readRecordSyncPage(params => {
            const url = new URL('/records/sync', endpoint)
            url.search = params
            return request(url)
          }, cursor)
          for (const record of page.records) { if (stopped) return; await ingest(record) }
          cursor = page.cursor; more = page.more === true
          lastError = null
        }
        if (!stopped && legacyImageURL) await retryImages()
      })().catch(error => { lastError = error.message; throw error }).finally(() => { pulling = null })
      return pulling
    },
    async stop() { stopped = true; controller.abort(); await pulling?.catch(() => {}) },
    start() { stopped = false; controller = new AbortController() },
  }
}
