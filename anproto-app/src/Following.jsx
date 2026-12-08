import { useState } from 'react'
import { Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { AuthorAvatar } from './AuthorAvatar'
import { authorName, shortPublicKey } from './messages'
import { gitCardLinks } from './git-records'
import { replyExcerpt } from './reply-preview.js'

export function FollowButton({ selected, onClick, name }) {
  return <Button size="sm" variant={selected ? 'outline' : 'default'} aria-pressed={selected}
    aria-label={'Follow ' + name} onClick={onClick}>{selected ? 'Following' : 'Follow'}</Button>
}

export function ChoosePeople({ authors, profiles, messages, identity, moderation, follows, choose, onOpen }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const needle = query.trim().toLowerCase()
  const rows = []
  if (open) for (const id of authors) {
    if (id === identity || moderation.blocked?.includes(id)) continue
    const profile = profiles.get(id)
    const posts = messages.byAuthor.get(id)
    const socialPost = posts?.find(p => !gitCardLinks(p))
    if (posts?.length && !socialPost && !profile?.name?.value) continue
    const name = profile?.name?.value || (socialPost ? authorName(socialPost) : shortPublicKey(id))
    if (!name.toLowerCase().includes(needle) && !id.toLowerCase().includes(needle)) continue
    const post = !moderation.muted?.includes(id) && posts?.find(p => !gitCardLinks(p) && !moderation.hidden?.includes(p.id))
    const snippet = post && replyExcerpt(post, messages.edits.get(post.id)?.[0] || post)
    rows.push(<li key={id} className="flex items-center gap-2 border-b py-3">
      <AuthorAvatar name={name} image={profile?.image?.value} />
      <div className="min-w-0 flex-1"><div className="truncate font-medium">{name}</div>
        {name !== shortPublicKey(id) && name !== id.slice(0, 12) &&
          <code className="block text-xs text-muted-foreground" title={id}>{shortPublicKey(id)}</code>}
        {typeof snippet === 'string' && <p className="truncate text-sm">{snippet}</p>}
      </div>
      <FollowButton name={name} selected={follows.has(id)} onClick={() => choose(id, !follows.has(id))} />
    </li>)
  }
  return <Sheet open={open} onOpenChange={value => {
    setOpen(value)
    setQuery('')
    if (value) onOpen()
  }}>
    <SheetTrigger asChild>
      <Button size="sm" variant="outline">
        <Users aria-hidden="true" /> Choose people
      </Button>
    </SheetTrigger>
    <SheetContent className="flex min-h-0 flex-col">
      <SheetHeader><SheetTitle>Choose people</SheetTitle>
        <SheetDescription>People seen here. Your follows stay in this browser, for this identity.</SheetDescription></SheetHeader>
      <div className="px-4"><Input aria-label="Search people" placeholder="Search by name or public key" value={query}
        onChange={event => setQuery(event.target.value)} /></div>
      <ul className="overflow-y-auto px-4">{rows}</ul>
      {!rows.length && <p role="status" className="px-4 text-sm">{query ? "No one matches that search yet." : "No people to show yet — posts will bring them here."}</p>}
    </SheetContent>
  </Sheet>
}
