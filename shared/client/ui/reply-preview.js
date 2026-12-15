import { attachmentDisplayBody } from '../andfs.js'
import { parseMessageBody } from './body.js'

// Revisions here come from the verified message index, which checks original
// author and edit target. A signed reference by itself isn't proof of either.
export function parentChangedSinceReply(seenId, parent, edits = []) {
  const current = edits[0] || parent
  return typeof seenId === 'string' && seenId !== current.id
    && (seenId === parent.id || edits.some(edit => edit.id === seenId))
}

const excerpts = new WeakMap()
const sourceLimit = 1600
const excerptLimit = 100
const plainText = value => String(value ?? '').replace(/&(?:amp|quot|lt|gt|#(?:39|38|91|92|93));/g, entity => ({
  '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>', '&#39;': "'", '&#38;': '&',
  '&#91;': '[', '&#92;': '\\', '&#93;': ']',
})[entity])

// Use the same Markdown structure as the post, but do not create links, load
// images, or render HTML inside the small context link.
export function replyExcerpt(original, latest = original) {
  if (excerpts.has(latest)) return excerpts.get(latest)

  const body = attachmentDisplayBody({ ...original.parsed, body: latest.parsed.body })
  const parts = []
  let hasImage = false
  function collect(block) {
    if (block.images) {
      hasImage = true
      parts.push(...block.images.map(image => plainText(image.title).trim() || plainText(image.alt).trim()).filter(Boolean))
    }
    if (block.code) parts.push(plainText(block.code))
    if (block.units) parts.push(block.units.map(unit => unit.br ? ' ' : unit.literal ? '' : plainText(unit.text)).join(''))
    block.children?.forEach(collect)
  }
  parseMessageBody(body.slice(0, sourceLimit)).forEach(collect)
  const text = parts.join(' ').replace(/\s+/gu, ' ').trim()
    || (hasImage || original.parsed.type === 'image' ? 'Photo'
      : original.parsed.type === 'audio' ? 'Audio'
      : original.parsed.type === 'video' ? 'Video'
      : '')
  const chars = [...text]
  const excerpt = chars.length > excerptLimit
    ? chars.slice(0, excerptLimit - 1).join('').trimEnd() + '…'
    : text
  excerpts.set(latest, excerpt)
  return excerpt
}
