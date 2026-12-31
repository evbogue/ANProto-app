const reference = () => /\[[^\]\r\n]*\]\(attachment:([a-f0-9-]{36})\)/g
const marker = ({ id, file }) => `[${file.name.replace(/[[\]\\\r\n]/g, ' ')}](attachment:${id})`

export function insertAttachmentReferences(body, at, attachments) {
  const before = body.slice(0, at)
  const after = body.slice(at)
  const prefix = before && (before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n')
  const suffix = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n'
  const inserted = prefix + attachments.map(marker).join('\n\n') + suffix
  return { body: before + inserted + after, caret: before.length + inserted.length }
}

export function removeAttachmentReference(body, id) {
  return body.replace(reference(), (match, ref) => ref === id ? '' : match)
}

// Pre-positioning drafts still have attachments without references. Keep those
// at the end. Deleting a reference to a newly inserted file leaves it unplaced.
export function draftMediaLayout(body, attachments) {
  const byId = new Map(attachments.map(item => [item.id, item]))
  const placed = new Set()
  const parts = []
  let cursor = 0
  for (const match of body.matchAll(reference())) {
    if (match.index > cursor) parts.push({ text: body.slice(cursor, match.index) })
    const item = byId.get(match[1])
    if (item) {
      parts.push({ attachment: item })
      placed.add(item.id)
    }
    cursor = match.index + match[0].length
  }
  if (cursor < body.length) parts.push({ text: body.slice(cursor) })
  const trailing = attachments.filter(item => !placed.has(item.id) && !item.positioned)
  return { parts, placed, trailing }
}
