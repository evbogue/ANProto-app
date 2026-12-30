// Signed operation IDs distinguish late arrivals from already-read activity.
export function postActivity(messages, identity, { hidden, blocked, muted } = {}) {
  if (!identity) return []
  const items = []
  const concealed = new Set(hidden)
  const ignored = new Set([identity, ...(blocked || []), ...(muted || [])])
  for (const post of messages.byAuthor.get(identity) || []) {
    if (concealed.has(post.id)) continue
    const activity = messages.activity.get(post.id)
    const append = (kind, rows, emoji) => {
      for (const event of rows || []) {
        if (!ignored.has(event.author) && !concealed.has(event.id)) {
          items.push({ id: event.id, kind, event, post, emoji })
        }
      }
    }
    append('reply', messages.replies.get(post.id))
    append('quote', activity?.quotes)
    append('repost', activity?.reposts)
    for (const [emoji, rows] of activity?.reactions || []) append('reaction', rows, emoji)
  }
  return items.sort((a, b) => b.event.timestamp - a.event.timestamp || b.id.localeCompare(a.id))
}
