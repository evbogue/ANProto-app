// A profile advertises private-message capability only: where its relay inbox
// lives and how first contact works. One-time MLS KeyPackages never belong in
// a signed profile record; they live in the relay pool (private-inbox.js),
// where claiming one is atomic and replenishing is not a profile post.
// `none` means the person turned off new private conversations.
export function normalizePrivateAdvertisement(value) {
  if (!value || typeof value !== 'object' || value.v !== 1) return null
  if (!['anyone', 'request', 'following', 'none'].includes(value.accepts)) return null
  let inbox
  try {
    inbox = new URL(value.inbox)
  } catch {
    return null
  }
  if (!['https:', 'http:'].includes(inbox.protocol) || inbox.username || inbox.password) return null
  if (inbox.hostname !== 'localhost' && inbox.protocol !== 'https:') return null
  return { v: 1, accepts: value.accepts, inbox: inbox.origin }
}
