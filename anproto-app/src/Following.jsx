import { useState } from 'react'
import { UserPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AuthorAvatar } from './AuthorAvatar'
import { peopleByActivity, recentlyActive } from './people-ranking'
import { authorName, shortPublicKey } from './messages'

export function FollowButton({ selected, onClick, name }) {
  return <Button size="sm" variant={selected ? 'outline' : 'default'} aria-pressed={selected}
    aria-label={'Follow ' + name} onClick={onClick}>{selected ? 'Following' : 'Follow'}</Button>
}

export function ChoosePeople({ authors, profiles, messages, latestActivity, identity, moderation, follows, choose, empty = false }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const needle = query.trim().toLowerCase()
  const rows = []
  const isActive = recentlyActive(latestActivity)
  if (open) for (const id of authors) {
    if (id === identity || moderation.blocked?.includes(id) || !isActive(id)) continue
    const profile = profiles.get(id)
    const posts = messages.byAuthor.get(id)
    const name = profile?.name?.value || (posts?.length ? authorName(posts[0]) : shortPublicKey(id))
    if (!name.toLowerCase().includes(needle) && !id.toLowerCase().includes(needle)) continue
    const post = !moderation.muted?.includes(id) && posts?.find(p => !moderation.hidden?.includes(p.id))
    const snippet = post && (messages.edits.get(post.id)?.[0] || post).parsed.body
    rows.push({ key: id, name, image: profile?.image?.value, snippet })
  }
  rows.sort(peopleByActivity(latestActivity, follows))
  const people = rows.map(({ key: id, name, image, snippet }) => (
    <li key={id} className="flex items-center gap-2 border-b py-3">
      <AuthorAvatar name={name} image={image} />
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{name}</div>
        <code className="text-xs text-muted-foreground" title={id}>{shortPublicKey(id)}</code>
        {typeof snippet === 'string' && <p className="truncate text-sm">{snippet}</p>}
      </div>
      <FollowButton name={name} selected={follows.has(id)} onClick={() => choose(id, !follows.has(id))} />
    </li>
  ))
  const trigger = <Tooltip>
    <TooltipTrigger asChild>
      <SheetTrigger asChild>
        <Button size="icon" variant={empty ? 'default' : 'ghost'} className="size-11" aria-label="Follow people">
          <UserPlus aria-hidden="true" />
        </Button>
      </SheetTrigger>
    </TooltipTrigger>
    <TooltipContent>Follow people</TooltipContent>
  </Tooltip>
  return <Sheet open={open} onOpenChange={value => {
    setOpen(value)
    setQuery('')
  }}>
    {empty ? <Empty className="border">
      <EmptyHeader>
        <EmptyTitle>You aren’t following anyone yet</EmptyTitle>
        <EmptyDescription>Follow people to see their posts here.</EmptyDescription>
      </EmptyHeader>
      {trigger}
    </Empty> : <div className="flex justify-end text-muted-foreground">{trigger}</div>}
    <SheetContent className="flex min-h-0 flex-col">
      <SheetHeader><SheetTitle>Choose people</SheetTitle>
        <SheetDescription>{identity ? 'Follows are saved for this identity in this browser.' : 'Follows are saved in this browser.'}</SheetDescription></SheetHeader>
      <div className="px-4"><Input aria-label="Search people" placeholder="Search by name or public key" value={query}
        onChange={event => setQuery(event.target.value)} /></div>
      <ul className="overflow-y-auto px-4">{people}</ul>
      {!rows.length && <p role="status" className="px-4 text-sm">No matching authors.</p>}
    </SheetContent>
  </Sheet>
}
