const oidPattern = /^[a-f0-9]{40}$/
const loosePath = /^\/git\/objects\/([a-f0-9]{2})\/([a-f0-9]{38})$/
const objectTypes = new Set(['commit', 'tree', 'blob'])
const responseLimit = 6 * 1024 * 1024
const objectLimit = 4 * 1024 * 1024
const batchLimit = 32
const historyLimit = 64
const encoder = new TextEncoder()

function unavailable(message) {
  return Object.assign(Error(message), { code: 'GitObjectUnavailable' })
}

async function wrappedObject(oid, type, bytes) {
  if (!objectTypes.has(type) || !(bytes instanceof Uint8Array) || bytes.length > objectLimit) {
    throw unavailable('Invalid Git object')
  }
  const header = encoder.encode(type + ' ' + bytes.length + '\0')
  const wrapped = new Uint8Array(header.length + bytes.length)
  wrapped.set(header)
  wrapped.set(bytes, header.length)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', wrapped))
  const hash = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
  if (hash !== oid) throw unavailable('Git object ID did not match its content')
  return wrapped
}

function decodeContent(value) {
  if (typeof value !== 'string' || value.length > Math.ceil(objectLimit / 3) * 4 || value.length % 4) {
    throw unavailable('Invalid Git object encoding')
  }
  const bytes = atob(value)
  if (btoa(bytes) !== value) throw unavailable('Invalid Git object encoding')
  const decoded = new Uint8Array(bytes.length)
  for (let index = 0; index < bytes.length; index++) decoded[index] = bytes.charCodeAt(index)
  return decoded
}

async function boundedJson(response) {
  const reader = response.body?.getReader()
  if (!reader) throw unavailable('Git object response unavailable')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let length = 0
  let text = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(text + decoder.decode())
      length += value.byteLength
      if (length > responseLimit) throw unavailable('Git object response exceeds its size limit')
      text += decoder.decode(value, { stream: true })
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

function checkHistory(root, objects) {
  const queue = [root]
  const visited = new Set()
  const decoder = new TextDecoder()
  for (const oid of queue) {
    const object = objects.get(oid)
    if (!object || visited.has(oid)) continue
    if (object.type !== 'commit') throw unavailable('Invalid Git history response')
    visited.add(oid)
    // Parent declarations are confined to the commit header, above the message.
    const headers = decoder.decode(object.bytes).split('\n\n', 1)[0]
    for (const match of headers.matchAll(/^parent ([a-f0-9]{40})$/gm)) queue.push(match[1])
  }
  if (visited.size !== objects.size) throw unavailable('Git history response contained unrelated objects')
}

export function createObjectReader({ repo, store, signal, localOnly = false }) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(repo)) throw unavailable('Invalid Git repository')
  const inFlight = new Map()
  // Keep a bounded window of verified commits even when IndexedDB is full.
  const commits = new Map()
  let commitBytes = 0
  const queued = []
  let running = false
  let historyMode = false
  let failure
  const cacheKey = oid => 'workspace-object:' + repo + ':' + oid

  async function fetchObjects(batch, history) {
    const requested = new Set(batch.map(({ oid }) => oid))
    const query = new URLSearchParams()
    for (const oid of requested) query.append('oid', oid)
    if (history) query.set('history', historyLimit)
    const response = await fetch('/api/git/' + repo + '/objects?' + query, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)].filter(Boolean)),
      cache: 'no-store', redirect: 'error', headers: { Accept: 'application/json' },
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw unavailable('Git object request failed (' + response.status + ')')
    }
    const { objects } = await boundedJson(response)
    if (!Array.isArray(objects) || objects.length > (history ? historyLimit : batch.length)) {
      throw unavailable('Invalid Git object response')
    }
    const verified = new Map()
    let size = 0
    for (const { oid, type, content } of objects) {
      if (!oidPattern.test(oid) || verified.has(oid) || (!history && !requested.has(oid))) {
        throw unavailable('Unexpected Git object')
      }
      const bytes = decodeContent(content)
      size += bytes.length
      if (size > objectLimit) throw unavailable('Git objects exceed their size limit')
      verified.set(oid, { type, bytes, wrapped: await wrappedObject(oid, type, bytes) })
    }
    if ([...requested].some(oid => !verified.has(oid))) throw unavailable('Requested Git object unavailable')
    if (history) checkHistory(batch[0].oid, verified)
    signal?.throwIfAborted()
    for (const [oid, { type, wrapped }] of verified) {
      if (type !== 'commit' || commits.has(oid)) continue
      commits.set(oid, wrapped)
      commitBytes += wrapped.length
      while (commitBytes > 2 * objectLimit) {
        const oldest = commits.keys().next().value
        commitBytes -= commits.get(oldest).length
        commits.delete(oldest)
      }
    }
    const entries = [...verified].map(([oid, { type, bytes }]) => [cacheKey(oid), { type, bytes }])
    if (store.setMany) await store.setMany(entries).catch(() => {})
    else await Promise.all(entries.map(([key, value]) => store.set(key, value).catch(() => {})))
    return verified
  }

  async function flush() {
    running = true
    while (queued.length && !failure) {
      let count = 1
      if (!queued[0].history) {
        while (count < batchLimit && count < queued.length && !queued[count].history) count++
      }
      const batch = queued.splice(0, count)
      try {
        signal?.throwIfAborted()
        const verified = await fetchObjects(batch, batch[0].history)
        for (const item of batch) item.resolve(verified.get(item.oid).wrapped)
      } catch (error) {
        failure = error
        for (const item of batch) item.reject(error)
      }
    }
    if (failure) for (const item of queued.splice(0)) item.reject(failure)
    running = false
  }

  function enqueue(oid, history) {
    if (failure) throw failure
    const result = new Promise((resolve, reject) => queued.push({ oid, history, resolve, reject }))
    if (!running) {
      running = true
      setTimeout(flush, 0)
    }
    return result
  }

  async function read(oid, history) {
    signal?.throwIfAborted()
    let wrapped = commits.get(oid)
    if (!wrapped) try {
      const entry = await store.get(cacheKey(oid))
      if (entry) wrapped = await wrappedObject(oid, entry.type, entry.bytes)
    } catch { /* A missing or invalid cache entry can be fetched again. */ }
    signal?.throwIfAborted()
    if (!wrapped) {
      if (localOnly) throw unavailable('Git object unavailable offline')
      wrapped = await enqueue(oid, history)
    }
    const compressed = new Blob([wrapped]).stream().pipeThrough(new CompressionStream('deflate'), { signal })
    return new Uint8Array(await new Response(compressed).arrayBuffer())
  }

  const absent = async () => { throw Object.assign(Error('Git object unavailable'), { code: 'ENOENT' }) }
  const fs = { promises: {
    readFile(path) {
      const match = loosePath.exec(path)
      if (!match) return absent()
      if (failure) return Promise.reject(failure)
      const oid = match[1] + match[2]
      if (!inFlight.has(oid)) {
        const task = read(oid, historyMode).catch(error => {
          failure ??= error
          throw error
        }).finally(() => inFlight.delete(oid))
        inFlight.set(oid, task)
      }
      return inFlight.get(oid)
    },
    readdir: async () => [],
    writeFile: absent,
    mkdir: absent,
    stat: absent,
    lstat: absent,
    unlink: absent,
    rmdir: absent,
    readlink: absent,
    symlink: absent,
  } }
  return {
    fs, dir: '/', gitdir: '/git', cache: {},
    setHistoryMode(value) { historyMode = Boolean(value) },
    failed: () => Boolean(failure),
  }
}
