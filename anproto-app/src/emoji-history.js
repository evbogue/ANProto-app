const key = identity => 'anproto:emoji-usage:' + identity

function usage(identity) {
  try {
    const rows = JSON.parse(localStorage.getItem(key(identity)) || '[]')
    return rows.filter(row => typeof row?.emoji === 'string' && Number.isSafeInteger(row.count) && row.count > 0)
  } catch { return [] }
}

// Ties favor the most recently used emoji. Never store targets or authors.
export function recordEmoji(identity, emoji) {
  if (!identity) return
  const rows = usage(identity)
  const count = (rows.find(row => row.emoji === emoji)?.count || 0) + 1
  const next = [{ emoji, count }, ...rows.filter(row => row.emoji !== emoji)]
  try { localStorage.setItem(key(identity), JSON.stringify(next)) }
  catch { /* A preference must not interrupt signed delivery. */ }
}

export function frequentEmoji(identity) {
  if (!identity) return []
  return usage(identity).sort((a, b) => b.count - a.count).slice(0, 6).map(row => row.emoji)
}
