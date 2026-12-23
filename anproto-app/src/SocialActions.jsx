import { lazy, Suspense } from 'react'
import { Popover } from 'radix-ui'
import { MessageSquare, Repeat2, Quote, SmilePlus, ChevronRight, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { authorHref, authorName, permalinkHref, socialHref } from './messages'
import { ShareLink } from './ShareLink'
import './social-actions.css'

const EmojiPicker = lazy(() => import('./EmojiPicker'))
const count = n => n ? (n > 99 ? '99+' : n) : null

function Panel({ label, trigger, children }) {
  return <Popover.Root>
    <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label={label} side="top" sideOffset={6} collisionPadding={10}
        className="z-50 max-h-[min(60dvh,24rem)] w-72 max-w-[94vw] overflow-auto rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}

export function SocialActions({ post, identity, activity, onInteract, onCompose, composeDisabled, readOnly, replyCount, selected, branchExpanded, onToggleBranch }) {
  const { reactions = [], reposts = [], quotes = [] } = activity || {}
  const reposted = reposts.some(row => row.author === identity)
  const disabled = composeDisabled || !identity
  const quote = e => onCompose('quote', post, '', e)
  const replyLabel = replyCount && !selected ? 'Open thread, ' + replyCount + (replyCount === 1 ? ' reply' : ' replies') : 'Reply'
  return <>
    <Button variant="ghost" size="sm" className="reply-slot" aria-label={replyLabel} title={replyLabel}
      disabled={!replyCount && !readOnly && composeDisabled}
      onClick={e => (replyCount && !selected) || readOnly ? location.assign(socialHref(post.id)) : onCompose('reply', post, '', e)}>
      <MessageSquare />{count(replyCount)}
    </Button>
    {onToggleBranch && replyCount > 0 && <Button size="icon" variant="ghost" aria-label="Toggle replies"
      aria-expanded={branchExpanded} onClick={onToggleBranch}>{branchExpanded ? <ChevronDown/> : <ChevronRight/>}</Button>}
    <Panel label="Reactions" trigger={
      <Button size="icon" variant="ghost" aria-label={readOnly ? 'View reactions' : 'React'} title={readOnly ? 'View reactions' : 'React'}>
        <SmilePlus/>
      </Button>}>
      {!readOnly && <Suspense fallback={<p>Loading emoji…</p>}>
        <EmojiPicker {...{ post, reactions, identity, disabled, onInteract }}/>
      </Suspense>}
      {readOnly && !reactions.length && <p>No reactions yet</p>}
      {[...reactions,['Reposts',reposts],['Quotes',quotes]].map(([key,rows]) => rows.length > 0 && <details key={key} className="mt-2 border-t pt-2">
        <summary className="cursor-pointer font-semibold">{key} · {rows.length}</summary>
        {rows.map(row => <a key={row.id} className="block truncate py-1 hover:underline" href={key === 'Quotes' ? permalinkHref(row.id) : authorHref(row.author)}>{authorName(row)}{key === 'Quotes' && ' · ' + row.parsed.body}</a>)}
      </details>)}
    </Panel>
    {!readOnly && <DropdownMenu>
      <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" title="Repost or quote" aria-label="Repost or quote" aria-pressed={reposted}><Repeat2/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="center" side="top">
        <DropdownMenuItem disabled={disabled} onSelect={() => onInteract(post,{ type:'repost', active: !reposted })}><Repeat2/>{reposted ? 'Undo repost' : 'Repost'}</DropdownMenuItem>
        <DropdownMenuItem disabled={composeDisabled} onSelect={quote}><Quote/>Quote</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
    {!readOnly && <Button size="icon" variant="ghost" className="direct-quote" title="Quote" aria-label="Quote" disabled={composeDisabled} onClick={quote}><Quote/></Button>}
    <ShareLink id={post.id} compact/>
  </>
}
