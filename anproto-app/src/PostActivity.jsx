import { ActivityPanel } from './ActivityPanel'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { human } from '../../shared/client/ui/format.js'
import { authorName, socialHref } from './messages'
import { replyExcerpt } from './reply-preview'
import { groupActivity, filters } from './post-activity'

const verbs = { reply: 'replied to your post', reactions: 'reacted to your post', reposts: 'reposted your post', quote: 'quoted your post' }

export function PostActivity({ repliesFor, messages, profiles, identity, activity, filter, loading }) {
  const trigger = useRef(null)
  const [selection, setSelection] = useState(null)
  const [limit, setLimit] = useState(20)
  const [lastVisit] = useState(activity.visited)
  const { read, items, groups, unread, mark, markAll } = activity
  const visible = useMemo(() => filter === 'All' ? groups : groupActivity(items, filter, read), [items, groups, read, filter])
  const selected = selection && visible.find(group => group.post.id === selection.id)
  if (!identity) return <p>Choose a profile to see activity on your posts.</p>
  return <>
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">Activity</h2>
        <Button size="sm" variant="ghost" disabled={!unread} onClick={markAll}>Mark all as read</Button>
      </div>
      <nav className="flex flex-wrap justify-between sm:justify-start sm:gap-1" aria-label="Filter activity">
        {filters.map(label => <Button asChild key={label} size="sm" className="h-9 px-1.5 sm:px-3 aria-[current=page]:underline underline-offset-4" variant={filter === label ? 'secondary' : 'ghost'}>
          <a aria-current={filter === label ? 'page' : undefined} href={label === 'All' ? '#activity' : '#activity/' + label.toLowerCase()}>{label}</a>
        </Button>)}
      </nav>
      <p className="text-xs text-muted-foreground">
        {unread ? unread + (unread === 1 ? ' post with new activity' : ' posts with new activity') : 'No unread activity'}
        {lastVisit && <span> · Last visit {human(lastVisit)}</span>}
      </p>
    </div>
    {!visible.length && !loading && <p className="text-muted-foreground">
      {filter === 'All' ? 'Replies, reactions, reposts and quotes of your posts will appear here.' : 'No ' + filter.toLowerCase() + ' yet.'}
    </p>}
    <ol aria-label="Post activity" className="space-y-3">
      {visible.slice(0, limit).map(({ post, rows }) => {
        const excerpt = replyExcerpt(post, messages.edits.get(post.id)?.[0])
        return <li key={post.id} className="overflow-hidden rounded-xl border bg-card">
          <a className="block truncate px-3 py-2 text-sm text-muted-foreground hover:underline" href={socialHref(post.id)} onClick={() => mark(rows.flatMap(row => row.ids))}>
            You · {excerpt || 'View post'}
          </a>
          {rows.map(({ kind, id, ids, latest, others, counts, unread }) => {
            const name = profiles.get(latest.author)?.name?.value || authorName(latest)
            const text = kind === 'reply' || kind === 'quote'
            const Row = text ? 'a' : 'button'
            const action = text ? { href: socialHref(id) } : { type: 'button', 'aria-haspopup': 'dialog' }
            return <Row key={kind + id} {...action} onClick={event => {
              mark(ids)
              if (text) return
              trigger.current = event.currentTarget
              setSelection({ id: post.id, category: kind === 'reactions' ? 'Reactions' : 'Reposts' })
            }}
              data-unread={unread} className="block w-full cursor-pointer text-left border-t p-3 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset data-[unread=true]:bg-blue-500/5">
              <span className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words">
                  {unread && <span className="mr-2 inline-block size-2 rounded-full bg-blue-500"><span className="sr-only">Unread </span></span>}
                  <strong>{name}</strong>{others > 0 && ' and ' + others + (others === 1 ? ' other' : ' others')} {verbs[kind]}
                </span>
                <time className="shrink-0 text-xs text-muted-foreground" dateTime={new Date(latest.timestamp).toISOString()}>{human(latest.timestamp)}</time>
              </span>
              {text && <span className="mt-1 line-clamp-3 break-words">{replyExcerpt(latest, messages.edits.get(id)?.[0]) || 'View ' + kind}</span>}
              {counts && <span className="mt-2 flex flex-wrap gap-x-3 text-sm tabular-nums">
                {counts.map(([emoji, count]) => <span key={emoji}>{emoji} {count}</span>)}
              </span>}
            </Row>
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
