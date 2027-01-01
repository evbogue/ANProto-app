import { mentionKeys } from '../../shared/client/mentions.js'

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
  // A mention can reach someone who never authored the parent. Use the
  // currently visible revision and avoid a second row for an existing reply.
  const existing = new Set(items.map(item => item.id))
  for (const post of messages.posts || []) {
    if (existing.has(post.id) || ignored.has(post.author) || concealed.has(post.id)) continue
    const revision = messages.edits?.get(post.id)?.[0] || post
    if (mentionKeys(revision.parsed.body).includes(identity)) {
      items.push({ id: post.id, kind: 'mention', event: post, post })
    }
  }
  return items.sort((a, b) => b.event.timestamp - a.event.timestamp || b.id.localeCompare(a.id))
}
