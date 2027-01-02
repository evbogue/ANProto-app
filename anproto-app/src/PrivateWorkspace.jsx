import { clearComposerDraft, newComposerDraft, readComposerDraft, saveComposerDraft } from './composer-drafts'
import { FocusedWriting } from './FocusedWriting'
import { PostBody } from './PostBody'
import { DraftAttachmentsPreview, MediaAttachments, MediaPicker } from './MediaAttachments'
import { PrivateAttachments } from './PrivateAttachments'
import { privateMediaBytes, privateMediaCount } from './private-media'
import { uploadPrivateMedia } from './private-media-transfer'
import { ComposerAction } from './ComposerAction'
import { PrivatePublicationDialog } from './PrivatePublicationDialog'
import { publicationReview } from './private-publication'
import { HelpPopover } from './HelpPopover'
import { GroupJoinRequest } from './PrivateJoinCode'
import { canEditDocument, writerLimit } from '../../shared/client/document-revisions.js'
import { ChoosePerson } from './ChoosePerson'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Archive, CircleHelp, Ellipsis, Lock, Pencil, Save, Send, UserPlus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { AuthorAvatar } from './AuthorAvatar'
import { recordEmoji } from './emoji-history'
import { permalinkHref, shortPublicKey } from './messages'
import { peopleNames } from './private-names'
import { PrivateMembers, PrivateNotice } from './PrivateMembers'
import { PrivateBadge, PrivateMessage, PrivateTime } from './PrivateMessage'
import { withThread, privateRequests, acceptRequest, declineRequest, pollPrivateInbox, retryStart, sendMessage, unqueueMessage, markThreadRead, startGroupWith, addPeople, removePerson, leaveThread, parseGroupJoin, requestRejoin, renamePrivateDevice, reviewRejoin, approveRejoin, rejoinWithTicket, isGroup, othersIn, startOf, pendingDevices, authorizeDevice, requestDeviceReview, ownDevices, syncActivityRoom } from './private-browser'
import { devicesOf, privateMessageLimit, queuedIn, privateDocument, privateWriters } from './private-events'

const section = 'space-y-3 rounded-lg border p-4'
export default function PrivateWorkspace(props) {
  const route = parseGroupJoin(props.id)
  return route ? <GroupJoinRequest {...props} route={route} /> : <PrivateConversation {...props} />
}

function PrivateConversation({ id, author, profiles, choose, draftEntry, initialThread }) {
  const [thread, setThread] = useState(initialThread)
  const members = thread ? devicesOf(thread.model) : []
  const unsent = new Set((thread?.out || []).map((row) => row.shows || row.id))
  const queued = thread ? queuedIn(thread.model) : []
  const start = thread && startOf(thread)
  const [error, setError] = useState('')
  const [syncIssue, setSyncIssue] = useState(null)
  const [copied, setCopied] = useState(null)
  const [busy, setBusy] = useState(false)
  const draftKey = useRef(draftEntry?.key)
  const localRevision = useRef(draftEntry?.revision)
  const focusedDraftOpen = useRef(false)
  const [draftSaveFailed, setDraftSaveFailed] = useState(false)
  const [message, setMessage] = useState(draftEntry?.body || '')
  const [attachments, setAttachments] = useState(draftEntry?.attachments || [])
  const mediaInput = useRef(null)
  const [draftWriters, setDraftWriters] = useState(draftEntry?.writers || [])
  const [writerPicker, setWriterPicker] = useState(null)
  const [addingWriters, setAddingWriters] = useState(false)
  const [draftHelp, setDraftHelp] = useState(false)
  const [draftName, setDraftName] = useState(null)
  const [editing, setEditing] = useState(null)
  const [publicationTarget, setPublicationTarget] = useState(null)
  const [reply, setReply] = useState(draftEntry?.reply || null)
  useEffect(() => {
    if (!draftEntry || draftEntry.revision === localRevision.current ||
        (localRevision.current && (focusedDraftOpen.current || document.activeElement === composer.current))) return
    draftKey.current = draftEntry.key
    localRevision.current = draftEntry.revision
    setMessage(draftEntry.body)
    setAttachments(draftEntry.attachments || [])
    setReply(draftEntry.reply || null)
    setDraftWriters(draftEntry.writers || [])
  }, [draftEntry])
  function saveInput(body, parent, writers, files = attachments) {
    if (!author || id === 'requests') return
    if (!draftKey.current && !body.trim() && !files.length) return
    const key = draftKey.current ||= newComposerDraft(author, 'private', id)
    const revision = crypto.randomUUID()
    localRevision.current = revision
    void saveComposerDraft(key, { body, reply: parent, writers, attachments: files, revision })
      .then(() => setDraftSaveFailed(false)).catch(() => setDraftSaveFailed(true))
  }
  async function closeInput(status) {
    if (!draftKey.current) return
    const saved = await readComposerDraft(draftKey.current)
    if (saved?.revision === localRevision.current) await clearComposerDraft(saved.key, saved.revision, status)
    draftKey.current = null
    localRevision.current = null
  }
  const [recoveryTicket, setRecoveryTicket] = useState('')
  const [rejoinCode, setRejoinCode] = useState('')
  const [rejoinApproval, setRejoinApproval] = useState('')
  const [rejoinRequest, setRejoinRequest] = useState('')
  const [rejoinReview, setRejoinReview] = useState(null)
  const lock = useRef(false)
  const requesting = id === 'requests'
  const devicing = id === 'devices'
  const [requests, setRequests] = useState([])
  const [newDevices, setNewDevices] = useState([])
  const [devices, setDevices] = useState(null)
  const nameOf = (key) => key === author ? 'You' : thread?.peerName && key === thread?.peer ? thread.peerName : key.slice(0, 8) + '…'
  const [sending, setSending] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(null)
  const upload = useRef(null)
  useEffect(() => () => upload.current?.abort(), [])
  const composer = useRef(null)
  const composerCard = useRef(null)
  const focusedComposer = useRef(false)
  const sharedDraft = Boolean(thread?.model.draftWorkspace)
  const canManageDraft = sharedDraft && !thread.model.draftClosed && thread.model.owner === author
  const sharedRoot = thread?.model.draftWorkspace && thread.model.messages.find(message => message.author === thread.model.owner)
  const missingDraft = sharedDraft && !sharedRoot
  const canCompose = Boolean(!missingDraft && thread?.ready && !thread.blockedEpoch && !thread.model.draftClosed)
  const canAttach = Boolean(thread?.ready && !thread.model.draftWorkspace && !(start && !start.ticket))
  const hasDraft = Boolean(message.trim() || attachments.length)
  const sendDisabled = sending || !canCompose || !hasDraft || (attachments.length > 0 && !canAttach)
  const uploadStatus = uploadProgress !== null && <p role="status" className="text-sm text-muted-foreground">
    Uploading encrypted attachments… {Math.floor(uploadProgress * 100)}%
  </p>
  const mediaProps = {
    attachments, disabled: !canCompose || sending, totalLimit: privateMediaBytes, maxFiles: privateMediaCount,
    onChange: files => {
      setAttachments(files)
      saveInput(message, reply, draftWriters, files)
    },
  }
  useEffect(() => {
    if (!canCompose || !composer.current || focusedComposer.current || (!initialThread && !matchMedia('(pointer: fine)').matches)) return
    focusedComposer.current = true
    if (initialThread) composer.current.scrollIntoView({ block: 'nearest' })
    if (document.activeElement === document.body || document.activeElement?.closest('[hidden]'))
      composer.current.focus({ preventScroll: true })
  }, [canCompose, initialThread])
  const messageCount = (thread?.model.messages.length || 0) + queued.length
  const shown = useRef(0)
  const followingLatest = useRef(true)
  const [newMessages, setNewMessages] = useState(0)
  function jumpToLatest() {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
    followingLatest.current = true
    setNewMessages(0)
  }
  useEffect(() => {
    const trackPosition = () => {
      followingLatest.current = document.documentElement.scrollHeight - window.innerHeight - window.scrollY < 160
      if (followingLatest.current) setNewMessages(0)
    }
    window.addEventListener('scroll', trackPosition, { passive: true })
    return () => window.removeEventListener('scroll', trackPosition)
  }, [])
  useLayoutEffect(() => {
    if (!messageCount || messageCount === shown.current || !composerCard.current?.offsetParent) return
    const previous = shown.current
    shown.current = messageCount
    if (!previous || followingLatest.current) jumpToLatest()
    else if (messageCount > previous) setNewMessages(count => count + messageCount - previous)
  }, [messageCount])
  const publicationMessage = thread?.model.messages.find(row => row.id === publicationTarget)
  const profileOf = (key) => profiles?.get(key)
  const publicName = (key) => profileOf(key)?.name?.value || (key === thread?.peer && thread.peerName) || shortPublicKey(key)
  const reactionsTo = (target) => {
    const byEmoji = new Map()
    for (const item of thread.model.reactions || []) if (item.target === target) {
      if (!byEmoji.has(item.emoji)) byEmoji.set(item.emoji, [])
      byEmoji.get(item.emoji).push({ id: item.id, author: item.author, timestamp: item.at, parsed: { name: publicName(item.author) } })
    }
    return [...byEmoji].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1))
  }
  const draftEligible = thread ? privateWriters(thread.model, { author }) : []
  const chosenWriters = draftWriters.filter(key => draftEligible.includes(key))
  const replyContext = (target) => {
    if (!target) return undefined
    const parent = thread.model.messages.find((m) => m.id === target)
    if (!parent) return { id: target, excerpt: 'Message unavailable' , onOpen: () => {} }
    return {
      id: target, author: publicName(parent.author), image: profileOf(parent.author)?.image?.value,
      excerpt: (privateDocument(thread.model, parent).current?.parsed.body || parent.text).replace(/\s+/g, ' ').trim().slice(0, 160),
      onOpen: () => {
        const card = document.getElementById('private-' + target)
        card?.scrollIntoView({ block: 'center' })
        card?.focus({ preventScroll: true })
      },
    }
  }
  const group = thread ? isGroup(thread, author) : false
  const headerPeer = !group && !devicing && !requesting ? thread?.peer : null
  const personal = Boolean(thread && !thread.peer && !othersIn(thread, author).length &&
    (thread.personalDraft || ['Drafts', 'Personal draft'].includes(thread.model.title)))
  const withKeys = (keys) => keys.map((key) => ({ key, name: publicName(key), inbox: profileOf(key)?.private?.value?.inbox }))
  const startGroup = (keys, people) => run(async () => {
    const t = await startGroupWith(author, { people: [...withKeys(keys), ...people], ownerName: profileOf(author)?.name?.value })
    window.dispatchEvent(new Event('private-threads-changed'))
    location.hash = 'private/' + t.id
  }, false)
  // Notices that fall just before the message at this position.
  const noticesAt = (position) => thread.model.notices.filter((entry) =>
    (!thread.model.draftWorkspace || entry.type !== 'title') &&
    entry.at > (thread.model.messages[position - 1]?.at ?? -Infinity) && entry.at <= (thread.model.messages[position]?.at ?? Infinity))
    .map((entry) => <li key={'notice:' + entry.id + entry.type}><PrivateNotice entry={entry} nameOf={memberName} owner={thread.model.owner} isGroup={group} /></li>)
  const memberName = (key) => key === author ? 'You' : publicName(key)
  const sharedTitle = sharedRoot && (privateDocument(thread.model, sharedRoot).current?.parsed.body || sharedRoot.text).trim().split('\n')[0]
  const heading = !thread ? 'Private conversation'
    : thread.model.draftWorkspace ? thread.model.draftTitle?.text || sharedTitle || thread.model.title || 'Shared draft'
    : group ? thread.model.title || peopleNames(othersIn(thread, author).map(publicName)) || 'Private group'
    : thread.peer ? publicName(thread.peer) : personal ? thread.model.title : ''
  const editField = useRef(null)
  const editTextProps = {
    'aria-label': 'Edit private message', value: editing?.text, maxLength: privateMessageLimit, readOnly: sending,
    onChange: event => setEditing(current => current && { ...current, text: event.target.value }),
  }
  const messageTextProps = {
    'aria-label': 'Message', value: message, readOnly: sending, disabled: !canCompose,
    placeholder: personal ? 'Write a private draft…' : heading ? `Send private message to ${heading}…` : 'Send private message…',
    onChange: event => {
      setMessage(event.target.value)
      saveInput(event.target.value, reply, draftWriters)
    },
  }
  async function react(target, { emoji, active }) {
    try {
      setThread(await sendMessage(author, id, { type: 'reaction', target: target.id, emoji, active }))
      if (active) recordEmoji(author, emoji)
    } catch (e) { toast.error(e.message) }
  }
  async function submit() {
    if (sendDisabled) return
    if (message.length > privateMessageLimit) {
      setError(`Messages can be up to ${privateMessageLimit.toLocaleString()} characters. Shorten your message and try again.`)
      return
    }
    setSending(true)
    setError('')
    const controller = new AbortController()
    upload.current = controller
    try {
      const media = attachments.length ? await uploadPrivateMedia(author, attachments, {
        signal: controller.signal, onProgress: setUploadProgress,
      }) : undefined
      controller.signal.throwIfAborted()
      setUploadProgress(null)
      setThread(await sendMessage(author, id, {
        type: 'message', text: message, reply: reply?.id,
        ...(chosenWriters.length && { writers: chosenWriters }),
        ...(media && { media }),
      }))
      jumpToLatest()
      await closeInput('sent').catch(() => setDraftSaveFailed(true))
      setMessage('')
      setAttachments([])
      setDraftWriters([])
      setReply(null)
      return true
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message)
    } finally {
      upload.current = null
      setUploadProgress(null)
      setSending(false)
      requestAnimationFrame(() => composer.current?.focus())
    }
  }
  async function revise(target, base, policy, changes) {
    const result = await sendMessage(author, id, {
      type: 'message-revision', target: target.id, editBase: base?.id || target.id,
      ...(policy && { writerGrant: policy.id }), ...changes,
    })
    setThread(result)
  }
  async function saveWriters(selection) {
    const writers = selection.map(person => person.key)
    if (!writerPicker.target) {
      setDraftWriters(writers)
      saveInput(message, reply, writers)
      setWriterPicker(null)
      return
    }
    const { target, base, policy } = writerPicker
    const initial = policy?.parsed.writers || []
    try {
      if (initial.length !== writers.length || initial.some(key => !writers.includes(key))) {
        await revise(target, base, policy, { writers, text: base?.parsed.body || target.text })
      }
      setWriterPicker(null)
    } catch (error) {
      toast.error(error.message)
    }
  }
  async function saveRevision(event) {
    event?.preventDefault()
    setSending(true)
    try {
      await revise(editing.target, editing.base, editing.policy, { text: editing.text })
      setEditing(null)
    } catch (error) {
      toast.error(error.message)
    } finally {
      setSending(false)
    }
  }
  const refresh = useCallback(async () => {
    if (!author || requesting || devicing) return
    await withThread(author, async (api, db) => {
      const cached = await db.get('threads', id)
      if (cached) setThread(cached)
      try {
        const t = await api.sync(id)
        setThread(t)
        setSyncIssue(null)
        return t
      } catch (error) {
        setSyncIssue({
          missing: error.status === 404,
          rejected: [400, 403, 409, 413, 422].includes(error.status),
          pending: Boolean(cached?.out?.length),
        })
        return null
      }
    }).then(async (t) => {
      if (!t) return
      if (!document.hidden && followingLatest.current && t.seen !== t.model.count) await markThreadRead(author, id)
      window.dispatchEvent(new Event('private-threads-list'))
    })
  }, [author, id, requesting, devicing])
  useEffect(() => {
    let fetching = false
    async function update() {
      if (fetching || lock.current) return
      fetching = true
      try {
        await refresh()
      } catch (error) {
        setError(error.message)
      } finally {
        fetching = false
      }
    }
    update()
    const timer = setInterval(update, 5000)
    return () => clearInterval(timer)
  }, [refresh])
  useEffect(() => {
    if (!author || !requesting) return
    let current = true
    ;(async () => {
      try {
        const fresh = await pollPrivateInbox(author)
        if (current) setRequests(fresh)
      } catch {
        if (current) setRequests(await privateRequests(author))
      }
      if (current) setNewDevices(await pendingDevices(author))
    })()
    return () => { current = false }
  }, [author, requesting])
  const loadDevices = useCallback(async () => {
    await pollPrivateInbox(author).catch(() => null)
    await syncActivityRoom(author, []).catch(() => null)
    setDevices(await ownDevices(author))
  }, [author])
  async function updateDevice(device, action) {
    setBusy(true)
    setError('')
    try {
      if (action === 'request') await requestDeviceReview(author)
      else await authorizeDevice(author, device.id, action)
      await loadDevices()
      window.dispatchEvent(new Event('private-threads-changed'))
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  useEffect(() => {
    if (!author || !devicing) return
    let current = true
    const refresh = async () => {
      const rows = await ownDevices(author)
      if (current) setDevices(rows)
    }
    void (async () => {
      await pollPrivateInbox(author).catch(() => null)
      await syncActivityRoom(author, []).catch(() => null)
      await refresh()
    })()
    const timer = setInterval(refresh, 5000)
    return () => { current = false; clearInterval(timer) }
  }, [author, devicing])
  const inboxOf = (key) => profiles?.get(key)?.private?.value?.inbox
  const uninvited = Boolean(start && !start.ticket)
  async function run(action, locked = true) {
    if (lock.current) return false
    lock.current = true
    setBusy(true)
    setError('')
    try {
      if (action) await (locked ? withThread(author, action) : action())
      await refresh()
      window.dispatchEvent(new Event('private-threads-list')) // Names and members may have changed.
      return true
    } catch (e) {
      setError(e.message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const send = (event) => run((api) => api.send(id, event))
  const area = (label, value, set) => (
    <label className="block">
      {label}
      <Textarea className="bg-background" value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )
  const recoverable = [
    ...(thread?.model.messages || []).filter((item) => item.author === author && unsent.has(item.id)),
    ...queued,
    ...(thread?.recovered || []),
  ]
  const recoveredIds = new Set((thread?.recovered || []).map((item) => item.id))
  const recoveryNeeded = Boolean(recoverable.length && (thread?.recovered?.length || syncIssue?.missing || syncIssue?.rejected ||
    thread?.deliveryError === 'rejected' || thread?.blockedEpoch || start?.failed))

  const rejoin = (thread?.blockedEpoch || thread?.rejoinPending) && !syncIssue?.missing && (
    <details className="border-t p-4 text-sm" open={thread.blockedEpoch || thread.rejoinPending || undefined}>
      <summary className="cursor-pointer text-muted-foreground">Request to rejoin</summary>
      <div className="space-y-3 pt-3">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => run(async () => {
            setRejoinCode(await requestRejoin(author, id))
          }, false)}>Get rejoin code</Button>
          <HelpPopover label="About rejoining">
            Send your rejoin code to the conversation owner and paste their approval here.
          </HelpPopover>
        </div>
        {rejoinCode && <Textarea readOnly value={rejoinCode} aria-label="Rejoin code" />}
        {area('Approval from the conversation owner', rejoinApproval, setRejoinApproval)}
        <Button disabled={busy || !rejoinApproval.trim()} onClick={async () => {
          if (await run(() => rejoinWithTicket(author, id, rejoinApproval.trim()), false)) {
            setRejoinCode('')
            setRejoinApproval('')
          }
        }}>Rejoin conversation</Button>
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  )

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6">
      <header className={sharedDraft ? 'flex min-w-0 items-center gap-2 sm:gap-3' : 'flex flex-wrap items-center gap-x-3 gap-y-1'}>
      {sharedDraft ? <>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold" title={heading}>{heading}</h1>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden="true" className="size-3 shrink-0" />
            {thread.model.draftClosed ? 'Closed private draft' : 'Private shared draft'}
          </p>
        </div>
        {canManageDraft && sharedRoot && <Button variant="ghost" size="icon-sm" className="shrink-0"
          aria-label="Add writers" title="Add writers" onClick={() => setAddingWriters(true)}>
          <UserPlus aria-hidden="true" />
        </Button>}
      </> : <>
        {group && <span className="flex size-8 items-center justify-center rounded-full bg-muted"><Users aria-hidden="true" className="size-4" /></span>}
        <h1 className={headerPeer ? 'min-w-0 text-sm font-semibold' : 'text-xl font-semibold'}>
          {headerPeer ? <a href={permalinkHref(headerPeer)}
            className="flex min-w-0 items-center gap-3 rounded-md hover:underline focus-visible:underline">
            <AuthorAvatar className="shrink-0" name={publicName(headerPeer)} image={profileOf(headerPeer)?.image?.value} />
            <span className="break-all">{heading}</span>
          </a> : devicing ? 'Devices' : requesting ? 'Message requests' : heading || 'Private conversation'}
        </h1>
        {personal ? <span className="text-sm text-muted-foreground"><Lock className="mr-1 inline size-3" />Only you</span> : <PrivateBadge />}
        {devicing ? <HelpPopover label="About devices">
          Suspend a device to pause private delivery. Remove a device marked Not mine to hide it. Both keep saved messages and can request another review. Compare device IDs before approving.
        </HelpPopover> : requesting ? <HelpPopover label="About message requests">
          Accepting opens the conversation on this device. Declining sends no reply.
        </HelpPopover> : <HelpPopover label="About private messages">
          <p>Private messages are end-to-end encrypted. New members receive the saved conversation from the first message. Start a new group for a fresh history.</p>
          <p>Message authors can give other members permission to edit. The original author stays on the message, and edits appear in its history.</p>
        </HelpPopover>}
      </>}
      {thread && <PrivateMembers thread={thread} author={author} profiles={profiles} devices={members} nameOf={memberName} group={group} busy={busy}
        onStartGroup={startGroup}
        onAdd={(people) => run(() => addPeople(author, id, people), false)}
        onRemove={(key) => run(() => removePerson(author, id, key), false)}
        onRemoveDevice={(key, device) => run((api) => api.remove(id, key, device))}
        onLeave={() => run(() => leaveThread(author, id), false)}
        onRenameDevice={(name) => run(() => renamePrivateDevice(author, name), false)}
        onRename={(text) => send({ type: 'title', text })}
        rejoin={rejoin}>
        <div className="space-y-3 pt-3">
          {area('Rejoin code from an existing device', rejoinRequest, value => {
            setRejoinRequest(value)
            setRejoinReview(null)
            setRecoveryTicket('')
          })}
          {!rejoinReview ? <Button variant="outline" disabled={busy || !rejoinRequest.trim()} onClick={() => run(async () => {
            setRejoinReview(await reviewRejoin(author, id, rejoinRequest.trim()))
          }, false)}>Review rejoin request</Button> : <>
            <p className="break-words font-medium">{rejoinReview.label} for {publicName(rejoinReview.author)}</p>
            {rejoinReview.author !== author && <p>Approval shares the full saved conversation, including messages sent while they were away.</p>}
            {rejoinReview.requestedName !== undefined && <p className="break-words text-sm">Name in the request: {rejoinReview.requestedName || 'Unnamed device'}</p>}
            <div className="flex items-center gap-1">
              <Button variant="outline" disabled={busy} onClick={() => run(async () => {
                setRecoveryTicket(await approveRejoin(author, id, rejoinRequest.trim()))
                setRejoinReview(null)
              }, false)}>Approve rejoin request</Button>
              <HelpPopover label="About approving recovery">
                Confirm who sent the request. Approval restores their device’s access to new messages.
              </HelpPopover>
            </div>
          </>}
          {recoveryTicket && <Textarea readOnly value={recoveryTicket} aria-label="Send this approval to the existing device" />}
          {error && <p role="alert">{error}</p>}
        </div>
      </PrivateMembers>}
      {sharedDraft && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label="Draft actions" title="Draft actions">
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canManageDraft && <DropdownMenuItem disabled={busy} onSelect={() => setDraftName(thread.model.draftTitle?.text || '')}>
            <Pencil aria-hidden="true" />Rename draft
          </DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => setDraftHelp(true)}>
            <CircleHelp aria-hidden="true" />About shared drafts
          </DropdownMenuItem>
          {canManageDraft && <DropdownMenuItem disabled={busy} onSelect={() => send({ type: 'draft-close' })}>
            <Archive aria-hidden="true" />Close draft for everyone
          </DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>}
      </header>
      <Dialog open={draftName !== null} onOpenChange={open => { if (!open && !busy) setDraftName(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename draft</DialogTitle>
            <DialogDescription>The title is visible to draft members. Leave it blank to use the first line.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={async event => {
            event.preventDefault()
            if (await send({ type: 'title', text: draftName.trim() })) setDraftName(null)
          }}>
            <label className="block space-y-1 text-sm">
              <span>Draft title</span>
              <Input autoFocus value={draftName ?? ''} maxLength={80} onChange={event => setDraftName(event.target.value)} />
            </label>
            <Button type="submit" disabled={busy}>Save title</Button>
            {error && <p role="alert">{error}</p>}
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={draftHelp} onOpenChange={setDraftHelp}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>About shared drafts</DialogTitle>
            <DialogDescription>Only members can read this draft. New writers receive the original draft, edits and discussion. Current writers keep editing access if the draft is published.</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
      {error && <p role="alert">{error}</p>}
      {(syncIssue || thread?.deliveryError) && <div className="space-y-2">
        <p role="status">{syncIssue?.missing
          ? 'The server no longer has this conversation. Your saved messages are still here. Start a new conversation to keep talking.'
          : syncIssue?.rejected && syncIssue.pending
            ? 'Couldn’t send. Your message is saved on this device.'
          : syncIssue?.pending || thread?.deliveryError
            ? 'Waiting to send. Your message is saved on this device.'
            : 'Couldn’t check for new messages. Check your connection and try again.'}</p>
        {!syncIssue?.missing && <Button variant="outline" size="sm" disabled={busy} onClick={() => run()}>Retry now</Button>}
      </div>}
      {recoveryNeeded && <details className={section}>
        <summary className="cursor-pointer font-medium">Recover unsent messages</summary>
        <div className="flex justify-end">
          <HelpPopover label="About recovering unsent messages">
            Copy the text into a new private message. Check the conversation before resending in case a previous attempt went through.
          </HelpPopover>
        </div>
        {recoverable.map((item) => {
          const key = item.id || item.key
          return <div key={key} className="space-y-2">
            {item.media?.length > 0 && <PrivateAttachments media={item.media} />}
            <Textarea readOnly value={item.text} aria-label="Unsent message text" rows={4} />
            <Button variant="outline" size="sm" onClick={async () => {
              try {
                await navigator.clipboard.writeText(item.text)
                setCopied(key)
              } catch {
                setCopied(null)
                setError('Clipboard access was blocked. Select and copy the unsent message text.')
              }
            }}>Copy unsent text</Button>
            {copied === key && <p role="status">Copied to clipboard.</p>}
          </div>
        })}
      </details>}
      {!syncIssue && thread?.held?.some((row) => thread.logs[row.log]) && <div className="flex items-center gap-1">
        <p role="status">Some messages are still catching up.</p>
        <HelpPopover label="About messages catching up">
          If this continues after reconnecting, you can start a new conversation from Messages. Your saved history stays here.
        </HelpPopover>
      </div>}
      {thread?.blockedEpoch && <div className="flex items-center gap-1">
        <p role="status">{thread.left ? 'You left this conversation.' : 'This device no longer has access to new messages.'}</p>
        <HelpPopover label="About restoring access">
          {thread.model.devices[thread.clientKey]?.retired
            ? 'Open ANProto on another of your devices in this conversation to reconnect automatically.'
            : 'Open Members → Request to rejoin to ask the owner for access.'} Your saved messages stay here.
        </HelpPopover>
      </div>}
      {start && (
        <div role="status" className={section}>
          <p>
            {start.failed
              ? `This invitation can't be delivered. Start again from ${thread.peerName || 'their'}${thread.peerName ? '’s' : ''} profile.`
              : start.ticket
                ? `The invitation to ${thread.peerName || 'them'} hasn't been delivered yet. It will retry automatically.`
                : `${thread.peerName || 'This person'} ${start.code === 'closed' ? "isn't accepting new private conversations" : "can't be reached yet"}.`}
          </p>
          {!start.failed && !start.ticket && <HelpPopover label="About waiting invitations">
            You can write now. ANProto sends your message when the recipient becomes reachable while the app is open.
          </HelpPopover>}
          {start.error && !['not-enabled', 'closed'].includes(start.code) && <p className="text-sm text-muted-foreground">{start.error}</p>}
          {!start.failed && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => retryStart(author, id, inboxOf), false)}>
              Retry now
            </Button>
          )}
        </div>
      )}
      {!author ? (
        <Button onClick={choose}>Choose identity</Button>
      ) : devicing ? (
        <div className="space-y-3">
          {devices === null ? <p className="text-sm text-muted-foreground">Checking your devices…</p>
            : !devices.length ? <p>No devices yet. Open Workspaces on another device signed in with your identity and it will show up here.</p>
            : devices.map((device) => {
              const label = device.name || (device.fingerprint ? 'Device ' + device.fingerprint : 'Device ' + device.id.slice(0, 8) + '…')
              const mine = device.state === 'this'
              const reviewing = device.requested && device.state === 'pending'
              let sync
              if (mine && device.requested) sync = 'Review requested. Approve this device from another active device.'
              else if (mine && device.restricted) sync = 'Private sync is paused. Request another review if this was a mistake.'
              else if (mine && device.awaitingRoom) sync = 'Waiting for device sync. If this device was previously denied, request another review.'
              else if (mine) sync = device.historyReceived
                ? <>History received on this device for {device.historyReceived.conversations} conversation{device.historyReceived.conversations === 1 ? '' : 's'} · <PrivateTime at={device.historyReceived.at} /></>
                : 'This device sends history to your authorized devices.'
              else if (reviewing) sync = 'This device requested access again. Compare its ID before sharing your history.'
              else if (device.state === 'pending') sync = 'Waiting for authorization. It can see new messages.'
              else if (device.state === 'declined') sync = 'Private delivery stops as devices sync. Remove hides this device until it requests approval again.'
              else if (device.state === 'suspended') sync = 'Private delivery is paused. Resuming also shares messages sent while paused.'
              else sync = device.historyConfirmed
                ? <>This device confirmed receipt for {device.historyConfirmed.conversations} conversation{device.historyConfirmed.conversations === 1 ? '' : 's'} · <PrivateTime at={device.historyConfirmed.at} /></>
                : 'Authorized. Waiting for this device to confirm receipt.'
              const controls = mine ? (device.restricted || device.awaitingRoom) && !device.requested ? [['Request review', 'request']] : []
                : devices[0].restricted ? []
                : device.state === 'pending' ? [[reviewing ? 'Approve again' : 'That’s my device', true], ['Not mine', false]]
                : device.state === 'authorized' ? [['Suspend', 'suspended']]
                : device.state === 'suspended' ? [['Resume', true]]
                : [['That’s my device', true], ['Remove', 'removed']]
              return (
                <div key={device.id} className={section}>
                  <p><strong>{label}</strong>
                    {device.state === 'this' && <span className="text-sm text-muted-foreground"> · This device</span>}
                    {device.state === 'pending' && <span className="text-sm text-muted-foreground"> · {reviewing ? 'Review requested' : 'Waiting for authorization'}</span>}
                    {device.state === 'authorized' && <span className="text-sm text-muted-foreground"> · Authorized{device.decidedAt > 0 && <> <PrivateTime at={device.decidedAt} /></>}</span>}
                    {(device.state === 'suspended' || (mine && device.restricted === 'suspended')) && <span className="text-sm text-muted-foreground"> · Suspended</span>}
                    {device.state === 'declined' && <span className="text-sm text-muted-foreground"> · Not mine</span>}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {device.conversations} private conversation{device.conversations === 1 ? '' : 's'}
                    {device.lastSeen > 0 && <> · Last seen <PrivateTime at={device.lastSeen} /></>}
                  </p>
                  <p className="text-sm text-muted-foreground">{sync}</p>
                  <p className="text-xs text-muted-foreground">Device ID <code>{device.id.slice(0, 12)}</code></p>
                  {controls.length > 0 && <div className="flex flex-wrap gap-2">
                    {controls.map(([text, action]) => <Button key={text} disabled={busy}
                      variant={action === true || action === 'request' ? 'default' : 'outline'}
                      onClick={() => updateDevice(device, action)}>{text}</Button>)}
                  </div>}
                </div>
              )
            })}
          {error && <p role="alert">{error}</p>}
        </div>
      ) : requesting ? (
        <div className="space-y-3">
          {newDevices.map((device) => (
            <div key={device} className={section}>
              <p><strong>A new device</strong> <small className="text-muted-foreground">{device.slice(0, 12)}</small> is requesting access.</p>
              <p className="text-sm text-muted-foreground">Compare this ID with Workspaces → Devices on the other device. Approval shares your private message history.</p>
              <div className="flex gap-2">
                <Button disabled={busy} onClick={async () => {
                  setBusy(true); setError('')
                  try {
                    await authorizeDevice(author, device, true)
                    setNewDevices(await pendingDevices(author))
                    window.dispatchEvent(new Event('private-threads-changed'))
                  } catch (e) { setError(e.message) } finally { setBusy(false) }
                }}>That’s my device</Button>
                <Button variant="outline" disabled={busy} onClick={async () => {
                  setBusy(true); setError('')
                  try {
                    await authorizeDevice(author, device, false)
                    setNewDevices(await pendingDevices(author))
                  } catch (e) { setError(e.message) } finally { setBusy(false) }
                }}>Not mine</Button>
              </div>
            </div>
          ))}
          {!requests.length && !newDevices.length && <p>No requests.</p>}
          {requests.map((request) => {
            // The name in the invitation is only a claim. Use their signed profile and show the key.
            const shortKey = request.owner.slice(0, 8) + '…'
            const profileName = profiles?.get(request.owner)?.name?.value
            const members = Object.keys(JSON.parse(request.ticket).data.roles || {}).filter((key) => key !== author)
            const others = members.length > 0 && ' with ' + peopleNames(members.map((key) => profiles?.get(key)?.name?.value || shortPublicKey(key)))
            return (
              <div key={request.id} className={section}>
                <p><strong>{profileName || shortKey}</strong>{profileName && <small className="text-muted-foreground" title={request.owner}> {shortKey}</small>} wants to {request.draft ? 'share a draft with you' : others ? 'add you to a group' : 'message you'}{others}</p>
                <div className="flex gap-2">
                  <Button disabled={busy} onClick={async () => {
                    setBusy(true); setError('')
                    try {
                      const t = await acceptRequest(author, request, profileName)
                      window.dispatchEvent(new Event('private-threads-changed'))
                      location.hash = 'private/' + t.id
                    } catch (e) { setError(e.message) } finally { setBusy(false) }
                  }}>Accept</Button>
                  <Button variant="outline" disabled={busy} onClick={async () => {
                    setBusy(true)
                    try {
                      await declineRequest(author, request)
                      setRequests(await privateRequests(author))
                      window.dispatchEvent(new Event('private-threads-changed'))
                    } catch (e) { setError(e.message) } finally { setBusy(false) }
                  }}>Decline</Button>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        thread && (
          <>
            <div className="flex min-w-0 flex-1 flex-col gap-3">
                <h2 className="sr-only">Messages</h2>
                {missingDraft && <p role="status" className="text-sm text-muted-foreground">
                  The opening draft hasn’t synced to this device. On a device with the draft, open Workspaces → Devices and check that this device is authorized.
                </p>}
                <ol aria-label="Private messages" className="space-y-3">
                  {thread.model.messages.flatMap((m, index) => {
                    const document = privateDocument(thread.model, m)
                    const { current: base, policy } = document
                    const eligible = privateWriters(thread.model, m)
                    const writers = (policy?.parsed.writers || []).filter(key => eligible.includes(key))
                    const publication = publicationReview(thread.model, m, document)
                    const isOwner = m.author === author
                    const reviewing = publication.proposal?.writers.includes(author) || (isOwner && publication.proposal)
                    const canReview = !publication.published && (base?.parsed.body || m.text).trim() && (isOwner || reviewing)
                    const canEdit = canEditDocument(m, policy, author) && (isOwner || eligible.includes(author))
                    const canManage = isOwner && (eligible.length > 0 || Boolean(policy?.parsed.writers.length))
                    return [...noticesAt(index), <li key={m.id}>
                      <PrivateMessage message={m} document={document} nameFor={publicName}
                        waiting={unsent.has(m.id)} delivery={unsent.has(m.id) || unsent.has(base?.id) ? 'Waiting to send' : recoveredIds.has(m.id) ? 'Recovered unsent text' : m.forwarded ? 'History shared by the room owner' : undefined} name={publicName(m.author)} image={profileOf(m.author)?.image?.value}
                        profiles={profiles} identity={author} reactions={reactionsTo(m.id)} replyContext={replyContext(m.reply)}
                        disabled={thread.blockedEpoch || uninvited || sending} onReact={react}
                        editForm={editing?.target.id === m.id && <form className="space-y-2" onSubmit={saveRevision}>
                          <Textarea {...editTextProps} ref={editField} autoFocus rows={3} />
                          <div className="flex justify-end gap-2">
                            <FocusedWriting {...editTextProps} field={editField} disabled={sending} committing={sending}
                              action={{ label: 'Save', icon: Save, disabled: !editing.text.trim(), run: () => saveRevision() }} />
                            <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => setEditing(null)}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={sending || !editing.text.trim()}>Save</Button>
                          </div>
                        </form>}
                        publication={publication.published?.post}
                        reviewPending={Boolean(reviewing && publication.current && !publication.published)}
                        onPublication={canReview ? () => setPublicationTarget(m.id) : undefined}
                        onManageWriters={canManage ? () => setWriterPicker({ target: m, base, policy, eligible, initial: writers }) : undefined}
                        onEdit={canEdit ? () => setEditing({ target: m, base, policy, text: base?.parsed.body || m.text }) : undefined}
                        onReply={(target) => { const parent = { id: target.id, author: target.author, text: (base?.parsed.body || target.text).slice(0, 160) }; setReply(parent); saveInput(message, parent, draftWriters); composer.current?.focus() }} />
                    </li>]
                  })}
                  {noticesAt(thread.model.messages.length)}
                  {queued.map(({ key, text, reply, at }) => (
                    <li key={key}>
                      <PrivateMessage waiting delivery={`Waiting for ${thread.peerName || 'the recipient'}`} message={{ id: key, author, text, at }} name={publicName(author)}
                        image={profileOf(author)?.image?.value} profiles={profiles} identity={author} disabled replyContext={replyContext(reply)}
                        onRemove={() => run(() => unqueueMessage(author, id, key), false)} />
                    </li>
                  ))}
                </ol>
                <div ref={composerCard} className="sticky z-10 mt-auto bg-background pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
                  style={{ bottom: 'var(--preview-keyboard-inset, 0px)' }}>
                {newMessages > 0 && <Button className="mx-auto mb-2 flex" size="sm" variant="secondary" onClick={jumpToLatest}>
                  ↓ {newMessages} new {newMessages === 1 ? 'message' : 'messages'}
                </Button>}
                <Card size="sm" className="gap-2">
                  <CardContent className="space-y-2">
                    {uploadStatus}
                    {draftSaveFailed && <p role="alert" className="text-sm text-destructive">Could not save this draft.</p>}
                    {hasDraft && <div className="flex items-center justify-between gap-2">
                      <p className="text-xs text-muted-foreground">Only you until you send</p>
                      <Button size="sm" variant="ghost" disabled={sending} onClick={() => {
                        void closeInput('deleted').then(() => {
                          setMessage(''); setAttachments([]); setReply(null); setDraftWriters([])
                        }).catch(() => setDraftSaveFailed(true))
                      }}>Discard draft</Button>
                    </div>}
                    {reply && (
                      <p className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate">Replying to {nameOf(reply.author)}: {reply.text}</span>
                        <Button variant="ghost" size="icon-xs" aria-label="Cancel reply" title="Cancel reply" onClick={() => { setReply(null); saveInput(message, null, draftWriters) }}><X /></Button>
                      </p>
                    )}
                    <Textarea {...messageTextProps} ref={composer} rows={1} className="max-h-40 min-h-10 resize-none"
                      onKeyDown={(event) => {
                        // On touch keyboards Enter makes a new line. The button sends.
                        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || matchMedia('(pointer: coarse)').matches) return
                        event.preventDefault()
                        submit()
                      }} />
                    {(canAttach || attachments.length > 0) && <MediaAttachments {...mediaProps} input={mediaInput} />}
                  </CardContent>
                  <CardFooter className="justify-between gap-3 bg-transparent py-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-muted-foreground" title="Encrypted"><Lock aria-hidden="true" className="size-3.5" /><span className="sr-only">Encrypted</span></span>
                      <FocusedWriting {...messageTextProps} field={composer} disabled={!canCompose || sending} committing={sending}
                        onOpenChange={open => { focusedDraftOpen.current = open }}
                        media={canAttach || attachments.length > 0 ? { ...mediaProps, pickerDisabled: !canAttach } : undefined}
                        action={{ label: 'Send message', icon: Send, disabled: sendDisabled, run: submit }}
                        preview={(error || attachments.length > 0) && <>
                          <PostBody body={message.trim()} quiet />
                          {attachments.length > 0 && <DraftAttachmentsPreview attachments={attachments} />}
                          {uploadStatus}
                          {error && <p role="alert" className="text-destructive">{error}</p>}
                        </>} />
                      {canAttach && <MediaPicker input={mediaInput} disabled={mediaProps.disabled} />}
                      {!thread.model.draftWorkspace && draftEligible.length > 0 && <ComposerAction icon={UserPlus}
                        label={chosenWriters.length ? 'Manage writers' : 'Add writers'} disabled={!canCompose || sending}
                        className={chosenWriters.length ? 'text-primary' : undefined}
                        onClick={() => setWriterPicker({ eligible: draftEligible, initial: chosenWriters })} />}
                    </div>
                    <Button disabled={sendDisabled} aria-label="Send message" onClick={submit}><Send aria-hidden="true" />Send</Button>
                  </CardFooter>
                </Card>
                </div>
            </div>
          </>
        )
      )}
      {addingWriters && <ChoosePerson title="Add writers" description="New writers receive the original draft, all edits and the full discussion. Start a new draft for a fresh history."
        profiles={profiles} identity={author} exclude={othersIn(thread, author)} selectionLimit={Math.max(0, writerLimit - othersIn(thread, author).length)}
        onClose={() => setAddingWriters(false)}
        actions={[{ label: 'Invite writers', run: async people => {
          if (await run(() => addPeople(author, id, people), false)) setAddingWriters(false)
        } }]} />}
      {writerPicker && <ChoosePerson title={writerPicker.target ? 'Manage writers' : 'Add writers'}
        description="Choose who can edit."
        identity={author} profiles={profiles} nameFor={publicName} writerSelection eligible={writerPicker.eligible}
        initialKeys={writerPicker.initial} selectionLimit={writerLimit}
        actions={[{ label: writerPicker.target ? 'Save' : 'Done', allowEmpty: true, run: saveWriters }]}
        onClose={() => setWriterPicker(null)} />}
      {publicationMessage && <PrivatePublicationDialog key={publicationMessage.id}
        thread={thread} message={publicationMessage} document={privateDocument(thread.model, publicationMessage)}
        author={author} nameFor={publicName} fallbackProfile={{ name: profileOf(author)?.name?.value, image: profileOf(author)?.image?.value }}
        onThread={setThread} onClose={() => setPublicationTarget(null)} />}
    </section>
  )
}
