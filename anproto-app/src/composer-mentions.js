// Examine only the selection's current word(s), never another part of a draft.
export function mentionQuery(body, start, end = start) {
  if (start !== end || !Number.isInteger(start)) return null
  const prefix = body.slice(0, start)
  // Don't trigger on email addresses, existing Markdown links or inline code.
  const match = /(?:^|[\s(])@([\p{L}\p{N}_.+\/-]*(?:[ ][\p{L}\p{N}_.+\/-]+)*[=]?)$/u.exec(prefix)
  if (!match || match[1].length > 64 || /^\s/.test(match[1])) return null
  const line = prefix.slice(prefix.lastIndexOf('\n') + 1)
  if ((line.match(/(?<!\\)`/g) || []).length % 2) return null
  if ((prefix.match(/^\s*```/gm) || []).length % 2) return null
  return { start: start - match[1].length - 1, end: start, query: match[1] }
}

export function insertMention(body, range, person) {
  const name = String(person.name).replace(/[\r\n]+/g, ' ').replace(/[\\\[\]_*~`]/g, '\\$&')
  const link = '[@' + name + '](#author/' + encodeURIComponent(person.key) + ')'
  const rest = body.slice(range.end)
  const separator = !rest || !/^[\s.,!?;:)]/.test(rest) ? ' ' : ''
  const inserted = link + separator
  return { body: body.slice(0, range.start) + inserted + rest, caret: range.start + inserted.length }
}
