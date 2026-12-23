// Use the same ordering, counts and filter keys on server-rendered and live cards.
export function activityPanel({ reactions = [], reposts = [], quotes = [] } = {}, replies = []) {
  const entries = []
  const filters = []
  function add(kind, rows, emoji = '') {
    for (const row of rows) entries.push({ kind, emoji, row })
  }
  for (const [emoji, rows] of reactions) add('Reactions', rows, emoji)
  const reactionCount = entries.length
  filters.push(['Reactions', reactionCount])
  for (const [kind, rows] of [['Replies', replies], ['Reposts', reposts], ['Quotes', quotes]]) {
    add(kind, rows)
    filters.push([kind, rows.length])
  }
  entries.sort((a, b) => b.row.timestamp - a.row.timestamp)
  return {
    entries,
    filters: [['All', entries.length], ...filters.filter(([, count]) => count)],
    emojis: [['All', reactionCount], ...reactions.map(([emoji, rows]) => [emoji, rows.length])],
  }
}

export const activityLabels = { Replies: 'Reply', Reposts: 'Repost', Quotes: 'Quote' }
