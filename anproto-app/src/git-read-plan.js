// For a historical link, stop at its signed update when it is part of
// the tip's incremental chain. A newer checkpoint may be cheaper to fetch,
// so keep that tip first when the plans are independent.
export function commitCandidates(heads, exact, verified) {
  const matching = new Set(exact.map(entry => entry.id))
  const preferred = []
  for (const head of heads) {
    let entry = head
    for (let depth = 0; entry && depth <= 32; depth++) {
      if (matching.has(entry.id)) {
        preferred.push(entry)
        break
      }
      if (entry.parsed.bundle.format !== 'andfs-git-increment-v1') break
      entry = verified.get(entry.parsed.previous)
    }
  }
  return [...new Set([...preferred, ...heads, ...exact])]
}

// Keep blob reads lazy. Publish the whole path list before the first diff,
// then yield the first expanded patch without waiting for the other files.
export async function countChanges(jobs, readDiff, onPreview, signal) {
  const files = jobs.map(({ readContent: _readContent, ...file }) => ({ ...file, pendingCounts: true }))
  if (files.length) onPreview?.(files.slice())
  for (const [index, { readContent, ...file }] of jobs.entries()) {
    signal?.throwIfAborted()
    const expanded = index === 0 && Boolean(onPreview)
    const counts = await readDiff(file.path, readContent, expanded, signal)
    signal?.throwIfAborted()
    files[index] = { ...file, ...counts }
    if (expanded && files.length > 1) onPreview(files.slice())
  }
  return files
}
