import { parseMessageBody, plainTextEntities } from '../../shared/client/ui/body.js'

export const feedPostLimit = 280
const graphemes = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null

// Count the visible words, not Markdown syntax, media URLs, or link targets.
// Return plain text so a cutoff never splits a Markdown link or a code fence.
export function feedPostExcerpt(body) {
  if (!body || body.length <= feedPostLimit) return null
  const parts = []
  function collect(block) {
    if (block.units) parts.push(block.units.map(unit => unit.br ? ' ' : unit.literal ? '' : plainTextEntities(unit.text)).join(''))
    if (block.code) parts.push(plainTextEntities(block.code))
    for (const child of block.children ?? []) collect(child)
  }
  for (const block of parseMessageBody(body)) collect(block)
  const text = parts.join(' ').replace(/\s+/gu, ' ').trim()
  if (text.length <= feedPostLimit) return null
  const units = graphemes ? [...graphemes.segment(text)].map(({ segment }) => segment) : [...text]
  if (units.length <= feedPostLimit) return null
  const clipped = units.slice(0, feedPostLimit).join('')
  const split = clipped.lastIndexOf(' ')
  return (split >= clipped.length * .8 && units[feedPostLimit] !== ' ' ? clipped.slice(0, split) : clipped).trimEnd() + '…'
}

// Media-only Markdown for a collapsed post: Show more/less truncates text,
// never hides photos. Attachment media is rendered by PostBody separately.
export function feedPostMedia(body) {
  if (!body) return ''
  const images = []
  function collect(block) {
    if (block.images) images.push(...block.images)
    for (const child of block.children ?? []) collect(child)
  }
  for (const block of parseMessageBody(body)) collect(block)
  return images.filter(image => image.src)
    .map(image => `![${plainTextEntities(image.alt).replace(/[\[\]]/g, '')}](<${plainTextEntities(image.src).replace(/>/g, '%3E')}>)`)
    .join('\n\n')
}
