// Read state is keyed by signed operation IDs. A late arrival can be unread
// even when its timestamp predates the viewer's last visit.
export const filters = ['All', 'Replies', 'Reactions', 'Reposts', 'Quotes']
const newest = (a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id)

export function postActivity(messages, identity, { hidden, blocked, muted } = {}, include = () => true) {
  if (!identity) return []
  const items = []
  const concealed = new Set(hidden)
  const ignored = new Set([identity, ...(blocked || []), ...(muted || [])])
  const visible = row => !ignored.has(row.author) && !concealed.has(row.id) && include(row.id)
  // Use the verified target author, never a claimed replyto field.
  for (const post of messages.byAuthor.get(identity) || []) {
    if (concealed.has(post.id)) continue
    const activity = messages.activity.get(post.id)
    for (const [kind, rows] of [['reply', messages.replies.get(post.id)], ['quote', activity?.quotes]]) {
      for (const row of rows || []) {
        if (visible(row)) items.push({ kind, post, latest: row, id: row.id, ids: [row.id] })
      }
    }
    if (!activity) continue
    function aggregate(kind, rows, counts) {
      if (!rows.length) return
      const latest = rows.reduce((a, b) => newest(a, b) <= 0 ? a : b)
      const others = new Set(rows.map(row => row.author)).size - 1
      items.push({ kind, post, latest, id: post.id, ids: rows.map(row => row.id), others, counts })
    }
    aggregate('reposts', activity.reposts.filter(visible))
    const counts = []
    const active = []
    for (const [emoji, rows] of activity.reactions) {
      const actors = rows.filter(visible)
      if (actors.length) counts.push([emoji, actors.length])
      for (const actor of actors) active.push(actor)
    }
    counts.sort((a, b) => b[1] - a[1])
    aggregate('reactions', active, counts)
  }
  return items.sort((a, b) => newest(a.latest, b.latest))
}

const kinds = { Replies: 'reply', Reactions: 'reactions', Reposts: 'reposts', Quotes: 'quote' }
export function groupActivity(items, filter, read) {
  const groups = new Map()
  for (const item of items) {
    if (filter !== 'All' && kinds[filter] !== item.kind) continue
    const id = item.post.id
    if (!groups.has(id)) groups.set(id, { post: item.post, rows: [], unread: false })
    const group = groups.get(id)
    const unread = item.ids.some(key => !read.has(key))
    group.unread ||= unread
    group.rows.push({ ...item, unread })
  }
  return [...groups.values()]
}
