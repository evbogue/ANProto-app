import { openDB } from 'idb'
import { openIdentity, hostedPreview, publishPost, queuePrivateAdvertisement } from './social'
import { newClient, newPackage, packageExpires, checkOffer, offerKey, deviceKeys } from './private-mls'
import { threadClient, verifyTicket, approveDevice, fromOwnDevice } from './private-thread-client'
import { normalizePrivateAdvertisement } from '../../shared/client/private-advertisement.js'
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
const titleOf = (t) => t.peerName || 'Private conversation'
export function othersIn(t, author) {
  const others = new Set([t.model.owner, ...Object.keys(t.model.roles), ...Object.keys(t.adding || {})])
  others.delete(author)
  return [...others]
}
export const isGroup = (t, author) => Boolean(t.model.isGroup) || othersIn(t, author).length > 1
// Counts what others added since this device last showed the thread.
function unreadIn(t, author) {
  if (t.seen === undefined) return 0
  return t.model.messages.slice(t.seen).filter((message) => message.author !== author).length
}
function markSeen(t) {
  t.seen = t.model.messages.length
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
    await withThread(author, async (api, db, _keys, host) => {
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
      await shareWithDevices(api, db, id, author, host)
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
        id, title: titleOf(t), unnamed: !t.peerName, name: t.model.title || '', others: isGroup(t, author) ? othersIn(t, author) : null, peer: t.peer, archived: Boolean(t.archived),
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
const deviceOfKey = (key) => sha256(Uint8Array.from(atob(key), (c) => c.charCodeAt(0)))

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

// Private messages are on unless the person turned them off. The relay holds that
// choice for all their devices. Their signed profile carries it to other sites.
function isAccepting(closed, choice, own) {
  if (closed) return false
  return own?.value.accepts !== 'none' || own.timestamp <= (choice?.at || 0)
}
export async function privateAccepting(author) {
  const db = await store(author)
  try {
    return (await db.get('local', 'accepting'))?.on !== false
  } finally {
    db.close()
  }
}
const advertisement = (on) => ({ v: 1, accepts: on ? 'request' : 'none', inbox: location.origin })
// `own` is what their profile says now: undefined until profiles have loaded.
async function advertise(db, author, own) {
  const state = (await db.get('local', 'advertised')) || (await db.get('local', 'enabled'))
  if (own?.value) {
    if (state === 'queued') await queuePrivateAdvertisement(author, null)
    if (state !== true) await db.put('local', true, 'advertised')
    return
  }
  // A local copy must never point the public at an inbox nobody else can reach.
  if (own === undefined || state || location.protocol !== 'https:') return
  await queuePrivateAdvertisement(author, advertisement(true))
  await db.put('local', 'queued', 'advertised')
}
// Returns whether the profile was updated now. If not, the next post carries it.
export async function setPrivateAccepting(author, on, name) {
  await withThread(author, async (_api, db, _keys, { client, inbox }) => {
    await inbox.setAccepting(on)
    await db.put('local', { on, at: Date.now() }, 'accepting')
    await db.put('local', true, 'advertised')
    await queuePrivateAdvertisement(author, advertisement(on))
    if (on) await replenish(db, author, client, inbox, (await inbox.poll(await deviceId(client))).available)
  })
  try {
    await publishPost(hostedPreview, author, '', name ? { name } : {}, { fallbackProfile: { name } })
    return true
  } catch {
    return false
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
    if (error.code === 'not-enabled') throw unavailable(`${who} isn't set up for private messages yet.`, error.code)
    if (error.code === 'closed') throw unavailable(`${who} isn't accepting new private conversations.`, error.code)
    if (error.code === 'rate-limited') throw Error(`${who} got too many new invitations this hour. Try again later.`)
    if (error.code !== 'exhausted') throw error
  }
  throw unavailable(`${who} can't receive new invitations until they next open the app.`, 'exhausted')
}

// A thread carries `start` until its first invitation is delivered, and one entry
// in `adding` for each person being added later. Each step is saved before the
// next, so this can be repeated after any interruption: claim a package, commit
// the invite, save the ticket, send what was written meanwhile, deposit the
// ticket. `inboxOf` finds an inbox advertised since.
async function deliver(api, db, id, peer, inboxOf) {
  const first = (t) => Boolean(t.start && t.peer === peer)
  const slotOf = (t) => (first(t) ? t.start : t.adding?.[peer])
  const edit = async (change) => {
    const thread = await db.get('threads', id)
    const slot = slotOf(thread)
    if (slot) change(slot, thread)
    await db.put('threads', thread, id)
    return thread
  }
  let thread = await db.get('threads', id)
  if (!thread || !slotOf(thread) || slotOf(thread).failed) return thread
  try {
    if (!slotOf(thread).ticket) {
      thread = await api.sync(id) // Finishes an invite commit that was already staged.
      const invited = () => Object.values(thread.invites).find((invite) =>
        invite.recipient === peer && !thread.revoked.some((client) => client.key === invite.key))
      if (!invited()) {
        const name = first(thread) ? thread.peerName : slotOf(thread).name
        // An unused claim may have gone stale while we were away.
        if (!slotOf(thread).offer || Date.now() - slotOf(thread).claimed > 86400000) {
          const inbox = inboxOf?.(peer) || slotOf(thread).inbox
          const offer = await claimFor(inbox, peer, name)
          thread = await edit((slot) => {
            delete slot.error
            delete slot.code
            Object.assign(slot, { inbox, offer, claimed: Date.now() })
          })
        }
        const { offer } = slotOf(thread)
        try {
          await api.invite(id, offer, peer, !first(thread))
        } catch (error) {
          thread = await db.get('threads', id)
          // Nothing was staged and the relay answered: the package itself is unusable.
          const offline = error.status || error instanceof TypeError || error.name === 'TimeoutError'
          if (!thread.pending && !invited() && !offline) await edit((slot) => { delete slot.offer })
          throw error
        }
        thread = await db.get('threads', id)
      }
      const ticket = await api.invitation(thread, invited().key)
      thread = await edit((slot) => { slot.ticket = ticket })
    }
    if (first(thread)) await api.flush(id)
    await depositTicket(slotOf(thread).inbox, peer, slotOf(thread).ticket)
    return edit((_slot, t) => {
      if (first(t)) delete t.start
      else delete t.adding[peer]
    })
  } catch (error) {
    // The relay will never take this ticket. The person has to be invited afresh.
    const failed = ['unclaimed', 'already-used', 'expired'].includes(error.code)
    return edit((slot) => {
      slot.error = error.message
      slot.code = error.code
      if (failed) slot.failed = true
    })
  }
}
const askAgain = 7 * 86400000
const lost = (error) => error instanceof TypeError || error.name === 'TimeoutError' || error.status >= 500
// Give this person's other devices, and those other members asked for, keys to a
// conversation. Only the device that started it can change the keys, so any other
// device claims a package for its sibling and asks inside the conversation.
async function shareWithDevices(api, db, id, author, { client, inbox, keypair }) {
  let t = await db.get('threads', id)
  if (!t?.group || t.blockedEpoch || t.start) return
  const siblings = (await db.get('local', 'siblings')) || []
  if (!siblings.length && !Object.keys(t.devices || {}).length) return
  const enrolled = new Set(await Promise.all(deviceKeys(t.group).map(deviceOfKey)))
  const wanted = siblings.filter((device) => !enrolled.has(device))
  const refused = (key) => t.revoked.some((entry) => entry.key === key && !entry.readmit)
  const mine = await deviceId(client)
  const save = async (change) => {
    t = await db.get('threads', id)
    change(t)
    await db.put('threads', t, id)
  }
  for (const target of wanted) {
    if (t.manager) {
      const waiting = await Promise.all(Object.keys(t.devices || {}).map(deviceOfKey))
      const removed = await Promise.all(t.revoked.filter((entry) => !entry.readmit).map((entry) => deviceOfKey(entry.key)))
      if (waiting.includes(target) || removed.includes(target)) continue
    } else if (t.asked?.[target]?.sent > Date.now() - askAgain) continue
    // Saved before it is used, so an interruption does not spend another package.
    let ask = t.asked?.[target]
    if (!ask?.offer) {
      const claimed = await inbox.claimOwn(mine, target).catch((error) => {
        if (error.code === 'exhausted') return null // It uploads more when it next checks in.
        throw error
      })
      if (!claimed) continue
      await checkOffer(claimed.offer, author)
      ask = { offer: claimed.offer }
      if (!t.manager) await save((thread) => { thread.asked = { ...thread.asked, [target]: ask } })
    }
    if (t.manager) {
      await save((thread) => {
        thread.devices = { ...thread.devices, [offerKey(ask.offer)]: { recipient: author, offer: ask.offer, inbox: location.origin } }
      })
      continue
    }
    const approval = await approveDevice(id, ask.offer, keypair)
    await api.send(id, { type: 'device', offer: ask.offer, approval, inbox: location.origin })
    await save((thread) => { thread.asked[target] = { sent: Date.now() } })
  }
  if (!t.manager) return
  for (const key of Object.keys(t.devices || {})) await addDevice(api, db, id, key, refused, save).catch((error) => {
    if (lost(error)) throw error // Offline. The saved step resumes next time.
  })
}
// Same order as `deliver`: commit, save the ticket, deposit it.
async function addDevice(api, db, id, key, refused, save) {
  const drop = () => save((thread) => { delete thread.devices[key] })
  let t = await api.sync(id)
  const { recipient, offer, approval, ticket, inbox } = t.devices[key]
  const site = normalizePrivateAdvertisement({ v: 1, accepts: 'request', inbox })?.inbox
  // They may have left or been removed since asking.
  const member = recipient === t.model.owner || t.model.roles[recipient]
  if (!site || !member || refused(key)) return drop()
  let saved = ticket
  if (!saved) {
    const offerHash = await sha256(offer)
    if (t.invites[key]?.offerHash !== offerHash || !deviceKeys(t.group).includes(key)) {
      if (deviceKeys(t.group).includes(key)) return drop() // Already here.
      try {
        if (!(await checkOffer(offer, recipient))) return drop()
        await api.invite(id, offer, recipient, true, approval)
      } catch (error) {
        const now = await db.get('threads', id)
        if (!lost(error) && !error.status && error.code !== 'concurrent' && !now.pending && now.invites[key]?.offerHash !== offerHash) await drop() // Unusable package.
        throw error
      }
      t = await db.get('threads', id)
    }
    saved = await api.invitation(t, key)
    await save((thread) => { thread.devices[key].ticket = saved })
  }
  try {
    await depositTicket(site, recipient, saved)
  } catch (error) {
    if (!['unclaimed', 'already-used', 'expired'].includes(error.code)) throw error
    // It can never open this invitation. Free the seat so it can be added afresh.
    await api.remove(id, recipient, key, true)
  }
  await drop()
}

const resumeStart = async (api, db, id, inboxOf) => deliver(api, db, id, (await db.get('threads', id))?.peer, inboxOf)
const unfinished = (t) => Boolean(t?.start || Object.keys(t?.adding || {}).length)
async function resumeAll(api, db, id, inboxOf) {
  await resumeStart(api, db, id, inboxOf)
  for (const peer of Object.keys((await db.get('threads', id))?.adding || {})) await deliver(api, db, id, peer, inboxOf)
  return db.get('threads', id)
}
export async function retryStart(author, id, inboxOf) {
  return withThread(author, (api, db) => resumeAll(api, db, id, inboxOf))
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

// Profile Message: no keys are copied by either person; first
// contact lands as a request on their side. The thread opens even while its
// invitation is still on the way, and says so.
// The two-person thread with `peer`, however it began. A group, or a
// thread either side was removed from, is not a direct conversation with them.
function isDirect(t, author, peer) {
  if (t.blockedEpoch || isGroup(t, author)) return false
  const others = othersIn(t, author)
  if (others.length) return others[0] === peer
  return t.peer === peer && !t.model.left?.[peer] && !t.revoked?.some((client) => client.author === peer)
}
export async function startPrivateWith(author, { peer, peerName, ownerName, advertisement }) {
  return withThread(author, async (api, db) => {
    const threads = []
    for (const id of await db.keys()) {
      const t = await db.get('threads', id)
      if (t && !t.start?.failed && isDirect(t, author, peer)) threads.push(t)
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
    const thread = await api.create({
      peer, peerName, ownerName, seen: 0, active: Date.now(),
      start: { inbox: advertisement?.inbox || location.origin },
    })
    return resumeStart(api, db, thread.id)
  })
}

const invitees = (people) => Object.fromEntries(
  people.map(({ key, name, inbox }) => [key, { name, inbox: inbox || location.origin }]))

// A group is always a new thread, so nothing said one-to-one can reach it.
export async function startGroupWith(author, { people, ownerName, title = '' }) {
  return withThread(author, async (api, db) => {
    const { id } = await api.create({ ownerName, seen: 0, active: Date.now(), adding: invitees(people) })
    await api.send(id, { type: 'title', text: title })
    return resumeAll(api, db, id)
  })
}
// A one-to-one conversation stays one-to-one, whichever way someone is invited.
function assertCanGrow(t, author, key) {
  const others = othersIn(t, author)
  if (!isGroup(t, author) && others.length && !others.includes(key))
    throw Error('This conversation stays between the two of you. Start a group to include someone else.')
}
export async function inviteByCode(author, id, { offer, recipient, replace }) {
  return withThread(author, async (api) => {
    assertCanGrow(await api.sync(id), author, recipient)
    return api.invite(id, offer, recipient, replace)
  })
}
// New members join at the next epoch and hold no key for anything before it.
export async function addPeople(author, id, people) {
  return withThread(author, async (api, db) => {
    let t = await api.sync(id)
    if (!t.manager) throw Error('Only the owner can add people')
    for (const { key } of people) assertCanGrow(t, author, key)
    for (const { key } of people) // An undeliverable invitation holds a seat nobody can take.
      if (t.adding?.[key]?.failed && t.model.roles[key]) t = await api.remove(id, key)
    const wanted = people.filter(({ key }) => key !== author && !t.model.roles[key])
    t.adding = { ...t.adding, ...invitees(wanted) }
    await db.put('threads', t, id)
    return resumeAll(api, db, id)
  })
}
// Also withdraws an invitation nobody has accepted yet.
export async function removePerson(author, id, key) {
  return withThread(author, async (api, db) => {
    const t = await db.get('threads', id)
    if (t.adding) delete t.adding[key]
    await db.put('threads', t, id)
    const synced = await api.sync(id)
    return synced.model.roles[key] ? api.remove(id, key) : synced
  })
}
// Ends access on all of this person's devices. What they already received stays.
export const leaveThread = (author, id) => withThread(author, (api) => api.send(id, { type: 'leave' }))
// Tell the others this person is here. Anything they send later says so too.
const announce = (api, id) => api.send(id, { type: 'joined' }).catch(() => {})
export async function joinWithTicket(author, ticket, owner) {
  return withThread(author, async (api, db, keys) => {
    const { id } = await api.join(ticket, await keys(), owner)
    await db.delete('local', 'joining')
    await announce(api, id)
    return db.get('threads', id)
  })
}

// Finish interrupted starts, collect requests for this device (never
// auto-joined), and top up the KeyPackage pool. Returns the current requests.
export async function pollPrivateInbox(author, inboxOf, own) {
  return withThread(author, async (api, db, _keys, { client, inbox }) => {
    for (const id of await db.keys()) if (unfinished(await db.get('threads', id))) await resumeAll(api, db, id, inboxOf)
    const { deposits, available, closed, devices = [] } = await inbox.poll(await deviceId(client))
    await db.put('local', devices, 'siblings')
    const choice = await db.get('local', 'accepting')
    const on = isAccepting(closed, choice, own)
    if (choice ? choice.on !== on : !on) await db.put('local', { at: choice?.at || 0, on }, 'accepting')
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
      const keys = await heldPackage(db, data.offerHash)
      if (!keys) continue
      if (await fromOwnDevice(data, author)) {
        try {
          await joinAsDevice(api, db, author, deposit.ticket, data, keys)
        } catch (error) {
          if (lost(error)) continue // Still on the relay for the next check.
        }
        acked.push(deposit.id)
        continue
      }
      await db.put(
        'local',
        { ticket: deposit.ticket, owner: data.owner, received: deposit.created },
        'request:' + deposit.id,
      )
      acked.push(deposit.id)
    }
    if (acked.length) await inbox.ack(acked)
    try {
      // When the relay itself refuses other people, packages still serve our own devices.
      if (on || closed) await replenish(db, author, client, inbox, available)
      if (on) await advertise(db, author, own)
    } catch {} // The next poll retries.
    return listRequests(db, author)
  })
}
// This person already belongs to the conversation, so there is nothing to accept.
async function joinAsDevice(api, db, author, ticket, data, keys) {
  await api.join(ticket, keys, data.owner, true)
  const t = await db.get('threads', data.id)
  const others = othersIn(t, author)
  t.peer = !isGroup(t, author) && others.length ? others[0] : undefined
  t.seen ??= 0
  t.active = Date.now()
  await db.put('threads', t, data.id)
  await dropPackage(db, keys.offer)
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
    markSeen(saved)
    saved.active = Date.now()
    saved.peerName = ownerName || data.owner.slice(0, 8) + '…'
    await db.put('threads', saved, thread.id)
    await db.delete('local', 'request:' + request.id)
    await dropPackage(db, keys.offer)
    await announce(api, thread.id)
    return db.get('threads', thread.id)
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
