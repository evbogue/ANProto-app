import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Popover } from 'radix-ui'
import { MessageSquare, Repeat2, Quote, SmilePlus, ChevronRight, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { socialHref } from './messages'
import { ShareLink } from './ShareLink'
import './social-actions.css'

const EmojiPicker = lazy(() => import('./EmojiPicker'))
const count = n => n ? (n > 99 ? '99+' : n) : null

function Panel({ label, trigger, children, open, onOpenChange, keepOpenOnFocusChange }) {
  return <Popover.Root open={open} onOpenChange={onOpenChange}>
    <Popover.Trigger asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content aria-label={label} side="top" sideOffset={6} collisionPadding={10}
        onFocusOutside={event => { if (keepOpenOnFocusChange) event.preventDefault() }}
        className="z-50 max-h-[min(60dvh,24rem)] w-72 max-w-[94vw] overflow-auto rounded-xl border bg-popover p-3 text-sm text-popover-foreground shadow-lg">
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}

export function ReactButton({ open, onOpenChange, keepOpenOnFocusChange, ...picker }) {
  return <Panel label="Reactions" keepOpenOnFocusChange={keepOpenOnFocusChange} open={open} onOpenChange={onOpenChange} trigger={
    <Button size="icon" variant="ghost" aria-label="React" title="React" disabled={open === undefined && picker.disabled}>
      <SmilePlus/>
    </Button>}>
    <Suspense fallback={<p>Loading emoji…</p>}>
      <EmojiPicker key={picker.identity} {...picker}/>
    </Suspense>
  </Panel>
}

export function SocialActions({ onDetails, post, identity, activity, onInteract, onCompose, composeDisabled, readOnly, replyCount, selected, branchExpanded, onToggleBranch, openReaction, onReactionClosed, onChooseReaction }) {
  const { reactions = [], reposts = [] } = activity || {}
  const reposted = reposts.some(row => row.author === identity)
  const disabled = composeDisabled || !identity
  const menuTrigger = useRef(null)
  const openingQuote = useRef(false)
  const [reactionOpen, setReactionOpen] = useState(false)
  useEffect(() => {
    if (openReaction && identity && !readOnly && !composeDisabled) {
      setReactionOpen(true)
    }
  }, [openReaction, identity, readOnly, composeDisabled])
  function quote() {
    openingQuote.current = true
    onCompose('quote', post, '', { currentTarget: menuTrigger.current })
  }
  const replyLabel = replyCount && !selected ? 'Open thread, ' + replyCount + (replyCount === 1 ? ' reply' : ' replies') : 'Reply'
  return <>
    <Button variant="ghost" size="sm" className="reply-slot" aria-label={replyLabel} title={replyLabel}
      disabled={!replyCount && !readOnly && composeDisabled}
      onClick={e => (replyCount && !selected) || readOnly ? location.assign(socialHref(post.id)) : onCompose('reply', post, '', e)}>
      <MessageSquare />{count(replyCount)}
    </Button>
    {onToggleBranch && replyCount > 0 && <Button size="icon" variant="ghost" aria-label="Toggle replies"
      aria-expanded={branchExpanded} onClick={onToggleBranch}>{branchExpanded ? <ChevronDown/> : <ChevronRight/>}</Button>}
    {readOnly ? <Button size="icon" variant="ghost" aria-label="View post activity" title="View post activity" onClick={onDetails}><SmilePlus/></Button> :
    !identity ? <Button size="icon" variant="ghost" aria-label="React — create a keypair" title="React — create a keypair"
      disabled={!onChooseReaction} onClick={() => onChooseReaction(post)}><SmilePlus/></Button> :
    <ReactButton open={reactionOpen} keepOpenOnFocusChange={openReaction} onOpenChange={open => {
      setReactionOpen(open)
      if (!open && openReaction) onReactionClosed?.()
    }} {...{ post, reactions, identity, disabled, onInteract }}/>}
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
