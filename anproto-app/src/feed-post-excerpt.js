import { parseMessageBody, plainTextEntities } from '../../shared/client/ui/body.js'

export const feedPostLimit = 280
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
function segments(text, limit) {
  const result = []
  for (const part of segmenter ? segmenter.segment(text) : text) {
    result.push(typeof part === 'string' ? part : part.segment)
    if (result.length > limit) break
  }
  return result
}
const encode = text => text.replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char])
const unitText = unit => unit.br ? ' ' : unit.literal ? unit.text : plainTextEntities(unit.text)

// Truncate the parsed model, never Markdown source. Keep inline wrappers,
// quote/list hierarchy, and safe link targets for the normal renderer.
export function feedPostExcerpt(body, { preserveMediaOrder = false } = {}) {
  if (!body || body.length <= feedPostLimit) return null
  const blocks = parseMessageBody(body)
  const media = []
  let remaining = feedPostLimit
  let seenText = false
  let truncated = false
  let addEllipsis

  function clip(block) {
    if (block.images) {
      if (preserveMediaOrder) return truncated ? null : block
      media.push(block)
      return null
    }
    if (block.children) {
      // Still visit all descendants so images beyond the cutoff stay visible.
      const children = block.children.map(clip).filter(Boolean)
      return children.length ? { ...block, children } : null
    }
    if (truncated) return null
    if (!block.units && block.code === undefined) return block
    if (seenText) remaining--
    seenText = true
    if (block.code !== undefined) {
      const chars = segments(block.code, remaining)
      if (chars.length <= remaining) {
        remaining -= chars.length
        const result = { ...block }
        addEllipsis = () => { result.code += '…' }
        return result
      }
      truncated = true
      if (remaining <= 0) return null
      const result = { ...block, code: chars.slice(0, remaining).join('').trimEnd() }
      addEllipsis = () => { result.code += '…' }
      return result
    }
    const units = []
    for (const unit of block.units) {
      const chars = segments(unitText(unit), remaining)
      if (chars.length <= remaining) {
        remaining -= chars.length
        units.push(unit)
        if (!unit.br && chars.length) addEllipsis = () => units.push({ text: '…' })
        continue
      }
      truncated = true
      if (remaining > 0 && !unit.br) {
        const prefix = chars.slice(0, remaining).join('').trimEnd()
        if (prefix) {
          units.push({ ...unit, text: unit.literal ? prefix : encode(prefix) })
          addEllipsis = () => units.push({ text: '…' })
        }
      }
      break
    }
    return units.length ? { ...block, units } : null
  }
  const excerpt = blocks.map(clip).filter(Boolean)
  if (!truncated) return null
  addEllipsis?.()
  return [...excerpt, ...media]
}
