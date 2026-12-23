import { lazy, Suspense, useRef } from 'react'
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
  const menuTrigger = useRef(null)
  const openingQuote = useRef(false)
  function quote() {
    openingQuote.current = true
    onCompose('quote', post, '', { currentTarget: menuTrigger.current })
  }
  const activityList = <>
    {readOnly && !reactions.length && !reposts.length && !quotes.length && <p>No reactions yet</p>}
      {[...reactions,['Reposts',reposts],['Quotes',quotes]].map(([key,rows]) => rows.length > 0 && <details key={key} className="mt-2 border-t pt-2">
        <summary className="cursor-pointer font-semibold">{key} · {rows.length}</summary>
        {rows.map(row => <a key={row.id} className="block truncate py-1 hover:underline" href={key === 'Quotes' ? permalinkHref(row.id) : authorHref(row.author)}>{authorName(row)}{key === 'Quotes' && ' · ' + row.parsed.body}</a>)}
      </details>)}
  </>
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
      {readOnly ? activityList : <Suspense fallback={<p>Loading emoji…</p>}>
        <EmojiPicker {...{ post, reactions, identity, disabled, onInteract }}>{activityList}</EmojiPicker>
      </Suspense>}
    </Panel>
    {!readOnly && <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild ref={menuTrigger}><Button size="icon" variant="ghost" title="Repost or quote" aria-label="Repost or quote" aria-pressed={reposted}><Repeat2/></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="center" side="top" className="min-w-44 data-closed:animate-none" onCloseAutoFocus={event => {
        // Quote moves focus to the composer during the initiating gesture.
        if (openingQuote.current) event.preventDefault()
        openingQuote.current = false
      }}>
        <DropdownMenuItem className="min-h-11 gap-3 px-3 text-base" disabled={disabled} onSelect={() => onInteract(post,{ type:'repost', active: !reposted })}><Repeat2/>{reposted ? 'Undo repost' : 'Repost'}</DropdownMenuItem>
        <DropdownMenuItem className="min-h-11 gap-3 px-3 text-base" disabled={composeDisabled} onSelect={quote}><Quote/>Quote</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>}
    <ShareLink id={post.id} compact/>
  </>
}
