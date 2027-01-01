import { publicationCredits } from '../../shared/client/publication-credits.js'
import '../../shared/client/ui/git-feed.css'
import '../../shared/client/ui/repost-attribution.css'
import { ActivityPanel } from './ActivityPanel'
import { ReactionStrip } from './ReactionStrip'
import { human } from '../../shared/client/ui/format.js'
import { useId, useMemo, useRef, useState } from 'react'
import { copyText } from './copy-text'
import { gitHref } from './git-route.js'
import { ArrowRight, ChevronDown, ChevronRight, ChevronUp, CodeXml, Copy, Ellipsis, GitBranch, GitCommitHorizontal, Repeat2, ShieldCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { authorHref, authorName, permalinkHref, shortPublicKey } from './messages'
import { useGitFeedSummary } from './git-feed-summary'
import { gitRepositoryDisplayName, gitCardLinks, gitCardType, gitFeedRows } from './git-records'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { AuthorAvatar } from './AuthorAvatar'
import { directVideoHref, PostBody } from './PostBody'
import { ReplyContext } from './ReplyContext'
import { feedPostExcerpt } from './feed-post-excerpt'
import { attachmentDisplayBody, revisionMedia } from '../../shared/client/andfs.js'
import { SocialActions } from './SocialActions'

const actionClass = 'max-sm:px-1.5 text-muted-foreground hover:bg-accent focus-visible:bg-accent dark:hover:bg-accent'
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

export function PostCard({ replies = [], edits, profiles, activity, identity, quoted, onInteract, post, repoName, profile, replyContext, recipientContext, selected, versions, conflicts, contributors, textRevision, canEdit, onWriters, replyCount, branchExpanded, onToggleBranch, own, hidden, muted, blocked, onCompose, onModerate, composeDisabled, readOnly, openReaction, onReactionClosed, onChooseReaction, collapseBody = false, gitGroup }) {
  const [dialog, setDialog] = useState(null)
  const [gitExpanded, setGitExpanded] = useState(false)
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
  const media = useMemo(() => revisionMedia(post, versions), [post, versions])
  const originalDate = new Date(post.timestamp)
  const git = gitCardType(post.parsed)
  const gitLinks = gitCardLinks(git ? post : latest)
  const concealed = blocked || muted || hidden
  const reposter = !concealed && reposts[0]
  const visibleGit = !concealed && gitLinks
  const videoHref = !concealed && directVideoHref(media)
  const displayGitPost = useGitFeedSummary(post, Boolean(visibleGit))
  const push = visibleGit && (git === 'Git push' || !git)
  const destination = visibleGit && <GitDestination post={post} links={gitLinks} repoName={repoName || displayGitPost.gitRepoName} />
  // Feed/profile lists show pushes as two-line rows; the permalink and
  // thread keep the full card. Expanding a row reveals the full card
  // body, reactions, and social footer in place.
  const compactGit = Boolean(collapseBody && visibleGit && !selected && !replyContext
    && !activity?.reposts?.length)
  const gitRows = compactGit ? gitFeedRows(displayGitPost, gitCardLinks(displayGitPost) || gitLinks) : null
  const gitHead = gitRows?.commits[0]
  const groupClass = gitGroup
    ? ' git-group-' + (gitGroup.first ? 'first' : gitGroup.last ? 'last' : 'middle') : ''
  const footer = (
      <CardFooter className="social-actions flex justify-between bg-transparent px-2 py-0">
        {!concealed && <SocialActions onDetails={event => showActivity(event.currentTarget)} {...{ post, selected, identity, activity, onInteract, onCompose, composeDisabled, readOnly, replyCount, branchExpanded, onToggleBranch, openReaction, onReactionClosed, onChooseReaction }} />}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild onPointerDown={menuPointerDown} onPointerMove={menuPointerMove}
            onPointerCancel={() => { menuTouch.current = null }} onKeyDown={() => { menuTouch.current = null }} onClick={menuClick}>
            <Button variant="ghost" size="icon-sm" className={actionClass + ' card-menu-trigger' + (concealed ? ' ml-auto' : '')} aria-label="More message actions"><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!concealed && hasActivity > 0 && <DropdownMenuItem onSelect={() => showActivity(null)}>Post activity</DropdownMenuItem>}
            {canEdit && !git && !concealed && !readOnly && <DropdownMenuItem disabled={composeDisabled} onSelect={() => onCompose('edit', post, latest.parsed.body)}>Edit</DropdownMenuItem>}
            {own && !git && !concealed && !readOnly && <DropdownMenuItem disabled={composeDisabled} onSelect={onWriters}>Manage writers</DropdownMenuItem>}
            {!concealed && versions.length > 0 && !textRevision &&
              <DropdownMenuItem onSelect={() => setDialog('history')}>Edit history</DropdownMenuItem>}
            {videoHref && <DropdownMenuItem asChild>
              <a href={videoHref} target="_blank" rel="noopener noreferrer">Direct video link</a>
            </DropdownMenuItem>}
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
  )
  const dialogEl = (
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
            {dialog === 'history' && <DialogDescription className="sr-only">Signed versions and their writers.</DialogDescription>}
          </DialogHeader>
          {dialog === 'history' && (
            <ol className="max-h-[60vh] space-y-4 overflow-auto">
              {[...versions, post].map(version => (
                <li key={version.id} className="border-b pb-3">
                  <p className="text-sm text-muted-foreground"><time dateTime={new Date(version.timestamp).toISOString()} title={dateFormat.format(version.timestamp)}>{human(version.timestamp)}</time>{' · '}<a href={authorHref(version.author)}>{authorName(version)}</a>
                    {version === post && ' · Original'}{version.parsed.writers !== undefined && version !== post && ' · Writers updated'}{conflicts?.has(version.id) && ' · Conflicting save'}</p>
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
  )
  if (compactGit) {
    const commitHref = gitHead && gitHref({ repo: gitLinks.repo, kind: 'commit', rev: gitHead.hash })
    return (
      <Card size="sm" className={'git-compact-row min-w-0 gap-0' + groupClass + (selected ? ' ring-muted-foreground/40' : '')}>
        <div className="git-compact-lines">
          <div className="git-compact-line1">
            <AuthorAvatar name={author} image={profile?.image?.value ?? post.parsed.image}
              className="git-compact-avatar" fallbackClassName="text-xs" />
            <a className="git-compact-author" href={permalinkHref(post.author)}>{author}</a>
            <ArrowRight aria-label={git === 'Repository' ? 'repository' : 'published to'} className="git-push-verb size-3.5 shrink-0" />
            {destination}
            <span aria-hidden="true">·</span>
            <a className="git-compact-time" href={permalinkHref(post.id)}>
              <time dateTime={originalDate.toISOString()} title={dateFormat.format(originalDate)}>{human(post.timestamp)}</time>
            </a>
            {reactions.length > 0 && <span className="git-compact-reactions" aria-label="Reactions">
              {reactions.slice(0, 3).map(([emoji, rows]) =>
                <span key={emoji}>{emoji}{rows.length > 1 ? ' ' + rows.length : ''}</span>)}
            </span>}
            {replyCount > 0 && <span className="git-compact-reactions">{replyCount} {replyCount === 1 ? 'reply' : 'replies'}</span>}
            <button type="button" className="git-compact-expand" aria-expanded={gitExpanded}
              aria-label={gitExpanded ? 'Collapse push details' : 'Expand push details'}
              onClick={() => setGitExpanded(value => !value)}>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
          <div className="git-compact-line2">
            {gitHead && <span className="git-commit-icon" aria-hidden="true"><GitCommitHorizontal /></span>}
            {gitHead
              ? <a className="git-compact-subject" href={commitHref} title={gitHead.subject || 'View commit'}>{gitHead.subject || 'View commit'}</a>
              : displayGitPost.gitPending ? <span role="status" className="git-compact-subject text-muted-foreground">Revision pending recovery</span>
                : <a className="git-compact-subject" href={gitLinks.repository}>{(typeof post.parsed.description === 'string' && post.parsed.description.trim()) || 'View repository'}</a>}
            {displayGitPost.gitPending && gitHead
              ? <span role="status" className="git-compact-pending">pending recovery</span>
              : gitRows.count > 1 && <span className="git-compact-more">+{gitRows.count - 1} {gitRows.count === 2 ? 'commit' : 'commits'}</span>}
            {gitHead && <>
              <a className="git-compact-hash" href={commitHref} title="Open exact commit">{gitHead.hash.slice(0, 7)}</a>
              <a className="git-compact-diff" href={commitHref} aria-label={'View diff for commit ' + gitHead.hash}>Diff</a>
            </>}
          </div>
        </div>
        {gitExpanded && <>
          <CardContent className="git-compact-expanded">
            <GitCardBody key={post.id + ':' + (gitLinks.commit || '')} post={displayGitPost}
              links={gitCardLinks(displayGitPost) || gitLinks} />
            <ReactionStrip profiles={profiles} onDetails={showActivity} {...{ post, activity, identity, readOnly, composeDisabled, onInteract }} />
          </CardContent>
          {footer}
        </>}
        {dialogEl}
      </Card>
    )
  }
  return (
    <Card size="sm" className={selected ? "min-w-0 gap-2 ring-muted-foreground/40" : "min-w-0 gap-2"}>
      {reposter && <div className="repost-attribution px-(--card-spacing)">
        <span className="repost-attribution-icon"><Repeat2 aria-hidden="true" /></span>
        <span><a href={authorHref(reposter.author)}>{profiles?.get(reposter.author)?.name?.value || authorName(reposter)}</a>
          {reposts.length > 1 && ' and ' + (reposts.length - 1) + ' more'} reposted</span>
      </div>}
      <MessageAuthorHeader afterName={push ? <><ArrowRight aria-label="pushed to" className="git-push-verb size-3.5 shrink-0" />{destination}</> : undefined} name={author} href={permalinkHref(post.author)}
        image={concealed ? undefined : profile?.image?.value ?? post.parsed.image}
        collaborators={!concealed && contributors?.map(key => ({ key, name: profiles?.get(key)?.name?.value || shortPublicKey(key), href: permalinkHref(key) }))}
        credits={!concealed && publicationCredits(post).map(({ author, name }) => ({ key: author, name, href: permalinkHref(author) }))}
        aside={!concealed && replyContext
          ? <ReplyContext context={replyContext} className="reply-context-header" /> : undefined}>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          <a href={permalinkHref(post.id)} className="hover:underline focus-visible:underline">
            <time dateTime={originalDate.toISOString()} title={dateFormat.format(originalDate)}>
              {human(post.timestamp)}
            </time>
          </a>
          {textRevision && (
            <>
              <span aria-hidden="true">·</span>
              {concealed ? <span>edit</span> : (
                <button type="button" aria-haspopup="dialog"
                  aria-label="Edit history" title={textRevision.author === post.author ? 'Edit history' : 'Edited by ' + authorName(textRevision)}
                  className="cursor-pointer text-left underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:decoration-solid"
                  onClick={event => {
                    historyTrigger.current = event.currentTarget
                    setDialog('history')
                  }}>
                  Edited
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
          : gitLinks ? <GitCardBody key={post.id + ':' + (gitLinks.commit || '')} post={displayGitPost} links={displayGitPost === post ? gitLinks : gitCardLinks(displayGitPost) || gitLinks} destination={!push && destination} />
            : collapseBody ? <FeedPostBody body={latest.parsed.body} attachment={media} />
              : <PostBody body={latest.parsed.body} attachment={media} />}
        {!concealed && post.parsed.type === 'quote' && <a className="mt-2 block rounded-lg border p-3 text-sm hover:bg-muted" href={permalinkHref(post.parsed.target)}>
          {quoted ? <><strong>{authorName(quoted)}</strong><span className="line-clamp-3 whitespace-pre-wrap break-words">{quoted.parsed.body}</span></> : 'View original post'}
        </a>}
        {!concealed && <ReactionStrip profiles={profiles} onDetails={showActivity} {...{ post, activity, identity, readOnly, composeDisabled, onInteract }} />}
      </CardContent>
      {footer}
      {dialogEl}
    </Card>
  )
}

function FeedPostBody({ body, attachment }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const excerpt = useMemo(() => feedPostExcerpt(attachmentDisplayBody({ ...attachment, body }), {
    preserveMediaOrder: Boolean(attachment?.media_inline),
  }), [body, attachment])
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

function GitDestination({ post, links, repoName }) {
  const { id, repo, repository, ref } = links
  const name = gitRepositoryDisplayName(repo,
    repoName || (post.parsed.type === 'git-repo' && post.parsed.name.trim()) || 'Repository ' + id.slice(0, 12))
  return <span className="git-destination">
      <a className="inline-flex min-w-0 max-w-full items-center gap-1.5 font-semibold underline-offset-4 hover:underline focus-visible:underline"
        href={repository} title={name + ' · ' + id}>
        <span className="truncate">{name}</span>
      </a>
      {ref && <span title={ref} className="git-branch">
        <GitBranch aria-hidden="true" />
        <span>{ref.slice('refs/heads/'.length)}</span>
      </span>}
  </span>
}

function GitCardBody({ post, links, destination }) {
  const { repo, commit, comparison } = links
  const description = post.parsed.description
  const repoDescription = typeof description === 'string' ? description.trim().split(/\r?\n/, 1)[0] : ''
  const { commits, count } = gitFeedRows(post, links)
  const remaining = commits.slice(3)
  return <div className="git-feed-body">
    {destination}
    {post.gitPending && <span role="status" className="text-xs text-muted-foreground">Revision pending recovery</span>}
    {repoDescription && <p className="line-clamp-1 break-words text-sm">{repoDescription}</p>}
    {commit && <div className="git-commit-list">
      {count > 1 && <div className="git-batch-heading">
        <strong>{count} commits</strong>
        {comparison && <a className="underline underline-offset-4" href={comparison}>Compare push</a>}
      </div>}
      <GitCommitRows repo={repo} commits={commits.slice(0, 3)} />
      {remaining.length > 0 && <details className="git-more text-sm">
        <summary className="cursor-pointer py-1 text-muted-foreground hover:text-foreground">
          <span className="git-more-label">Show {remaining.length} more</span>
          <span className="git-fewer-label">Show fewer commits</span>
        </summary>
        <div className="max-h-64 overflow-y-auto">
          <GitCommitRows repo={repo} commits={remaining} />
        </div>
      </details>}
    </div>}
  </div>
}

function GitCommitRows({ repo, commits }) {
  async function copyHash(hash) {
    if (!await copyText(hash, 'Commit hash copied')) window.prompt('Copy commit hash', hash)
  }
  return <ul className="git-commit-rows">
    {commits.map(({ hash, subject }) => {
      const href = gitHref({ repo, kind: 'commit', rev: hash })
      return <li key={hash} className="git-feed-row">
        <GitCommitHorizontal aria-hidden="true" className="git-commit-icon" />
        <a href={href} className="git-feed-commit" title="Open exact commit">
          <span>{subject || 'View commit'}</span>
        </a>
        <span className="git-commit-actions">
          <button type="button" className="git-commit-action git-commit-hash"
            onClick={() => void copyHash(hash)} title="Copy full commit hash" aria-label={'Copy full commit hash ' + hash}>
            <code>{hash.slice(0, 7)}</code><Copy aria-hidden="true" />
          </button>
          <a href={href} className="git-commit-action" title="View commit diff" aria-label={'View diff for commit ' + hash}>
            <CodeXml aria-hidden="true" /><span>Diff</span>
          </a>
        </span>
      </li>
    })}
  </ul>
}
