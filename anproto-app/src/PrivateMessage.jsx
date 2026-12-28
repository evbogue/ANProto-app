import { useState } from 'react'
import { Clock, Copy, Lock, MessageSquare, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { human } from '../../shared/client/ui/format.js'
import { ActivityPanel } from './ActivityPanel'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { permalinkHref } from './messages'
import { PostBody } from './PostBody'
import { ReactionStrip } from './ReactionStrip'
import { ReplyContext } from './ReplyContext'
import { ReactButton } from './SocialActions'

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function PrivateBadge() {
  return <Badge variant="secondary"><Lock aria-hidden="true" />Private</Badge>
}
// Senders set their own clocks, so never show a time in the future.
export function PrivateTime({ at }) {
  if (!Number.isSafeInteger(at) || at <= 0) return null // Sent before messages carried a time.
  const time = new Date(Math.min(at, Date.now()))
  if (Number.isNaN(time.getTime())) return null
  return <time dateTime={time.toISOString()} title={dateFormat.format(time)}>{human(time.getTime())}</time>
}

// The same card, header, body and controls as a public post. Repost, quote and
// share are left out: a private message has nowhere public to go.
export function PrivateMessage({ message, name, image, profiles, identity, reactions = [], replyContext, disabled, waiting, onReply, onReact, onRemove }) {
  const [details, setDetails] = useState(null)
  const activity = { reactions }
  const post = { id: message.id }
  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text)
      toast.success('Message copied')
    } catch { toast.error('Could not copy the message') }
  }
  return (
    <article id={'private-' + message.id} tabIndex={-1} aria-label={'Private message from ' + name} className="scroll-mt-16 scroll-mb-40 rounded-xl focus-visible:outline-2">
      <Card size="sm" className={'min-w-0 gap-2' + (waiting ? ' opacity-75' : '')}>
        <MessageAuthorHeader name={name} image={image} href={permalinkHref(message.author)}
          aside={replyContext ? <ReplyContext context={replyContext} className="reply-context-header" /> : undefined}>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            <PrivateTime at={message.at} />
            <PrivateBadge />
            {waiting && <span className="inline-flex items-center gap-1"><Clock aria-hidden="true" className="size-3.5" />Waiting to send</span>}
          </span>
        </MessageAuthorHeader>
        <CardContent>
          {replyContext && <div className="reply-context-below mb-2"><ReplyContext context={replyContext} /></div>}
          <PostBody body={message.text} quiet />
          {!waiting && <ReactionStrip profiles={profiles} post={post} activity={activity} identity={identity} composeDisabled={disabled}
            onInteract={(_post, operation) => onReact(message, operation)} onDetails={(_trigger, emoji) => setDetails({ emoji })} />}
        </CardContent>
        <CardFooter className="social-actions flex justify-between bg-transparent px-2 py-0">
          {waiting
            ? <Button variant="ghost" size="icon" aria-label="Remove unsent message" title="Remove unsent message" onClick={onRemove}><X /></Button>
            : <>
              <Button variant="ghost" size="icon" aria-label="Reply" title="Reply" disabled={disabled} onClick={() => onReply(message)}><MessageSquare /></Button>
              <ReactButton post={post} reactions={reactions} identity={identity} disabled={disabled} note="Only people in this conversation can see reactions."
                onInteract={(_post, operation) => onReact(message, operation)} />
            </>}
          <Button variant="ghost" size="icon" aria-label="Copy message" title="Copy message" onClick={copy}><Copy /></Button>
        </CardFooter>
      </Card>
      <Dialog open={details !== null} onOpenChange={(open) => { if (!open) setDetails(null) }}>
        <DialogContent data-activity aria-describedby={undefined}>
          <DialogHeader><DialogTitle>Private reactions</DialogTitle></DialogHeader>
          {details && <ActivityPanel activity={activity} profiles={profiles} initialEmoji={details.emoji} close={() => setDetails(null)} />}
        </DialogContent>
      </Dialog>
    </article>
  )
}
