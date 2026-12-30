export const draftChanged = 'composer-draft-changed'
export const draftKey = (author, kind, target) => `composer-draft:${author || 'anonymous'}:${kind}:${target}`
const kinds = new Set(['post', 'reply', 'quote', 'edit', 'message', 'private'])
const statuses = new Set(['draft', 'publishing', 'deleted', 'published', 'sent', 'shared'])

export function validDraft(entry) {
  if (!entry || typeof entry.key !== 'string' || entry.key.length > 180) return false
  const [prefix, , kind, target, extra] = entry.key.split(':')
  return prefix === 'composer-draft' && kinds.has(kind) && Boolean(target) && extra === undefined &&
    typeof entry.body === 'string' && entry.body.length <= 16000 &&
    typeof entry.revision === 'string' && entry.revision.length <= 36 &&
    Number.isSafeInteger(entry.active) && entry.active > 0 && entry.active < Date.now() + 86400000 &&
    statuses.has(entry.status) && JSON.stringify(entry).length <= 128000
}

// Closing a draft tombstones that revision. Later, unrelated drafts must use
// fresh keys, so an offline edit cannot resurrect a completed draft.
export function newerDraft(entry, previous) {
  if (!previous) return true
  if (previous.status === 'published' && entry.status !== 'published') return false
  if (previous.status === 'publishing' && entry.status === 'published') return true
  if (entry.status === 'draft' && previous.status !== 'draft') return false
  if (entry.status !== 'draft' && previous.status === 'draft') return true
  return entry.active > previous.active ||
    (entry.active === previous.active && entry.revision > previous.revision)
}

export const draftPartBytes = 192 * 1024
export const draftPartKey = part => part.id + ':' + part.index
export function validDraftPart(part) {
  return part && typeof part.id === 'string' && /^[a-f0-9-]{36}$/.test(part.id) &&
    Number.isInteger(part.index) && part.index >= 0 && part.index < 16384 &&
    typeof part.data === 'string' && part.data.length > 0 && part.data.length <= draftPartBytes * 4 / 3 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(part.data)
}
