import './git-feed.css'
import { ActivityPanel } from './ActivityPanel'
import { ReactionStrip } from './ReactionStrip'
import { human } from '../../shared/client/ui/format.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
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

export function PostCard({ replies = [], edits, profiles, activity, identity, quoted, onInteract, post, repoName, profile, replyContext, recipientContext, selected, versions, replyCount, branchExpanded, onToggleBranch, own, hidden, muted, blocked, onCompose, onModerate, composeDisabled, readOnly, openReaction, onReactionOpened, onChooseReaction, collapseBody = false }) {
  const [dialog, setDialog] = useState(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuTouch = useRef(null)
  // Radix opens on pointer-down. For touch/pen, wait for the native
  // click after release instead, so a vertical pan can cancel the tap.
  function menuPointerDown(event) {
    menuTouch.current = null
    if (event.pointerType === 'mouse') return
    event.preventDefault()
    if (event.isPrimary) menuTouch.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  function menuPointerMove(event) {
    const touch = menuTouch.current
    if (touch?.id === event.pointerId && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 10) {
      menuTouch.current = null
    }
  }
  function menuClick(event) {
    const touch = menuTouch.current
    menuTouch.current = null
    // A keyboard/assistive click has no pointer gesture. Radix handles
    // Enter/Space/ArrowDown itself and suppresses the native key click.
    if (touch || event.detail === 0) setMenuOpen(open => !open)
  }
  const historyTrigger = useRef(null)
  const [selectedEmoji, setSelectedEmoji] = useState(null)
  const { reactions = [], reposts = [], quotes = [] } = activity || {}
  const hasActivity = reactions.length || reposts.length || quotes.length || replies.length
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
  const visibleGit = !concealed && gitLinks
  const details = useGitDetails(visibleGit?.repo, visibleGit?.commit)
  const push = visibleGit && (git === 'Git push' || !git)
  const destination = visibleGit && <GitDestination post={post} links={gitLinks} repoName={repoName || details?.name} />
  return (
    <Card size="sm" className={selected ? "min-w-0 gap-2 ring-muted-foreground/40" : "min-w-0 gap-2"}>
      {!concealed && activity?.reposts?.length > 0 && <div className="px-3 text-xs text-muted-foreground">
        {authorName(activity.reposts[0])}{activity.reposts.length > 1 && ' and ' + (activity.reposts.length - 1) + ' more'} reposted
      </div>}
      <MessageAuthorHeader afterName={push ? <><span className="git-push-verb">pushed to</span>{destination}</> : undefined} name={author} href={permalinkHref(post.author)}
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
          : gitLinks ? <GitCardBody key={post.id + ':' + (gitLinks.commit || '')} post={post} links={gitLinks} details={details} push={push} destination={!push && destination} />
            : collapseBody ? <FeedPostBody body={latest.parsed.body} attachment={post.parsed} />
              : <PostBody body={latest.parsed.body} attachment={post.parsed} />}
        {!concealed && post.parsed.type === 'quote' && <a className="mt-2 block rounded-lg border p-3 text-sm hover:bg-muted" href={permalinkHref(post.parsed.target)}>
          {quoted ? <><strong>{authorName(quoted)}</strong><span className="line-clamp-3 whitespace-pre-wrap break-words">{quoted.parsed.body}</span></> : 'View original post'}
        </a>}
        {!concealed && <ReactionStrip profiles={profiles} onDetails={showActivity} {...{ post, activity, identity, readOnly, composeDisabled, onInteract }} />}
      </CardContent>
      <CardFooter className="social-actions flex justify-between bg-transparent px-2 py-0">
        {!concealed && <SocialActions onDetails={event => showActivity(event.currentTarget)} {...{ post, selected, identity, activity, onInteract, onCompose, composeDisabled, readOnly, replyCount, branchExpanded, onToggleBranch, openReaction, onReactionOpened, onChooseReaction }} />}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild onPointerDown={menuPointerDown} onPointerMove={menuPointerMove}
            onPointerCancel={() => { menuTouch.current = null }} onKeyDown={() => { menuTouch.current = null }} onClick={menuClick}>
            <Button variant="ghost" size="icon-sm" className={actionClass + ' card-menu-trigger' + (concealed ? ' ml-auto' : '')} aria-label="More message actions"><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!concealed && hasActivity > 0 && <DropdownMenuItem onSelect={() => showActivity(null)}>Post activity</DropdownMenuItem>}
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
        <DialogContent data-activity={dialog === 'activity' || undefined} className="min-w-0" onCloseAutoFocus={event => {
          const trigger = historyTrigger.current
          historyTrigger.current = null
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }} {...(dialog !== 'history' && { 'aria-describedby': undefined })}>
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
          {dialog === 'activity' && !concealed && <>
            <ActivityPanel {...{ activity, replies, profiles, edits }}
              initialEmoji={selectedEmoji} close={() => setDialog(null)} />
            {!identity && onChooseReaction && <Button onClick={() => {
              historyTrigger.current = null
              setDialog(null)
              onChooseReaction(post)
            }}>React — create a keypair</Button>}
          </>}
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

function useGitDetails(repo, commit) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!commit) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
    import('./local-git')
      .then(({ readBrowserGit }) => {
        signal.throwIfAborted()
        return readBrowserGit({ repo, kind: 'commit', rev: commit }, { signal, localOnly: true })
      })
      .then(data => {
        if (signal.aborted || data.repository.id !== repo || data.revision.commit !== commit) return
        setResult({
          repo, commit,
          name: data.repository.name.trim(),
          subject: typeof data.details.message === 'string' ? data.details.message.trim().split(/\r?\n/, 1)[0] : '',
          files: data.files.length,
        })
      })
      .catch(() => {})
    return () => controller.abort()
  }, [repo, commit])

  return result?.repo === repo && result?.commit === commit ? result : null
}

function GitDestination({ post, links, repoName }) {
  const { id, repo, repository, ref } = links
  const name = gitRepositoryDisplayName(repo,
    repoName || (post.parsed.type === 'git-repo' && post.parsed.name.trim()) || 'Repository ' + id.slice(0, 12))
  return <span className="git-destination">
      <a className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-semibold underline-offset-4 hover:underline focus-visible:underline"
        href={repository} title={name + ' · ' + id}>
        <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
      </a>
      {ref && <span title={ref} className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground">
        <GitBranch aria-hidden="true" className="size-3 shrink-0" />
        <span className="truncate">{ref.slice('refs/heads/'.length)}</span>
      </span>}
  </span>
}

function GitCardBody({ post, links, details, push, destination }) {
  const { repo, commit, ref, subject, comparison } = links
  const summary = post.gitSummary
  const signedSubject = summary?.recent.find(item => item.hash === commit)?.subject
  const description = post.parsed.description
  const repoDescription = typeof description === 'string' ? description.trim().split(/\r?\n/, 1)[0] : ''
  return <div className="git-feed-body">
    {destination}
    {post.gitPending && <span role="status" className="text-xs text-muted-foreground">Revision pending recovery</span>}
    {repoDescription && <p className="line-clamp-1 break-words text-sm">{repoDescription}</p>}
    {commit && <GitCommitList branch={ref?.replace(/^refs\/heads\//, '')} push={push} repo={repo} commit={commit}
      subject={signedSubject || details?.subject || subject} summary={summary}
      files={details?.files} comparison={comparison} />}
  </div>
}

function GitCommitList({ branch, push, repo, commit, subject, summary, files, comparison }) {
  const commits = [
    { hash: commit, subject: subject?.trim() || (push ? `Pushed ${commit.slice(0, 7)}${branch ? ' to ' + branch : ''}` : `Revision ${commit.slice(0, 7)}`) },
    ...(summary?.recent.filter(item => item.hash !== commit) || []),
  ]
  const count = Math.max(summary?.count || 0, commits.length)
  const remaining = commits.slice(3)
  return <div className={count > 1 ? 'git-feed-batch' : 'git-feed-single'}>
    {count > 1 && <div className="git-batch-heading">
      <strong>{count} commits</strong>
      {comparison && <a className="underline underline-offset-4" href={comparison}>Compare push</a>}
    </div>}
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
    {files !== undefined && <p className="git-file-count">{files} {files === 1 ? 'file' : 'files'} changed{count > 1 && ' in latest commit'}</p>}
  </div>
}

function GitCommitRows({ repo, commits }) {
  return <ul className="divide-y">
    {commits.map(({ hash, subject }) => <li key={hash} className="git-feed-row">
      <GitCommitHorizontal aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <a href={gitHref({ repo, kind: 'commit', rev: hash })} title={hash}
        className="git-feed-commit hover:underline underline-offset-4">
        <span className="min-w-0 line-clamp-2 break-words font-semibold">{subject || 'Commit ' + hash.slice(0, 7)}</span>
        <code className="shrink-0 text-xs text-muted-foreground">{hash.slice(0, 7)}</code>
      </a>
    </li>)}
  </ul>
}
