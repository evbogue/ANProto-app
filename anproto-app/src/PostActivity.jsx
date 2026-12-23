import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { human } from '../../shared/client/ui/format.js'
import { authorName, socialHref } from './messages'
import { replyExcerpt } from './reply-preview'
import { postActivity } from './post-activity'

export function PostActivity({ messages, profiles, identity, moderation, loading }) {
  const [limit, setLimit] = useState(20)
  const items = useMemo(() => postActivity(messages, identity, moderation), [messages, identity, moderation])
  if (!identity) return <p>Choose a profile to see replies and reactions to your posts.</p>
  if (!items.length) return loading ? null : <p className="text-muted-foreground">When someone replies or reacts to your posts, you’ll see it here.</p>
  return <>
    <ol aria-label="Replies and reactions" className="divide-y">
      {items.slice(0, limit).map(({ kind, id, post, latest, others, counts }) => {
        const name = profiles.get(latest.author)?.name?.value || authorName(latest)
        const excerpt = replyExcerpt(post, messages.edits.get(post.id)?.[0])
        const reply = kind === 'reply'
        return <li key={id}>
          <a href={socialHref(id)} className="block rounded-lg p-3 hover:bg-muted focus-visible:ring-2">
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 break-words"><strong>{name}</strong>
                {others > 0 && ' and ' + others + (others === 1 ? ' other' : ' others')}{reply ? ' replied to your post' : ' reacted to your post'}</p>
              <time className="shrink-0 text-xs text-muted-foreground" dateTime={new Date(latest.timestamp).toISOString()}>{human(latest.timestamp)}</time>
            </div>
            {reply ? <>
              <p className="mt-1 line-clamp-3 break-words">{replyExcerpt(latest, messages.edits.get(id)?.[0]) || 'View reply'}</p>
              <p className="mt-2 truncate border-l-2 pl-2 text-sm text-muted-foreground">You · {excerpt || 'View post'}</p>
            </> : <>
              <p className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{excerpt || 'View post'}</p>
              <div className="mt-2 flex flex-wrap gap-x-3 text-sm tabular-nums">
                {counts.map(([emoji, count]) => <span key={emoji}>{emoji} {count}</span>)}
              </div>
            </>}
          </a>
        </li>
      })}
    </ol>
    {items.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 20)}>Show more activity</Button>}
  </>
}
