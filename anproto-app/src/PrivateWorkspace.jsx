import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardFooter } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { FileText, Lock, MessagesSquare, Send, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { AuthorAvatar } from './AuthorAvatar'
import { recordEmoji } from './emoji-history'
import { permalinkHref, shortPublicKey } from './messages'
import { peopleNames } from './private-names'
import { PrivateMembers, PrivateNotice } from './PrivateMembers'
import { PrivateBadge, PrivateMessage, PrivateTime } from './PrivateMessage'
import { withThread, privateRequests, acceptRequest, declineRequest, pollPrivateInbox, retryStart, sendMessage, unqueueMessage, markThreadRead, startGroupWith, addPeople, removePerson, joinWithTicket, leaveThread, inviteByCode, isGroup, othersIn } from './private-browser'
import { roster } from './private-mls'
import { hostedPreview, publishPost, retryPost } from './social'

const field = 'w-full rounded-md border bg-background p-2'
const section = 'space-y-3 rounded-lg border p-4'
export default function PrivateWorkspace({ id, author, profiles, choose }) {
  const [thread, setThread] = useState(null)
  const [members, setMembers] = useState([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inputKey = 'wiredove-shadcn:private-input:' + author + ':' + id
  const [saved] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(inputKey)) || {}
    } catch {
      return {}
    }
  })
  const [workingEdit, setEditing] = useState(saved.editing)
  const [message, setMessage] = useState(saved.message || '')
  const [reply, setReply] = useState(saved.reply || null)
  const editing =
    workingEdit === undefined && thread?.kind === 'draft' && !thread.model.draft
      ? { text: '', base: null }
      : workingEdit
  useEffect(() => {
    if (author) sessionStorage.setItem(inputKey, JSON.stringify({ editing: workingEdit, message, reply }))
  }, [author, inputKey, workingEdit, message, reply])
  const [tab, setTab] = useState(saved.editing ? 'draft' : '')
  const [recipient, setRecipient] = useState('')
  const [offer, setOffer] = useState('')
  const [ticket, setTicket] = useState('')
  const [role, setRole] = useState('member')
  const [share, setShare] = useState(false)
  const [replace, setReplace] = useState(false)
  const [preview, setPreview] = useState(null)
  const [publication, setPublication] = useState(null)
  const lock = useRef(false)
  const owner = thread?.model.owner === author
  const editor = owner || thread?.model.roles[author] === 'editor'
  const draft = thread?.model.draft
  const joining = id === 'join'
  const requesting = id === 'requests'
  const [requests, setRequests] = useState([])
  const nameOf = (key) => key === author ? 'You' : thread?.peerName && key === thread?.peer ? thread.peerName : key.slice(0, 8) + '…'
  const pane = tab || thread?.kind || 'conversation'
  const [sending, setSending] = useState(false)
  const composer = useRef(null)
  const composerCard = useRef(null)
  const messageCount = (thread?.model.messages.length || 0) + (thread?.outbox?.length || 0)
  const shown = useRef(0)
  useEffect(() => {
    // Open at the latest message. After that follow new ones only for a reader who
    // is already near the end, or who just wrote one.
    if (!messageCount || messageCount === shown.current || !composerCard.current?.offsetParent || pane !== 'conversation') return
    const page = document.documentElement
    const nearEnd = page.scrollHeight - window.innerHeight - window.scrollY < 480
    const mine = thread.outbox?.length || thread.model.messages.at(-1)?.author === author
    if (!shown.current || nearEnd || mine) window.scrollTo({ top: page.scrollHeight, behavior: 'instant' })
    shown.current = messageCount
  }, [messageCount, pane, thread, author])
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
  const replyContext = (target) => {
    if (!target) return undefined
    const parent = thread.model.messages.find((m) => m.id === target)
    if (!parent) return { id: target, excerpt: 'From before you joined' , onOpen: () => {} }
    return {
      id: target, author: publicName(parent.author), image: profileOf(parent.author)?.image?.value,
      excerpt: parent.text.replace(/\s+/g, ' ').trim().slice(0, 160),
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
  const noticesAt = (position) => (thread.model.notices || []).filter((entry) => entry.after === position)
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
    setSending(true)
    setError('')
    try {
      setThread(await sendMessage(author, id, { type: 'message', text: message, reply: reply?.id }))
      setMessage('')
      setReply(null)
    } catch (e) { setError(e.message) } finally {
      setSending(false)
      requestAnimationFrame(() => composer.current?.focus())
    }
  }
  const refresh = useCallback(async () => {
    if (!author || joining || requesting) return
    await withThread(author, async (api, db) => {
      const cached = await db.get('threads', id)
      if (cached) setThread(cached)
      setPublication(await db.get('local', 'post:' + id))
      const t = await api.sync(id)
      setThread(t)
      setMembers(t.group ? await roster(t.group) : [])
      return t
    }).then(async (t) => {
      if (document.hidden || (t.seen === t.model.messages.length && t.seenDraft === t.model.draft?.id)) return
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
  const uninvited = Boolean(thread?.start && !thread.start.ticket)
  async function run(action, locked = true) {
    if (lock.current) return false
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await (locked ? withThread(author, action) : action())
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
  const canPublish = owner && draft && !publication?.pending && publication?.revision !== draft.id
  const showDraft = Boolean(thread && (pane === 'draft' || draft || thread.kind === 'draft'))
  function startEdit(text = draft?.text || '', extra = {}) {
    setEditing({ text, base: draft?.id ?? thread?.model.base ?? null, ...extra })
    setTab('draft')
  }
  const area = (label, value, set) => (
    <label className="block">
      {label}
      <textarea className={field} value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )
  return (
    <section className={'mx-auto flex w-full flex-1 flex-col gap-4 px-4 pt-4 sm:px-6 sm:pt-6 ' + (showDraft ? 'max-w-5xl' : 'max-w-2xl')}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {group && <span className="flex size-8 items-center justify-center rounded-full bg-muted"><Users aria-hidden="true" className="size-4" /></span>}
      {!group && thread?.peer && <a href={permalinkHref(thread.peer)} aria-label={'Profile for ' + publicName(thread.peer)}>
        <AuthorAvatar name={publicName(thread.peer)} image={profileOf(thread.peer)?.image?.value} />
      </a>}
      <h1 className="text-xl font-semibold">
        {requesting ? 'Message requests' : joining ? 'Join a private thread' : heading ? (pane === 'draft' ? `Draft with ${heading}` : heading) : pane === 'draft' ? 'Shared draft' : 'Private conversation'}
      </h1>
      <PrivateBadge />
      {thread && <PrivateMembers thread={thread} author={author} profiles={profiles} devices={members} nameOf={memberName} group={group} busy={busy}
        onStartGroup={startGroup}
        onAdd={(people, share) => run(() => addPeople(author, id, people, { share }), false)}
        onRemove={(key) => run(() => removePerson(author, id, key), false)}
        onRemoveDevice={(key, device) => run((api) => api.remove(id, key, device))}
        onLeave={() => run(() => leaveThread(author, id), false)}
        onRole={(key, role) => send({ type: 'role', author: key, role })}
        onRename={(text) => send({ type: 'title', text })}>
        <div className="space-y-3 pt-3">
          <p className="text-muted-foreground">For agents, or anyone whose app cannot be reached. Ask for their join request, then send back the invitation privately.</p>
                  <Input
                    aria-label="Invitee ANProto public key"
                    placeholder="Invitee ANProto public key"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value)}
                  />
                  {area('Invitee’s join request', offer, setOffer)}
                  <label>
                    Role{' '}
                    <select value={role} onChange={(e) => setRole(e.target.value)}>
                      <option>member</option>
                      <option>editor</option>
                    </select>
                  </label>
                  {draft && (
                    <label className="block">
                      <input
                        type="checkbox"
                        checked={Boolean(share)}
                        onChange={(e) => setShare(e.target.checked ? { ...draft } : null)}
                      />{' '}
                      Share this draft revision
                      {share && (
                        <span className="block whitespace-pre-wrap">
                          {share.id} · {share.text}
                        </span>
                      )}
                    </label>
                  )}
                  <label className="block">
                    <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />{' '}
                    Approve replacement for a revoked client
                  </label>
                  <Button
                    onClick={() =>
                      run(async () =>
                        setTicket(await inviteByCode(author, id, { offer: offer.trim(), recipient: recipient.trim(), role, share, replace })),
                      false)
                    }
                  >
                    Create invitation
                  </Button>
                  {Object.values(thread.invites || {}).filter((invite) => !thread.model.joined?.[invite.recipient] && !thread.revoked?.some((client) => client.key === invite.key)).map((invite) =>
                    <Button key={invite.key} variant="outline" onClick={() => run(async (api) => setTicket(await api.invitation(thread, invite.key)))}>
                      Show invitation for {publicName(invite.recipient)}
                    </Button>)}
                  {ticket && area('Send this invitation to the recipient', ticket, setTicket)}
        </div>
      </PrivateMembers>}
      </header>
      {error && <p role="alert">{error}</p>}
      {thread?.blockedEpoch && <p role="status">{thread.left ? 'You left.' : 'You are no longer in this conversation.'} You can still read what you received before.</p>}
      {thread?.start && (
        <div role="status" className={section}>
          <p>
            {thread.start.failed
              ? `This invitation can't be delivered. Start again from ${thread.peerName || 'their'}${thread.peerName ? '’s' : ''} profile.`
              : thread.start.ticket
                ? `The invitation to ${thread.peerName || 'them'} hasn't been delivered yet. It will retry automatically.`
                : `${thread.peerName || 'This person'} ${thread.start.code === 'not-enabled' ? "hasn't turned on private messages yet" : "can't be reached yet"}. ${thread.kind === 'draft' ? 'Start writing now and they can join' : 'Write now and it sends'} when they can be reached. Keep this browser’s data, and open the app now and then.`}
          </p>
          {thread.start.error && thread.start.code !== 'not-enabled' && <p className="text-sm text-muted-foreground">{thread.start.error}</p>}
          {!thread.start.failed && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => retryStart(author, id, inboxOf), false)}>
              Retry now
            </Button>
          )}
        </div>
      )}
      {thread?.unsent?.text && (
        <div>
          <h2>Unsent edit</h2>
          <p className="whitespace-pre-wrap">{thread.unsent.text}</p>
        </div>
      )}
      {!author ? (
        <Button onClick={choose}>Choose identity</Button>
      ) : requesting ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">People who started a conversation or draft with you from your profile. Accepting joins with this device; declining sends nothing back.</p>
          {!requests.length && <p>No requests.</p>}
          {requests.map((request) => {
            // The name in the invitation is only a claim. Use their signed profile and show the key.
            const shortKey = request.owner.slice(0, 8) + '…'
            const profileName = profiles?.get(request.owner)?.name?.value
            const members = Object.keys(JSON.parse(request.ticket).data.roles || {}).filter((key) => key !== author)
            const others = members.length > 0 && ' with ' + peopleNames(members.map((key) => profiles?.get(key)?.name?.value || shortPublicKey(key)))
            return (
              <div key={request.id} className={section}>
                <p><strong>{profileName || shortKey}</strong>{profileName && <small className="text-muted-foreground" title={request.owner}> {shortKey}</small>} wants to {request.kind === 'draft' ? 'draft with you' : others ? 'add you to a group' : 'message you'}{others}</p>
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
            <div className="flex gap-2">
              <Button variant={pane === 'conversation' ? 'secondary' : 'ghost'} aria-pressed={pane === 'conversation'} onClick={() => setTab('conversation')}>
                <MessagesSquare aria-hidden="true" />Conversation
              </Button>
              {(editor || draft) && (
                <Button
                  variant={pane === 'draft' ? 'secondary' : 'ghost'}
                  aria-pressed={pane === 'draft'}
                  onClick={() => {
                    if (draft || editing) setTab('draft')
                    else startEdit()
                  }}
                >
                  <FileText aria-hidden="true" />{draft || thread.kind === 'draft' ? 'Draft' : 'Add draft'}
                </Button>
              )}
            </div>
            <div className={'grid flex-1 gap-4' + (showDraft ? ' md:grid-cols-2' : '')}>
              <div className={'min-w-0 flex-col gap-3 ' + (pane === 'conversation' ? 'flex' : 'hidden md:flex')}>
                <h2 className="sr-only">Messages</h2>
                {!messageCount && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Lock aria-hidden="true" className="size-4" />Only people in this conversation can read what you write here.</p>}
                <ol aria-label="Private messages" className="space-y-3">
                  {thread.model.messages.flatMap((m, index) => [...noticesAt(index),
                    <li key={m.id}>
                      <PrivateMessage message={m} name={publicName(m.author)} image={profileOf(m.author)?.image?.value}
                        profiles={profiles} identity={author} reactions={reactionsTo(m.id)} replyContext={replyContext(m.reply)}
                        disabled={thread.blockedEpoch || uninvited} onReact={react}
                        onReply={(target) => { setReply(target); composer.current?.focus() }} />
                    </li>,
                  ])}
                  {noticesAt(thread.model.messages.length)}
                  {(thread.outbox || []).map(({ key, event }) => (
                    <li key={key}>
                      <PrivateMessage waiting={uninvited} message={{ id: key, author, text: event.text, at: event.at }} name={publicName(author)}
                        image={profileOf(author)?.image?.value} profiles={profiles} identity={author} disabled replyContext={replyContext(event.reply)}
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
                    <Textarea ref={composer} rows={1} className="max-h-40 min-h-10 resize-none" aria-label="Message" value={message} readOnly={sending} disabled={thread.blockedEpoch}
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
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Lock aria-hidden="true" className="size-3.5" />Encrypted, never posted publicly</span>
                    <Button disabled={sending || thread.blockedEpoch || !message.trim()} aria-label="Send message" onClick={submit}><Send aria-hidden="true" />Send</Button>
                  </CardFooter>
                </Card>
                </div>
              </div>
              <fieldset disabled={busy || thread.blockedEpoch} className={showDraft ? 'min-w-0 pb-4' : 'hidden'}>
              {showDraft && (
                <div className={section + (pane === 'draft' ? '' : ' hidden md:block')}>
                  <h2 className="font-semibold">Draft</h2>
                  {draft?.author && <p className="text-xs text-muted-foreground">Saved by {nameOf(draft.author)} · <PrivateTime at={draft.at} /></p>}
                  {!editing && <p className="whitespace-pre-wrap break-words">{draft?.text}</p>}
                  {editing && (editing.conflict || editing.suggestion) && (
                    <div>
                      <h3>Current revision</h3>
                      <p className="whitespace-pre-wrap">{draft?.text}</p>
                    </div>
                  )}
                  {editing ? (
                    <>
                      {area('Draft text', editing.text, (text) => setEditing({ ...editing, text }))}
                      <Button
                        onClick={() =>
                          run(async (api) => {
                            await api.send(id, { ...editing, type: editor ? 'save' : 'suggest' })
                            setEditing(null)
                          })
                        }
                      >
                        {editor ? 'Save revision' : 'Submit suggestion'}
                      </Button>
                      <Button variant="ghost" onClick={() => setEditing(null)}>
                        Cancel
                      </Button>
                    </>
                  ) : (
                    (editor || draft) && (
                      <Button onClick={() => startEdit()}>{editor ? 'Edit draft' : 'Suggest changes'}</Button>
                    )
                  )}
                  {thread.model.suggestions.map((s) => (
                    <div key={s.id}>
                      <p className="whitespace-pre-wrap">{s.text}</p>
                      {editor && (
                        <>
                          <Button variant="outline" onClick={() => startEdit(s.text, { suggestion: s.id })}>
                            {s.base === draft?.id ? 'Review suggestion' : 'Review stale suggestion'}
                          </Button>
                          <Button variant="ghost" onClick={() => send({ type: 'dismiss', suggestion: s.id })}>
                            Reject
                          </Button>
                        </>
                      )}
                    </div>
                  ))}
                  {thread.model.conflicts.map((c) => (
                    <div key={c.id}>
                      <p>Conflicting revision</p>
                      <p className="whitespace-pre-wrap">{c.text}</p>
                      {editor && (
                        <Button onClick={() => startEdit(c.text, { conflict: c.id })}>Resolve edit</Button>
                      )}{' '}
                      {editor && (
                        <Button variant="ghost" onClick={() => send({ type: 'discard', conflict: c.id })}>
                          Discard edit
                        </Button>
                      )}
                    </div>
                  ))}
                  {canPublish && (
                    <Button variant="outline" onClick={() => setPreview({ ...draft })}>
                      Preview public post
                    </Button>
                  )}
                  {preview && canPublish && (
                    <div>
                      <p>Public post preview</p>
                      <p className="whitespace-pre-wrap">{preview.text}</p>
                      <Button
                        onClick={() =>
                          run(async (_api, db) => {
                            const key = 'post:' + id
                            const existing = await db.get('local', key)
                            if (existing?.pending || existing?.revision === preview.id)
                              throw Error('Publication already staged')
                            const result = await publishPost(
                              hostedPreview,
                              author,
                              preview.text,
                              {},
                              {
                                privateRevision: preview.id,
                                onStaged: async (r) => {
                                  const link = { id: r.id, revision: preview.id, pending: true }
                                  await db.put('local', link, key)
                                  setPublication(link)
                                },
                              },
                            )
                            const link = {
                              id: result.id,
                              revision: preview.id,
                              pending: result.relayed !== true,
                            }
                            await db.put('local', link, key)
                            setPublication(link)
                            setPreview(null)
                          })
                        }
                      >
                        Publish post
                      </Button>
                      <Button variant="ghost" onClick={() => setPreview(null)}>
                        Cancel
                      </Button>
                    </div>
                  )}
                  {publication && (
                    <p>
                      {publication.pending ? (
                        <Button
                          onClick={() =>
                            run(async (_api, db) => {
                              const sent = await retryPost(hostedPreview)
                              if (sent && sent.id !== publication.id)
                                throw Error('An earlier pending post was retried. Retry again.')
                              await db.put('local', { ...publication, pending: false }, 'post:' + id)
                            })
                          }
                        >
                          Retry signed post
                        </Button>
                      ) : (
                        'Published post ' + publication.id
                      )}
                    </p>
                  )}
                </div>
              )}
              </fieldset>
            </div>
          </>
        )
      )}
    </section>
  )
}
