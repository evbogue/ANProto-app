import { openDB } from 'idb'
import { openIdentity, hostedPreview, publishPost } from './social'
import { newClient, newPackage, packageExpires, checkOffer } from './private-mls'
import { threadClient, verifyTicket } from './private-thread-client'
import { privateInboxClient, claimPackage, depositTicket } from '../../shared/client/private-inbox.js'

async function store(author) {
  const db = await openDB('anproto-private-workspaces-v1', 1, {
    upgrade(db) {
      db.createObjectStore('local')
      db.createObjectStore('threads')
    },
  })
  return {
    get: (table, key) => db.get(table, [author, key]),
    put: (table, value, key) => db.put(table, value, [author, key]),
    delete: (table, key) => db.delete(table, [author, key]),
    keys: async () =>
      (await db.getAllKeys('threads', IDBKeyRange.bound([author], [author, []]))).map((key) => key[1]),
    localKeys: async () =>
      (await db.getAllKeys('local', IDBKeyRange.bound([author], [author, []]))).map((key) => key[1]),
    close: () => db.close(),
  }
}
const titleOf = (t) =>
  t.peerName
    ? t.kind === 'draft'
      ? `Draft with ${t.peerName}`
      : t.peerName
    : t.kind === 'draft'
      ? 'Shared draft'
      : 'Private conversation'
// Counts what others added since this device last showed the thread.
function unreadIn(t, author) {
  if (t.seen === undefined) return 0
  const { messages, draft } = t.model
  const edited = draft?.author && draft.author !== author && draft.id !== t.seenDraft
  return messages.slice(t.seen).filter((message) => message.author !== author).length + (edited ? 1 : 0)
}
function markSeen(t) {
  t.seen = t.model.messages.length
  t.seenDraft = t.model.draft?.id
}
async function updateThread(author, id, change) {
  return withThread(author, async (_api, db) => {
    const t = await db.get('threads', id)
    if (!t) return null
    change(t)
    await db.put('threads', t, id)
    return t
  })
}
export const markThreadRead = (author, id) => updateThread(author, id, markSeen)
// Archiving is a private choice on this device. Nobody else is told.
export const archiveThread = (author, id, archived) =>
  updateThread(author, id, (t) => {
    if (archived) { t.archived = true; markSeen(t) } else delete t.archived
  })

// Fetch new activity for every thread. An archived one returns when someone writes.
export async function syncPrivateThreads(author) {
  const local = await store(author)
  const ids = await local.keys().finally(() => local.close())
  for (const id of ids) {
    // One lock per thread, so sending is never held up behind a long sweep.
    await withThread(author, async (api, db) => {
      const before = await db.get('threads', id)
      if (!before || before.blockedEpoch) return
      if (before.seen === undefined) { // Saved before unread counts existed.
        markSeen(before)
        await db.put('threads', before, id)
      }
      const t = await api.sync(id)
      if (t.archived && unreadIn(t, author)) {
        delete t.archived
        await db.put('threads', t, id)
      }
    }).catch(() => {}) // One unreachable thread must not hide the others.
  }
}
export async function privateThreads(author) {
  if (!author) return []
  const db = await store(author)
  try {
    const summaries = []
    for (const id of await db.keys()) {
      const t = await db.get('threads', id)
      if (t) summaries.push({
        id, title: titleOf(t), kind: t.kind, peer: t.peer, archived: Boolean(t.archived),
        unread: unreadIn(t, author), active: t.active || 0,
      })
    }
    return summaries.sort((a, b) => b.active - a.active)
  } finally {
    db.close()
  }
}
export async function withThread(author, action) {
  return navigator.locks.request('anproto-private-' + author, async () => {
    const keypair = await (await openIdentity(hostedPreview)).keypair()
    if (!author || keypair?.slice(0, 44) !== author)
      throw Error('Choose your ANProto identity to open private Workspaces.')
    const db = await store(author)
    try {
      let client = await db.get('local', 'client')
      if (!client) {
        client = await newClient(keypair)
        await db.put('local', client, 'client')
      }
      const api = threadClient({
        origin: location.origin,
        client,
        author,
        keypair,
        load: (id) => db.get('threads', id),
        save: (id, t) => db.put('threads', t, id),
      })
      const inbox = privateInboxClient({ inbox: location.origin, author, keypair })
      return await action(api, db, async () => {
        let keys = await db.get('local', 'joining')
        if (!keys) {
          keys = await newPackage(client)
          await db.put('local', keys, 'joining')
        }
        return keys
      }, { client, inbox, keypair })
    } finally {
      db.close()
    }
  })
}

const sha256 = async (value) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', typeof value === 'string' ? new TextEncoder().encode(value) : value)),
    (b) => b.toString(16).padStart(2, '0'),
  ).join('')
const deviceId = (client) => sha256(client.signatureKeyPair.publicKey)

const poolTarget = 20
// Deposits wait at most 30 days after a package expires; keep its keys longer.
const keepKeys = 45 * 86400000
async function heldPackage(db, hash) {
  for (const pkg of (await db.get('local', 'packages')) || []) if ((await sha256(pkg.offer)) === hash) return pkg
  return null
}
async function dropPackage(db, offer) {
  const packages = (await db.get('local', 'packages')) || []
  await db.put('local', packages.filter((pkg) => pkg.offer !== offer), 'packages')
}

// Keep one-time KeyPackages in the relay pool. Private halves never leave this
// device; the profile only advertises that the inbox exists. A package is
// uploaded until the relay confirms it, then never again: someone may hold it.
async function replenish(db, author, client, inbox, available) {
  const requested = new Set((await listRequests(db, author)).map((request) => JSON.parse(request.ticket).data.offerHash))
  const packages = []
  for (const pkg of (await db.get('local', 'packages')) || [])
    if (packageExpires(pkg) + keepKeys > Date.now() || requested.has(await sha256(pkg.offer))) packages.push(pkg)
  let missing = poolTarget - available - packages.filter((pkg) => pkg.fresh).length
  while (missing-- > 0) packages.push({ ...(await newPackage(client)), fresh: true })
  await db.put('local', packages, 'packages')
  const fresh = packages.filter((pkg) => pkg.fresh).slice(0, 40)
  if (!fresh.length) return
  await inbox.uploadPackages(
    fresh.map((pkg) => ({ offer: pkg.offer, expires: packageExpires(pkg) })),
    await deviceId(client),
  )
  for (const pkg of fresh) delete pkg.fresh
  await db.put('local', packages, 'packages')
}

export async function enablePrivateMessages(author, name) {
  return withThread(author, async (_api, db, _keys, { client, inbox }) => {
    const { available } = await inbox.poll(await deviceId(client))
    await replenish(db, author, client, inbox, available)
    await publishPost(
      hostedPreview,
      author,
      '',
      {
        ...(name ? { name } : {}),
        private: { v: 1, accepts: 'request', inbox: location.origin },
      },
      { fallbackProfile: { name } },
    )
    await db.put('local', true, 'enabled')
  })
}
export async function privateEnabled(author) {
  if (!author) return false
  const db = await store(author)
  try {
    return Boolean(await db.get('local', 'enabled'))
  } finally {
    db.close()
  }
}

async function claimFor(inbox, peer, peerName) {
  const who = peerName || 'This person'
  const unavailable = (message, code) => Object.assign(Error(message), { code })
  try {
    // Older clients could pool a package past its lifetime. Skip those.
    for (let attempt = 0; attempt < 5; attempt++) {
      const { offer } = await claimPackage(inbox, peer)
      if (await checkOffer(offer, peer)) return offer
    }
  } catch (error) {
    if (error.code === 'not-enabled') throw unavailable(`${who} hasn't enabled private messages yet.`, error.code)
    if (error.code === 'rate-limited') throw Error(`${who} got too many new invitations this hour. Try again later.`)
    if (error.code !== 'exhausted') throw error
  }
  throw unavailable(`${who} can't receive new invitations until they next open the app.`, 'exhausted')
}

// A thread carries `start` until its invitation is delivered. Each step is saved
// before the next, so this can be repeated after any interruption:
// claim a package, commit the invite, save the ticket, send what was written
// meanwhile, deposit the ticket. `inboxOf` finds an inbox advertised since.
async function resumeStart(api, db, id, inboxOf) {
  const edit = async (change) => {
    const thread = await db.get('threads', id)
    change(thread)
    await db.put('threads', thread, id)
    return thread
  }
  let thread = await db.get('threads', id)
  if (!thread?.start || thread.start.failed) return thread
  try {
    if (!thread.start.ticket) {
      thread = await api.sync(id) // Finishes an invite commit that was already staged.
      const invited = () => Object.values(thread.invites).find((invite) => invite.recipient === thread.peer)
      if (!invited()) {
        // An unused claim may have gone stale while we were away.
        if (!thread.start.offer || Date.now() - thread.start.claimed > 86400000) {
          const inbox = inboxOf?.(thread.peer) || thread.start.inbox
          const offer = await claimFor(inbox, thread.peer, thread.peerName)
          thread = await edit((t) => { t.start = { inbox, offer, claimed: Date.now() } })
        }
        const { offer } = thread.start
        try {
          // Text saved before they could join is what the owner wants them to see.
          await api.invite(id, offer, thread.peer, thread.kind === 'draft' ? 'editor' : 'member', thread.model.draft)
        } catch (error) {
          thread = await db.get('threads', id)
          // Nothing was staged and the relay answered: the package itself is unusable.
          const offline = error.status || error instanceof TypeError || error.name === 'TimeoutError'
          if (!thread.pending && !invited() && !offline) await edit((t) => { delete t.start.offer })
          throw error
        }
        thread = await db.get('threads', id)
      }
      const ticket = await api.invitation(thread, invited().key)
      thread = await edit((t) => { t.start.ticket = ticket })
    }
    await api.flush(id)
    await depositTicket(thread.start.inbox, thread.peer, thread.start.ticket)
    return edit((t) => { delete t.start })
  } catch (error) {
    // The relay will never take this ticket. A new Message click starts over.
    const failed = ['unclaimed', 'already-used', 'expired'].includes(error.code)
    return edit((t) => { t.start.error = error.message; t.start.code = error.code; if (failed) t.start.failed = true })
  }
}
export async function retryStart(author, id, inboxOf) {
  return withThread(author, (api, db) => resumeStart(api, db, id, inboxOf))
}

const waiting = (t) => t.start && !t.start.ticket
// Before the recipient is in the group they could not decrypt a message, so it
// waits on this device and follows the invitation.
export async function sendMessage(author, id, event) {
  return withThread(author, async (api, db) => {
    const t = await db.get('threads', id)
    if (t.archived) {
      delete t.archived
      await db.put('threads', t, id)
    }
    if (waiting(t)) {
      t.outbox = [...(t.outbox || []), { key: crypto.randomUUID(), event: { at: Date.now(), ...event } }]
      t.active = Date.now()
      await db.put('threads', t, id)
      return t
    }
    await api.flush(id)
    return api.send(id, event)
  })
}
export const unqueueMessage = (author, id, key) =>
  updateThread(author, id, (t) => {
    // Once sending starts, the front of the queue belongs to the relay receipt.
    if (waiting(t)) t.outbox = (t.outbox || []).filter((item) => item.key !== key)
  })

// Profile Message / Draft with…: no keys are copied by either person; first
// contact lands as a request on their side. The thread opens even while its
// invitation is still on the way, and says so.
// The two-person thread of this kind with `peer`, however it began. A group, or a
// thread either side was removed from, is not a direct conversation with them.
function isDirect(t, author, peer) {
  if (t.blockedEpoch) return false
  const others = new Set([t.model.owner, ...Object.keys(t.model.roles)])
  others.delete(author)
  if (others.size) return others.size === 1 && others.has(peer)
  return t.peer === peer && !t.revoked?.some((client) => client.author === peer)
}
export async function startPrivateWith(author, { peer, peerName, ownerName, advertisement, kind }) {
  return withThread(author, async (api, db) => {
    const threads = []
    for (const id of await db.keys()) {
      const t = await db.get('threads', id)
      if (t?.kind === kind && !t.start?.failed && isDirect(t, author, peer)) threads.push(t)
    }
    for (const existing of threads.sort((a, b) => (b.active || 0) - (a.active || 0))) {
      const { id } = existing
      // Left behind by an older client that failed before inviting or delivering.
      const dead = existing.manager && existing.peer && !existing.start &&
        (!Object.values(existing.invites).some((invite) => invite.recipient === peer) ||
          (await db.get('local', 'pending-deposit:' + id)))
      if (dead) continue
      delete existing.archived
      existing.peer ||= peer // Invited by hand, so it never had a name.
      existing.peerName ||= peerName
      await db.put('threads', existing, id)
      return resumeStart(api, db, id, () => advertisement?.inbox)
    }
    // Without an advertisement, watch this site's inbox until they turn messages on.
    const thread = await api.create(kind, {
      peer, peerName, ownerName, seen: 0, active: Date.now(),
      start: { inbox: advertisement?.inbox || location.origin },
    })
    return resumeStart(api, db, thread.id)
  })
}

// Finish interrupted starts, collect requests for this device (never
// auto-joined), and top up the KeyPackage pool. Returns the current requests.
export async function pollPrivateInbox(author, inboxOf) {
  const local = await store(author)
  let active
  try {
    active = await local.get('local', 'enabled')
    for (const id of active ? [] : await local.keys()) if ((await local.get('threads', id))?.start) active = true
    if (!active) return await listRequests(local, author)
  } finally {
    local.close()
  }
  return withThread(author, async (api, db, _keys, { client, inbox }) => {
    for (const id of await db.keys()) if ((await db.get('threads', id))?.start) await resumeStart(api, db, id, inboxOf)
    if (!(await db.get('local', 'enabled'))) return listRequests(db, author)
    const { deposits, available } = await inbox.poll(await deviceId(client))
    const acked = []
    for (const deposit of deposits) {
      let data
      try {
        data = await verifyTicket(deposit.ticket, author)
      } catch {
        acked.push(deposit.id) // Forged or damaged. No device can use it.
        continue
      }
      // Another of our devices may hold the key. Leave it on the relay for that one.
      if (!(await heldPackage(db, data.offerHash))) continue
      await db.put(
        'local',
        { ticket: deposit.ticket, owner: data.owner, kind: data.kind === 'draft' ? 'draft' : 'conversation', received: deposit.created },
        'request:' + deposit.id,
      )
      acked.push(deposit.id)
    }
    if (acked.length) await inbox.ack(acked)
    await replenish(db, author, client, inbox, available).catch(() => {}) // The next poll retries.
    return listRequests(db, author)
  })
}
async function listRequests(db, author) {
  const requests = []
  for (const key of await db.localKeys()) {
    if (!key.startsWith('request:')) continue
    const request = await db.get('local', key)
    try {
      await verifyTicket(request.ticket, author)
      requests.push({ id: key.slice('request:'.length), ...request })
    } catch {} // Saved by an older client that did not check signatures.
  }
  return requests.sort((a, b) => a.received - b.received)
}
export async function privateRequests(author) {
  if (!author) return []
  const db = await store(author)
  try {
    return await listRequests(db, author)
  } finally {
    db.close()
  }
}
export async function acceptRequest(author, request, ownerName) {
  return withThread(author, async (api, db) => {
    const data = await verifyTicket(request.ticket, author)
    const keys = await heldPackage(db, data.offerHash)
    if (!keys) throw Error('This invitation was for a device package this browser no longer holds.')
    const thread = await api.join(request.ticket, keys, request.owner)
    const saved = await db.get('threads', thread.id)
    saved.seen = 0
    saved.active = Date.now()
    saved.peerName = ownerName || data.owner.slice(0, 8) + '…'
    await db.put('threads', saved, thread.id)
    await db.delete('local', 'request:' + request.id)
    await dropPackage(db, keys.offer)
    return saved
  })
}
export async function declineRequest(author, request) {
  // Declining sends nothing back; the claimed package is simply discarded.
  return withThread(author, async (_api, db) => {
    try {
      const keys = await heldPackage(db, JSON.parse(request.ticket).data.offerHash)
      if (keys) await dropPackage(db, keys.offer)
    } catch {}
    await db.delete('local', 'request:' + request.id)
  })
}
