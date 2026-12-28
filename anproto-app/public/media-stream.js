// Verified AndFS playback for the native audio and video players. A player asks
// for byte ranges; only the chunks behind those ranges are fetched, and each
// one must match its hash before any of its bytes are returned.
;(() => {
  const chunkSize = 262144
  const maxManifestBytes = 1024 * 1024
  const maxChunks = 16384
  // Players accept a shorter range than they asked for and request the rest.
  const responseChunks = 4
  const maxCached = 24
  const hashPattern = /^[A-Za-z0-9_-]{43}$/
  const mimePattern = /^(?:audio|video)\/[a-z0-9.+-]+$/
  const manifests = new Map()
  const chunks = new Map()
  const preferred = new Map()

  async function digest(bytes) {
    const value = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return btoa(String.fromCharCode(...value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  }

  async function readBlock(origin, id, limit) {
    const response = await fetch(origin + '/blobs/' + id, {
      credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000),
    })
    if (!response.ok || !response.body) throw Error('Block unavailable')
    const reader = response.body.getReader()
    const bytes = new Uint8Array(limit)
    let size = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (size + value.length > limit) throw Error('Block exceeds its size limit')
        bytes.set(value, size)
        size += value.length
      }
    } finally { reader.cancel().catch(() => {}) }
    const block = bytes.slice(0, size)
    if (await digest(block) !== id) throw Error('Block failed verification')
    return block
  }

  // Start with the source that last worked for this file.
  async function fetchBlock(file, sources, id, limit) {
    const first = preferred.get(file)
    for (const origin of [...sources].sort((a, b) => (b === first) - (a === first))) {
      try {
        const bytes = await readBlock(origin, id, limit)
        preferred.set(file, origin)
        return bytes
      } catch { /* Try the next source. */ }
    }
    throw Error('No verified source for block')
  }

  function remember(cache, key, limit, load) {
    let result = cache.get(key)
    cache.delete(key)
    if (!result) {
      result = load()
      result.catch(() => { if (cache.get(key) === result) cache.delete(key) })
    }
    cache.set(key, result)
    while (cache.size > limit) cache.delete(cache.keys().next().value)
    return result
  }

  const loadManifest = (id, sources) => remember(manifests, id, 8, async () => {
    const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await fetchBlock(id, sources, id, maxManifestBytes)))
    if (manifest?.andfs !== 1 || manifest.chunkSize !== chunkSize || !Number.isSafeInteger(manifest.size) || manifest.size < 1 ||
        !Array.isArray(manifest.chunks) || manifest.chunks.length > maxChunks ||
        manifest.chunks.length !== Math.ceil(manifest.size / chunkSize) ||
        !manifest.chunks.every(hash => typeof hash === 'string' && hashPattern.test(hash))) throw Error('Invalid AndFS manifest')
    return manifest
  })

  const loadChunk = (file, manifest, index, sources) => remember(chunks, manifest.chunks[index], maxCached, async () => {
    const bytes = await fetchBlock(file, sources, manifest.chunks[index], chunkSize)
    if (bytes.length !== Math.min(chunkSize, manifest.size - index * chunkSize)) throw Error('Chunk length mismatch')
    return bytes
  })

  function parseRange(header, size) {
    if (!header) return { start: 0, end: size }
    const match = /^bytes=(\d*)-(\d*)$/.exec(header)
    if (!match || (!match[1] && !match[2])) return null
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
    const end = match[1] && match[2] ? Math.min(size, Number(match[2]) + 1) : size
    return start < end ? { start, end } : null
  }

  async function respond(request, url) {
    try {
      const id = url.pathname.slice('/media-stream/'.length)
      const mime = url.searchParams.get('mime') || ''
      const sources = [...new Set(url.searchParams.getAll('source').map(value => new URL(value).origin))]
        .filter(origin => /^https?:/.test(origin)).slice(0, 8)
      if (!hashPattern.test(id) || !mimePattern.test(mime) || !sources.length) return new Response(null, { status: 400 })
      const manifest = await loadManifest(id, sources)
      if (manifest.size !== Number(url.searchParams.get('size'))) return new Response(null, { status: 409 })
      const range = parseRange(request.headers.get('range'), manifest.size)
      if (!range) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${manifest.size}` } })
      const first = Math.floor(range.start / chunkSize)
      const last = Math.min(Math.ceil(range.end / chunkSize), first + responseChunks)
      const end = Math.min(range.end, last * chunkSize)
      const loaded = await Promise.all(Array.from({ length: last - first }, (_, offset) =>
        loadChunk(id, manifest, first + offset, sources)))
      // Fetch ahead during playback. Probes and short reads stay small.
      if (end === last * chunkSize) {
        for (let index = last; index < Math.min(manifest.chunks.length, last + responseChunks); index++) {
          loadChunk(id, manifest, index, sources).catch(() => {})
        }
      }
      const body = new Uint8Array(end - range.start)
      for (const [offset, bytes] of loaded.entries()) {
        const position = (first + offset) * chunkSize
        const low = Math.max(0, range.start - position)
        body.set(bytes.subarray(low, Math.min(bytes.length, end - position)), position + low - range.start)
      }
      return new Response(body, { status: 206, headers: {
        // Browsers decode QuickTime files with their MP4 support.
        'content-type': mime === 'video/quicktime' ? 'video/mp4' : mime,
        'content-length': String(body.length),
        'content-range': `bytes ${range.start}-${end - 1}/${manifest.size}`,
        'accept-ranges': 'bytes', 'cache-control': 'no-store',
      } })
    } catch {
      return new Response(null, { status: 502 })
    }
  }

  self.addEventListener('fetch', event => {
    const url = new URL(event.request.url)
    if (event.request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith('/media-stream/')) return
    event.respondWith(respond(event.request, url))
  })
})()
