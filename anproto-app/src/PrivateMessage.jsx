import { useState } from 'react'
import { Clock, Ellipsis, Lock, MessageSquare, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { human } from '../../shared/client/ui/format.js'
import { ActivityPanel } from './ActivityPanel'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { permalinkHref } from './messages'
import { PostBody } from './PostBody'
import { PrivateAttachments } from './PrivateAttachments'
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

// A public release is a separate post. The conversation keeps the draft and review.
export function PrivateMessage({ message, document, nameFor, name, image, profiles, identity, reactions = [], replyContext, disabled, waiting, delivery, onReply, onReact, onRemove, onEdit, onManageWriters, editForm, publication, reviewPending, onPublication }) {
  const [details, setDetails] = useState(null)
  const [history, setHistory] = useState(false)
  const current = document?.current
  const textRevision = document?.textRevision
  const activity = { reactions }
  const post = { id: message.id }
  return (
    <article id={'private-' + message.id} tabIndex={-1} aria-label={'Private message from ' + name} className="scroll-mt-16 scroll-mb-40 rounded-xl focus-visible:outline-2">
      <Card size="sm" className={'min-w-0 gap-2' + (waiting ? ' opacity-75' : '')}>
        <MessageAuthorHeader name={name} image={image} href={permalinkHref(message.author)}
          collaborators={document?.contributors?.map(key => ({ key, name: nameFor(key) }))}
          aside={replyContext ? <ReplyContext context={replyContext} className="reply-context-header" /> : undefined}>
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
            <PrivateTime at={message.at} />
            {textRevision && <button type="button" aria-label="Edit history"
              title={textRevision.author === message.author ? 'Edit history' : 'Edited by ' + nameFor(textRevision.author)}
              className="underline decoration-dotted underline-offset-2" onClick={() => setHistory(true)}>Edited</button>}
            {publication && <a className="underline underline-offset-2" href={permalinkHref(publication)}>Published post</a>}
            {reviewPending && <button type="button" className="underline underline-offset-2" onClick={onPublication}>Publication review</button>}
            {delivery && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">{waiting && <Clock aria-hidden="true" className="size-3.5" />}{delivery}</span>}
          </span>
        </MessageAuthorHeader>
        <CardContent>
          {replyContext && <div className="reply-context-below mb-2"><ReplyContext context={replyContext} /></div>}
          {editForm || <PostBody body={current?.parsed.body || message.text} quiet />}
          {message.media?.length > 0 && <PrivateAttachments media={message.media} />}
          {!waiting && <ReactionStrip profiles={profiles} post={post} activity={activity} identity={identity} composeDisabled={disabled}
            onInteract={(_post, operation) => onReact(message, operation)} onDetails={(_trigger, emoji) => setDetails({ emoji })} />}
        </CardContent>
        <CardFooter className="social-actions flex justify-start gap-6 bg-transparent px-2 py-0">
          {waiting
            ? onRemove && <Button variant="ghost" size="icon" aria-label="Remove unsent message" title="Remove unsent message" onClick={onRemove}><X /></Button>
            : <>
              <Button variant="ghost" size="icon" aria-label="Reply" title="Reply" disabled={disabled} onClick={() => onReply(message)}><MessageSquare /></Button>
              <ReactButton post={post} reactions={reactions} identity={identity} disabled={disabled} note="Only people in this conversation can see reactions."
                onInteract={(_post, operation) => onReact(message, operation)} />
              {(onEdit || onManageWriters || onPublication || (current && !textRevision)) && <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="ml-auto"
                  aria-label="More private message actions" disabled={disabled}><Ellipsis /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {onEdit && <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>}
                  {onManageWriters && <DropdownMenuItem onSelect={onManageWriters}>Manage writers</DropdownMenuItem>}
                  {onPublication && <DropdownMenuItem onSelect={onPublication}>{reviewPending ? 'Publication review' : 'Prepare to publish'}</DropdownMenuItem>}
                  {current && !textRevision && <DropdownMenuItem onSelect={() => setHistory(true)}>Edit history</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>}
            </>}
        </CardFooter>
      </Card>
      <Dialog open={history} onOpenChange={setHistory}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader><DialogTitle>Edit history</DialogTitle></DialogHeader>
          <ol className="max-h-[60vh] space-y-4 overflow-auto">
            {document?.versions.map(row => <li key={row.id}>
              <p className="text-sm text-muted-foreground">{nameFor(row.author)} · <PrivateTime at={row.timestamp} />
                {row.parsed.writers !== undefined && ' · Writers updated'}
                {document.conflicts.has(row.id) && ' · Conflicting save'}</p>
              <PostBody body={row.parsed.body} quiet />
            </li>)}
            <li><p className="text-sm text-muted-foreground">{name} · Original · <PrivateTime at={message.at} /></p>
              <PostBody body={message.text} quiet /></li>
          </ol>
        </DialogContent>
      </Dialog>
      <Dialog open={details !== null} onOpenChange={(open) => { if (!open) setDetails(null) }}>
        <DialogContent data-activity aria-describedby={undefined}>
          <DialogHeader><DialogTitle>Private reactions</DialogTitle></DialogHeader>
          {details && <ActivityPanel activity={activity} profiles={profiles} initialEmoji={details.emoji} close={() => setDetails(null)} />}
        </DialogContent>
      </Dialog>
    </article>
  )
}
