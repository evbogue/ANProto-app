import { completeHashRequest, queueSend, subscribeHashRequest } from '../../shared/network_queue.js'
import { subscribeRenderer } from '../../shared/client/runtime/render-delivery.js'
import { isMessageHash } from '../../shared/client/protocol.js'
import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { fetchSiteRecord, hostedPreview, isFeedPost, openIdentity, protocol, readStoredFeed } from './social'
import { fetchLegacyPeerImage, legacyImage, maxLegacyImageBytes } from './peer-media'
import { acceptGitFeedRecord, withGitActivity } from './git-records'
import { bootstrapAuthor } from './bootstrap-author'
import { isDeletedPost } from './deleted-posts'

const maxRecordBytes = 2 * 1024 * 1024
const maxPending = 1800
const historyDepth = 32
const replaySliceMs = 8
const initialFeedSize = 5
const firstPageLimit = 50
const cachedPreviewSize = 8
const firstPageEvidenceLimit = 150
const firstPageBytes = 512 * 1024
const firstPageKeys = ['first-page-peer-v1', 'first-page-site-v1']
const wantedImages = new Map()
const imageFetches = new Map()
let recentReady = false
let publishedRecentReady = false
export const peerRecordCache = createBrowserStore('wiredove-shadcn-peer-records-' + (hostedPreview ? 'hosted' : 'archive'))
const cache = peerRecordCache
const posts = new Map()
const gitRecords = new Map()
const listeners = new Set()
const signaturesByBody = new Map()
const requested = new Map()
const lookupListeners = new Map()
let startup
let storageOpening
let storageReady
let publishQueued = false
let initializing = true
let snapshot = []
let getRecordSources = () => []
let getProfileHistorySources = () => []
let localRelayConfigured = false
let localRelayEnabled = () => false
const workingSources = new Map()

export function setRecordSources(getSources, { localConfigured, localEnabled, profileHistorySources }) {
  getRecordSources = getSources
  localRelayConfigured = localConfigured
  localRelayEnabled = localEnabled
  getProfileHistorySources = profileHistorySources ?? (() => [])
}

async function retrieveLocalRecord(id, signal) {
  if (!localRelayEnabled()) return false
  const post = await fetchSiteRecord(id, AbortSignal.any([signal, AbortSignal.timeout(1500)])).catch(() => null)
  return Boolean(post && !signal.aborted &&
    await accept(null, post.signature, post, { verified: post, source: 'local' }))
}

async function retrieveHttpRecord(id, signal) {
  const sources = getRecordSources().map(source => String(source.recordsURL))
  if (!localRelayConfigured) sources.unshift('/records/sync')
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

function publishSnapshot({ save = true } = {}) {
  const projected = new Map(posts)
  for (const post of withGitActivity(gitRecords)) projected.set(post.id, post)
  snapshot = [...projected.values()].sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
  publishedRecentReady = recentReady
  listeners.forEach(listener => listener())
  if (save && recentReady && snapshot.length) saveFirstPage(snapshot, firstPageKeys[0])
}

// Keep the cache small and retain signed source bytes, not trusted parsed data.
export function saveFirstPage(records, key = firstPageKeys[1]) {
  let bytes = 0
  const saved = []
  const seen = new Set()
  const evidence = []
  function add(post) {
    if (!post || seen.has(post.id) || isDeletedPost(post.id) || typeof post.signature !== 'string' || typeof post.content !== 'string') return
    const size = post.signature.length + post.content.length
    if (bytes + size > firstPageBytes) return
    saved.push({ id: post.id, signature: post.signature, content: post.content })
    seen.add(post.id)
    bytes += size
    return true
  }
  for (const post of records) {
    if (add(post)) evidence.push(...(post.gitEvidence || []))
    if (saved.length >= firstPageLimit) break
  }
  // Cache exact signed receipt/update/repository envelopes alongside the
  // recent cards; never treat cached parsed subjects as authoritative.
  for (const record of evidence) {
    add(record)
    if (saved.length >= firstPageLimit + firstPageEvidenceLimit) break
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
  const origin = relay.replace(/^ws/, 'http')
  const controller = new AbortController()
  let refreshing = false
  const refresh = async () => {
    if (refreshing || controller.signal.aborted) return
    refreshing = true
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
      async function read(url) {
        const response = await fetch(url, { signal, cache: 'no-store' })
        if (!response.ok) throw Error(`Head discovery failed (${response.status})`)
        return response.json()
      }
      let heads
      if (bootstrapAuthor) {
        const url = new URL('/gossip/heads/v2', origin)
        url.searchParams.set('author', bootstrapAuthor)
        const data = await read(url)
        if (data?.version === 2 && Array.isArray(data.authors)) {
          heads = data.authors.find(row => row?.author === bootstrapAuthor)?.heads ?? []
        }
      } else {
        // All-author discovery has no author-scoped v2 equivalent.
        heads = (await read(new URL('/gossip/heads', origin))).heads
      }
      if (!Array.isArray(heads)) throw Error('Invalid feed heads')
      signal.throwIfAborted()
      for (const head of heads) {
        if (isMessageHash(head?.author) && isMessageHash(head?.id) && !blocked(head.author)
            && (!bootstrapAuthor || head.author === bootstrapAuthor)) {
          void requestHash(head.id, {
            priority: bootstrapAuthor ? 'high' : 'normal',
            depth: bootstrapAuthor ? 0 : historyDepth,
            author: head.author, exact: true,
          }).catch(() => {})
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) console.warn('Could not discover feed heads', error)
    } finally {
      refreshing = false
    }
  }
  void refresh()
  const timer = setInterval(refresh, 30000)
  return () => {
    clearInterval(timer)
    controller.abort()
  }
}

export function olderPeerPostIds(author) {
  const missing = new Set()
  for (const post of posts.values()) {
    if (post.author === author && isMessageHash(post.parsed.previous)
        && !posts.has(post.parsed.previous)) missing.add(post.parsed.previous)
    if (missing.size === 6) break
  }
  return [...missing]
}

const profileHistory = new Map()
const maxProfileHistoryBytes = 4 * 1024 * 1024

async function readProfileHistory(author, signal) {
  const sources = [...new Set([...getProfileHistorySources(),
    ...getRecordSources().map(source => new URL(source.recordsURL).origin)])].slice(0, 3)
  const records = new Map()
  for (const origin of sources) {
    if (signal.aborted) break
    const key = origin + '/' + author
    let verified = profileHistory.get(key)
    if (!verified || Date.now() - verified.time > 60000) {
      try {
        const url = new URL('/' + encodeURIComponent(author), origin)
        const response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]), redirect: 'error',
        })
        if (!response.ok || !response.body) continue
        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let size = 0
        let text = ''
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            size += value.byteLength
            if (size > maxProfileHistoryBytes) throw new Error('Profile history exceeds batch limit')
            text += decoder.decode(value, { stream: true })
          }
        } finally { await reader.cancel().catch(() => {}) }
        const rows = JSON.parse(text + decoder.decode())
        if (!Array.isArray(rows) || rows.length > 256) continue
        const posts = new Map()
        for (const row of rows) {
          if (signal.aborted) break
          const signature = row?.sig ?? row?.signature
          if (typeof signature !== 'string' || signature.slice(0, 44) !== author) continue
          const post = await protocol.verify(signature, row?.text ?? row?.content, { maxBytes: maxRecordBytes }).catch(() => null)
          if (post?.author === author) posts.set(post.id, post)
        }
        if (!posts.size || signal.aborted) continue
        verified = { time: Date.now(), posts }
        if (profileHistory.size >= 8 && !profileHistory.has(key)) profileHistory.delete(profileHistory.keys().next().value)
        profileHistory.set(key, verified)
      } catch { continue }
    }
    for (const [id, post] of verified.posts) records.set(id, post)
  }
  return records
}

export async function loadOlderProfileBatch(author, frontier, signal) {
  const pending = [...frontier]
  const seen = new Set()
  // An older relay may serve author history but not the exact-record HTTP API.
  // Verify the author index once, then traverse only the requested ancestry.
  const history = await readProfileHistory(author, signal)
  const ready = []
  let loaded = 0
  let reads = 0
  // Profile records and edits can be links in the chain, but don't count as cards.
  while (pending.length && loaded < 15 && reads < 30 && !signal.aborted) {
    const id = pending.shift()
    if (!isMessageHash(id) || seen.has(id)) continue
    seen.add(id)
    const cached = posts.get(id)
    const buffered = history.get(id)
    if (!cached) reads++
    const record = cached ?? buffered ?? await loadVerifiedRecord(id, { signal, author, priority: 'normal', retry: true })
    if (signal.aborted || record?.author !== author) continue
    const previous = record.parsed.previous
    if (isMessageHash(previous) && !seen.has(previous)) pending.unshift(previous)
    if (!cached && buffered) ready.push(record)
    if (!cached && isFeedPost(record.parsed) && !record.parsed.edit) loaded++
  }
  // A bulk relay result enters the UI as one batch, not one render per packet.
  if (!signal.aborted) await Promise.all(ready.map(post =>
    accept(null, post.signature, post, { verified: post, source: 'http' })))
  return signal.aborted ? 0 : loaded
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
  if (isDeletedPost(id)) return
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
  if (post.parsed.anbot === 1 && String(post.parsed.type || '').startsWith('git-')) {
    await acceptGitFeedRecord(gitRecords, post, protocol.verify)
  }
  completeHashRequest(proof.contentHash, source)
  completeHashRequest(id, source)
  completeHashRequest(proof.author, source)
  requested.delete(id)
  requested.delete(proof.author)
  signaturesByBody.get(proof.contentHash)?.delete(id)
  if (source && !recentReady && isFeedPost(post.parsed) && !post.parsed.edit) {
    initializing = false
    recentReady = true
  }
  changed()
  if (!cached && !verified) {
    await cache.set(id, { signature, content }).catch(() => {})
  }
  if (!cached && (!verified || source === 'http' || source === 'local')) {
    const previous = post.parsed.previous
    const depth = request?.depth ?? (bootstrapAuthor || verified ? 0 : historyDepth)
    if (depth > 0 && isMessageHash(previous) && previous !== id) {
      void requestHash(previous, { priority: 'low', depth: depth - 1, author: post.author, exact: true }).catch(() => {})
    }
  }
  if (source === 'http' || source === 'local') {
    void openPeerStorage().then(async storage => {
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

export function openPeerStorage() {
  storageOpening ||= openIdentity(hostedPreview).then(apds => {
    subscribeRenderer({
      blob: (blob, source) => received(apds, blob, source).catch(error => console.warn('Peer record processing failed', error)),
    })
    storageReady = apds
    return apds
  }).catch(error => { storageOpening = undefined; throw error })
  return storageOpening
}

export function startPeerSync(feedAuthors = allAuthors) {
  startup ||= (async () => {
    initializing = !recentReady
    // Restore a bounded page without waiting for APDS to open. Verify the
    // signatures again so browser storage never becomes a trust boundary.
    const cachedPages = firstPageKeys.map(async key => {
      const records = await cache.get(key).catch(() => null)
      return Array.isArray(records) ? records.slice(0, firstPageLimit + firstPageEvidenceLimit) : []
    })
    async function restoreBatch(records) {
      const verified = await Promise.all(records.map(async record => {
        if (typeof record?.signature !== 'string' || typeof record?.content !== 'string'
            || record.content.length > firstPageBytes || posts.has(record.id)) return null
        const post = await protocol.verify(record.signature, record.content, { maxBytes: maxRecordBytes }).catch(() => null)
        return post?.id === record.id ? post : null
      }))
      let added = false
      for (const post of verified) {
        if (!post || posts.has(post.id)) continue
        if (await accept(null, post.signature, post, { verified: post })) added = true
      }
      return added
    }

    function showCachedPosts(added) {
      if (!added || (!recentReady && ![...posts.values()].some(post => isFeedPost(post.parsed)))) return false
      recentReady = true
      publishSnapshot({ save: false })
      return true
    }

    // Both cache sources can have newer cards the other hasn't seen. Give each
    // a turn before verifying the rest of either cache or its Git evidence.
    let restoredPage = false
    for (const page of cachedPages) {
      const records = await page
      if (showCachedPosts(await restoreBatch(records.slice(0, cachedPreviewSize)))) {
        restoredPage = true
        await yieldToPaint()
      }
    }

    let added = false
    let cacheDeadline = performance.now() + replaySliceMs
    for (const page of cachedPages) {
      const records = await page
      for (let offset = cachedPreviewSize; offset < records.length; offset += cachedPreviewSize) {
        if (await restoreBatch(records.slice(offset, offset + cachedPreviewSize))) added = true
        if (performance.now() >= cacheDeadline) {
          await new Promise(resolve => setTimeout(resolve, 0))
          cacheDeadline = performance.now() + replaySliceMs
        }
      }
    }
    if (showCachedPosts(added)) {
      restoredPage = true
      await yieldToPaint()
    }
    if (restoredPage) {
      initializing = false
      saveFirstPage(snapshot, firstPageKeys[0])
    }
    const apds = await openPeerStorage()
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
  })().catch(error => { initializing = false; startup = undefined; throw error })
  return startup
}

export async function requestHash(id, { priority = 'high', retry = false, depth = historyDepth, author, exact = false } = {}) {
  if (!isMessageHash(id) || posts.has(id) || isDeletedPost(id)) return
  void startPeerSync().catch(() => {})
  const storage = openPeerStorage()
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
  if (!isMessageHash(id) || isDeletedPost(id)) return Promise.resolve(null)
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
