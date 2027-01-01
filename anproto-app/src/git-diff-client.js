import { diffInputLimit } from './git-view-data.js'

export function createGitDiffReader(
  makeWorker = () => new Worker(new URL('./git-diff-worker.js', import.meta.url), { type: 'module' }),
) {
  let worker
  let unavailable = false
  let tail = Promise.resolve()

  async function workerDiff(path, before, after, includePatch) {
    worker ??= makeWorker()
    let timeout
    try {
      return await new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(Error('Git diff worker timed out')), 5000)
        worker.onmessage = event => resolve(event.data)
        worker.onerror = reject
        worker.onmessageerror = reject
        // Keep Git's cached bytes intact and transfer only the prefix
        // needed to distinguish a limited input from a complete one.
        const copy = bytes => bytes && new Uint8Array(bytes.subarray(0, diffInputLimit + 1))
        const previous = copy(before)
        const current = copy(after)
        worker.postMessage({ path, before: previous, after: current, includePatch },
          [previous?.buffer, current?.buffer].filter(Boolean))
      })
    } finally {
      clearTimeout(timeout)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
    }
  }

  return function readDiff(path, readContent, includePatch, signal) {
    const job = tail.then(async () => {
      signal?.throwIfAborted()
      const [before, after] = await readContent()
      signal?.throwIfAborted()
      if (!unavailable) {
        try {
          const result = await workerDiff(path, before, after, includePatch)
          if (!signal?.aborted) return result
        } catch {
          worker?.terminate()
          worker = null
          unavailable = true
        }
      }
      signal?.throwIfAborted()
      const { fileDiff } = await import('./git-file-diff.js')
      // Keep the fallback from processing a long queue in one browser task.
      await new Promise(resolve => setTimeout(resolve, 0))
      signal?.throwIfAborted()
      return fileDiff(path, before, after, includePatch)
    })
    tail = job.catch(() => {})
    return job
  }
}

export const readFileDiff = createGitDiffReader()
