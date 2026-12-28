import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AuthorAvatar } from './AuthorAvatar'
import { shortPublicKey } from './messages'

const publicKey = /^[A-Za-z0-9+/]{43}=$/
export function ChoosePerson({ kind, profiles, identity, onChoose, onEmpty, onClose }) {
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState(false)
  async function open(start) {
    setOpening(true)
    try { await start() } finally { setOpening(false) }
  }
  const needle = query.trim().toLowerCase()
  const people = []
  for (const [id, profile] of profiles || []) {
    const name = profile.name?.value
    if (id === identity || !name) continue
    if (name.toLowerCase().includes(needle) || id.toLowerCase().includes(needle))
      people.push({ id, name, image: profile.image?.value, ready: Boolean(profile.private?.value) })
  }
  people.sort((a, b) => b.ready - a.ready || a.name.localeCompare(b.name))
  const pasted = query.trim()
  if (publicKey.test(pasted) && pasted !== identity && !people.some(({ id }) => id === pasted))
    people.push({ id: pasted, name: shortPublicKey(pasted), ready: Boolean(profiles?.get(pasted)?.private?.value) })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[80svh] flex-col">
        <DialogHeader>
          <DialogTitle>{kind === 'draft' ? 'Draft with…' : 'Message…'}</DialogTitle>
          <DialogDescription>Private and encrypted between you and the person you choose.</DialogDescription>
        </DialogHeader>
        <Input autoFocus aria-label="Search people" placeholder="Search by name or paste a public key" value={query}
          onChange={(event) => setQuery(event.target.value)} />
        <ul aria-label="People" className="min-h-0 overflow-y-auto">
          {people.slice(0, 50).map(({ id, name, image, ready }) => (
            <li key={id}>
              <Button variant="ghost" disabled={opening} className="h-auto w-full justify-start gap-3 py-2 text-left" onClick={() => open(() => onChoose(id, name))}>
                <AuthorAvatar name={name} image={image} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {shortPublicKey(id)}{!ready && ' · private messages not on yet'}
                  </span>
                </span>
              </Button>
            </li>
          ))}
        </ul>
        {opening && <p role="status" className="text-sm">Opening…</p>}
        {!people.length && <p role="status" className="text-sm">No matching people.</p>}
        <Button variant="link" disabled={opening} className="self-start px-0" onClick={() => open(onEmpty)}>Start empty and invite by hand</Button>
      </DialogContent>
    </Dialog>
  )
}
