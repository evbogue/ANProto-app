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
export async function privateThreads(author) {
  if (!author) return []
  const db = await store(author)
  try {
    const summaries = []
    for (const id of await db.keys()) {
      const t = await db.get('threads', id)
      if (t) summaries.push({ id, title: titleOf(t), kind: t.kind })
    }
    return summaries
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
  try {
    // Older clients could pool a package past its lifetime. Skip those.
    for (let attempt = 0; attempt < 5; attempt++) {
      const { offer } = await claimPackage(inbox, peer)
      if (await checkOffer(offer, peer)) return offer
    }
  } catch (error) {
    if (error.code === 'not-enabled') throw Error(`${peerName || 'This person'} hasn't enabled private messages yet.`)
    if (error.code === 'rate-limited') throw Error(`${who} got too many new invitations this hour. Try again later.`)
    if (error.code !== 'exhausted') throw error
  }
  throw Error(`${who} can't receive new invitations until they next open the app. Try again later.`)
}

// A thread carries `start` until its invitation is delivered. Each step is saved
// before the next, so this can be repeated after any interruption:
// claim a package, commit the invite, save the ticket, deposit it.
async function resumeStart(api, db, id) {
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
          const offer = await claimFor(thread.start.inbox, thread.peer, thread.peerName)
          thread = await edit((t) => { t.start.offer = offer; t.start.claimed = Date.now() })
        }
        const { offer } = thread.start
        try {
          await api.invite(id, offer, thread.peer, thread.kind === 'draft' ? 'editor' : 'member', false)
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
    await depositTicket(thread.start.inbox, thread.peer, thread.start.ticket)
    return edit((t) => { delete t.start })
  } catch (error) {
    // The relay will never take this ticket. A new Message click starts over.
    const failed = ['unclaimed', 'already-used', 'expired'].includes(error.code)
    return edit((t) => { t.start.error = error.message; if (failed) t.start.failed = true })
  }
}
export async function retryStart(author, id) {
  return withThread(author, (api, db) => resumeStart(api, db, id))
}

// Profile Message / Draft with…: no keys are copied by either person; first
// contact lands as a request on their side. The thread opens even while its
// invitation is still on the way, and says so.
export async function startPrivateWith(author, { peer, peerName, ownerName, advertisement, kind }) {
  if (!advertisement?.inbox) throw Error(`${peerName || 'They'} haven't enabled private messages yet.`)
  return withThread(author, async (api, db) => {
    for (const id of await db.keys()) {
      const existing = await db.get('threads', id)
      if (existing?.peer !== peer || existing.kind !== kind || existing.start?.failed) continue
      // Left behind by an older client that failed before inviting or delivering.
      const dead = existing.manager && !existing.start &&
        (!Object.values(existing.invites).some((invite) => invite.recipient === peer) ||
          (await db.get('local', 'pending-deposit:' + id)))
      if (dead) continue
      return resumeStart(api, db, id)
    }
    const { inbox } = advertisement
    const offer = await claimFor(inbox, peer, peerName)
    const thread = await api.create(kind, {
      peer, peerName, ownerName, start: { inbox, offer, claimed: Date.now() },
    })
    return resumeStart(api, db, thread.id)
  })
}

// Finish interrupted starts, collect requests for this device (never
// auto-joined), and top up the KeyPackage pool. Returns the current requests.
export async function pollPrivateInbox(author) {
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
    for (const id of await db.keys()) if ((await db.get('threads', id))?.start) await resumeStart(api, db, id)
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
