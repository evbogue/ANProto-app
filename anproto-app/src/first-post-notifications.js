// Follow the signed chain rather than treating an unloaded feed as new.
export function isFirstConfirmedPost(result, post, byId, isProfileUpdate) {
  if (result?.relayed !== true || !post?.parsed || post.parsed.edit || isProfileUpdate(post.parsed)) return false
  const visited = new Set([post.id])
  let previous = post.parsed.previous
  while (previous) {
    const record = byId.get(previous)
    if (!record?.parsed || record.author !== post.author || visited.has(previous) || !isProfileUpdate(record.parsed)) return false
    visited.add(previous)
    previous = record.parsed.previous
  }
  return true
}

export function claimFirstPostOffer(storage) {
  const key = 'wiredove-shadcn:first-post-notification-offer'
  if (storage.getItem(key) !== null) return false
  // Showing, skipping or dismissing the offer consumes it on this browser.
  storage.setItem(key, 'shown')
  return true
}
