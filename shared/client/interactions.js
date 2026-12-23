// Only call after verifying the envelope. Base64 padding bits must be zero.
const singleEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v')
export function validInteraction(p) {
  if (typeof p?.target !== 'string' || !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(p.target)
    || ['reply','replyHash','replyto','replyTo','edit','andfs','blob','anbot_media','media_url','mime','media_size','media_name'].some(k => Object.hasOwn(p,k))) return false
  if (p.type === 'quote') return typeof p.body === 'string' && !!p.body.trim() && p.active === undefined && p.emoji === undefined
  if (typeof p.active !== 'boolean' || p.body !== '') return false
  if (p.type === 'repost') return p.emoji === undefined
  return p.type === 'reaction' && typeof p.emoji === 'string' && p.emoji.length <= 32 &&
    singleEmoji.test(p.emoji)
}

export const isOperation = p => p?.type === 'reaction' || p?.type === 'repost'

// Retain removals so delayed adds cannot resurrect them.
export function indexInteraction(index, record) {
  const p = record.parsed
  if (!validInteraction(p)) return
  if (!index.has(p.target)) index.set(p.target, new Map())
  const events = index.get(p.target)
  const key = p.type === 'quote' ? record.id : record.author + ':' + (p.emoji || '')
  const old = events.get(key)
  if (!old || record.timestamp > old.timestamp || (record.timestamp === old.timestamp && record.id > old.id)) {
    events.set(key, record)
  }
}

export function summarize(events, excluded = () => false) {
  const reactions = new Map(), reposts = [], quotes = []
  for (const record of events?.values() || []) {
    const { type, emoji, active } = record.parsed
    if (active === false || excluded(record)) continue
    if (type === 'quote') quotes.push(record)
    else if (type === 'repost') reposts.push(record)
    else {
      if (!reactions.has(emoji)) reactions.set(emoji, [])
      reactions.get(emoji).push(record)
    }
  }
  return { reactions: [...reactions].sort(([a,x],[b,y]) => y.length - x.length || (a < b ? -1 : 1)), reposts, quotes }
}

export function reactionPreview(reactions) {
  return {
    emoji: reactions.slice(0, 2).map(([key]) => key),
    total: reactions.reduce((n, [, rows]) => n + rows.length, 0),
  }
}
