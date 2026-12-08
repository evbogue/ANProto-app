import { completeHashRequest, queueSend, subscribeHashRequest } from '../../shared/network_queue.js'
import { subscribeRenderer } from '../../shared/client/runtime/render-delivery.js'
import { isMessageHash } from '../../shared/client/protocol.js'
import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { fetchSiteRecord, hostedPreview, isFeedPost, openIdentity, protocol, readStoredFeed } from './social'
import { fetchLegacyPeerImage, legacyImage, maxLegacyImageBytes } from './peer-media'

const maxRecordBytes = 2 * 1024 * 1024
const maxPending = 1800
const historyDepth = 32
const authorFirst = Boolean(document.querySelector('meta[name="anproto-bootstrap-author"]'))
const replaySliceMs = 8
const initialFeedSize = 5
const firstPageLimit = 50
const firstPageBytes = 512 * 1024
const firstPageKeys = ['first-page-peer-v1', 'first-page-site-v1']
const wantedImages = new Map()
const imageFetches = new Map()
let recentReady = false
let publishedRecentReady = false
const cache = createBrowserStore('wiredove-shadcn-peer-records-' + (hostedPreview ? 'hosted' : 'archive'))
const posts = new Map()
const listeners = new Set()
const signaturesByBody = new Map()
const requested = new Map()
const lookupListeners = new Map()
let startup
let storageReady
let publishQueued = false
let initializing = true
let snapshot = []
let getRecordSources = () => []
let localRelayConfigured = false
let localRelayEnabled = () => false
const workingSources = new Map()

export function setRecordSources(getSources, { localConfigured, localEnabled }) {
  getRecordSources = getSources
  localRelayConfigured = localConfigured
  localRelayEnabled = localEnabled
}

async function retrieveLocalRecord(id, signal) {
  if (!localRelayEnabled()) return false
  const post = await fetchSiteRecord(id, AbortSignal.any([signal, AbortSignal.timeout(1500)])).catch(() => null)
  return Boolean(post && !signal.aborted &&
    await accept(null, post.signature, post, { verified: post, source: 'local' }))
}

async function retrieveHttpRecord(id, signal) {
  const sources = getRecordSources().map(source => String(source.recordsURL))
  if (!localRelayConfigured) sources.unshift('/api/record-sync')
  const ordered = [...new Set(sources)].sort((a, b) =>
    (workingSources.get(b) ?? 0.5) - (workingSources.get(a) ?? 0.5))
  for (const source of ordered.slice(0, 4)) {
    signal.throwIfAborted()
    const post = await fetchSiteRecord(id, signal, source).catch(() => null)
    if (signal.aborted) return false
    const score = workingSources.get(source) ?? 0.5
    workingSources.set(source, score * 0.8 + (post ? 0.2 : 0))
    if (post && await accept(null, post.signature, post, { verified: post, source: 'http' })) return true
  }
  return false
}

function changed() {
  if (initializing || publishQueued) return
  publishQueued = true
  setTimeout(() => {
    publishQueued = false
    publishSnapshot()
  }, 250)
}

function publishSnapshot() {
  snapshot = [...posts.values()].sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
  publishedRecentReady = recentReady
  listeners.forEach(listener => listener())
  if (recentReady && snapshot.length) saveFirstPage(snapshot, firstPageKeys[0])
}

// Keep the cache small and retain signed source bytes, not trusted parsed data.
export function saveFirstPage(records, key = firstPageKeys[1]) {
  let bytes = 0
  const saved = []
  for (const post of records) {
    if (typeof post.signature !== 'string' || typeof post.content !== 'string') continue
    const size = post.signature.length + post.content.length
    if (bytes + size > firstPageBytes) continue
    saved.push({ id: post.id, signature: post.signature, content: post.content })
    bytes += size
    if (saved.length === firstPageLimit) break
  }
  if (saved.length) void cache.set(key, saved).catch(() => {})
}

function yieldToPaint() {
  return new Promise(resolve => {
    let frame
    const fallback = setTimeout(() => {
      cancelAnimationFrame(frame)
      resolve()
    }, 100)
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        clearTimeout(fallback)
        resolve()
      })
    })
  })
}

export function subscribePeerPosts(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function peerPostsSnapshot() {
  return snapshot
}

export const recentPeerFeedReady = () => publishedRecentReady

export function primePeerFeed(relay) {
  if (!relay) return Promise.resolve()
  const origin = relay.replace(/^ws/, 'http')
  const refresh = async () => {
    try {
      const response = await fetch(new URL('/gossip/heads', origin), {
        signal: AbortSignal.timeout(10000), cache: 'no-store',
      })
      if (!response.ok) throw Error(`Head discovery failed (${response.status})`)
      const { heads } = await response.json()
      if (!Array.isArray(heads)) throw Error('Invalid feed heads')
      for (const head of heads) {
        if (isMessageHash(head?.author) && isMessageHash(head?.id) && !blocked(head.author)) {
          void requestHash(head.id, { priority: 'normal', author: head.author, exact: true }).catch(() => {})
        }
      }
    } catch (error) {
      console.warn('Could not discover feed heads', error)
    }
  }
  void refresh()
  const timer = setInterval(refresh, 30000)
  return Promise.resolve(() => clearInterval(timer))
}

export function olderPeerPostsAvailable(author) {
  return [...posts.values()].some(post => (!author || post.author === author)
    && isMessageHash(post.parsed.previous) && !posts.has(post.parsed.previous))
}

export function requestOlderPeerPosts(author) {
  const missing = new Map()
  for (const post of posts.values()) {
    if ((!author || post.author === author) && isMessageHash(post.parsed.previous)
        && !posts.has(post.parsed.previous)) missing.set(post.parsed.previous, post.author)
  }
  for (const [id, owner] of missing) void requestHash(id, { priority: 'normal', retry: true, author: owner, exact: true }).catch(() => {})
}

export async function acceptPeerBlob(blob) {
  if (typeof blob !== 'string') return false
  if (!/^data:(?:image|audio|video)\//i.test(blob)) return true
  if (blob.length > maxLegacyImageBytes || !legacyImage.test(blob)) return false
  return (wantedImages.get(await an.hash(blob)) || 0) > Date.now()
}

function remember(map, key, value) {
  if (map.size >= maxPending && !map.has(key)) map.delete(map.keys().next().value)
  map.set(key, value)
}

function blocked(author) {
  try {
    const policy = JSON.parse(localStorage.getItem('wiredove-shadcn:message-moderation') || '{}')
    return policy.blocked?.includes(author)
  } catch {
    return false
  }
}

async function accept(apds, signature, proof, { cached, verified, retry = false, source } = {}) {
  if (blocked(proof.author)) return
  const id = verified?.id ?? await an.hash(signature)
  if (posts.has(id)) return posts.get(id)
  const request = requested.get(id) || requested.get(proof.author)
  if (request?.author && request.author !== proof.author) return
  const content = verified?.content ?? (cached ? cached.content : await apds.get(proof.contentHash))
  if (posts.has(id)) return posts.get(id)
  if (typeof content !== 'string') {
    const waiting = signaturesByBody.get(proof.contentHash) || new Map()
    if (waiting.size < 16) waiting.set(id, signature)
    remember(signaturesByBody, proof.contentHash, waiting)
    for (const target of [id, proof.author]) {
      const lookup = requested.get(target)
      if (!lookup) continue
      lookup.body = proof.contentHash
      lookupListeners.get(target)?.forEach(listener => listener(proof.contentHash))
    }
    queueSend(proof.contentHash, { priority: request?.priority || 'normal', retry })
    return
  }
  const post = verified ?? await protocol.verify(signature, content, { maxBytes: maxRecordBytes }).catch(() => null)
  if (!post || !post.parsed || typeof post.parsed !== 'object') return
  if (posts.has(id)) return posts.get(id)
  posts.set(id, post)
  completeHashRequest(proof.contentHash, source)
  completeHashRequest(id, source)
  completeHashRequest(proof.author, source)
  requested.delete(id)
  requested.delete(proof.author)
  signaturesByBody.get(proof.contentHash)?.delete(id)
  changed()
  if (!cached && !verified) {
    await cache.set(id, { signature, content }).catch(() => {})
    const previous = post.parsed.previous
    const depth = request?.depth ?? (authorFirst ? 0 : historyDepth)
    if (depth > 0 && isMessageHash(previous) && previous !== id) {
      void requestHash(previous, { priority: 'low', depth: depth - 1, author: post.author, exact: true }).catch(() => {})
    }
  }
  if (source === 'http' || source === 'local') {
    void startPeerSync().then(async storage => {
      if (!await storage.get(post.contentHash)) await storage.make(post.content)
      if (!await storage.get(id)) await storage.add(post.signature)
    }).catch(() => {})
  }
  return post
}

async function received(apds, blob, source) {
  if (typeof blob !== 'string') return
  const image = legacyImage.test(blob)
  if (!image && blob.length > maxRecordBytes) return
  const id = await an.hash(blob)
  if (image) {
    wantedImages.delete(id)
    completeHashRequest(id, source)
    return
  }
  const waiting = signaturesByBody.get(id)
  if (waiting) {
    signaturesByBody.delete(id)
    await Promise.all([...waiting.values()].map(async signature => {
      const proof = await protocol.open(signature)
      await accept(apds, signature, proof, { source })
    }))
  }
  const proof = await protocol.open(blob).catch(() => null)
  if (proof) await accept(apds, blob, proof, { source })
}

async function replayRecord(apds, id, signature, content) {
  if (posts.has(id)) return posts.get(id)
  if (typeof signature !== 'string' || blocked(signature.slice(0, 44))) return
  if (typeof content !== 'string') {
    const proof = await protocol.open(signature).catch(() => null)
    if (!proof) return
    content = await apds.get(proof.contentHash)
  }
  const post = await protocol.verify(signature, content, { maxBytes: maxRecordBytes }).catch(() => null)
  if (!post || post.id !== id) return
  return accept(apds, signature, post, { verified: post })
}

const allAuthors = () => null

export function startPeerSync(feedAuthors = allAuthors) {
  startup ||= (async () => {
    initializing = !recentReady
    // Restore a bounded page without waiting for APDS to open. Verify the
    // signatures again so browser storage never becomes a trust boundary.
    for (const key of firstPageKeys) {
      const records = await cache.get(key).catch(() => null)
      if (!Array.isArray(records)) continue
      for (const record of records.slice(0, firstPageLimit)) {
        if (typeof record?.signature !== 'string' || typeof record?.content !== 'string'
            || record.content.length > firstPageBytes) continue
        const post = await protocol.verify(record.signature, record.content, { maxBytes: maxRecordBytes }).catch(() => null)
        if (post && post.id === record.id) await accept(null, post.signature, post, { verified: post })
      }
      if ([...posts.values()].some(post => isFeedPost(post.parsed))) {
        initializing = false
        recentReady = true
        publishSnapshot()
        await yieldToPaint()
      }
    }
    const apds = await openIdentity(hostedPreview)
    storageReady = apds
    subscribeRenderer({
      shouldWe() {},
      blob: (blob, source) => received(apds, blob, source).catch(error => console.warn('Peer record processing failed', error)),
    })
    // APDS appends new rows before its periodic sort. Order a copy by the
    // stored timestamp and still verify each record before accepting it.
    const rows = [...(await apds.getOpenedLog() || [])]
    const hashes = [...await apds.getHashLog()]
    const retained = new Set(hashes)
    rows.sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0)
      || String(a?.hash || '').localeCompare(String(b?.hash || '')))
    const counted = new Set()
    const countsByAuthor = new Map()
    let eligible = 0
    let authors = feedAuthors()
    let deadline = performance.now() + replaySliceMs

    function needsYield() {
      return performance.now() >= deadline
    }

    async function yieldReplay() {
      await new Promise(resolve => setTimeout(resolve, 0))
      deadline = performance.now() + replaySliceMs
    }

    async function showFirstPage() {
      if (recentReady) return
      initializing = false
      recentReady = true
      publishSnapshot()
      await yieldToPaint()
      deadline = performance.now() + replaySliceMs
    }

    for (const row of rows) {
      if (typeof row?.hash === 'string' && retained.has(row.hash)) {
        const post = await replayRecord(apds, row.hash, row.sig, row.text)
        if (!recentReady && post && !counted.has(post.id) && !post.parsed.edit && isFeedPost(post.parsed)) {
          counted.add(post.id)
          countsByAuthor.set(post.author, (countsByAuthor.get(post.author) || 0) + 1)
          const selected = feedAuthors()
          if (selected !== authors) {
            authors = selected
            eligible = authors ? 0 : counted.size
            if (authors) for (const author of authors) eligible += countsByAuthor.get(author) || 0
          } else if (!authors || authors.has(post.author)) {
            eligible++
          }
          if (eligible >= initialFeedSize) await showFirstPage()
        }
      }
      if (needsYield()) await yieldReplay()
    }
    // A short or empty opened log can still be reconciled from the hash log.
    await showFirstPage()
    counted.clear()
    countsByAuthor.clear()

    for (const id of hashes) {
      if (!posts.has(id)) await replayRecord(apds, id, await apds.get(id))
      if (needsYield()) await yieldReplay()
    }
    // Older app versions stored verified peer records in a separate cache.
    const migrated = await cache.get('local-feed-migrated').catch(() => false)
    const records = migrated ? [] : await cache.entries().catch(() => [])
    for (const [, record] of records) {
      if (needsYield()) await yieldReplay()
      if (!record || typeof record !== 'object') continue
      const proof = await protocol.open(record.signature).catch(() => null)
      if (proof) {
        const post = await accept(apds, record.signature, proof, { cached: record })
        if (post) {
          if (!await apds.get(post.contentHash)) await apds.make(post.content)
          if (!await apds.get(post.id)) await apds.add(post.signature)
        }
      }
    }
    // Migrate snapshots written by the former remote-feed reader into APDS.
    if (!migrated) for (const browsing of [false, true]) {
      const snapshot = await readStoredFeed(browsing).catch(() => null)
      for (const record of snapshot?.posts || []) {
        if (needsYield()) await yieldReplay()
        const post = await protocol.verify(record.signature, record.content, { maxBytes: maxRecordBytes }).catch(() => null)
        if (!post || post.id !== record.id) continue
        if (!await apds.get(post.contentHash)) await apds.make(post.content)
        if (!await apds.get(post.id)) await apds.add(post.signature)
        await accept(apds, post.signature, post, { verified: post })
      }
    }
    if (!migrated) await cache.set('local-feed-migrated', true).catch(() => {})
    changed()
    return apds
  })().catch(error => { initializing = false; startup = undefined; storageReady = undefined; throw error })
  return startup
}

export async function requestHash(id, { priority = 'high', retry = false, depth = historyDepth, author, exact = false } = {}) {
  if (!isMessageHash(id) || posts.has(id)) return
  const storage = startPeerSync()
  const prior = requested.get(id)
  if (!prior || priority === 'high' || (priority === 'normal' && prior.priority === 'low')) {
    remember(requested, id, { priority, depth, author: author ?? prior?.author, body: prior?.body })
  }
  // Only a cold APDS startup can race an HTTP request with local replay.
  const queuedDuringStartup = exact && !storageReady
  const options = {
    priority, retry,
    requestLocal: exact && localRelayEnabled() ? retrieveLocalRecord : undefined,
    requestHttp: exact ? retrieveHttpRecord : undefined,
  }
  if (queuedDuringStartup) queueSend(id, options)
  const apds = storageReady ?? await storage.catch(() => null)
  if (posts.has(id)) return
  if (apds) {
    try {
      const raw = await apds.get(id)
      const latest = raw || exact ? null : await apds.getLatest(id)
      const signature = raw || latest?.sig
      const proof = await protocol.open(signature).catch(() => null)
      if (posts.has(id)) return
      if (proof && (!raw || await an.hash(raw) === id)) {
        const post = await accept(apds, signature, proof, { retry })
        if (post || !exact) return
      }
    } catch { /* The network may still have a record unavailable in local storage. */ }
  }
  if (!posts.has(id) && !queuedDuringStartup) queueSend(id, options)
}

function waitForVerifiedPost(id, read, { signal, ...options }) {
  const cached = read()
  if (cached || signal?.aborted) return Promise.resolve(cached ?? null)
  return new Promise(resolve => {
    let started = false
    let stop
    function finish() {
      clearTimeout(timer)
      stop?.()
      signal?.removeEventListener('abort', finish)
      resolve(read() ?? null)
    }
    const timer = setTimeout(finish, 16000)
    stop = subscribeHashRequest(id, ({ state }) => {
      if (state === 'received' || (state === 'idle' && started)) finish()
      else if (state !== 'idle') started = true
    })
    signal?.addEventListener('abort', finish, { once: true })
    void requestHash(id, options).catch(() => {})
  })
}

export function loadVerifiedRecord(id, options = {}) {
  if (!isMessageHash(id)) return Promise.resolve(null)
  return waitForVerifiedPost(id, () => posts.get(id), { ...options, exact: true, depth: 0 })
}

export function loadVerifiedAuthor(author, options = {}) {
  if (!isMessageHash(author)) return Promise.resolve(null)
  return waitForVerifiedPost(author, () => {
    let latest
    for (const post of posts.values()) {
      if (post.author === author && (!latest || post.timestamp > latest.timestamp)) latest = post
    }
    return latest
  }, { ...options, depth: 0, author })
}

export function subscribePeerRequest(id, listener) {
  let body
  let stopBody
  const stop = subscribeHashRequest(id, status => {
    if (!body || status.state === 'received') listener(status)
  })
  function watchBody(hash) {
    if (body === hash) return
    stopBody?.()
    body = hash
    stopBody = subscribeHashRequest(hash, listener)
  }
  const watchers = lookupListeners.get(id) || new Set()
  watchers.add(watchBody)
  lookupListeners.set(id, watchers)
  const queuedBody = requested.get(id)?.body
  if (queuedBody) watchBody(queuedBody)
  return () => {
    stop()
    stopBody?.()
    watchers.delete(watchBody)
    if (!watchers.size) lookupListeners.delete(id)
  }
}

export async function resolvePeerImage(id, { retry } = {}) {
  if (!isMessageHash(id)) return null
  const apds = await openIdentity(hostedPreview)
  const value = await apds.get(id)
  if (typeof value === 'string' && legacyImage.test(value)
      && await an.hash(value) === id) return value
  remember(wantedImages, id, Date.now() + 60000)
  queueSend(id, { priority: 'normal', retry })
  if (!imageFetches.has(id)) {
    const lookup = fetchLegacyPeerImage(id).then(async image => {
      if (!image) return
      await apds.make(image)
      wantedImages.delete(id)
      completeHashRequest(id)
    }).catch(() => {}).finally(() => imageFetches.delete(id))
    imageFetches.set(id, lookup)
  }
  return null
}
resolvePeerImage.subscribe = subscribeHashRequest

export function announcePeerPost(record) {
  queueSend(record.content, { priority: 'normal' })
  queueSend(record.signature, { priority: 'normal' })
}

const mirrored = new Set()
let mirrorWork = Promise.resolve()

export function mirrorArchive(records) {
  const pending = records.filter(record => !mirrored.has(record.id))
  if (!pending.length) return mirrorWork
  pending.forEach(record => mirrored.add(record.id))
  mirrorWork = mirrorWork.then(async () => {
    const apds = await startPeerSync()
    for (const record of pending) {
      if (blocked(record.author)) {
        mirrored.delete(record.id)
        continue
      }
      try {
        if (!await apds.get(record.contentHash)) await apds.make(record.content)
        if (!await apds.get(record.id)) await apds.add(record.signature)
      } catch {
        mirrored.delete(record.id)
      }
    }
  }).catch(() => pending.forEach(record => mirrored.delete(record.id)))
  return mirrorWork
}
