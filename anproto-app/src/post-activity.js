// Show direct replies individually and group active reactions by original.
// A removal never contributes a timestamp or an actor of its own.
export function postActivity(messages, identity, { hidden, blocked, muted } = {}) {
  if (!identity) return []
  const items = []
  const concealed = new Set(hidden)
  const ignored = new Set([identity, ...blocked || [], ...muted || []])
  // Check the verified parent author, never a claimed replyto field.
  for (const post of messages.byAuthor.get(identity) || []) {
    if (concealed.has(post.id)) continue
    for (const reply of messages.replies.get(post.id) || []) {
      if (ignored.has(reply.author) || concealed.has(reply.id)) continue
      items.push({ kind: 'reply', post, latest: reply, id: reply.id })
    }
    const reactions = messages.activity.get(post.id)?.reactions
    if (!reactions?.length) continue
    const actors = new Set()
    const counts = []
    let latest
    for (const [emoji, rows] of reactions) {
      let count = 0
      for (const row of rows) {
        if (ignored.has(row.author) || concealed.has(row.id)) continue
        count++
        actors.add(row.author)
        if (!latest || row.timestamp > latest.timestamp ||
          (row.timestamp === latest.timestamp && row.id > latest.id)) latest = row
      }
      if (count) counts.push([emoji, count])
    }
    counts.sort((a, b) => b[1] - a[1])
    if (latest) items.push({ kind: 'reactions', id: post.id, post, latest, counts, others: actors.size - 1 })
  }
  return items.sort((a, b) => b.latest.timestamp - a.latest.timestamp || a.id.localeCompare(b.id))
}
