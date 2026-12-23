import { useState } from 'react'
import { Popover } from 'radix-ui'
import { MessageSquare, Repeat2, Quote, SmilePlus, ChevronRight, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { authorHref, authorName, permalinkHref, socialHref } from './messages'
import { reactionPreview, validInteraction } from '../../shared/client/interactions.js'
import { ShareLink } from './ShareLink'
import './social-actions.css'

const common = ['👍','❤️','😂','🎉','🔥','👀','🙏','🤔','👏','🚀','💯','🌱']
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
  const [custom, setCustom] = useState('')
  const { reactions = [], reposts = [], quotes = [] } = activity || {}
  const mine = rows => rows?.some(row => row.author === identity)
  const active = emoji => Boolean(mine(reactions.find(([key]) => key === emoji)?.[1]))
  const react = emoji => onInteract(post, { type: 'reaction', emoji, active: !active(emoji) })
  const { emoji, total } = reactionPreview(reactions)
  const reacted = reactions.some(([,rows]) => mine(rows))
  const reactionLabel = (readOnly ? 'View reactions' : 'React') + (total ? ', ' + total + (total === 1 ? ' reaction' : ' reactions') : '')
  const reposted = Boolean(mine(reposts))
  const disabled = composeDisabled || !identity
  const quote = e => onCompose('quote', post, '', e)
  const customValid = validInteraction({ type: 'reaction', emoji: custom, active: true, target: post.id, body: '' })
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
      <Button size="sm" variant="ghost" className="react-slot" data-active={reacted}
        aria-label={reactionLabel} title={reactionLabel}>
        {total ? <span className="reaction-preview" aria-hidden="true">
          {emoji.map(key => <span key={key}>{key}</span>)}
        </span> : <SmilePlus/>}
        {count(total)}
      </Button>}>
      {!readOnly && <>
      <div className="grid grid-cols-6">{[...new Set([...common, ...reactions.map(([emoji]) => emoji)])].map(emoji => <Button key={emoji} variant={active(emoji) ? 'secondary' : 'ghost'}
        aria-pressed={active(emoji)} disabled={disabled} onClick={() => react(emoji)} className="size-10 text-lg">{emoji}</Button>)}</div>
      <form className="mt-2 flex gap-2" onSubmit={e => { e.preventDefault(); if (customValid && !disabled) react(custom) }}>
        <input className="min-w-0 flex-1 rounded-md border px-2" aria-label="Other emoji" placeholder="Paste any emoji" value={custom} maxLength={32} onChange={e => setCustom(e.target.value)}/>
        <Button size="sm" disabled={!customValid || disabled}>{active(custom) ? 'Remove' : 'Add'}</Button>
      </form>
      <p className="mt-2 text-xs text-muted-foreground">{identity ? 'Reactions are public. Tap again to remove.' : 'Sign in to react.'}</p>
      </>}
      {readOnly && !total && <p>No reactions yet</p>}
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
