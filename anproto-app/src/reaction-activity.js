// Derive one item per original from the already moderated, active operations.
// A removal never contributes a timestamp or an actor of its own.
export function reactionActivity(messages, identity, hidden = []) {
  if (!identity) return []
  const items = []
  const concealed = new Set(hidden)
  for (const [id, { reactions }] of messages.activity) {
    const post = messages.byId.get(id)
    if (!post || post.author !== identity || concealed.has(id)) continue
    const actors = new Set()
    const counts = []
    let latest
    for (const [emoji, rows] of reactions) {
      let count = 0
      for (const row of rows) {
        if (row.author === identity) continue
        count++
        actors.add(row.author)
        if (!latest || row.timestamp > latest.timestamp ||
          (row.timestamp === latest.timestamp && row.id > latest.id)) latest = row
      }
      if (count) counts.push([emoji, count])
    }
    counts.sort((a, b) => b[1] - a[1])
    if (latest) items.push({ post, latest, counts, others: actors.size - 1 })
  }
  return items.sort((a, b) => b.latest.timestamp - a.latest.timestamp || a.post.id.localeCompare(b.post.id))
}
