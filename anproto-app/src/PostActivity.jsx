import { ActivityPanel } from './ActivityPanel'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { human } from '../../shared/client/ui/format.js'
import { authorName, socialHref, permalinkHref } from './messages'
import { groupActivity, filters } from './post-activity'

const verbs = { reactions: 'reacted to your post', reposts: 'reposted your post' }

export function PostActivity({ repliesFor, messages, profiles, identity, activity, filter, loading, renderPost }) {
  const trigger = useRef(null)
  const [selection, setSelection] = useState(null)
  const [limit, setLimit] = useState(20)
  const [showArchived, setShowArchived] = useState(false)
  const [lastVisit] = useState(activity.visited)
  const { read, items, groups, unread, mark, markAll, archivedItems, canArchive, archiveRead, restoreAll } = activity
  const visible = useMemo(() => showArchived ? groupActivity(archivedItems, filter, read) : filter === 'All' ? groups : groupActivity(items, filter, read), [items, groups, read, filter, showArchived, archivedItems])
  const selected = selection && visible.find(group => group.post.id === selection.id)
  if (!identity) return <p>Choose a profile to see activity on your posts.</p>
  return <>
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h2 className="font-semibold">{showArchived ? 'Archived' : 'Activity'}</h2>
        <div className="flex flex-wrap items-center gap-1">
          {showArchived ? <Button size="sm" variant="ghost" disabled={!archivedItems.length} onClick={restoreAll}>Restore all</Button> : <>
            <Button size="sm" variant="ghost" className="px-2" disabled={!unread} onClick={markAll}>Mark all as read</Button>
            <Button size="sm" variant="ghost" className="px-2" disabled={!canArchive} onClick={archiveRead}>Archive read</Button>
          </>}
        </div>
      </div>
      <nav className="flex flex-wrap justify-between sm:justify-start sm:gap-1" aria-label="Filter activity">
        {filters.map(label => <Button asChild key={label} size="sm" className="h-9 px-1.5 sm:px-3 aria-[current=page]:underline underline-offset-4" variant={filter === label ? 'secondary' : 'ghost'}>
          <a aria-current={filter === label ? 'page' : undefined} href={label === 'All' ? '#activity' : '#activity/' + label.toLowerCase()}>{label}</a>
        </Button>)}
      </nav>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <p>{showArchived ? 'Read activity saved on this device' : <>
          {unread ? unread + (unread === 1 ? ' post with new activity' : ' posts with new activity') : 'No unread activity'}
          {lastVisit && <span> · Last visit {human(lastVisit)}</span>}
        </>}</p>
        <button type="button" className="shrink-0 underline-offset-2 hover:underline focus-visible:underline"
          onClick={() => { setShowArchived(value => !value); setLimit(20); setSelection(null) }}>{showArchived ? 'Back to activity' : 'Archived'}</button>
      </div>
    </div>
    {!visible.length && !loading && <p className="text-muted-foreground">
      {showArchived ? 'No archived activity here.' : filter === 'All' ? 'You’re all caught up.' : 'No ' + filter.toLowerCase() + ' yet.'}
    </p>}
    <ol aria-label="Post activity" className="space-y-3">
      {visible.slice(0, limit).map(({ post, rows }) => {
        return <li key={post.id} className="min-w-0 space-y-2" data-activity-group={post.id}>
          <div data-activity-post={post.id} onClickCapture={event => {
            const href = event.target.closest('a')?.getAttribute('href')
            if (href === permalinkHref(post.id) || href === socialHref(post.id)) mark(rows.flatMap(row => row.ids))
          }}>
            {renderPost(post)}
          </div>
          {rows.map(({ kind, id, ids, latest, others, counts, unread }) => {
            const name = profiles.get(latest.author)?.name?.value || authorName(latest)
            const text = kind === 'reply' || kind === 'quote'
            if (text) return <div key={kind + id} data-activity-kind={kind} data-unread={unread}
              className="min-w-0 space-y-1" onClickCapture={() => mark(ids)}>
              <div className="flex items-center gap-2 px-3 text-xs text-muted-foreground">
                {unread && <span className="size-2 shrink-0 rounded-full bg-blue-500"><span className="sr-only">Unread </span></span>}
                <a href={socialHref(id)} className="hover:underline focus-visible:underline">
                  {kind === 'reply' ? 'Reply to your post' : 'Quote of your post'}
                </a>
              </div>
              {renderPost(latest)}
            </div>
            return <button type="button" aria-haspopup="dialog" key={kind + id} data-activity-kind={kind} onClick={event => {
              mark(ids)
              trigger.current = event.currentTarget
              setSelection({ id: post.id, category: kind === 'reactions' ? 'Reactions' : 'Reposts' })
            }}
              data-unread={unread} className="block w-full cursor-pointer rounded-xl border bg-card text-left px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset data-[unread=true]:bg-blue-500/5">
              <span className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words">
                  {unread && <span className="mr-2 inline-block size-2 rounded-full bg-blue-500"><span className="sr-only">Unread </span></span>}
                  <strong>{name}</strong>{others > 0 && ' and ' + others + (others === 1 ? ' other' : ' others')} {verbs[kind]}
                </span>
                <time className="shrink-0 text-xs text-muted-foreground" dateTime={new Date(latest.timestamp).toISOString()}>{human(latest.timestamp)}</time>
              </span>
              {counts && <span className="mt-2 flex flex-wrap gap-x-3 text-sm tabular-nums">
                {counts.map(([emoji, count]) => <span key={emoji}>{emoji} {count}</span>)}
              </span>}
            </button>
          })}
        </li>
      })}
    </ol>
    <Dialog open={Boolean(selected)} onOpenChange={open => { if (!open) setSelection(null) }}>
      <DialogContent data-activity className="min-w-0" aria-describedby={undefined}
        onCloseAutoFocus={event => {
          event.preventDefault()
          trigger.current?.focus({ preventScroll: true })
          trigger.current = null
        }}>
        <DialogHeader><DialogTitle>Post activity</DialogTitle></DialogHeader>
        {selected && <ActivityPanel activity={messages.activity.get(selected.post.id)}
          replies={repliesFor(selected.post)} profiles={profiles} edits={messages.edits}
          initialCategory={selection.category} close={() => setSelection(null)} />}
      </DialogContent>
    </Dialog>
    {visible.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 20)}>Show more activity</Button>}
  </>
}
