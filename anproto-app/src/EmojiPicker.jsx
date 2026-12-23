import { Popover } from 'radix-ui'
import { frequentEmoji } from './emoji-history'
import { useState } from 'react'
import { Search } from 'lucide-react'
import data from 'emojibase-data/en/compact.json'
import { validInteraction } from '../../shared/client/interactions.js'
import { Button } from '@/components/ui/button'

const common = ['👍','❤️','😂','🎉','🔥','👀','🙏','🤔','👏','🚀','💯','🌱']
const preferred = new Map([
  ['heart', '❤️'], ['love', '❤️'], ['like', '👍'], ['laugh', '😂'],
  ['party', '🎉'], ['clap', '👏'], ['thanks', '🙏'], ['smile', '😊'],
])
const catalog = data.flatMap(item => [item, ...item.skins || []]).map(item => ({
  emoji: item.unicode,
  variant: item.label.includes('skin tone'),
  name: item.label,
  keywords: [item.label, ...item.tags || []].join(' ').toLowerCase().replace(/[-_:]/g, ' '),
}))
const names = new Map(catalog.map(item => [item.emoji, item.name]))

function results(input, reactions, target, favorites) {
  const query = input.trim().toLowerCase()
  if (!query) return [...new Set([...favorites, ...common, ...reactions.map(([key]) => key)])]
  const supported = emoji => validInteraction({ type: 'reaction', target, emoji, active: true, body: '' })
  if (supported(query)) return [query]
  const words = query.split(/[\s_:-]+/).filter(Boolean)
  if (!words.length) return []
  const favorite = preferred.get(query)
  function rank(item) {
    const name = item.name.toLowerCase()
    if (name === query) return 0
    if (item.emoji === favorite) return 1
    if (item.variant) return 6
    if (name.startsWith(query)) return 2
    if (name.includes(query)) return 3
    if (item.keywords.split(' ').includes(query)) return 4
    return 5
  }
  return catalog.filter(item => item.emoji === favorite || words.every(word => item.keywords.includes(word)))
    .sort((a, b) => rank(a) - rank(b))
    .map(item => item.emoji).filter(supported)
}

export default function EmojiPicker({ post, reactions, identity, disabled, onInteract }) {
  const [input, setInput] = useState('')
  const [favorites] = useState(() => frequentEmoji(identity))
  const matches = results(input, reactions, post.id, favorites)
  const mine = new Set(reactions.filter(([,rows]) => rows.some(row => row.author === identity)).map(([key]) => key))
  return <>
    <label className="flex items-center gap-2 rounded-lg border px-2 focus-within:ring-1">
      <Search className="size-4 text-muted-foreground"/>
      <input type="search" className="h-10 min-w-0 flex-1 text-base outline-none" aria-label="Search emoji"
        placeholder="Search emoji" value={input} maxLength={80} onChange={event => setInput(event.target.value)}/>
    </label>
    <div key={input} role="group" aria-label="Emoji results" className="mt-2 grid max-h-44 grid-cols-6 overflow-auto">
      {matches.map(emoji => <Popover.Close key={emoji} asChild><Button title={names.get(emoji) || emoji}
        variant={mine.has(emoji) ? 'secondary' : 'ghost'} aria-pressed={mine.has(emoji)}
        disabled={disabled} className="h-10 px-0 text-lg"
        onClick={() => onInteract(post, { type: 'reaction', emoji, active: !mine.has(emoji) })}>{emoji}</Button></Popover.Close>)}
    </div>
    {!matches.length && <p role="status" className="py-2">No emoji found. Try another name.</p>}
    <p className="mt-2 text-xs text-muted-foreground">{identity ? 'Reactions are public. Tap again to remove.' : 'Sign in to react.'}</p>
  </>
}
