import { ReactionStrip } from './ReactionStrip'
import { human } from '../../shared/client/ui/format.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { readBrowserGit } from './local-git'
import { gitHref } from './git-route.js'
import { ChevronDown, ChevronUp, Ellipsis, FolderGit2, GitBranch, GitCommitHorizontal, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { authorHref, authorName, permalinkHref } from './messages'
import { gitRepositoryDisplayName, gitCardLinks, gitCardType } from './git-records'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { PostBody } from './PostBody'
import { ReplyContext } from './ReplyContext'
import { feedPostExcerpt } from './feed-post-excerpt'
import { attachmentDisplayBody } from '../../shared/client/andfs.js'
import { SocialActions } from './SocialActions'

const actionClass = 'max-sm:px-1.5 text-muted-foreground hover:bg-accent focus-visible:bg-accent dark:hover:bg-accent'
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function PostCard({ profiles, activity, identity, quoted, onInteract, post, repoName, profile, replyContext, recipientContext, selected, versions, replyCount, branchExpanded, onToggleBranch, own, hidden, muted, blocked, onCompose, onModerate, composeDisabled, readOnly, collapseBody = false }) {
  const [dialog, setDialog] = useState(null)
  const historyTrigger = useRef(null)
  const [selectedEmoji, setSelectedEmoji] = useState(null)
  const { reactions = [], reposts = [], quotes = [] } = activity || {}
  const details = [...reactions, ['Reposts', reposts], ['Quotes', quotes]].filter(([, rows]) => rows.length)
  function showActivity(trigger, emoji = null) {
    historyTrigger.current = trigger
    setSelectedEmoji(emoji)
    setDialog('activity')
  }
  const author = profile?.name?.value || authorName(post)
  const latest = versions[0] || post
  const originalDate = new Date(post.timestamp)
  const editedDate = versions.length > 0 ? new Date(latest.timestamp) : null
  const git = gitCardType(post.parsed)
  const gitLinks = gitCardLinks(git ? post : latest)
  const concealed = blocked || muted || hidden
  return (
    <Card size="sm" className={selected ? "min-w-0 gap-2 ring-muted-foreground/40" : "min-w-0 gap-2"}>
      {!concealed && activity?.reposts?.length > 0 && <div className="px-3 text-xs text-muted-foreground">
        {authorName(activity.reposts[0])}{activity.reposts.length > 1 && ' and ' + (activity.reposts.length - 1) + ' more'} reposted
      </div>}
      <MessageAuthorHeader name={author} href={permalinkHref(post.author)}
        image={concealed ? undefined : profile?.image?.value ?? post.parsed.image}
        aside={!concealed && replyContext
          ? <ReplyContext context={replyContext} className="reply-context-header" /> : undefined}>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          <a href={permalinkHref(post.id)} className="hover:underline focus-visible:underline">
            <time dateTime={originalDate.toISOString()} title={dateFormat.format(originalDate)}>
              {human(post.timestamp)}
            </time>
          </a>
          {editedDate && (
            <>
              <span aria-hidden="true">·</span>
              {concealed ? <span>edit</span> : (
                <button type="button" aria-haspopup="dialog"
                  className="cursor-pointer text-left underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:decoration-solid"
                  onClick={event => {
                    historyTrigger.current = event.currentTarget
                    setDialog('history')
                  }}>
                  edit <time dateTime={editedDate.toISOString()} title={dateFormat.format(editedDate)}>{human(latest.timestamp)}</time>
                </button>
              )}
            </>
          )}
        </span>
        {!concealed && recipientContext && (
          <a className="min-w-0 truncate underline-offset-2 hover:underline focus-visible:underline"
            href={authorHref(recipientContext.id)}>To {recipientContext.name}</a>
        )}
      </MessageAuthorHeader>
      <CardContent>
        {!concealed && replyContext && (
          <div className="reply-context-below mb-2"><ReplyContext context={replyContext} /></div>
        )}
        {concealed
          ? (blocked ? 'Author blocked.' : muted ? 'Author muted.' : 'Message hidden.')
          : gitLinks ? <GitCardBody key={post.id + ':' + (gitLinks.commit || '')} post={post} links={gitLinks} repoName={repoName} />
            : collapseBody ? <FeedPostBody body={latest.parsed.body} attachment={post.parsed} />
              : <PostBody body={latest.parsed.body} attachment={post.parsed} />}
        {!concealed && post.parsed.type === 'quote' && <a className="mt-2 block rounded-lg border p-3 text-sm hover:bg-muted" href={permalinkHref(post.parsed.target)}>
          {quoted ? <><strong>{authorName(quoted)}</strong><span className="line-clamp-3 whitespace-pre-wrap break-words">{quoted.parsed.body}</span></> : 'View original post'}
        </a>}
        {!concealed && <ReactionStrip profiles={profiles} onDetails={showActivity} {...{ post, activity, identity, readOnly, composeDisabled, onInteract }} />}
      </CardContent>
      <CardFooter className="social-actions flex justify-between bg-transparent px-2 py-0">
        {!concealed && <SocialActions onDetails={event => showActivity(event.currentTarget)} {...{ post, selected, identity, activity, onInteract, onCompose, composeDisabled, readOnly, replyCount, branchExpanded, onToggleBranch }} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className={concealed ? actionClass + ' ml-auto' : actionClass} aria-label="More message actions"><Ellipsis /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!concealed && details.length > 0 && <DropdownMenuItem onSelect={() => showActivity(null)}>Post activity</DropdownMenuItem>}
            {own && !git && !concealed && !readOnly && <DropdownMenuItem disabled={composeDisabled} onSelect={() => onCompose('edit', post, latest.parsed.body)}>Edit</DropdownMenuItem>}
            {!concealed && (
              <DropdownMenuItem onSelect={() => setDialog('raw')}>
                <ShieldCheck aria-hidden="true" />
                Raw
              </DropdownMenuItem>
            )}
            {!concealed && <DropdownMenuSeparator />}
            {!blocked && !muted && <DropdownMenuItem onSelect={() => onModerate('hidden', post.id)}>{hidden ? 'Unhide message' : 'Hide message'}</DropdownMenuItem>}
            {!own && !blocked && <DropdownMenuItem onSelect={() => onModerate('muted', post.author)}>{muted ? 'Unmute author' : 'Mute author'}</DropdownMenuItem>}
            {!own && <DropdownMenuItem onSelect={() => onModerate('blocked', post.author)}>{blocked ? 'Unblock author' : 'Block author'}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </CardFooter>
      <Dialog open={dialog !== null} onOpenChange={open => { if (!open) setDialog(null) }}>
        <DialogContent className="min-w-0" onCloseAutoFocus={event => {
          const trigger = historyTrigger.current
          historyTrigger.current = null
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }} {...(dialog === 'raw' && { 'aria-describedby': undefined })}>
          <DialogHeader>
            <DialogTitle>{dialog === 'activity' ? 'Post activity' : dialog === 'raw' ? 'Raw' : 'Edit history'}</DialogTitle>
            {dialog === 'history' && <DialogDescription>Signed versions from the original author.</DialogDescription>}
          </DialogHeader>
          {dialog === 'history' && (
            <ol className="max-h-[60vh] space-y-4 overflow-auto">
              {[...versions, post].map(version => (
                <li key={version.id} className="border-b pb-3">
                  <p className="text-sm text-muted-foreground"><time dateTime={new Date(version.timestamp).toISOString()} title={dateFormat.format(version.timestamp)}>{human(version.timestamp)}</time>{version === post && ' · Original'}</p>
                  <PostBody body={version.parsed.body} />
                </li>
              ))}
            </ol>
          )}
          {dialog === 'activity' && !concealed && <div className="max-h-[60dvh] space-y-3 overflow-auto">
            {!details.length && <p>No activity yet.</p>}
            {details.map(([key, rows]) => <details key={key} open={key === selectedEmoji || (!selectedEmoji && details.length === 1)}>
              <summary className="cursor-pointer font-semibold">{key} · {rows.length}</summary>
              {rows.map(row => <a key={row.id} className="block truncate py-2 hover:underline" onClick={() => setDialog(null)}
                href={key === 'Quotes' ? permalinkHref(row.id) : authorHref(row.author)}>
                {profiles?.get(row.author)?.name?.value || authorName(row)}{key === 'Quotes' && ' · ' + row.parsed.body}
              </a>)}
            </details>)}
          </div>}
          {dialog === 'raw' && (
            <pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 text-xs">{latest.signature}{'\n\n'}{latest.content}</pre>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function FeedPostBody({ body, attachment }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const excerpt = useMemo(() => feedPostExcerpt(attachmentDisplayBody({ ...attachment, body })), [body, attachment])
  if (!excerpt) return <PostBody body={body} attachment={attachment} />
  return (
    <>
      <div id={id}>
        <PostBody body={body} attachment={attachment} blocks={expanded ? undefined : excerpt} />
      </div>
      <Button type="button" variant="link" className="mt-1 px-0"
        aria-expanded={expanded} aria-controls={id}
        onClick={() => setExpanded(previous => !previous)}>
        {expanded ? 'Show less' : 'Show more'}
        {expanded ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
      </Button>
    </>
  )
}

function GitCardBody({ post, links, repoName }) {
  const { id, repo, repository, commit, ref, subject, comparison } = links
  const { gitSummary: summary, parsed: { description } } = post
  const [details, setDetails] = useState(null)
  const signedSubject = summary?.recent.find(item => item.hash === commit)?.subject
  useEffect(() => {
    if (!commit) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    readBrowserGit({ repo, kind: 'commit', rev: commit }, { signal, localOnly: true })
      .then(data => {
        if (signal.aborted || data.repository.id !== repo || data.revision.commit !== commit) return
        setDetails({
          name: data.repository.name.trim(),
          subject: typeof data.details.message === 'string' ? data.details.message.trim().split(/\r?\n/, 1)[0] : '',
          files: data.files.length,
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [repo, commit])

  const name = gitRepositoryDisplayName(repo,
    repoName || details?.name || (post.parsed.type === 'git-repo' && post.parsed.name.trim()) || 'Repository ' + id.slice(0, 12))
  const repoDescription = typeof description === 'string' ? description.trim().split(/\r?\n/, 1)[0] : ''
  return <div className="min-w-0 space-y-2">
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <a className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-semibold underline-offset-4 hover:underline focus-visible:underline"
        href={repository} title={name + ' · ' + id}>
        <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
      </a>
      {ref && <span title={ref} className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground">
        <GitBranch aria-hidden="true" className="size-3 shrink-0" />
        <span className="truncate">{ref.slice('refs/heads/'.length)}</span>
      </span>}
      {post.gitPending && <span role="status" className="text-xs text-muted-foreground">Revision pending recovery</span>}
    </div>
    {!commit && repoDescription && <p className="line-clamp-1 break-words text-sm">{repoDescription}</p>}
    {commit && <GitCommitList repo={repo} commit={commit}
      subject={signedSubject || details?.subject || subject} summary={summary}
      files={details?.files} comparison={comparison} />}
  </div>
}

function GitCommitList({ repo, commit, subject, summary, files, comparison }) {
  const commits = [
    { hash: commit, subject },
    ...(summary?.recent.filter(item => item.hash !== commit) || []),
  ]
  const count = Math.max(summary?.count || 0, commits.length)
  const remaining = commits.slice(3)
  return <>
    <GitCommitRows repo={repo} commits={commits.slice(0, 3)} />
    {remaining.length > 0 && <details className="group text-sm">
      <summary className="cursor-pointer py-1 text-muted-foreground hover:text-foreground">
        <span className="group-open:hidden">Show {remaining.length} more {remaining.length === 1 ? 'commit' : 'commits'}</span>
        <span className="hidden group-open:inline">Show fewer commits</span>
      </summary>
      <div className="max-h-64 overflow-y-auto">
        <GitCommitRows repo={repo} commits={remaining} />
      </div>
    </details>}
    {(files !== undefined || count > 1) && <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {count > 1 && <span>{count} commits</span>}
      {files !== undefined && <span>{files} {files === 1 ? 'file' : 'files'} changed{count > 1 && ' in latest commit'}</span>}
      {comparison && count > 1 && <a className="underline underline-offset-4 hover:text-foreground" href={comparison}>Compare push</a>}
    </div>}
  </>
}

function GitCommitRows({ repo, commits }) {
  return <ul className="divide-y">
    {commits.map(({ hash, subject }) => <li key={hash} className="flex items-center gap-2 py-1.5 text-sm">
      <GitCommitHorizontal aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 line-clamp-2 break-words" title={subject || undefined}>{subject || 'Commit'}</span>
      <a href={gitHref({ repo, kind: 'commit', rev: hash })} title={hash}
        aria-label={'Open commit ' + hash} className="shrink-0 font-mono text-xs underline underline-offset-4">
        {hash.slice(0, 7)}
      </a>
    </li>)}
  </ul>
}
