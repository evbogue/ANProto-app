import { revisionMedia } from '../../shared/client/andfs.js'
import { canEditDocument, writerLimit } from '../../shared/client/document-revisions.js'
import { useActivity } from './hooks/use-activity'
import { recordEmoji } from './emoji-history'
import { PostActivity } from './PostActivity'
import { FeedTabs } from './FeedTabs'
import { countThreadReplies } from '../../shared/client/thread-count.js'
import { isOperation } from '../../shared/client/interactions.js'
import { offerFirstPostNotifications } from './PostNotifications'
import { isFirstConfirmedPost } from './first-post-notifications.js'
import { additionalTipSources } from './peer-connections'
import { useFollows } from './hooks/use-follows'
import { ChoosePerson } from './ChoosePerson'
import { ChoosePeople, FollowButton } from './Following'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, Eye, KeyRound, MessagesSquare, Send, Trash2, UserPlus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { MentionProfilePreview } from './MentionProfilePreview'
import { MentionTextarea } from './MentionTextarea'
import { FocusedWriting } from './FocusedWriting'
import { ComposerAction } from './ComposerAction'
import { usePostPages } from './hooks/use-post-pages'
import { useThreadAnchor } from './hooks/use-thread-anchor'
import { useOlderProfilePosts } from './hooks/use-older-profile-posts'
import { usePreference } from './hooks/use-preview-state'
import { clearComposerDraft, findComposerDraft, markComposerDraftPublished, newComposerDraft, readComposerDraft, saveComposerDraft } from './composer-drafts'
import { archivePendingGit, createSiteFeedSync, hostedPreview as hosted, isFeedRecord, pendingPost, publishPost, publishProfile, readLocalPost, readLocalProfile, readPendingPublication, retryPost, watchUploads } from './social'
import { formatBytes } from '../../shared/client/ui/format.js'

import { authorHref, authorName, collectThread, indexMessages, replyParentId, socialHref, socialRoute } from './messages'
import { DraftAttachmentsPreview, MediaAttachments, MediaPicker } from './MediaAttachments'
import { HelpPopover } from './HelpPopover'
import { MessageAuthorHeader } from './MessageAuthorHeader'
import { PostBody } from './PostBody'
import { draftMediaLayout } from './draft-media-layout.js'
import { PostCard } from './PostCard'
import { ReplyContext } from './ReplyContext'
import { replyExcerpt, parentChangedSinceReply } from './reply-preview.js'
import { VirtualPosts } from './VirtualPosts'
import { useBootstrapTimeline } from './sync/use-bootstrap-timeline'
import { bootstrapAuthor } from './bootstrap-author'
import { isDeletedPost } from './deleted-posts'
import { gitCardType, gitPushGroups, gitRepositoryId } from './git-records'
import { EditAuthorProfile } from './EditAuthorProfile'
import { ProfileEditorButton, InlineProfileEditor } from './InlineProfileEditor'
import { AuthorProfile } from './AuthorProfile'
import { isProfileUpdate } from '../../shared/client/ui/profile-update.js'
import { isMessageHash } from '../../shared/client/protocol.js'
import { mergeAuthorProfile } from '../../shared/client/author-profiles.js'
import { getQueueStatusSnapshot, subscribeQueueStatus } from '../../shared/network_queue.js'
import { announcePeerPost, loadOlderProfileBatch, loadVerifiedRecord, peerPostsSnapshot, recentPeerFeedReady, olderPeerPostIds, requestHash, saveFirstPage, startPeerSync, subscribePeerPosts, subscribePeerRequest } from './peer-sync'

const feedPollInterval = 10000
const feedReconnectDelays = [500, 1500]

function isFeedConnectionError(error) {
  return error?.name === 'TimeoutError' || (error instanceof TypeError &&
    /failed to fetch|networkerror|load failed|network request failed|dynamically imported module|importing a module script failed/i.test(error.message))
}
const homeFeedDays = 30
const homeFeedMaxAge = homeFeedDays * 24 * 60 * 60 * 1000

const recordSyncMode = document.querySelector('meta[name="anproto-record-sync"]')?.content
const headsOnly = recordSyncMode === 'heads'
const emptyPosts = []
const emptyThread = { rows: [], path: new Set() }
const newestFirst = (a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id)

function usePageablePosts({ searching, activity, posts, edits, blocked, needle, routeKind, recentReady, followingAuthors, localIds, authorBlocked, authorPosts, bootstrapRecords }) {
  const [homeCutoff, setHomeCutoff] = useState(() => Date.now() - homeFeedMaxAge)
  useEffect(() => {
    if (routeKind) return
    const updateCutoff = () => setHomeCutoff(Date.now() - homeFeedMaxAge)
    updateCutoff()
    const timer = setInterval(updateCutoff, 60_000)
    return () => clearInterval(timer)
  }, [routeKind])

  return useMemo(() => {
    if (searching) return posts.filter(post => {
      const latest = edits.get(post.id)?.[0] || post
      return !blocked(post.author) && latest.content.toUpperCase().includes(needle)
    })
    if (!routeKind) {
      const reposted = post => activity.get(post.id)?.reposts.some(row => row.timestamp >= homeCutoff &&
        (!followingAuthors || followingAuthors.has(row.author)) && (!bootstrapRecords || bootstrapRecords.has(row.id)))
      if (bootstrapRecords) return posts.filter(post => !blocked(post.author)
        && (bootstrapRecords.has(post.id) || localIds.has(post.id) || reposted(post)))
      return posts.filter(post => !blocked(post.author) && (reposted(post) ||
        (post.timestamp >= homeCutoff && (recentReady || localIds.has(post.id)) && (!followingAuthors || followingAuthors.has(post.author)))))
    }
    return routeKind === 'author' && !authorBlocked ? authorPosts : emptyPosts
  }, [searching, activity, posts, edits, blocked, needle, routeKind, homeCutoff, recentReady, followingAuthors, localIds, authorBlocked, authorPosts, bootstrapRecords])
}

function useVirtualPage({ target, threadRows, visiblePage, blocked, sentReplies, searching, byId }) {
  return useMemo(() => {
    const visiblePosts = target ? threadRows.map(row => row.post) : visiblePage
    const visibleIds = new Set(visiblePosts.filter(post => post && !blocked(post.author)).map(post => post.id))
    const threadIds = target ? new Set(visiblePosts.map(post => post.id)) : null
    const placedInline = new Set()
    const repliesByParent = new Map()
    for (const reply of sentReplies) {
      if (searching) break
      const parentId = replyParentId(reply)
      if (!visibleIds.has(parentId) || blocked(reply.author)
          || (target && (visibleIds.has(reply.id) || threadIds.has(parentId)))) continue
      const replies = repliesByParent.get(parentId) || []
      replies.push(byId.get(reply.id))
      repliesByParent.set(parentId, replies)
      placedInline.add(reply.id)
      visibleIds.add(reply.id)
    }
    const virtualPage = placedInline.size ? visiblePage.filter(post => !placedInline.has(post.id)) : visiblePage
    return { virtualPage, visibleIds, repliesByParent }
  }, [target, threadRows, visiblePage, blocked, sentReplies, searching, byId])
}

export function Feed({ siteApp, readOnly, deferFeedSync, active, view, setView, hash, name, onNameChange, identity, onIdentityChange, onOwnProfileChange, onProfilesChange, onPeopleActivityChange, draft, setDraft, postDraftKey, closePostDraft, onShareDraft, composer, onChooseKey, onPrivateReady, reactionTarget, onReactionClosed, onChooseReaction, composerOpen, setComposerOpen, composeTrigger, onInlineComposingChange, deletedDraftKey, resumeComposition, onResumeComposition }) {
  const [draftAttachments, setDraftAttachments] = useState([])
  const draftMediaInput = useRef(null)
  const actionMediaInput = useRef(null)
  const profileHeading = useRef(null)
  const [feed, setFeed] = useState(() => ({ posts: [], authors: new Set() }))
  const [busy, setBusy] = useState(null)
  const [pending, setPending] = useState(null)
  const [notice, setNotice] = useState(null)
  const [expandedBranches, setExpandedBranches] = useState(() => new Set())
  const [localPost, setLocalPost] = useState(null)
  const [sentPosts, setSentPosts] = useState([])
  const [localProfile, setLocalProfile] = useState(null)
  const [sentReplies, setSentReplies] = useState([])
  const [feedError, setFeedError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [profileEdit, setProfileEdit] = useState(null)
  const profileDrafts = useRef(new Map())
  const [profileSaveStatus, setProfileSaveStatus] = useState(null)
  const storeProfileDraft = useCallback((author, draft) => {
    profileDrafts.current.set(author, draft)
  }, [])
  useEffect(() => {
    if (!profileSaveStatus) return
    const timer = setTimeout(() => setProfileSaveStatus(null), 6000)
    return () => clearTimeout(timer)
  }, [profileSaveStatus])
  const [draftWriters, setDraftWriters] = useState([])
  const postDraftRevision = useRef(null)
  useEffect(() => {
    let current = true
    postDraftRevision.current = null
    setDraftAttachments([])
    setDraftWriters([])
    if (!postDraftKey) return
    readComposerDraft(postDraftKey).then(saved => {
      if (!current || !saved || postDraftRevision.current) return
      postDraftRevision.current = saved.revision
      setDraftAttachments(saved.attachments || [])
      setDraftWriters(saved.writers || [])
    }).catch(() => toast.error('Could not restore draft attachments.'))
    return () => { current = false }
  }, [postDraftKey, identity])
  function savePostDraft(attachments, writers, body = draft) {
    const revision = crypto.randomUUID()
    postDraftRevision.current = revision
    setDraftAttachments(attachments)
    setDraftWriters(writers)
    setDraft(body, { attachments, writers, revision })
  }

  const [writerPicker, setWriterPicker] = useState(null)
  const [review, setReview] = useState(null)
  const reviewHeading = useRef(null)
  const [openComposition, setComposition] = useState(null)
  const composition = openComposition?.identity === identity ? openComposition : null
  useEffect(() => {
    if (deletedDraftKey && composition?.key === deletedDraftKey) setComposition(null)
  }, [deletedDraftKey, composition?.key])
  useEffect(() => {
    onInlineComposingChange?.(Boolean(composition))
    return () => onInlineComposingChange?.(false)
  }, [composition, onInlineComposingChange])
  const { follows, choose } = useFollows(identity)
  const following = view === 'Following'
  const followingAuthors = useMemo(() => following || headsOnly ? new Set(identity ? [identity, ...follows] : follows) : null, [following, identity, follows])
  const [policy, setPolicy] = usePreference('message-moderation', '{}')
  const actionField = useRef(null)
  const replyTrigger = useRef(null)
  const sentReply = useRef(null)
  const peerPosts = useSyncExternalStore(subscribePeerPosts, peerPostsSnapshot)
  const recentReady = useSyncExternalStore(subscribePeerPosts, recentPeerFeedReady)
  const [lookup, setLookup] = useState(null)
  const [online, setOnline] = useState(false)

  const firstPageAuthors = useRef(null)
  useLayoutEffect(() => {
    firstPageAuthors.current = hash ? null : followingAuthors
  }, [followingAuthors, hash])

  useEffect(() => {
    void startPeerSync(() => firstPageAuthors.current).catch(() => {})
    const update = ({ wsReady, gossipReady }) => setOnline(wsReady || gossipReady)
    update(getQueueStatusSnapshot())
    return subscribeQueueStatus(update)
  }, [])
  const moderation = useMemo(() => JSON.parse(policy), [policy])
  const blocked = useCallback(author => moderation.blocked?.includes(author), [moderation])
  const bootstrapping = Boolean(bootstrapAuthor && !hash && !following && !blocked(bootstrapAuthor))
  const bootstrap = useBootstrapTimeline({ active: active && bootstrapping, blocked, muted: moderation.muted, peerPosts })
  const messages = useMemo(() => {
    const byId = new Map(feed.posts.map(post => [post.id, post]))
    for (const post of peerPosts) {
      if (isFeedRecord(post.parsed)) {
        const previous = byId.get(post.id)
        if (!previous) byId.set(post.id, post)
        else if (!previous.gitSummary && post.gitSummary) byId.set(post.id, { ...previous, gitSummary: post.gitSummary, gitBase: post.gitBase, gitEvidence: post.gitEvidence })
      }
    }
    for (const [id, post] of bootstrap.records) {
      if (!byId.has(id) && isFeedRecord(post.parsed)) byId.set(id, post)
    }
    const local = [...sentPosts, ...sentReplies].filter(post => !byId.has(post.id))
    if (localPost && isFeedRecord(localPost.parsed) && !byId.has(localPost.id) && !local.some(post => post.id === localPost.id)) local.push(localPost)
    // The site and peer snapshots are already ordered. Sort only when
    // combining sources that can insert records into that order.
    const archived = [...byId.values()]
    if (bootstrap.records.size || (feed.posts.length && peerPosts.length)) archived.sort(newestFirst)
    // Keep newly staged cards ahead of remote arrivals and dedupe when synced.
    return indexMessages([...local.sort(newestFirst), ...archived],
      row => blocked(row.author) || moderation.muted?.includes(row.author) || moderation.hidden?.includes(row.id))
  }, [feed.posts, localPost, peerPosts, sentPosts, sentReplies, bootstrap.records, blocked, moderation])
  const latestActivity = useMemo(() => {
    const activity = new Map()
    for (const { author, id, timestamp } of messages.posts) {
      if (blocked(author) || moderation.muted?.includes(author) || moderation.hidden?.includes(id)) continue
      if (timestamp > (activity.get(author) ?? 0)) activity.set(author, timestamp)
    }
    return activity
  }, [messages.posts, blocked, moderation])
  useEffect(() => { onPeopleActivityChange(latestActivity) }, [latestActivity, onPeopleActivityChange])
  const authors = useMemo(() => new Set([...feed.authors, ...peerPosts.map(post => post.author)]), [feed.authors, peerPosts])
  const profiles = useMemo(() => {
    const merged = new Map(feed.profiles)
    if (!feed.profiles) for (const post of feed.posts) mergeAuthorProfile(merged, post)
    for (const post of peerPosts) mergeAuthorProfile(merged, post)
    for (const post of bootstrap.records.values()) mergeAuthorProfile(merged, post)
    if (localPost) mergeAuthorProfile(merged, localPost)
    if (identity && localProfile?.author === identity) mergeAuthorProfile(merged, localProfile)
    return merged
  }, [feed.profiles, feed.posts, peerPosts, localPost, localProfile, identity, bootstrap.records])
  const ownProfile = profiles.get(identity)
  const ownPhoto = ownProfile?.image?.value
  const ownName = ownProfile?.name?.value
  useEffect(() => {
    onOwnProfileChange({ identity, photo: ownPhoto, name: ownName })
  }, [identity, ownPhoto, ownName, onOwnProfileChange])
  useEffect(() => { onProfilesChange?.(profiles) }, [profiles, onProfilesChange])
  const route = socialRoute(hash, messages, authors, identity)
  const target = route?.kind === 'message' ? messages.byId.get(route.id) : null
  const tipAuthors = useRef([])
  const initialLookup = useRef(null)
  useLayoutEffect(() => {
    initialLookup.current = route?.id && ['author', 'message', 'unknown'].includes(route.kind)
      ? { id: route.id, kind: route.kind } : null
    const currentAuthor = route?.kind === 'author' ? route.id : target?.author
    tipAuthors.current = [currentAuthor, ...(headsOnly ? [identity] : []), ...follows].filter(author => isMessageHash(author) && !blocked(author))
  }, [route?.kind, route?.id, target?.author, identity, follows, blocked])
  const selectedPost = useThreadAnchor(active ? target?.id : undefined)
  const { rows: threadRows, path: threadPath, boundaryId } = target
    ? collectThread(target, messages.byId, expandedBranches, visibleReplies, concealedPost)
    : emptyThread
  const threadRoot = threadRows[0]?.post
  const threadPostCount = threadRoot ? totalReplies(threadRoot) + 1 : 0
  const boundary = messages.byId.get(boundaryId)
  const threadIds = new Set(threadRows.map(row => row.post.id))
  const authorPosts = useMemo(() => {
    if (route?.kind !== 'author') return emptyPosts
    const own = messages.byAuthor.get(route.id) || emptyPosts
    const reposts = messages.posts.filter(row => row.author !== route.id && !blocked(row.author)
      && messages.activity.get(row.id)?.reposts.some(event => event.author === route.id))
    return [...own, ...reposts].sort(newestFirst)
  }, [messages, route?.kind, route?.id, blocked])
  const profile = route?.kind === 'author' ? profiles.get(route.id) : null
  const profileName = profile?.name?.value || (route?.id === identity && name.trim()) ||
    (authorPosts[0] ? authorName(authorPosts[0]) : route?.id?.slice(0, 12))
  const ownProfilePage = route?.kind === 'author' && route.id === identity && !blocked(route.id)
  const editingProfile = ownProfilePage && profileEdit?.id === identity
  const profileMessage = route?.kind === 'author' && composition?.recipient === route.id && !blocked(route.id)
  const missingId = route?.id && (route.kind === 'author'
    ? !blocked(route.id) && route.id !== identity && !authors.has(route.id) && !authorPosts.length
    : !target) ? route.id : null
  const missingParent = boundaryId && !boundary && !moderation.hidden?.includes(boundaryId) ? boundaryId : null

  useEffect(() => {
    if (!missingId) return
    let sent = false
    const stop = subscribePeerRequest(missingId, ({ state }) => {
      if (state === 'requested' || state === 'queued') sent = true
      setLookup({ id: missingId, state: state === 'idle' && sent ? 'timeout' : state })
    })
    void requestHash(missingId, { exact: route?.kind !== 'author' }).catch(() => setLookup({ id: missingId, state: 'error' }))
    return stop
  }, [missingId, route?.kind])

  useEffect(() => {
    if (missingParent) void requestHash(missingParent, { exact: true }).catch(() => {})
  }, [missingParent])

  function retryLookup() {
    setLookup({ id: missingId, state: 'queued' })
    void requestHash(missingId, { retry: true, exact: route?.kind !== 'author' })
      .catch(() => setLookup({ id: missingId, state: 'error' }))
  }

  const latestReply = sentReplies.at(-1)
  const showingActivity = route?.kind === 'activity'
  const inbox = useActivity(messages, identity, moderation, showingActivity, !readOnly)
  const searching = route?.kind === 'search'
  const needle = searching ? route.query.toUpperCase() : ''
  const pagedView = searching ? hash : !route ? (bootstrapping ? 'bootstrap' : following ? 'following:' + identity : 'feed') : route.kind === 'author' ? 'author:' + route.id : null
  const routeKind = route?.kind
  const authorBlocked = routeKind === 'author' && blocked(route.id)
  const { posts, edits, byId } = messages
  const localIds = useMemo(() => new Set([...sentPosts, ...sentReplies].map(post => post.id).concat(localPost?.id || [])), [sentPosts, sentReplies, localPost])
  const pageablePosts = usePageablePosts({
    searching, activity: messages.activity, posts, edits, blocked, needle, routeKind, recentReady: headsOnly ? loaded : recentReady, followingAuthors, localIds, authorBlocked, authorPosts,
    bootstrapRecords: bootstrapping ? bootstrap.records : null,
  })
  const { posts: visiblePage, pendingCount, hasMore, sentinel, loadMore, showNewPosts } =
    usePostPages(pageablePosts, { view: pagedView, active, localIds })
  const olderAuthor = active && routeKind === 'author' && !authorBlocked ? route.id : null
  const olderFrontier = olderAuthor && !hasMore ? olderPeerPostIds(olderAuthor).join(',') : ''
  const olderSentinel = useOlderProfilePosts(olderAuthor, olderFrontier, { online, loadBatch: loadOlderProfileBatch })
  const showFeedError = Boolean(feedError && (feedError.connection ||
    (!pageablePosts.length && !target && !authorPosts.length)))
  const { virtualPage, visibleIds, repliesByParent } = useVirtualPage({
    target, threadRows, visiblePage, blocked, sentReplies, searching, byId,
  })
  const gitGroups = useMemo(() => gitPushGroups(virtualPage), [virtualPage])
  const statusTarget = pending?.postId || notice?.postId
  const inlineStatus = statusTarget && visibleIds.has(statusTarget)

  useEffect(() => {
    if (latestReply) sentReply.current?.scrollIntoView({ block: 'nearest' })
  }, [latestReply])

  function beginComposition(kind, post, value, event, recipient, resumeKey) {
    const resuming = Boolean(resumeKey)
    if (readOnly || busy || pending !== false || identity === undefined) return
    replyTrigger.current = event?.currentTarget || null
    const target = post?.id || recipient
    const key = resumeKey || newComposerDraft(identity, kind, target)
    if (composition?.key !== key) {
      const token = Symbol()
      // Pin what the reply action was opened on, not a later edit during typing.
      const replyRevision = kind === 'reply' || kind === 'quote' ? messages.edits.get(post.id)?.[0]?.id || post.id : undefined
      const document = kind === 'edit' ? messages.documents.get(post.id) : undefined
      const editBase = kind === 'edit' ? document?.current?.id || post.id : undefined
      const writerGrant = document?.policy?.id
      const open = () => {
        setComposition({ key, token, identity, kind, post, recipient, replyRevision, editBase, writerGrant, writers: [], body: value, attachments: [], loading: true, resuming })
        setNotice(null)
      }
      // Mount the field during a direct tap so mobile browsers can open the keyboard.
      if (resuming) open()
      else flushSync(open)
      const savedDraft = resumeKey ? readComposerDraft(key) : findComposerDraft(identity, kind, target)
      savedDraft.then(saved => {
        setComposition(current => current?.token === token
          ? { ...current, ...saved, attachments: saved?.attachments || [], loading: false } : current)
      }).catch(() => {
        setComposition(current => current?.token === token
          ? { ...current, loading: false, draftError: 'Could not restore this draft.' } : current)
      })
    }
    if (!resuming) {
      actionField.current?.focus({ preventScroll: true })
      actionField.current?.scrollIntoView({ block: 'nearest' })
    }
  }

  useEffect(() => {
    if (!composition?.resuming || composition.loading) return
    actionField.current?.focus({ preventScroll: true })
    actionField.current?.scrollIntoView({ block: 'nearest' })
  }, [composition?.token, composition?.loading, composition?.resuming])

  useEffect(() => {
    if (!resumeComposition || readOnly || !active || busy || pending !== false || identity === undefined) return
    const { kind, target } = resumeComposition
    if (kind === 'message' && route?.kind === 'author' && route.id === target) {
      beginComposition(kind, null, '', undefined, target, resumeComposition.key)
    } else if (route?.kind === 'message' && route.id === target && byId.has(target)) {
      const post = byId.get(target)
      beginComposition(kind, post, kind === 'edit' ? post.parsed.body : '', undefined, undefined, resumeComposition.key)
    } else return
    onResumeComposition(null)
  }, [resumeComposition, readOnly, active, busy, pending, identity, route?.kind, route?.id, byId])

  function updateComposition(context, changes) {
    const { body, attachments, writers } = { ...context, ...changes }
    const revision = crypto.randomUUID()
    setComposition({ ...context, body, attachments, writers, revision, draftError: null })
    saveComposerDraft(context.key, { body, attachments, revision, writers,
      ...(context.editBase && { editBase: context.editBase, writerGrant: context.writerGrant }),
      ...(context.replyRevision && { replyRevision: context.replyRevision }),
    }).catch(() => {
      setComposition(current => current?.revision === revision
        ? { ...current, draftError: 'Could not save this draft on this device.' } : current)
    })
  }

  function cancelComposition() {
    setComposition(null)
    setNotice(null)
    replyTrigger.current?.focus({ preventScroll: true })
  }

  async function discardComposition(context) {
    try {
      await clearComposerDraft(context.key, context.revision)
      setComposition(current => current?.revision === context.revision &&
        current?.token === context.token ? null : current)
      replyTrigger.current?.focus({ preventScroll: true })
    } catch {
      setComposition(current => current?.token === context.token
        ? { ...current, draftError: 'Could not discard this draft.' } : current)
    }
  }

  function toggleModeration(kind, key) {
    const values = new Set(moderation[kind])
    if (values.has(key)) values.delete(key)
    else values.add(key)
    setPolicy(JSON.stringify({ ...moderation, [kind]: [...values] }))
  }

  function concealedPost(post) {
    return blocked(post.author) || moderation.muted?.includes(post.author) || moderation.hidden?.includes(post.id)
  }

  function totalReplies(post) {
    return countThreadReplies(post, visibleReplies, concealedPost)
  }

  function visibleReplies(post) {
    return (messages.replies.get(post.id) || []).filter(reply => reply.id !== post.id && !blocked(reply.author))
  }

  function activityReplies(replies) {
    return replies.filter(row => !moderation.muted?.includes(row.author) && !moderation.hidden?.includes(row.id))
  }

  function toggleBranch(id) {
    setExpandedBranches(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function getReplyContext(id, revision, fallbackParent) {
    if (!id) return null
    const parentPost = messages.byId.get(id) || fallbackParent
    const parentHidden = parentPost && (blocked(parentPost.author) || moderation.muted?.includes(parentPost.author)
      || moderation.hidden?.includes(id))
    const visibleParent = parentPost && !parentHidden
    const parentEdits = visibleParent ? messages.edits.get(id) : undefined
    const parentEdit = parentEdits?.[0]
    return {
      id,
      author: visibleParent ? profiles.get(parentPost.author)?.name?.value || authorName(parentPost) : null,
      image: visibleParent ? profiles.get(parentPost.author)?.image?.value ?? parentPost.parsed.image : null,
      excerpt: visibleParent ? replyExcerpt(parentPost, parentEdit || parentPost) : '',
      parentEdited: Boolean(parentEdit),
      parentChanged: visibleParent && parentChangedSinceReply(revision, parentPost, parentEdits),
    }
  }

  function renderPost(post, { showParent = true, selected = false, includeSentReplies = true, gitGroup } = {}) {
    const replies = visibleReplies(post)
    const repository = messages.byId.get(gitRepositoryId(post))
    const repoName = gitCardType(repository?.parsed) === 'Repository' ? repository.parsed.name.trim() : undefined
    const replyContext = showParent && getReplyContext(replyParentId(post), post.parsed.replyRevision)
    const original = messages.byId.get(post.parsed.target)
    const quoted = original && !blocked(original.author) && !moderation.muted?.includes(original.author)
      && !moderation.hidden?.includes(original.id) ? messages.edits.get(original.id)?.[0] || original : null
    const recipient = !replyParentId(post) && post.parsed.replyto
    const recipientContext = isMessageHash(recipient) && !blocked(recipient) && {
      id: recipient,
      name: profiles.get(recipient)?.name?.value || recipient.slice(0, 12),
    }
    return (
      <Fragment key={post.id}>
        <PostCard profiles={profiles} post={post} activity={messages.activity.get(post.id)} identity={identity} quoted={quoted} onInteract={interact} repoName={repoName} profile={profiles.get(post.author)} replyContext={replyContext} recipientContext={recipientContext} selected={selected} own={post.author === identity}
          collapseBody={routeKind !== 'message'}
          versions={messages.edits.get(post.id) || []}
          conflicts={messages.documents.get(post.id)?.conflicts}
          contributors={messages.documents.get(post.id)?.contributors}
          textRevision={messages.documents.get(post.id)?.textRevision}
          canEdit={canEditDocument(post, messages.documents.get(post.id)?.policy, identity)}
          onWriters={() => openWriterPicker({ post })}
          replyCount={post.id === threadRoot?.id ? threadPostCount - 1
            : replyParentId(post) ? replies.length : totalReplies(post)} edits={messages.edits}
          replies={activityReplies(replies)}
          branchExpanded={expandedBranches.has(post.id)}
          onToggleBranch={threadIds.has(post.id) && !threadPath.has(post.id) ? () => toggleBranch(post.id) : undefined}
          hidden={moderation.hidden?.includes(post.id)} muted={moderation.muted?.includes(post.author)}
          blocked={blocked(post.author)} onCompose={beginComposition} onModerate={toggleModeration}
          composeDisabled={Boolean(busy) || pending !== false || identity === undefined} readOnly={readOnly}
          openReaction={selected && reactionTarget === post.id} onReactionClosed={onReactionClosed} onChooseReaction={onChooseReaction} gitGroup={gitGroup} />
        {!readOnly && composition?.post?.id === post.id && renderInlineComposer(composition)}
        {inlineStatus && post.id === statusTarget && <div className="mt-2 space-y-2">{renderDeliveryStatus()}</div>}
        {includeSentReplies && repliesByParent.get(post.id)?.map(reply => (
          <div key={reply.id} ref={reply.id === latestReply?.id ? sentReply : null} className="mt-2 scroll-mt-14">
            {renderPost(reply)}
          </div>
        ))}
      </Fragment>
    )
  }

  useEffect(() => {
    if (!identity) return
    let active = true
    readLocalProfile(identity).then(record => {
      if (!active) return
      setLocalProfile(current => current?.author === identity && (!record || current.timestamp >= record.timestamp)
        ? current : record)
    }).catch(() => {})
    return () => { active = false }
  }, [identity])

  const rememberPublication = useCallback(post => {
    setLocalPost(post)
    if (post.parsed.edit || !isFeedRecord(post.parsed)) return
    const parent = replyParentId(post)
    const remember = previous => previous.some(row => row.id === post.id) ? previous : [...previous.slice(-19), post]
    if (parent) {
      setSentReplies(remember)
      setExpandedBranches(previous => previous.has(parent) ? previous : new Set(previous).add(parent))
    } else setSentPosts(remember)
  }, [])

  useEffect(() => {
    if (readOnly) return
    let active = true
    readPendingPublication(hosted).then(post => { if (active && post) rememberPublication(post) }).catch(() => {})
    pendingPost(hosted).then(value => { if (active) setPending(value) }).catch(error => {
      if (active) setNotice({ message: error.message })
    })
    return () => { active = false }
  }, [identity, readOnly, rememberPublication])

  useEffect(() => {
    if (deferFeedSync) return
    const controller = new AbortController()
    let timer
    let running = false
    let reconnectAttempts = 0
    let siteCheckpoint
    const siteSync = createSiteFeedSync((id, signal) => loadVerifiedRecord(id, { signal, priority: 'low', retry: true }), { headsOnly })
    function showSiteSnapshot(snapshot, { partial } = {}) {
      if (controller.signal.aborted || snapshot === siteCheckpoint) return
      siteCheckpoint = snapshot
      setFeed(snapshot)
      if (!partial) saveFirstPage(snapshot.posts)
      setLoaded(true)
    }

    async function refresh() {
      if (controller.signal.aborted || document.hidden || running) return
      running = true
      let nextDelay = feedPollInterval
      try {
        if (siteSync && !bootstrapAuthor) await siteSync(controller.signal, showSiteSnapshot, tipAuthors.current, additionalTipSources(), initialLookup.current)
        setLoaded(true)
        await startPeerSync()
        if (!controller.signal.aborted) {
          setLoaded(true)
          reconnectAttempts = 0
          setFeedError(null)
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.warn('Could not refresh feed', error)
          setLoaded(true)
          // On mobile, visibility can return before the browser can fetch.
          // Retain the current snapshot and retry briefly before showing an error.
          const connectionError = isFeedConnectionError(error)
          if (connectionError && reconnectAttempts < feedReconnectDelays.length) {
            nextDelay = feedReconnectDelays[reconnectAttempts++]
          } else {
            setFeedError({
              connection: connectionError,
              message: connectionError ? 'Couldn’t reconnect to refresh the feed.' : error.message,
            })
          }
        }
      } finally {
        running = false
        if (!controller.signal.aborted && !document.hidden) timer = setTimeout(refresh, nextDelay)
      }
    }

    function handleVisibility() {
      clearTimeout(timer)
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', handleVisibility)
    void refresh()
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [attempt, readOnly, siteApp, deferFeedSync])

  function openProfileEditor(draft) {
    setProfileEdit({
      id: identity,
      name: profile?.name?.value || name.trim(),
      bio: profile?.bio?.value || '',
      links: profile?.links?.value || [],
      image: profile?.image?.value,
      photoState: profile?.photoState,
      background: profile?.background?.value,
      backgroundState: profile?.backgroundState,
      draft,
    })
  }

  if (profileEdit && !ownProfilePage) setProfileEdit(null)

  function discardProfileDraft(author) {
    profileDrafts.current.delete(author)
    setProfileEdit(null)
  }

  function restoreProfileIdentity(key) {
    if (key === identity) return
    onIdentityChange(key)
    onNameChange('')
    setProfileEdit(null)
    location.hash = socialHref(key)
  }

  async function saveProfile(metadata, photo, backgroundPhoto) {
    if (readOnly || !editingProfile || busy || pending !== false) {
      throw Error('Profile editing is unavailable.')
    }
    setBusy('profile')
    setNotice(null)
    try {
      const { image, photoState, background, backgroundState } = profileEdit
      if (!photo && image) {
        metadata = { ...metadata, image, image_original: photoState?.original || '', image_crop: photoState?.crop || null }
      }
      if (!backgroundPhoto && background) metadata = { ...metadata, background, background_original: backgroundState?.original || '', background_crop: backgroundState?.crop || null }
      const result = await publishProfile(hosted, profileEdit.id, metadata, photo, backgroundPhoto)
      const waiting = result.relayed === false
      setPending(waiting ? { postId: null } : false)
      onNameChange(metadata.name)
      setLocalPost(await readLocalPost(result))
      discardProfileDraft(profileEdit.id)
      setProfileSaveStatus(waiting ? null : { id: profileEdit.id, message: 'Profile published' })
      setAttempt(n => n + 1)
      if (!waiting) {
        if (online) announcePeerPost(result)
      }
    } finally {
      setBusy(null)
    }
  }

  function isReviewing(context, body, attachments, candidate = review) {
    return candidate?.hash === hash && candidate.identity === identity && candidate.token === context?.token
      && candidate.body === body && candidate.attachments === attachments
  }

  function setComposerProfile(profile) {
    flushSync(() => setReview(current => current ? { ...current, profile } : current))
    reviewHeading.current?.focus({ preventScroll: true })
  }

  async function interact(post, operation, { body = '', editPolicy } = {}) {
    if (readOnly || !identity || busy || pending !== false) return
    setBusy('interaction')
    setNotice(null)
    try {
      const result = await publishPost(hosted, identity, body, operation.edit ? operation : { ...operation, target: post.id }, {
        editPost: operation.edit ? post : undefined,
        editPolicy,
        fallbackProfile: { name: ownName || name.trim(), image: ownPhoto },
        async onStaged(record) {
          if (operation.type === 'reaction' && operation.active) recordEmoji(identity, operation.emoji)
          rememberPublication(await readLocalPost(record))
          setPending({ postId: post.id, sending: true })
        },
      })
      setPending(result.relayed === false ? { postId: post.id } : false)
      if (result.relayed === false) setNotice({ message: result.error || 'Waiting for delivery', postId: post.id })
      else if (online) announcePeerPost(result)
      setAttempt(n => n + 1)
      return true
    } catch (error) {
      setNotice({ message: error.message, postId: post.id })
      setPending(await pendingPost(hosted).catch(() => ({ postId: post.id })))
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => watchUploads(progress => {
    // Small attachments finish before a progress message would be useful.
    if (!progress || progress.total < 4e6) toast.dismiss('media-upload')
    else toast.loading(`Uploading ${progress.name}: ${Math.floor(progress.done * 100)}% of ${formatBytes(progress.total)}`, {
      id: 'media-upload', description: 'Keep this page open. An interrupted upload resumes where it stopped.',
    })
  }), [])

  async function submit(context = null, retry = false, { publicationReview = review, onStaged } = {}) {
    const body = context ? context.body : draft
    const attachments = context ? context.attachments : draftAttachments
    if (readOnly || busy || (!retry && (!identity || !isReviewing(context, body, attachments, publicationReview) || pending !== false
        || (publicationReview.profileInitial && publicationReview.profile === undefined)))) return
    setBusy(retry ? 'retry' : context ? 'inline' : 'post')
    setNotice(null)
    // The outbox is durable before onStaged fires. Clear the old composer at
    // that point, not after delivery, so it cannot sit beside the staged post.
    // Never clear a newer draft when the original request finally completes.
    let draftCleared = false
    let stagedDraft
    function clearStagedDraft(id) {
      if (draftCleared || retry) return
      draftCleared = true
      onStaged?.()
      setReview(null)
      if (context) {
        setComposition(null)
        if (context.revision) {
          stagedDraft = clearComposerDraft(context.key, context.revision, 'publishing', id)
            .catch(() => toast.error('Published draft could not be cleared from this device.'))
        }
      } else {
        stagedDraft = closePostDraft('publishing', id)
          .catch(() => toast.error('Published draft could not be archived.'))
        setDraftWriters([])
        setDraftAttachments([])
        setComposerOpen(false)
        if (!route) window.scrollTo({ top: 0 })
      }
    }
    try {
      const post = context?.post
      const editing = context?.kind === 'edit'
      if ((context?.kind === 'quote' || (editing && post.parsed.type === 'quote')) && attachments.some(({ file }) => !file.type?.startsWith('image/'))) throw Error('Quotes support images only.')
      const policy = editing ? messages.documents.get(post.id)?.policy : undefined
      if (!retry && editing && !canEditDocument(post, policy, identity)) throw Error('Your writer access has changed.')
      const edit = editing ? {
        edit: post.id, editBase: context.editBase,
        ...(context.writerGrant && { writerGrant: context.writerGrant }),
      } : undefined
      const metadata = context?.kind === 'quote' ? { type: 'quote', target: post.id, quoteRevision: context.replyRevision } : editing ? edit : post ? { reply: post.id, replyto: post.author, replyRevision: context.replyRevision }
        : context?.recipient ? { replyto: context.recipient } : {}
      const writers = context ? context.writers : draftWriters
      if (!editing && writers?.length) metadata.writers = writers
      const result = retry
        ? await retryPost(hosted)
        : await publishPost(hosted, identity, body.trim(), metadata, {
          editPost: editing ? post : undefined,
          editPolicy: editing ? (context.writerGrant === post.id ? post : messages.edits.get(post.id)?.find(row => row.id === context.writerGrant)) : undefined,
          attachments,
          profile: publicationReview.profile,
          fallbackProfile: { name: ownName || name.trim(), image: ownPhoto },
          async onStaged(record) {
            const local = await readLocalPost(record)
            rememberPublication(local)
            setPending({ postId: editing ? post.id : local.id, sending: true })
            clearStagedDraft(local.id)
          },
        })
      if (!retry) {
        clearStagedDraft(result.id)
        onIdentityChange(result.signature.slice(0, 44))
      }
      const waiting = result?.relayed === false
      if (stagedDraft) await stagedDraft
      if (!waiting && result?.id) await markComposerDraftPublished(identity, result.id).catch(() => {
        toast.error('Published draft could not be archived.')
      })
      setPending(waiting ? { postId: editing ? post.id : result.id } : false)
      if (waiting && result.error) setNotice({ message: result.error, postId: editing ? post.id : result.id })
      if (!context && !waiting) setComposerOpen(false)
      setAttempt(n => n + 1)
      if (result) {
        const local = await readLocalPost(result).catch(() => null)
        if (local) rememberPublication(local)
        const target = result.target || (editing ? post.id : result.id)
        if (!waiting) {
          if (online) announcePeerPost(result)
          if (isOperation(local?.parsed)) return
          if (isProfileUpdate(local?.parsed)) setProfileSaveStatus({ id: local.author, message: 'Profile published' })
          else toast.success('Published', {
            action: { label: 'View post', onClick: () => { location.hash = socialHref(target) } },
          })
          if (isFirstConfirmedPost(result, local, messages.byId, isProfileUpdate)) {
            void offerFirstPostNotifications()
          }
        }
      }
    } catch (error) {
      setNotice({ message: error.message, postId: context?.post?.id || pending?.postId })
      const waiting = await pendingPost(hosted).catch(() => null)
      if (waiting !== null) setPending(waiting)
    } finally {
      setBusy(null)
    }
  }

  function openWriterPicker({ post, context }) {
    const document = post && messages.documents.get(post.id)
    setWriterPicker({
      post, context, identity, policy: document?.policy, base: document?.current || post,
      writers: post ? document?.policy?.parsed.writers || [] : context ? context.writers || [] : draftWriters,
    })
  }

  async function saveWriters(selected) {
    const { post, context, policy, base, writers } = writerPicker
    const keys = selected.map(person => person.key)
    if (!post) {
      if (context) {
        if (composition?.token === context.token) updateComposition(composition, { writers: keys })
      } else savePostDraft(draftAttachments, keys)
      setWriterPicker(null)
      return
    }
    if (keys.length === writers.length && keys.every(key => writers.includes(key))) {
      setWriterPicker(null)
      return
    }
    const current = messages.documents.get(post.id)
    if (current?.policy?.id !== policy?.id || (current?.current || post).id !== base.id) {
      setWriterPicker(null)
      setNotice({ message: 'The post changed. Reopen Manage writers to try again.', postId: post.id })
      return
    }
    if (await interact(post, {
      edit: post.id, editBase: base.id, writers: keys, ...(policy && { writerGrant: policy.id }),
    }, { body: base.parsed.body, editPolicy: policy })) setWriterPicker(null)
  }

  function renderComposer(context = null) {
    const popup = !context && composerOpen
    const PopupBody = popup ? 'div' : Fragment
    const body = context ? context.body : draft
    const editing = context?.kind === 'edit'
    const attachments = context ? context.attachments : draftAttachments
    const setAttachments = (files, nextBody = body) => context
      ? updateComposition(context, { attachments: files, body: nextBody })
      : savePostDraft(files, draftWriters, nextBody)
    const layout = draftMediaLayout(body, attachments)
    const hasContent = layout.placed.size > 0 || layout.trailing.length > 0 || layout.parts.some(part => part.text?.trim())
    const mediaInput = context ? actionMediaInput : draftMediaInput
    const sending = busy === (context ? 'inline' : 'post')
    const attachmentsDisabled = Boolean(busy) || context?.loading
    const reviewMatches = isReviewing(context, body, attachments)
    const reviewing = reviewMatches && !review.focused
    const focusedReview = reviewMatches && review.focused ? review : null
    const composerProfile = reviewMatches ? review.profile : null
    const promptForProfile = reviewMatches && review.profileInitial && review.profile === undefined
    const writers = (context ? context.writers : draftWriters) || []
    const writerNames = writers.map(key => profiles.get(key)?.name?.value || key.slice(0, 12)).join(', ')
    const publicationDisabled = !identity || !hasContent || attachmentsDisabled || pending !== false
    const recipient = context?.recipient
    const replyContext = context?.kind === 'reply'
      ? getReplyContext(context.post.id, context.replyRevision, context.post) : null
    const label = context?.kind === 'quote' ? 'Quote post' : editing ? 'Edit message' : recipient ? 'Public message to ' + profileName
      : replyContext ? (replyContext.author ? 'Replying to ' + replyContext.author : 'Replying to a message') : 'Message'
    const placeholder = context?.kind === 'quote' ? 'Add your thoughts…' : editing ? 'Edit message…' : recipient ? 'Write a public message…'
      : replyContext ? (replyContext.author ? 'Reply to ' + replyContext.author + '…' : 'Write a reply…') : 'Write a post…'
    const existingMedia = editing ? revisionMedia(context.post, messages.edits.get(context.post.id)) : undefined
    const playerIndex = existingMedia?.media_inline === 'playable'
      ? layout.parts.findIndex(part => part.text?.includes(existingMedia.media_url))
      : layout.parts.findLastIndex(part => part.text?.trim())
    const bodyPreview = layout.parts.map((part, index) => part.attachment
        ? <DraftAttachmentsPreview key={index} attachments={[part.attachment]} />
        : part.text.trim() && <PostBody key={index} body={part.text.trim()} attachment={index === playerIndex ? existingMedia : undefined} />)
    const mediaPreview = layout.trailing.length > 0 && <DraftAttachmentsPreview attachments={layout.trailing} />
    const previewContent = <>
      {bodyPreview}
      {!editing && writerNames && <p className="break-words text-sm">Writer access: {writerNames}</p>}
      {mediaPreview}
    </>
    const profileEditor = promptForProfile && <>
      <h2 id="first-post-profile-heading" className="px-4 font-semibold">Add a name and profile photo</h2>
      <EditAuthorProfile firstPost initial={review.profileInitial}
        onSave={(metadata, photo) => setComposerProfile({ metadata, photo })}
        onCancel={() => setComposerProfile(null)} />
    </>
    const field = context ? actionField : composer
    const mentionPeople = { profiles, latestActivity, identity, excluded: key => blocked(key) || moderation.muted?.includes(key) }
    const textProps = {
      'aria-label': label, value: body, placeholder, maxLength: 16000, readOnly: context?.loading,
      onChange: event => context ? updateComposition(context, { body: event.target.value }) : setDraft(event.target.value),
    }
    function prepareReview(focused = false) {
      const hasPublished = messages.byAuthor.get(identity)?.some(post => !isProfileUpdate(post.parsed))
      const profileInitial = !editing && !ownName && !name.trim() && !hasPublished
        ? { id: identity, image: ownPhoto, photoState: profiles.get(identity)?.photoState }
        : null
      return { hash, identity, token: context?.token, body, attachments, profileInitial, focused }
    }

    async function publishFocused(close) {
      if (publicationDisabled) return
      const candidate = focusedReview || prepareReview(true)
      if (candidate.profileInitial && candidate.profile === undefined) {
        setReview(candidate)
        return
      }
      await submit(context, false, { publicationReview: candidate, onStaged: close })
    }

    const focusedProfile = promptForProfile && review.focused
    const focusedNotice = notice && notice.postId === context?.post?.id
    const focusedPreview = focusedProfile ? (
      <div onSubmit={event => event.stopPropagation()}>{profileEditor}</div>
    ) : (hasContent || editing || focusedNotice) ? <>
      {previewContent}
      {focusedNotice && <Alert variant="destructive" role="alert"><AlertDescription>{notice.message}</AlertDescription></Alert>}
    </> : undefined
    return (
      <div className={popup ? "popup-composer" : "space-y-3"}>
        <MessageAuthorHeader name={composerProfile?.metadata.name || ownName || name.trim() || identity?.slice(0, 12) || 'You'}
          image={composerProfile?.photo?.data || ownPhoto}
          href={identity && !popup ? socialHref(identity) : undefined} className={popup ? "popup-composer-header px-0" : "px-0"}>
          <span>Only you until published</span>
        </MessageAuthorHeader>
        <ReplyContext context={replyContext} />
        {context?.kind === 'quote' && <blockquote className="line-clamp-3 rounded-lg border p-3">{context.post.parsed.body}</blockquote>}
        {recipient && (
          <p className="break-words text-sm text-muted-foreground">
            Public message to{' '}
            <a href={authorHref(recipient)}
              className="text-foreground underline underline-offset-4"
              onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
                    || route?.kind !== 'author' || route.id !== recipient || !profileHeading.current) return
                // The profile is already open. Jump to it without resetting the draft or preview.
                event.preventDefault()
                profileHeading.current.focus({ preventScroll: true })
                profileHeading.current.scrollIntoView({ block: 'start' })
              }}>{profileName}</a>
          </p>
        )}
        {reviewing && promptForProfile ? (
          <section aria-labelledby="first-post-profile-heading" className={popup ? "popup-composer-profile space-y-2 rounded-lg border pt-3" : "space-y-2 rounded-lg border pt-3"}>
            {profileEditor}
          </section>
        ) : reviewing ? (
          <section className={popup ? "popup-composer-stage" : "space-y-3"} aria-label={`Preview · ${label}`}>
            <h2 ref={reviewHeading} tabIndex={-1} className="sr-only">
              {context ? `Preview · ${label}` : 'Preview'}
            </h2>
            <PopupBody {...(popup ? { className: "popup-composer-preview-body" } : {})}>
              {previewContent}
            </PopupBody>
            <div className={popup ? "popup-composer-actions flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-2"}>
              <ComposerAction label="Back to editing" icon={ArrowLeft} disabled={Boolean(busy)} onClick={() => {
                flushSync(() => setReview(null))
                const field = context ? actionField : composer
                field.current?.focus({ preventScroll: true })
              }} />
              <HelpPopover label="About publishing">
                Signed posts can be copied by other peers, so they can’t be recalled after publishing.
              </HelpPopover>
              <ComposerAction label={sending ? 'Publishing…' : 'Publish'} icon={Send} variant="default"
                className="ml-auto" disabled={publicationDisabled} onClick={() => submit(context)} />
            </div>
          </section>
        ) : <form className={popup ? "popup-composer-stage" : "space-y-3"} onSubmit={event => {
          event.preventDefault()
          if (publicationDisabled) return
          const candidate = prepareReview()
          flushSync(() => setReview(candidate))
          if (!candidate.profileInitial) reviewHeading.current?.focus({ preventScroll: true })
        }}>
          <PopupBody {...(popup ? { className: "popup-composer-editor" } : {})}>
            <MentionTextarea {...textProps} mentionPeople={mentionPeople} popup={popup} className={popup ? "popup-composer-text" : "bg-muted dark:bg-muted"} editorRef={field} rows={3} />
            {context?.draftError && <p role="alert" className="text-sm text-destructive">{context.draftError}</p>}
            <PopupBody {...(popup ? { className: "popup-composer-attachments" } : {})}>
              <MediaAttachments key={context?.key || 'draft'} attachments={attachments} onChange={setAttachments} input={mediaInput} editor={field} disabled={attachmentsDisabled} />
            </PopupBody>
          </PopupBody>
          <div className={popup ? "popup-composer-actions flex flex-wrap items-center gap-2" : "flex flex-wrap items-center gap-2"}>
            <FocusedWriting key={context?.key || 'draft'} {...textProps} mentionPeople={mentionPeople} field={field} disabled={attachmentsDisabled} preview={focusedPreview}
              media={{ attachments, onChange: setAttachments, positionAtCursor: true, disabled: attachmentsDisabled || focusedProfile }}
              committing={sending} onExitPreview={() => setReview(current => current?.focused ? null : current)}
              action={{ label: sending ? 'Publishing…' : 'Publish', icon: Send,
                disabled: publicationDisabled || focusedProfile, run: publishFocused }} />
            <MediaPicker input={mediaInput} disabled={attachmentsDisabled} />
            {!editing && identity && <ComposerAction icon={UserPlus} label="Add writers"
              disabled={attachmentsDisabled || (!context && (!draft.trim() || attachments.length > 0))}
              className={writers.length ? 'text-primary' : undefined}
              onClick={() => context ? openWriterPicker({ context }) : onShareDraft()} />}
            {context && <ComposerAction label="Close" icon={X} disabled={Boolean(busy)} onClick={cancelComposition} />}
            {(context?.revision || (!context && (body.trim() || attachments.length > 0))) && <ComposerAction label="Discard draft" icon={Trash2}
              disabled={Boolean(busy)} onClick={() => {
                if (context) void discardComposition(context)
                else void closePostDraft('deleted').then(() => setComposerOpen(false)).catch(error => toast.error(error.message))
              }} />}
            {!identity && onChooseKey
              ? <ComposerAction label="Choose a public key" icon={KeyRound} variant="default" onClick={() => {
                  if (popup) {
                    composeTrigger.current = null
                    setComposerOpen(false)
                  }
                  onChooseKey()
                }} />
              : <ComposerAction type="submit" label="Preview" icon={Eye} variant="default" className={popup ? "ml-auto" : undefined} disabled={publicationDisabled} />}
          </div>
        </form>}
      </div>
    )
  }

  function renderInlineComposer(context = null) {
    return <Card className={context ? 'mt-2 py-3' : 'py-4'}>
      <CardContent>{renderComposer(context)}</CardContent>
    </Card>
  }

  function renderDeliveryStatus() {
    return (
      <>
        {pending?.gitId ? (
          <Alert role="status">
            <AlertDescription>
              A Git record from an earlier version is waiting. Save it locally to resume posting. It won’t be published.
              <Button type="button" size="sm" variant="outline" onClick={async () => {
                try {
                  const record = await archivePendingGit(hosted, pending.gitId)
                  const link = document.createElement('a')
                  link.download = 'pending-git.json'
                  link.href = URL.createObjectURL(new Blob([JSON.stringify(record)], { type: 'application/json' }))
                  link.click()
                  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
                  setPending(false)
                } catch (error) { toast.error(error.message) }
              }}>Save Git record</Button>
            </AlertDescription>
          </Alert>
        ) : pending && (
          <Alert role="status">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{pending.sending || busy === 'retry' ? 'Sending…' : 'Saved on this device. Delivery pending.'}</span>
              {!pending.sending && <Button type="button" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => submit(null, true)}>
                {busy === 'retry' ? 'Retrying…' : 'Retry delivery'}
              </Button>}
            </AlertDescription>
          </Alert>
        )}
        {notice && <Alert variant="destructive"><AlertDescription>{notice.message}</AlertDescription></Alert>}
      </>
    )
  }

  const loading = bootstrapping ? bootstrap.more && !pageablePosts.length && !bootstrap.failure
    : headsOnly ? !loaded : (!loaded && !recentReady) || (!route && !recentReady)
  const showingFollowing = !route && following
  const emptyFollowing = showingFollowing && !follows.size
  const content = <>
      <MentionProfilePreview {...{ profiles, identity, follows, choose, blocked }} />
      {showingFollowing && <ChoosePeople {...{ authors, profiles, messages, latestActivity, identity, moderation, follows, choose }}
        empty={emptyFollowing} />}
      {!route && pendingCount > 0 && (
        <div className="sticky top-12 z-10 flex justify-center py-2">
          <Button size="sm" onClick={showNewPosts}>
            Show {pendingCount} new {pendingCount === 1 ? 'post' : 'posts'}
          </Button>
        </div>
      )}
      {!readOnly && !route && !showingFollowing && !composerOpen && renderInlineComposer()}
      {!readOnly && !inlineStatus && !composerOpen && renderDeliveryStatus()}
      {!readOnly && (
        <Dialog open={composerOpen} onOpenChange={open => { if (!busy) setComposerOpen(open) }}>
          <DialogContent aria-describedby={undefined} showCloseButton={!busy} data-composer-dialog
            className="flex min-h-0 flex-col overflow-hidden"
            onOpenAutoFocus={event => {
              const field = composer.current || reviewHeading.current
              if (field) {
                event.preventDefault()
                field.focus({ preventScroll: true })
              }
            }}
            onCloseAutoFocus={event => {
              event.preventDefault()
              composeTrigger.current?.focus({ preventScroll: true })
            }}>
            <DialogTitle className="sr-only">New post</DialogTitle>
            <div className="popup-composer-content">
              {composerOpen && renderComposer()}
              {renderDeliveryStatus()}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {route?.kind === 'author'
        ? <AuthorProfile id={route.id} profile={profile} blocked={blocked(route.id)} name={profileName} headingRef={profileHeading}
            followControl={route.id !== identity && authors.has(route.id) &&
              <FollowButton name={profileName} selected={follows.has(route.id)} onClick={() => choose(route.id, !follows.has(route.id))} />}
            onMessage={!readOnly && route.id !== identity
              ? event => beginComposition('message', null, '', event, route.id) : undefined}
            onPrivate={!readOnly && route.id !== identity ? async () => {
              if (!identity) { onChooseKey?.(); return }
              try {
                const source = location.href
                const { startPrivateWith } = await import('./private-browser')
                await startPrivateWith(identity, {
                  peer: route.id, peerName: profileName, ownerName: ownName || name.trim(),
                  advertisement: profile?.private?.value,
                  onReady: thread => {
                    if (location.href !== source) return
                    onPrivateReady(identity, thread)
                    location.hash = 'private/' + thread.id
                  },
                })
                window.dispatchEvent(new Event('private-threads-changed'))
              } catch (error) { toast.error(error.message) }
            } : undefined}
            saveStatus={profileSaveStatus?.id === route.id && ownProfilePage ? profileSaveStatus.message : ''}
            profileEditControl={ownProfilePage && <ProfileEditorButton onOpen={() => openProfileEditor(profileDrafts.current.get(identity))} />}
            profileEditor={ownProfilePage && editingProfile && profileEdit && <InlineProfileEditor identity={identity}
              initial={profileEdit} onCancel={() => discardProfileDraft(identity)} onDraft={storeProfileDraft} onSave={saveProfile}
              onRestore={restoreProfileIdentity} busy={Boolean(busy)} canSave={!readOnly && pending === false} />}
            messageDisabled={Boolean(busy) || pending !== false}
            onUnblock={() => toggleModeration('blocked', route.id)} />
        : !showingActivity && <h2 className={route && route.kind !== 'message' ? 'font-semibold' : 'sr-only'}>{searching ? 'Search results' : route?.kind === 'message' ? 'Thread' : route ? 'Lookup' : 'Feed'}</h2>}
      {!readOnly && profileMessage && renderInlineComposer(composition)}
      {loading && <p role="status" className="text-muted-foreground">Loading feed…</p>}
      {showFeedError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            {feedError?.message}
            <Button variant="outline" size="sm" onClick={() => setAttempt(n => n + 1)}>Retry feed</Button>
          </AlertDescription>
        </Alert>
      )}
      {showingActivity && <PostActivity swipeToArchive key={identity} edits={messages.edits} profiles={profiles}
        identity={identity} activity={inbox} loading={loading || showFeedError} />}
      {!route && moderation.blocked?.length > 0 && (
        <details className="text-sm">
          <summary>Blocked authors</summary>
          <ul className="mt-2 space-y-1">
            {moderation.blocked.map(key => (
              <li key={key}><Button asChild variant="link" size="sm">
                <a href={socialHref(key)}>{authorName(messages.byAuthor.get(key)?.[0] || { author: key, parsed: {} })}</a>
              </Button></li>
            ))}
          </ul>
        </details>
      )}
      {route?.kind === 'message' && target && (
        <ol aria-label="Thread" className="thread-replies space-y-3">
          {boundaryId && <li className="scroll-mt-14">
            <Button asChild variant="ghost" size="sm" className="text-muted-foreground">
              <a href={socialHref(boundaryId)}>{boundary && blocked(boundary.author) ? 'Parent author blocked'
                : boundary || moderation.hidden?.includes(boundaryId) ? 'Parent message concealed' : 'Parent message unavailable'}</a>
            </Button>
          </li>}
          {threadRows.map(({ post, depth }) => {
            const selected = post.id === target.id
            return <li key={post.id} ref={selected ? selectedPost : post.id === latestReply?.id ? sentReply : null}
              tabIndex={selected ? -1 : undefined} aria-current={selected ? 'location' : undefined}
              aria-label={selected ? (replyParentId(post) ? 'Selected reply' : 'Selected post') : undefined}
              className="scroll-mt-14 focus:outline-none" style={{ '--thread-depth': Math.min(depth, 3) }}>
              <div className={depth ? 'thread-child' : undefined}>
                {renderPost(post, { showParent: depth > 1, selected })}
              </div>
            </li>
          })}
        </ol>
      )}
      {(!route || searching || (route.kind === 'author' && !blocked(route.id))) &&
        <VirtualPosts posts={virtualPage}
          renderPost={post => renderPost(post, { gitGroup: gitGroups.get(post.id) })}
          gapFor={post => { const group = gitGroups.get(post.id); return group && !group.last && !concealedPost(post) ? 0 : undefined }}
          onVisible={bootstrapping ? bootstrap.onVisible : undefined} />}
      {hasMore && (routeKind === 'author'
        ? <div ref={sentinel} className="min-h-px" aria-hidden="true" />
        : <div ref={sentinel} className="flex justify-center">
            <Button variant="outline" onClick={loadMore}>Load more posts</Button>
          </div>
      )}
      {bootstrapping && !hasMore && bootstrap.more && (
        <div ref={bootstrap.sentinel} className="min-h-px">
          {bootstrap.failure && <Button variant="outline" onClick={bootstrap.retryLoad}>Retry loading posts</Button>}
        </div>
      )}
      {olderFrontier && <div ref={olderSentinel} className="min-h-px" aria-hidden="true" />}
      {missingId && isDeletedPost(missingId) && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Trash2 /></EmptyMedia>
            <EmptyTitle>You deleted this post</EmptyTitle>
            <EmptyDescription>This browser no longer has it and does not accept new copies.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {missingId && !isDeletedPost(missingId) && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MessagesSquare /></EmptyMedia>
            <EmptyTitle>Looking up {route.kind === 'author' ? 'profile' : 'record'}</EmptyTitle>
            <EmptyDescription role="status">
              {lookup?.id === missingId && lookup.state === 'timeout' ? 'No peer answered this request.' :
                lookup?.id === missingId && lookup.state === 'error' ? 'Peer lookup is unavailable.' :
                  !online ? 'Waiting for a peer connection.' : 'Requesting from peers…'}
            </EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" onClick={retryLookup}>Retry lookup</Button>
          {!online && <Button variant="link" asChild><a href="#peers">Open Peers</a></Button>}
        </Empty>
      )}
      {!showingActivity && !emptyFollowing && !missingId && !loading && !showFeedError && !(bootstrapping && bootstrap.more) && (searching ? !pageablePosts.length : route ? (route.kind === 'message' ? !target : !blocked(route.id) && !authorPosts.length) : !pageablePosts.length) && (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon"><MessagesSquare /></EmptyMedia>
            <EmptyTitle>{searching ? 'No matching posts' : route?.kind === 'author' ? 'No posts by this author yet' : route ? 'Nothing found' : following ? 'No recent posts from people you follow' : 'No recent posts'}</EmptyTitle>
            {!route && !bootstrapping && <EmptyDescription>The home feed shows posts from the last {homeFeedDays} days.</EmptyDescription>}
            {route && !searching && route.kind !== 'author' && <EmptyDescription>This ID was not found in the current feed source.</EmptyDescription>}
          </EmptyHeader>
        </Empty>
      )}
      {writerPicker && writerPicker.identity === identity && (
        <ChoosePerson title={writerPicker.post ? 'Manage writers' : 'Add writers'}
          description="Choose who can edit."
          profiles={profiles} latestActivity={latestActivity} identity={identity} writerSelection
          initialKeys={writerPicker.writers} selectionLimit={writerLimit}
          actions={[{ label: writerPicker.post ? 'Publish' : 'Done', allowEmpty: true, run: saveWriters }]}
          onClose={() => setWriterPicker(null)} />
      )}
  </>
  if (route && !showingActivity) return <div className="space-y-5">{content}</div>
  // Keep the Activity deep link available without a signed-in identity.
  if (showingActivity && !identity) return content
  return <FeedTabs value={showingActivity ? 'Activity' : view} showActivity={Boolean(identity)} unread={inbox.unread}
    onValueChange={label => {
      if (label === 'Activity') location.hash = 'activity'
      else {
        setView(label)
        if (showingActivity) location.hash = ''
      }
    }}>
    {content}
  </FeedTabs>
}
