import { GroupJoinRequest } from './PrivateJoinCode'
import { canEditDocument, writerLimit } from '../../shared/client/document-revisions.js'
import { ChoosePerson } from './ChoosePerson'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Lock, Send, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { AuthorAvatar } from './AuthorAvatar'
import { recordEmoji } from './emoji-history'
import { permalinkHref, shortPublicKey } from './messages'
import { peopleNames } from './private-names'
import { PrivateMembers, PrivateNotice } from './PrivateMembers'
import { PrivateBadge, PrivateMessage } from './PrivateMessage'
import { withThread, privateRequests, acceptRequest, declineRequest, pollPrivateInbox, retryStart, sendMessage, unqueueMessage, markThreadRead, startGroupWith, addPeople, removePerson, joinWithTicket, leaveThread, inviteByCode, parseGroupJoin, requestRejoin, renamePrivateDevice, reviewRejoin, approveRejoin, rejoinWithTicket, isGroup, othersIn, startOf } from './private-browser'
import { devicesOf, enrolled, privateMessageLimit, queuedIn, privateDocument, privateWriters } from './private-events'

const field = 'w-full rounded-md border bg-background p-2'
const section = 'space-y-3 rounded-lg border p-4'
export default function PrivateWorkspace(props) {
  const route = parseGroupJoin(props.id)
  return route ? <GroupJoinRequest {...props} route={route} /> : <PrivateConversation {...props} />
}

function PrivateConversation({ id, author, profiles, choose }) {
  const [thread, setThread] = useState(null)
  const members = thread ? devicesOf(thread.model) : []
  const unsent = new Set((thread?.out || []).map((row) => row.shows || row.id))
  const queued = thread ? queuedIn(thread.model) : []
  const start = thread && startOf(thread)
  const [error, setError] = useState('')
  const [syncIssue, setSyncIssue] = useState(null)
  const [copied, setCopied] = useState(null)
  const [busy, setBusy] = useState(false)
  const inputKey = 'wiredove-shadcn:private-input:' + author + ':' + id
  const [saved] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(inputKey)) || {}
    } catch {
      return {}
    }
  })
  const [message, setMessage] = useState(saved.message || '')
  const [draftWriters, setDraftWriters] = useState(saved.writers || [])
  const [writerPicker, setWriterPicker] = useState(null)
  const [editing, setEditing] = useState(null)
  const [reply, setReply] = useState(saved.reply || null)
  useEffect(() => {
    if (author) sessionStorage.setItem(inputKey, JSON.stringify({ message, reply, writers: draftWriters }))
  }, [author, inputKey, message, reply, draftWriters])
  const [recipient, setRecipient] = useState('')
  const [offer, setOffer] = useState('')
  const [ticket, setTicket] = useState('')
  const [replace, setReplace] = useState(false)
  const [rejoinCode, setRejoinCode] = useState('')
  const [rejoinApproval, setRejoinApproval] = useState('')
  const [rejoinRequest, setRejoinRequest] = useState('')
  const [rejoinReview, setRejoinReview] = useState(null)
  const lock = useRef(false)
  const joining = id === 'join'
  const requesting = id === 'requests'
  const [requests, setRequests] = useState([])
  const nameOf = (key) => key === author ? 'You' : thread?.peerName && key === thread?.peer ? thread.peerName : key.slice(0, 8) + '…'
  const [sending, setSending] = useState(false)
  const composer = useRef(null)
  const composerCard = useRef(null)
  const focusedComposer = useRef(false)
  const canCompose = Boolean(thread?.ready && !thread.blockedEpoch)
  useEffect(() => {
    if (!canCompose || !composer.current || focusedComposer.current || !matchMedia('(pointer: fine)').matches) return
    focusedComposer.current = true
    if (document.activeElement === document.body) composer.current.focus({ preventScroll: true })
  }, [canCompose])
  const messageCount = (thread?.model.messages.length || 0) + queued.length
  const shown = useRef(0)
  useEffect(() => {
    // Open at the latest message. After that follow new ones only for a reader who
    // is already near the end, or who just wrote one.
    if (!messageCount || messageCount === shown.current || !composerCard.current?.offsetParent) return
    const page = document.documentElement
    const nearEnd = page.scrollHeight - window.innerHeight - window.scrollY < 480
    const mine = queuedIn(thread.model).length || thread.model.messages.at(-1)?.author === author
    if (!shown.current || nearEnd || mine) window.scrollTo({ top: page.scrollHeight, behavior: 'instant' })
    shown.current = messageCount
  }, [messageCount, thread, author])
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
    if (!parent) return { id: target, excerpt: 'From before you joined' , onOpen: () => {} }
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
  const withKeys = (keys) => keys.map((key) => ({ key, name: publicName(key), inbox: profileOf(key)?.private?.value?.inbox }))
  const startGroup = (keys, people) => run(async () => {
    const t = await startGroupWith(author, { people: [...withKeys(keys), ...people], ownerName: profileOf(author)?.name?.value })
    window.dispatchEvent(new Event('private-threads-changed'))
    location.hash = 'private/' + t.id
  }, false)
  // Notices that fall just before the message at this position.
  const noticesAt = (position) => thread.model.notices.filter((entry) =>
    entry.at > (thread.model.messages[position - 1]?.at ?? -Infinity) && entry.at <= (thread.model.messages[position]?.at ?? Infinity))
    .map((entry) => <li key={'notice:' + entry.id + entry.type}><PrivateNotice entry={entry} nameOf={memberName} owner={thread.model.owner} isGroup={group} /></li>)
  const memberName = (key) => key === author ? 'You' : publicName(key)
  const heading = !thread ? 'Private conversation'
    : group ? thread.model.title || peopleNames(othersIn(thread, author).map(publicName)) || 'Private group'
    : thread.peer ? publicName(thread.peer) : ''
  async function react(target, { emoji, active }) {
    try {
      setThread(await sendMessage(author, id, { type: 'reaction', target: target.id, emoji, active }))
      if (active) recordEmoji(author, emoji)
    } catch (e) { toast.error(e.message) }
  }
  async function submit() {
    if (sending || !message.trim()) return
    if (message.length > privateMessageLimit) {
      setError(`Messages can be up to ${privateMessageLimit.toLocaleString()} characters. Shorten your message and try again.`)
      return
    }
    setSending(true)
    setError('')
    try {
      setThread(await sendMessage(author, id, { type: 'message', text: message, reply: reply?.id, ...(chosenWriters.length && { writers: chosenWriters }) }))
      setMessage('')
      setDraftWriters([])
      setReply(null)
    } catch (e) { setError(e.message) } finally {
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
    event.preventDefault()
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
    if (!author || joining || requesting) return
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
      if (!t || document.hidden || t.seen === t.model.count) return
      await markThreadRead(author, id)
      window.dispatchEvent(new Event('private-threads-list'))
    })
  }, [author, id, joining, requesting])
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
    })()
    return () => { current = false }
  }, [author, requesting])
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
      <textarea className={field} value={value} onChange={(e) => set(e.target.value)} />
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
        <p className="text-muted-foreground">Send your rejoin code to the conversation owner.</p>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => run(async () => {
          setRejoinCode(await requestRejoin(author, id))
        }, false)}>Get rejoin code</Button>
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
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {group && <span className="flex size-8 items-center justify-center rounded-full bg-muted"><Users aria-hidden="true" className="size-4" /></span>}
      {!group && thread?.peer && <a href={permalinkHref(thread.peer)} aria-label={'Profile for ' + publicName(thread.peer)}>
        <AuthorAvatar name={publicName(thread.peer)} image={profileOf(thread.peer)?.image?.value} />
      </a>}
      <h1 className="text-xl font-semibold">
        {requesting ? 'Message requests' : joining ? 'Join a private thread' : heading || 'Private conversation'}
      </h1>
      <PrivateBadge />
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
          <p className="text-muted-foreground">For agents, or anyone whose app cannot be reached. Ask for their join request, then send back the invitation privately.</p>
                  <Input
                    aria-label="Invitee ANProto public key"
                    placeholder="Invitee ANProto public key"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                  />
                  {area('Invitee’s join request', offer, setOffer)}
                  <label className="block">
                    <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />{' '}
                    Approve replacement for a revoked client
                  </label>
                  <Button
                    onClick={() =>
                      run(async () =>
                        setTicket(await inviteByCode(author, id, { offer: offer.trim(), recipient: recipient.trim(), replace })),
                      false)
                    }
                  >
                    Create invitation
                  </Button>
                  {Object.values(thread.invites || {}).filter((invite) => !thread.model.joined[invite.recipient] && enrolled(thread.model, invite.key)).map((invite) =>
                    <Button key={invite.key} variant="outline" onClick={() => run(async (api) => setTicket(await api.invitation(thread, invite.key)))}>
                      Show invitation for {publicName(invite.recipient)}
                    </Button>)}
                  <div className="space-y-2 border-t pt-3">
                    {area('Request to rejoin from an existing device', rejoinRequest, (value) => {
                      setRejoinRequest(value)
                      setRejoinReview(null)
                    })}
                    {!rejoinReview ? <Button variant="outline" disabled={busy || !rejoinRequest.trim()} onClick={() => run(async () => {
                      setRejoinReview(await reviewRejoin(author, id, rejoinRequest.trim()))
                    }, false)}>Review rejoin request</Button> : <>
                      <p className="break-words font-medium">{rejoinReview.label} for {publicName(rejoinReview.author)}</p>
                      {rejoinReview.requestedName !== undefined && <p className="break-words text-sm">Name in the request: {rejoinReview.requestedName || 'Unnamed device'}</p>}
                      <p className="text-xs text-muted-foreground">Confirm who sent the request before approving. This gives their device access to new messages.</p>
                      <Button variant="outline" disabled={busy} onClick={() => run(async () => {
                        setTicket(await approveRejoin(author, id, rejoinRequest.trim()))
                        setRejoinReview(null)
                      }, false)}>Approve rejoin request</Button>
                    </> }
                  </div>
                  {ticket && area('Send this invitation to the recipient', ticket, setTicket)}
        </div>
      </PrivateMembers>}
      </header>
      {error && <p role="alert">{error}</p>}
      {(syncIssue || thread?.deliveryError) && <div className="space-y-2">
        <p role="status">{syncIssue?.missing
          ? 'The server no longer has this conversation. Your saved messages are still here. Start a new conversation to keep talking.'
          : syncIssue?.rejected && syncIssue.pending
            ? 'The server rejected a send. Your message is still saved here. If retrying fails, recover the text below.'
          : syncIssue?.pending || thread?.deliveryError
            ? 'Your message is saved on this device and still waiting to send. ANProto retries while the conversation is open.'
            : 'Couldn’t check for new messages. Check your connection and try again.'}</p>
        {!syncIssue?.missing && <Button variant="outline" size="sm" disabled={busy} onClick={() => run()}>Retry now</Button>}
      </div>}
      {recoveryNeeded && <details className={section}>
        <summary className="cursor-pointer font-medium">Recover unsent messages</summary>
        <p className="text-sm text-muted-foreground">Copy this text into a new private message. The original stays here. Check the conversation before resending in case a previous attempt went through.</p>
        {recoverable.map((item) => {
          const key = item.id || item.key
          return <div key={key} className="space-y-2">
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
      {!syncIssue && thread?.held?.some((row) => thread.logs[row.log]) && <p role="status">
        Some messages are still catching up. If this continues after reconnecting, open Messages and choose New message to keep talking. Your saved history stays here.
      </p>}
      {thread?.blockedEpoch && <p role="status">{thread.left ? 'You left.' : thread.model.devices[thread.clientKey]?.retired
        ? 'This device was inactive and needs to reconnect. Open ANProto on another of your devices in this conversation to rejoin automatically.'
        : 'This device is no longer in the conversation. Ask for a new invitation to rejoin.'} Your saved messages are still here.</p>}
      {start && (
        <div role="status" className={section}>
          <p>
            {start.failed
              ? `This invitation can't be delivered. Start again from ${thread.peerName || 'their'}${thread.peerName ? '’s' : ''} profile.`
              : start.ticket
                ? `The invitation to ${thread.peerName || 'them'} hasn't been delivered yet. It will retry automatically.`
                : `${thread.peerName || 'This person'} ${start.code === 'closed' ? "isn't accepting new private conversations" : "can't be reached yet"}. You can write now. ANProto will send your message when they become reachable while the app is open.`}
          </p>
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
      ) : requesting ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">People who started a conversation with you from your profile. Accepting joins with this device; declining sends nothing back.</p>
          {!requests.length && <p>No requests.</p>}
          {requests.map((request) => {
            // The name in the invitation is only a claim. Use their signed profile and show the key.
            const shortKey = request.owner.slice(0, 8) + '…'
            const profileName = profiles?.get(request.owner)?.name?.value
            const members = Object.keys(JSON.parse(request.ticket).data.roles || {}).filter((key) => key !== author)
            const others = members.length > 0 && ' with ' + peopleNames(members.map((key) => profiles?.get(key)?.name?.value || shortPublicKey(key)))
            return (
              <div key={request.id} className={section}>
                <p><strong>{profileName || shortKey}</strong>{profileName && <small className="text-muted-foreground" title={request.owner}> {shortKey}</small>} wants to {others ? 'add you to a group' : 'message you'}{others}</p>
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
      ) : joining ? (
        <fieldset className={section} disabled={busy}>
          <Button onClick={() => run(async (_api, _db, keys) => setOffer((await keys()).offer))}>
            Get my join request
          </Button>
          {offer && (
            <>
              <p>Waiting to join. Send your identity and this request to the owner.</p>
              {area('My join request', offer, setOffer)}
            </>
          )}
          <Input
            aria-label="Owner ANProto public key"
            placeholder="Owner ANProto public key"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
          />
          {area('Invitation from the owner', ticket, setTicket)}
          <Button
            onClick={() =>
              run(async () => {
                const t = await joinWithTicket(author, ticket, recipient.trim())
                window.dispatchEvent(new Event('private-threads-changed'))
                location.hash = 'private/' + t.id
              }, false)
            }
          >
            Join thread
          </Button>
        </fieldset>
      ) : (
        thread && (
          <>
            <div className="flex min-w-0 flex-1 flex-col gap-3">
                <h2 className="sr-only">Messages</h2>
                {!messageCount && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Lock aria-hidden="true" className="size-4" />Only people in this conversation can read what you write here.</p>}
                <ol aria-label="Private messages" className="space-y-3">
                  {thread.model.messages.flatMap((m, index) => {
                    const document = privateDocument(thread.model, m)
                    const { current: base, policy } = document
                    const eligible = privateWriters(thread.model, m)
                    const writers = (policy?.parsed.writers || []).filter(key => eligible.includes(key))
                    const isOwner = m.author === author
                    const canEdit = canEditDocument(m, policy, author) && (isOwner || eligible.includes(author))
                    const canManage = isOwner && (eligible.length > 0 || Boolean(policy?.parsed.writers.length))
                    return [...noticesAt(index), <li key={m.id}>
                      <PrivateMessage message={m} document={document} writers={writers} nameFor={publicName}
                        waiting={unsent.has(m.id)} delivery={unsent.has(m.id) || unsent.has(base?.id) ? 'Waiting to send' : recoveredIds.has(m.id) ? 'Recovered unsent text' : undefined} name={publicName(m.author)} image={profileOf(m.author)?.image?.value}
                        profiles={profiles} identity={author} reactions={reactionsTo(m.id)} replyContext={replyContext(m.reply)}
                        disabled={thread.blockedEpoch || uninvited || sending} onReact={react}
                        editForm={editing?.target.id === m.id && <form className="space-y-2" onSubmit={saveRevision}>
                          <Textarea autoFocus aria-label="Edit private message" value={editing.text} maxLength={privateMessageLimit}
                            onChange={event => setEditing({ ...editing, text: event.target.value })} readOnly={sending} rows={3} />
                          <div className="flex justify-end gap-2">
                            <Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => setEditing(null)}>Cancel</Button>
                            <Button type="submit" size="sm" disabled={sending || !editing.text.trim()}>Save</Button>
                          </div>
                        </form>}
                        onManageWriters={canManage ? () => setWriterPicker({ target: m, base, policy, eligible, initial: writers }) : undefined}
                        onEdit={canEdit ? () => setEditing({ target: m, base, policy, text: base?.parsed.body || m.text }) : undefined}
                        onReply={(target) => { setReply({ ...target, text: base?.parsed.body || target.text }); composer.current?.focus() }} />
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
                <Card size="sm" className="gap-2">
                  <CardContent className="space-y-2">
                    {reply && (
                      <p className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate">Replying to {nameOf(reply.author)}: {reply.text}</span>
                        <Button variant="ghost" size="icon-xs" aria-label="Cancel reply" title="Cancel reply" onClick={() => setReply(null)}><X /></Button>
                      </p>
                    )}
                    <Textarea ref={composer} rows={1} className="max-h-40 min-h-10 resize-none" aria-label="Message" value={message} readOnly={sending} disabled={!canCompose}
                      placeholder={heading ? `Send private message to ${heading}…` : 'Send private message…'}
                      onChange={(event) => setMessage(event.target.value)}
                      onKeyDown={(event) => {
                        // On touch keyboards Enter makes a new line. The button sends.
                        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || matchMedia('(pointer: coarse)').matches) return
                        event.preventDefault()
                        submit()
                      }} />
                  </CardContent>
                  <CardFooter className="justify-between gap-3 bg-transparent py-0">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="shrink-0 text-muted-foreground" title="Encrypted"><Lock aria-hidden="true" className="size-3.5" /><span className="sr-only">Encrypted</span></span>
                      {draftEligible.length > 0 && <Button type="button" variant="ghost" size="sm" disabled={!canCompose || sending}
                        aria-label={chosenWriters.length ? 'Manage writers' : 'Add writers'}
                        className="min-w-0 justify-start" onClick={() => setWriterPicker({ eligible: draftEligible, initial: chosenWriters })}>
                        <span className="truncate">{chosenWriters.length ? 'With ' + chosenWriters.map(publicName).join(', ') : 'Add writers'}</span>
                      </Button>}
                    </div>
                    <Button disabled={sending || !canCompose || !message.trim()} aria-label="Send message" onClick={submit}><Send aria-hidden="true" />Send</Button>
                  </CardFooter>
                </Card>
                </div>
            </div>
          </>
        )
      )}
      {writerPicker && <ChoosePerson title={writerPicker.target ? 'Manage writers' : 'Add writers'}
        description="Choose who can edit."
        identity={author} profiles={profiles} nameFor={publicName} writerSelection eligible={writerPicker.eligible}
        initialKeys={writerPicker.initial} selectionLimit={writerLimit}
        actions={[{ label: writerPicker.target ? 'Save' : 'Done', allowEmpty: true, run: saveWriters }]}
        onClose={() => setWriterPicker(null)} />}
    </section>
  )
}
