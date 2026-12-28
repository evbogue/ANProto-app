import { openDB } from 'idb'
import { openIdentity, hostedPreview, publishPost } from './social'
import { newClient, newPackage } from './private-mls'
import { threadClient } from './private-thread-client'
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

const offerHash = async (offer) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(offer))), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

// Keep ~10 one-time KeyPackages in the relay pool. Private halves never leave
// this device; the profile only advertises that the inbox exists.
async function replenish(db, client, inbox) {
  const packages = (await db.get('local', 'packages')) || []
  while (packages.length < 10) packages.push(await newPackage(client))
  await db.put('local', packages, 'packages')
  await inbox.uploadPackages(packages.map((pkg) => pkg.offer))
  return packages
}

export async function enablePrivateMessages(author, name) {
  return withThread(author, async (_api, db, _keys, { client, inbox }) => {
    await replenish(db, client, inbox)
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

// Profile Message / Draft with…: claim one of their device KeyPackages,
// create the thread, deposit the Welcome ticket in their inbox. No keys are
// copied by either person; first contact lands as a request on their side.
export async function startPrivateWith(author, { peer, peerName, ownerName, advertisement, kind }) {
  if (!advertisement?.inbox) throw Error(`${peerName || 'They'} haven't enabled private messages yet.`)
  return withThread(author, async (api, db) => {
    for (const id of await db.keys()) {
      const existing = await db.get('threads', id)
      if (existing?.peer === peer && existing.kind === kind) return existing
    }
    let offer
    try {
      ;({ offer } = await claimPackage(advertisement.inbox, peer))
    } catch (error) {
      if (error.code === 'not-enabled')
        throw Error(`${peerName || 'They'} haven't enabled private messages yet.`)
      throw error
    }
    const thread = await api.create(kind)
    const created = await db.get('threads', thread.id)
    created.peer = peer
    created.peerName = peerName
    created.ownerName = ownerName
    await db.put('threads', created, thread.id)
    const ticket = await api.invite(thread.id, offer, peer, kind === 'draft' ? 'editor' : 'member', false)
    const saved = await db.get('threads', thread.id)
    try {
      await depositTicket(advertisement.inbox, peer, ticket)
    } catch {
      await db.put('local', { inbox: advertisement.inbox, peer, ticket }, 'pending-deposit:' + thread.id)
      throw Error('Thread created, but the invitation could not be delivered yet. It will retry.')
    }
    return saved
  })
}

// Poll our inbox: deposits become requests (never auto-joined), pending
// deposits retry, and the KeyPackage pool replenishes.
export async function pollPrivateInbox(author) {
  return withThread(author, async (_api, db, _keys, { client, inbox }) => {
    for (const key of await db.localKeys()) {
      if (!key.startsWith('pending-deposit:')) continue
      const pending = await db.get('local', key)
      try {
        await depositTicket(pending.inbox, pending.peer, pending.ticket)
        await db.delete('local', key)
      } catch {}
    }
    if (await db.get('local', 'enabled')) await replenish(db, client, inbox).catch(() => {})
    const { deposits } = await inbox.poll()
    const acked = []
    for (const deposit of deposits) {
      try {
        const { data } = JSON.parse(deposit.ticket)
        if (!data?.owner || data.recipient !== author) continue
        await db.put(
          'local',
          { ticket: deposit.ticket, owner: data.owner, kind: data.kind || 'conversation', received: deposit.created },
          'request:' + deposit.id,
        )
        acked.push(deposit.id)
      } catch {}
    }
    if (acked.length) await inbox.ack(acked)
    return listRequests(db)
  })
}
async function listRequests(db) {
  const requests = []
  for (const key of await db.localKeys()) {
    if (!key.startsWith('request:')) continue
    requests.push({ id: key.slice('request:'.length), ...(await db.get('local', key)) })
  }
  return requests.sort((a, b) => a.received - b.received)
}
export async function privateRequests(author) {
  if (!author) return []
  const db = await store(author)
  try {
    return await listRequests(db)
  } finally {
    db.close()
  }
}
export async function acceptRequest(author, request, ownerName) {
  return withThread(author, async (api, db) => {
    const { data } = JSON.parse(request.ticket)
    const packages = (await db.get('local', 'packages')) || []
    let keys = null
    for (const pkg of packages) if ((await offerHash(pkg.offer)) === data.offerHash) keys = pkg
    if (!keys) throw Error('This invitation was for a device package this browser no longer holds.')
    const thread = await api.join(request.ticket, keys, request.owner)
    const saved = await db.get('threads', thread.id)
    saved.peerName = ownerName || data.ownerName
    await db.put('threads', saved, thread.id)
    await db.put('local', packages.filter((pkg) => pkg !== keys), 'packages')
    await db.delete('local', 'request:' + request.id)
    return saved
  })
}
export async function declineRequest(author, request) {
  // Declining sends nothing back; the claimed package is simply discarded.
  return withThread(author, async (_api, db) => {
    const { data } = JSON.parse(request.ticket)
    const packages = (await db.get('local', 'packages')) || []
    const kept = []
    for (const pkg of packages) if ((await offerHash(pkg.offer)) !== data.offerHash) kept.push(pkg)
    await db.put('local', kept, 'packages')
    await db.delete('local', 'request:' + request.id)
  })
}
