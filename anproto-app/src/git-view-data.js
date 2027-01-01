export const previewLimit = 131072
export const diffInputLimit = 1048576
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
