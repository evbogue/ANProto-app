// The Git browser and bundle downloads share the same verified block store.
// Older downloads used the Cache API, so migrate those blocks on first use.
export function createVerifiedBlockReader({ store, hash, getOrigins, cacheStorage,
  fetchBlock = (...args) => fetch(...args) }) {
  const inflight = new Map()
  const keyFor = id => 'block:' + id
  const cache = async () => {
    try { return await (cacheStorage ?? globalThis.caches)?.open('anproto-bundle-chunks') } catch { return null }
  }
  const verified = async (bytes, id) => bytes && await hash(bytes) === id ? bytes : null

  async function saved(id) {
    const key = keyFor(id)
    const stored = await store.get(key).catch(() => null)
    const valid = await verified(stored, id)
    if (valid) return valid
    const legacy = await cache()
    const response = await legacy?.match('/blocks/' + id).catch(() => null)
    if (!response) return null
    let bytes
    try { bytes = await verified(new Uint8Array(await response.arrayBuffer()), id) } catch { /* Unreadable cached response. */ }
    if (!bytes) {
      await legacy.delete('/blocks/' + id).catch(() => {})
      return null
    }
    await store.set(key, bytes).catch(() => {})
    return bytes
  }

  async function load(id, signal) {
    const origins = await getOrigins().catch(() => [])
    const urls = ['/andfs/blocks/' + id, '/blocks/' + id,
      ...origins.map(origin => origin + '/andfs/blocks/' + id)]
    let invalid = false
    for (const url of urls) {
      signal.throwIfAborted()
      try {
        const response = await fetchBlock(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]), credentials: 'omit', redirect: 'error' })
        if (!response.ok) continue
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (!await verified(bytes, id)) { invalid = true; continue }
        try { await store.set(keyFor(id), bytes) } catch {
          const legacy = await cache()
          await legacy?.put('/blocks/' + id, new Response(bytes)).catch(() => {})
        }
        return bytes
      } catch { /* Try the next configured source. */ }
    }
    throw Object.assign(Error('Git block unavailable'), { invalid })
  }

  function waitFor(promise, signal) {
    if (!signal) return promise
    signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
  }

  return async function read(id, { signal, localOnly = false } = {}) {
    signal?.throwIfAborted()
    const stored = await saved(id)
    signal?.throwIfAborted()
    if (stored) return stored
    if (localOnly) throw Error('Git block unavailable locally')
    let entry = inflight.get(id)
    if (!entry) {
      const controller = new AbortController()
      entry = { controller, readers: 0, promise: load(id, controller.signal) }
      inflight.set(id, entry)
    }
    entry.readers++
    try {
      return await waitFor(entry.promise, signal)
    } finally {
      // A route change should stop abandoned transfers, but a simultaneous
      // download or another viewer may still need this exact block.
      if (--entry.readers === 0) {
        inflight.delete(id)
        entry.controller.abort()
      }
    }
  }
}
