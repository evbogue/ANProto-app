export function createPackIndexer(
  makeWorker = () => new Worker(new URL('./git-pack-worker.js', import.meta.url), { type: 'module' }),
) {
  let worker
  let unavailable = false
  let tail = Promise.resolve()

  return function indexPackInWorker(pack, signal) {
    const job = tail.then(async () => {
      signal?.throwIfAborted()
      if (unavailable) return null
      let timeout
      let abort
      try {
        worker ??= makeWorker()
        return await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(Error('Git pack worker timed out')), 120000)
          abort = () => reject(signal.reason)
          signal?.addEventListener('abort', abort, { once: true })
          worker.onmessage = ({ data }) => resolve(data)
          worker.onerror = reject
          worker.onmessageerror = reject
          // The reader and its session cache still need the original pack.
          const copy = new Uint8Array(pack)
          worker.postMessage(copy, [copy.buffer])
        })
      } catch {
        worker?.terminate()
        worker = null
        signal?.throwIfAborted()
        unavailable = true
        return null
      } finally {
        clearTimeout(timeout)
        if (abort) signal?.removeEventListener('abort', abort)
        if (worker) worker.onmessage = worker.onerror = worker.onmessageerror = null
      }
    })
    tail = job.catch(() => {})
    return job
  }
}

export const indexPackInWorker = createPackIndexer()
