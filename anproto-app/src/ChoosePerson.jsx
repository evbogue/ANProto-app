import { useState } from 'react'
import { Check, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AuthorAvatar } from './AuthorAvatar'
import { useFollows } from './hooks/use-follows'
import { peopleByActivity, recentlyActive } from './people-ranking'
import { shortPublicKey } from './messages'

const publicKey = /^[A-Za-z0-9+/]{43}=$/
// Pick one person with `onChoose`, or several with `actions`: buttons that act on
// everyone selected. `exclude` hides people who are already there.
export function ChoosePerson({ title, description, profiles, latestActivity, identity, exclude = [], onChoose, onGroup, onEmpty, actions, onClose, initialKeys = [], writerSelection = false, selectionLimit = Infinity, eligible, nameFor }) {
  const { follows } = useFollows(identity)
  const isActive = latestActivity && recentlyActive(latestActivity)
  const compare = latestActivity
    ? peopleByActivity(latestActivity, follows)
    : (a, b) => Boolean(b.inbox) - Boolean(a.inbox) || a.name.localeCompare(b.name)
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState(false)
  async function open(start) {
    setOpening(true)
    try { await start() } finally { setOpening(false) }
  }
  const skip = new Set([identity, ...exclude])
  const needle = query.trim().toLowerCase()
  const person = (id) => {
    const profile = profiles?.get(id)
    const { inbox, accepts } = profile?.private?.value || {}
    return { key: id, name: profile?.name?.value || nameFor?.(id) || shortPublicKey(id), image: profile?.image?.value, inbox, off: !writerSelection && accepts === 'none' }
  }
  const [selected, setSelected] = useState(() => initialKeys.map(person))
  const people = []
  for (const id of eligible || profiles?.keys() || []) {
    const name = profiles?.get(id)?.name?.value || (eligible && person(id).name)
    if (skip.has(id) || !name || (!writerSelection && isActive && !isActive(id))) continue
    if (name.toLowerCase().includes(needle) || id.toLowerCase().includes(needle)) people.push(person(id))
  }
  people.sort((a, b) => a.off - b.off || compare(a, b))
  const pasted = query.trim()
  if (publicKey.test(pasted) && (!eligible || eligible.includes(pasted)) && !skip.has(pasted) && !people.some(({ key }) => key === pasted)) people.unshift(person(pasted))
  const chosen = (key) => selected.some((item) => item.key === key)
  const toggle = (item) => {
    setSelected(chosen(item.key) ? selected.filter(({ key }) => key !== item.key) : [...selected, item])
    setQuery('')
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[80svh] flex-col">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Input autoFocus aria-label="Search people" placeholder="Search by name or paste a public key" value={query}
          onChange={(event) => setQuery(event.target.value)} />
        {onGroup && <Button variant="outline" disabled={opening} className="justify-start" onClick={onGroup}><Users aria-hidden="true" />New group</Button>}
        <ul aria-label="People" className="min-h-0 overflow-y-auto">
          {people.slice(0, 50).map((item) => (
            <li key={item.key}>
              <Button variant="ghost" disabled={opening || item.off || (actions && selected.length >= selectionLimit && !chosen(item.key))} aria-pressed={actions ? chosen(item.key) : undefined}
                className="h-auto w-full justify-start gap-3 py-2 text-left"
                onClick={() => actions ? toggle(item) : open(() => onChoose(item.key, item.name))}>
                <AuthorAvatar name={item.name} image={item.image} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {shortPublicKey(item.key)}{item.off && ' · not accepting private messages'}
                  </span>
                </span>
                {actions && <span aria-hidden="true" className={'flex size-5 items-center justify-center rounded-full border ' + (chosen(item.key) ? 'border-primary bg-primary text-primary-foreground' : '')}>
                  {chosen(item.key) && <Check className="size-3.5" />}
                </span>}
              </Button>
            </li>
          ))}
        </ul>
        {opening && <p role="status" className="text-sm">Opening…</p>}
        {!people.length && <p role="status" className="text-sm">No matching people.</p>}
        {actions && <>
          {writerSelection && selected.length > 0 && <ul aria-label="Selected writers" className="flex flex-wrap gap-1">
            {selected.map(item => <li key={item.key}><Button variant="outline" size="sm" disabled={opening}
              aria-label={'Remove ' + item.name} onClick={() => toggle(item)}>{item.name} ×</Button></li>)}
          </ul>}
          {!writerSelection && selected.length > 0 && <p className="text-sm text-muted-foreground">Selected: {selected.map(({ name }) => name).join(', ')}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            {actions.map(({ label, variant, run, allowEmpty }) => <Button key={label} variant={variant} disabled={opening || (!allowEmpty && !selected.length)}
              onClick={() => open(() => run(selected))}>{label}</Button>)}
          </div>
        </>}
        {onEmpty && <Button variant="link" disabled={opening} className="self-start px-0" onClick={() => open(onEmpty)}>Start empty and invite by hand</Button>}
      </DialogContent>
    </Dialog>
  )
}
