import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { withThread, privateRequests, acceptRequest, declineRequest, pollPrivateInbox, retryStart, sendMessage, unqueueMessage, markThreadRead } from './private-browser'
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
  const refresh = useCallback(async () => {
    if (!author || joining || requesting) return
    await withThread(author, async (api, db) => {
      const cached = await db.get('threads', id)
      if (cached) setThread(cached)
      setPublication(await db.get('local', 'post:' + id))
      const t = await api.sync(id)
      setThread(t)
      setMembers(await roster(t.group))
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
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      await (locked ? withThread(author, action) : action())
      await refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const send = (event) => run((api) => api.send(id, event))
  const canPublish = owner && draft && !publication?.pending && publication?.revision !== draft.id
  const pane = tab || thread?.kind || 'conversation'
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
    <section className="mx-auto w-full max-w-5xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">
        {requesting ? 'Message requests' : joining ? 'Join a private thread' : thread?.peerName ? (pane === 'draft' ? `Draft with ${thread.peerName}` : thread.peerName) : pane === 'draft' ? 'Shared draft' : 'Private conversation'}
      </h1>
      {error && <p role="alert">{error}</p>}
      {thread?.blockedEpoch && <p role="status">This device no longer has access to new activity.</p>}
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
            return (
              <div key={request.id} className={section}>
                <p><strong>{profileName || shortKey}</strong>{profileName && <small className="text-muted-foreground" title={request.owner}> {shortKey}</small>} wants to {request.kind === 'draft' ? 'draft with you' : 'message you'}</p>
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
              run(async (api, db, keys) => {
                const t = await api.join(ticket, await keys(), recipient.trim())
                await db.delete('local', 'joining')
                window.dispatchEvent(new Event('private-threads-changed'))
                location.hash = 'private/' + t.id
              })
            }
          >
            Join thread
          </Button>
        </fieldset>
      ) : (
        thread && (
          <>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setTab('conversation')}>
                Conversation
              </Button>
              {(editor || draft) && (
                <Button
                  variant="outline"
                  onClick={() => {
                    if (draft || editing) setTab('draft')
                    else startEdit()
                  }}
                >
                  {draft || thread.kind === 'draft' ? 'Draft' : 'Add draft'}
                </Button>
              )}
            </div>
            <fieldset disabled={busy || thread.blockedEpoch} className="grid gap-4 md:grid-cols-2">
              <div className={section + (pane === 'conversation' ? '' : ' hidden md:block')}>
                <h2 className="font-semibold">Messages</h2>
                {thread.model.messages.map((m) => (
                  <article key={m.id} className="break-words">
                    <small title={m.author}>
                      {nameOf(m.author)}
                      {m.reply && ' · reply'}
                    </small>
                    <p className="whitespace-pre-wrap">{m.text}</p>
                    <Button variant="link" onClick={() => setReply(m)}>
                      Reply
                    </Button>
                  </article>
                ))}
                {(thread.outbox || []).map(({ key, event }) => (
                  <article key={key} className="break-words text-muted-foreground">
                    <small>You · waiting to send</small>
                    <p className="whitespace-pre-wrap">{event.text}</p>
                    {uninvited && (
                      <Button variant="link" onClick={() => run(() => unqueueMessage(author, id, key), false)}>Remove</Button>
                    )}
                  </article>
                ))}
                {reply && (
                  <button onClick={() => setReply(null)}>
                    Replying to {nameOf(reply.author)} · Cancel
                  </button>
                )}
                {area('Message', message, setMessage)}
                <Button
                  disabled={!message.trim()}
                  onClick={() =>
                    run(async () => {
                      await sendMessage(author, id, { type: 'message', text: message, reply: reply?.id })
                      setMessage('')
                      setReply(null)
                    }, false)
                  }
                >
                  Send message
                </Button>
              </div>
              {(pane === 'draft' || draft || thread.kind === 'draft') && (
                <div className={section + (pane === 'draft' ? '' : ' hidden md:block')}>
                  <h2 className="font-semibold">Draft</h2>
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
            {owner && (
              <details className={section}>
                <summary>Members and invitations</summary>
                <fieldset disabled={busy} className="space-y-3">
                  {members.map((m) => (
                    <div key={m.key}>
                      <p title={m.author}>
                        {nameOf(m.author)} · device {m.key.slice(0, 8)}
                      </p>
                      {thread.invites?.[m.key] && (
                        <Button
                          variant="outline"
                          onClick={() => run(async (api) => setTicket(await api.invitation(thread, m.key)))}
                        >
                          Show invitation
                        </Button>
                      )}
                      {m.author !== author && (
                        <>
                          <Button
                            variant="outline"
                            onClick={() =>
                              send({
                                type: 'role',
                                author: m.author,
                                role: thread.model.roles[m.author] === 'editor' ? 'member' : 'editor',
                              })
                            }
                          >
                            {thread.model.roles[m.author] === 'editor' ? 'Revoke editing' : 'Grant editing'}
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => run((api) => api.remove(id, m.author, m.key))}
                          >
                            Remove client
                          </Button>
                          <Button variant="ghost" onClick={() => run((api) => api.remove(id, m.author))}>
                            Remove identity
                          </Button>
                        </>
                      )}
                    </div>
                  ))}
                  <details>
                    <summary>Advanced: invite by pasting a join request</summary>
                    <div className="space-y-3 pt-3">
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
                      run(async (api) =>
                        setTicket(await api.invite(id, offer.trim(), recipient.trim(), role, share, replace)),
                      )
                    }
                  >
                    Create invitation
                  </Button>
                  {ticket && area('Send this invitation to the recipient', ticket, setTicket)}
                    </div>
                  </details>
                </fieldset>
              </details>
            )}
          </>
        )
      )}
    </section>
  )
}
