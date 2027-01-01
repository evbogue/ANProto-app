import { formatPatch, structuredPatch, diffLines } from 'diff'
import { diffInputLimit, preview, previewLimit } from './git-view-data.js'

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
