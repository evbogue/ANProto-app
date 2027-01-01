import { formatPatch, structuredPatch, diffLines } from 'diff'

const previewLimit = 131072
const diffInputLimit = 1048576
const directoryPageSize = 100

export function preview(bytes, limit = previewLimit) {
  if (!bytes.length) return { state: 'empty' }
  try {
    const truncated = bytes.length > limit
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, limit), { stream: truncated })
    if (!text.includes('\0')) return { state: truncated ? 'truncated' : 'text', text }
  } catch { /* The file contains non-text bytes. */ }
  return { state: 'binary' }
}

export function fileDiff(path, before, after, includePatch) {
  const previous = before ? preview(before, diffInputLimit) : {}
  const current = after ? preview(after, diffInputLimit) : {}
  if (previous.state === 'binary' || current.state === 'binary') return { binary: true }
  if (previous.state === 'truncated' || current.state === 'truncated') return { diffLimited: true }
  const oldText = previous.text || ''
  const newText = current.text || ''
  const options = { timeout: 50, maxEditLength: 4096 }
  if (includePatch) {
    const patch = structuredPatch('a/' + path, 'b/' + path, oldText, newText, undefined, undefined, options)
    if (!patch) return { diffLimited: true }
    const text = formatPatch(patch)
    let added = 0
    let removed = 0
    for (const hunk of patch.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith('+')) added++
        if (line.startsWith('-')) removed++
      }
    }
    return { added, removed, patch: { text: text.slice(0, previewLimit), truncated: text.length > previewLimit } }
  }
  const counts = diffLines(oldText, newText, options)
  if (!counts) return { diffLimited: true }
  return {
    added: counts.reduce((sum, part) => sum + (part.added ? part.count : 0), 0),
    removed: counts.reduce((sum, part) => sum + (part.removed ? part.count : 0), 0),
  }
}

export function directoryPage(tree, requestedOffset) {
  const position = Math.max(0, Number.parseInt(requestedOffset, 10) || 0)
  const lastPage = Math.max(0, Math.ceil(tree.length / directoryPageSize) - 1)
  const offset = Math.min(lastPage, Math.floor(position / directoryPageSize)) * directoryPageSize
  const ordered = [...tree.filter(item => item.type === 'tree'), ...tree.filter(item => item.type !== 'tree')]
  return {
    entries: ordered.slice(offset, offset + directoryPageSize).map(item => ({ name: item.path, type: item.type })),
    offset,
    previousOffset: offset ? offset - directoryPageSize : null,
    nextOffset: offset + directoryPageSize < ordered.length ? offset + directoryPageSize : null,
  }
}
