import { useRef, useState } from 'react'
import { Archive, ArchiveRestore, ArrowLeft, ArrowUpRight, CheckCheck, Mail, MailOpen, MessageSquare, Quote, Repeat2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { human } from '../../shared/client/ui/format.js'
import { replyExcerpt } from '../../shared/client/ui/reply-preview.js'
import { authorName, socialHref } from './messages'
import { PostBody } from './PostBody'
import { AuthorAvatar } from './AuthorAvatar'

const types = {
  reply: { verb: 'replied to your post', icon: MessageSquare },
  quote: { verb: 'quoted your post', icon: Quote },
  repost: { verb: 'reposted your post', icon: Repeat2 },
  reaction: { verb: 'reacted to your post' },
}

const swipeThreshold = 72

function ActivityRow({ kind, unread, onRead, onSwipeArchive, children }) {
  const gesture = useRef(null)
  const suppressClick = useRef(false)
  const [offset, setOffset] = useState(0)

  function cancelSwipe() {
    gesture.current = null
    setOffset(0)
  }

  return <li data-activity-kind={kind} data-unread={unread}
    className={onSwipeArchive ? 'relative overflow-hidden [touch-action:pan-y_pinch-zoom]' : 'relative'}
    onPointerDown={event => {
      suppressClick.current = false
      if (!onSwipeArchive || event.pointerType !== 'touch' || !event.isPrimary) return
      if (event.target.closest('button, input, audio, video, [role="button"]')) return
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false }
    }}
    onPointerMove={event => {
      const start = gesture.current
      if (start?.id !== event.pointerId) return
      const left = start.x - event.clientX
      const vertical = Math.abs(event.clientY - start.y)
      if (!start.horizontal) {
        if (Math.max(Math.abs(left), vertical) < 12) return
        if (left <= vertical) { cancelSwipe(); return }
        start.horizontal = true
        suppressClick.current = true
      }
      setOffset(Math.max(0, Math.min(left, 112)))
    }}
    onPointerUp={event => {
      const start = gesture.current
      if (start?.id !== event.pointerId) return
      const commit = start.horizontal && start.x - event.clientX >= swipeThreshold
      cancelSwipe()
      if (commit) onSwipeArchive()
    }}
    onPointerCancel={event => { if (gesture.current?.id === event.pointerId) cancelSwipe() }}
    onClickCapture={event => {
      if (suppressClick.current && event.detail > 0) {
        suppressClick.current = false
        event.preventDefault()
        event.stopPropagation()
      }
    }}
    onClick={event => {
      if (unread && !event.target.closest('a, button, input, audio, video, [role="button"]')) onRead()
    }}>
    {offset > 0 && <div aria-hidden="true" data-ready={offset >= swipeThreshold}
      className="absolute inset-y-0 right-0 flex w-28 flex-col items-center justify-center gap-1 bg-muted text-sm text-muted-foreground data-[ready=true]:bg-primary data-[ready=true]:text-primary-foreground">
      <Archive className="size-5" /> Archive
    </div>}
    <div style={offset ? { transform: `translateX(-${offset}px)` } : undefined}
      className={'relative min-w-0 px-3 py-2 sm:px-4 ' + (unread
        ? 'cursor-pointer bg-[color-mix(in_oklch,var(--card),var(--color-blue-500)_5%)]' : 'bg-card')}>
      {children}
    </div>
  </li>
}

export function PostActivity({ edits, profiles, identity, activity, loading, swipeToArchive = false }) {
  const [limit, setLimit] = useState(20)
  const [showArchived, setShowArchived] = useState(false)
  const heading = useRef(null)
  const { read, items, unread, mark, markUnread, markAll, archivedItems, canArchive, archive, archiveRead, restore, restoreAll } = activity
  const visible = showArchived ? archivedItems : items
  if (!identity) return <p>Choose a profile to see activity on your posts.</p>
  return <section aria-labelledby="activity-heading" className="space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex items-baseline gap-2">
        <h2 id="activity-heading" ref={heading} tabIndex={-1} className="text-xl font-semibold">
          {showArchived ? 'Archived activity' : 'Activity'}
        </h2>
        {!showArchived && unread > 0 && <span className="text-sm text-muted-foreground" role="status">{unread} unread</span>}
      </div>
      <div className="flex flex-wrap items-center sm:gap-1">
        {showArchived
          ? <Button size="sm" variant="ghost" className="min-h-11" disabled={!archivedItems.length} onClick={restoreAll}><ArchiveRestore /> Restore all</Button>
          : <>
            <Button size="sm" variant="ghost" className="min-h-11 px-1.5 sm:px-2.5" aria-label="Mark all as read" disabled={!unread} onClick={markAll}>
              <CheckCheck /> <span className="sm:hidden">Mark all read</span><span className="hidden sm:inline">Mark all as read</span>
            </Button>
            <Button size="sm" variant="ghost" className="min-h-11 px-1.5 sm:px-2.5" disabled={!canArchive} onClick={archiveRead}><Archive /> Archive read</Button>
          </>}
        <Button size="sm" variant="ghost" className="min-h-11 px-1.5 sm:px-2.5"
          onClick={() => { setShowArchived(!showArchived); setLimit(20) }}>
          {showArchived ? <><ArrowLeft /> Back to activity</> : 'Archived'}
        </Button>
      </div>
    </header>
    {!visible.length && !loading && <p className="rounded-xl border px-4 py-5 text-muted-foreground">
      {showArchived ? 'No archived activity here.' : 'You’re all caught up.'}
    </p>}
    {visible.length > 0 && <ol aria-label="Post activity" className="divide-y overflow-hidden rounded-xl border bg-card">
      {visible.slice(0, limit).map(({ id, kind, event, post, emoji }) => {
        const profile = profiles.get(event.author)
        const name = profile?.name?.value || authorName(event)
        const image = profile?.image ? profile.image.value : event.parsed.image
        const { verb, icon: Icon } = types[kind]
        const hasMessage = kind === 'reply' || kind === 'quote'
        const latest = edits?.get(id)?.[0] || event
        const context = replyExcerpt(post, edits?.get(post.id)?.[0]) || 'View original post'
        const isUnread = !read.has(id)
        const markLabel = isUnread ? 'Mark as read' : 'Mark as unread'
        const openLabel = hasMessage ? 'Open ' + kind : 'Open post'
        const archiveLabel = showArchived ? 'Restore activity' : 'Archive activity'
        function moveActivity() {
          const undo = showArchived ? archive : restore
          if (showArchived) restore(id)
          else archive(id)
          heading.current?.focus({ preventScroll: true })
          toast(showArchived ? 'Activity restored' : 'Activity archived', {
            action: { label: 'Undo', onClick: () => undo(id) },
          })
        }
        return <ActivityRow key={id} kind={kind} unread={isUnread} onRead={() => mark([id])}
          onSwipeArchive={swipeToArchive && !showArchived ? moveActivity : undefined}>
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <span className="relative mr-1 shrink-0">
              <AuthorAvatar name={name} image={image} className="size-9" />
              <span aria-hidden="true" className="absolute -bottom-1 -right-1 z-10 grid size-5 place-items-center rounded-full bg-background text-xs text-muted-foreground ring-2 ring-card">
                {Icon ? <Icon className="size-3" /> : emoji}
              </span>
            </span>
            <div className="min-w-0 flex-1">
              <span className="break-words text-sm sm:text-base">
                {isUnread && <span className="mr-1.5 inline-block size-2 rounded-full bg-blue-500"><span className="sr-only">Unread </span></span>}
                <strong>{name}</strong> {verb}{emoji && <span className="sr-only"> {emoji}</span>}
              </span>
              <a href={socialHref(hasMessage ? id : post.id)} aria-label={openLabel} title={openLabel} onClick={() => mark([id])}
                className="ml-2 inline-flex items-center gap-0.5 whitespace-nowrap text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:underline">
                <time dateTime={new Date(event.timestamp).toISOString()}>{human(event.timestamp)}</time>
                <ArrowUpRight className="size-3" aria-hidden="true" />
              </a>
            </div>
            <div className="flex shrink-0 text-muted-foreground">
              <Button size="icon" variant="ghost" className="size-11 sm:size-9" aria-label={markLabel} title={markLabel}
                onClick={() => isUnread ? mark([id]) : markUnread(id)}>
                {isUnread ? <MailOpen /> : <Mail />}
              </Button>
              <Button size="icon" variant="ghost" className="size-11 sm:size-9" aria-label={archiveLabel} title={archiveLabel}
                onClick={moveActivity}>
                {showArchived ? <ArchiveRestore /> : <Archive />}
              </Button>
            </div>
          </div>
          {hasMessage ? <div className="min-w-0 space-y-2 pb-2 pt-1 sm:ml-[3.25rem]">
            <a href={socialHref(post.id)} onClick={() => mark([id])} className="block rounded-r-md border-l-2 border-border bg-muted/50 px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground">
              <span className="block text-xs font-medium">{kind === 'reply' ? 'In reply to' : 'Quoted post'}</span>
              <span className="break-words">{context}</span>
            </a>
            <PostBody body={latest.parsed.body} attachment={event.parsed} />
          </div> : <p className="mb-1 ml-12 truncate text-sm text-muted-foreground sm:ml-[3.25rem]">{context}</p>}
        </ActivityRow>
      })}
    </ol>}
    {visible.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 20)}>Show more activity</Button>}
  </section>
}
