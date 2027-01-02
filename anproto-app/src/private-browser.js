import { currentPushSubscription, privatePushAvailable, privatePushAuthor, savePrivatePush, setPrivatePushSelected } from './private-push.js'
import { writerLimit } from '../../shared/client/document-revisions.js'
import { draftPartKey, newerDraft } from './draft-sync-state.js'
import { activityBatches, activityRoomKind, activitySlot, newerActivityEntry } from './activity-sync-state.js'
import { publicationReview } from './private-publication.js'
import { openDB } from 'idb'
import { openIdentity, hostedPreview, publishPost, queuePrivateAdvertisement, readLocalPublicationReceipt } from './social'
import { deviceAccess, newClient, newPackage, packageExpires, checkOffer, clientKey, readOffer } from './private-mls'
import { enrolled, refused, queuedIn, privateDocument, privateWriters, publicKey, deviceLabel, validDeviceName, mergeHistory, historyBatches, historyRoomKind } from './private-events'
import { threadClient, verifyTicket, hash as sha256, lost } from './private-thread-client'
import { privateInboxClient, claimPackage, depositTicket } from '../../shared/client/private-inbox.js'

// Threads saved on 28 December 2026, before waiting messages were shared between devices.
function upgrade(t) {
  if (!t || t.model.queued) return t
  Object.assign(t.model, { queued: {}, unqueued: {} })
  if (t.start && t.peer) t.model.awaiting = { author: t.peer, name: t.peerName, inbox: t.start.inbox }
  for (const { key, event } of t.outbox || [])
    t.model.queued[key.replaceAll('-', '').repeat(2)] = { text: event.text, reply: event.reply || null, at: event.at }
  delete t.outbox
  return t
}
async function store(author) {
  const db = await openDB('anproto-private-workspaces-v2', 1, {
    upgrade(db) {
      db.createObjectStore('local')
      db.createObjectStore('threads')
    },
  })
  return {
    get: async (table, key) => {
      const value = await db.get(table, [author, key])
      return table === 'threads' ? upgrade(value) : value
    },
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
const isAvailableConversation = t => t?.kind === 'conversation' && t.ready && !t.left && !t.blockedEpoch

async function* listedConversations(db) {
  const legacyDraft = await db.get('local', 'private-drafts')
  for (const id of await db.keys()) {
    const t = await db.get('threads', id)
    if (t?.kind === 'conversation' && !t.personalDraft && id !== legacyDraft) yield [id, t]
  }
}

export function othersIn(t, author) {
  const others = new Set([t.model.owner, ...Object.keys(t.model.roles), ...Object.keys(t.adding || {})])
  others.delete(author)
  return [...others]
}
// Set until the first invitation is delivered. Another of our devices may have
// invited them already, and then nothing is left to do here.
export const startOf = (t) => (t.start && t.model.people[t.peer] &&
  !Object.values(t.invites).some((invite) => invite.recipient === t.peer) ? undefined : t.start)
export const isGroup = (t, author) => Boolean(t.model.isGroup) || othersIn(t, author).length > 1
// Counts what others added since this device last showed the thread.
function unreadIn(t, author) {
  return t.model.messages.filter((message) => message.n > (t.seen || 0) && message.author !== author).length
}
function markSeen(t) {
  t.seen = t.model.count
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
      if (!before || before.kind !== 'conversation' || (before.blockedEpoch && !before.out.length)) return
      const t = await api.sync(id)
      if (t.archived && unreadIn(t, author)) {
        delete t.archived
        await db.put('threads', t, id)
      }
      if (queuedIn(t.model).length) await api.sendQueued(id)
      await shareWithDevices(api, db, id, author, host)
    }).catch(() => {}) // One unreachable thread must not hide the others.
  }
}
async function privatePushRooms(author) {
  return withThread(author, async (_api, db, _keys, { client }) => {
    const rooms = []
    for await (const [id, t] of listedConversations(db)) {
      if (t.model.draftWorkspace || !isAvailableConversation(t) || !enrolled(t.model, clientKey(client)) ||
          new URL(t.origin || location.origin).origin !== location.origin) continue
      rooms.push({ id, token: t.token, member: await sha256(t.token + '\n' + author) })
    }
    return rooms
  })
}

export async function configurePrivatePush(author, subscription, enabled) {
  return navigator.locks.request('anproto-private-push', async () => {
    await savePrivatePush(subscription, enabled ? await privatePushRooms(author) : [])
    setPrivatePushSelected(enabled, author)
  })
}

export async function refreshPrivatePush(author) {
  if (!privatePushAvailable() || !privatePushAuthor()) return
  return navigator.locks.request('anproto-private-push', async () => {
    const optedIn = privatePushAuthor()
    if (!optedIn) return
    const subscription = await currentPushSubscription()
    if (!subscription) return
    await savePrivatePush(subscription, optedIn === author ? await privatePushRooms(author) : [])
    if (optedIn !== author) setPrivatePushSelected(false, optedIn)
  })
}

export async function privateThreads(author) {
  if (!author) return []
  const db = await store(author)
  try {
    const summaries = []
    for await (const [id, t] of listedConversations(db)) {
      const others = othersIn(t, author)
      const root = t.model.draftWorkspace && t.model.messages.find(message => message.author === t.model.owner)
      const draftTitle = root && (privateDocument(t.model, root).current?.parsed.body || root.text).trim().split('\n')[0]
      summaries.push({
        id, title: titleOf(t), unnamed: !t.peerName, name: t.model.draftTitle?.text || draftTitle || t.model.title || (t.model.draftWorkspace ? 'Shared draft' : ''),
        others: t.model.isGroup || others.length > 1 ? others : null,
        draftWorkspace: Boolean(t.model.draftWorkspace), closed: Boolean(t.model.draftClosed),
        peer: t.peer, conversation: others.length > 0, archived: Boolean(t.archived || t.model.draftClosed),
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
        // Another device can add this one before its invitation has been read.
        pool: async () => (await db.get('local', 'packages')) || [],
        privatePushHints: privatePushAvailable(),
        deviceName: () => db.get('local', 'deviceName'),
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

// The relay knows a device only by the hash of its key.
const deviceId = (client) => sha256(clientKey(client))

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
      thread = await api.sync(id) // Finishes sending an invite that was already saved.
      const invited = () => Object.values(thread.invites).find((invite) =>
        invite.recipient === peer && enrolled(thread.model, invite.key))
      if (first(thread) && !startOf(thread)) { // Another of our devices got through.
        await edit((_slot, t) => { delete t.start })
        return await api.sendQueued(id)
      }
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
          // Nothing was saved and the relay answered: the package itself is unusable.
          if (!invited() && !error.status && !lost(error)) await edit((slot) => { delete slot.offer })
          throw error
        }
        thread = await db.get('threads', id)
      }
      const ticket = await api.invitation(thread, invited().key)
      thread = await edit((slot) => { slot.ticket = ticket })
    }
    if (first(thread)) await api.sendQueued(id)
    if (thread.model.draftWorkspace && !thread.model.draftClosed && !slotOf(thread).draftBaseline) {
      const root = thread.model.messages.find(message => message.author === thread.model.owner)
      if (root) {
        const { current, policy, contributors } = privateDocument(thread.model, root)
        const eligible = new Set(privateWriters(thread.model, root))
        const writers = (policy?.parsed.writers || []).filter(key => eligible.has(key))
        await api.send(id, {
          type: 'message-revision', target: root.id, editBase: current?.id || root.id,
          writerGrant: policy?.id, text: current?.parsed.body || root.text,
          writers: [...new Set([...writers, peer])], draftBaseline: root.at,
          draftContributors: contributors.filter(key => writers.includes(key)),
        })
        thread = await edit(slot => { slot.draftBaseline = true })
      }
    }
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
// Bring this person's other devices into a conversation. Any device already in it
// can do this. Each step is saved, so an interruption does not spend another package.
async function shareWithDevices(api, db, id, author, { client, inbox }, targets) {
  let t = await db.get('threads', id)
  if (!t?.ready || t.blockedEpoch) return
  const siblings = targets ?? (await db.get('local', 'siblings')) ?? []
  const room = (await db.get('local', 'activity-registration'))?.room
  const activity = t.kind === activityRoomKind ? t : room && await db.get('threads', room)
  const decisions = activity?.model.authorized || {}
  const access = await db.get('local', 'device-access') || {}
  const self = await deviceId(client)
  if (decisions[self]?.on === false || (access[self] && access[self].state !== 'authorized')) return
  const slots = { ...t.siblings }
  const save = async (target, slot) => {
    t = await db.get('threads', id)
    t.siblings = { ...t.siblings, [target]: slot }
    if (!slot) delete t.siblings[target]
    await db.put('threads', t, id)
  }
  const known = new Map()
  for (const [key, device] of Object.entries(t.model.devices)) if (device.author === author) known.set(await sha256(key), key)
  // A normal conversation removal remains in force even after global resume.
  for (const [target, key] of known) {
    if (target === self || decisions[target]?.on !== false) continue
    if (slots[target]) { await save(target); delete slots[target] }
    if (enrolled(t.model, key)) t = await api.remove(id, author, key, 'suspend')
  }
  for (const target of new Set([...siblings, ...Object.keys(slots)])) {
    if (target === self || decisions[target]?.on === false || (access[target] && access[target].state !== 'authorized')) continue
    let slot = slots[target]
    const key = known.get(target)
    const unavailable = () => key && (enrolled(t.model, key) ||
      (refused(t.model, key) && !(t.model.devices[key].suspended && decisions[target]?.on)))
    if (!slot && unavailable()) continue
    try {
      if (!slot) {
        const { offer } = await inbox.claimOwn(await deviceId(client), target)
        const candidate = await readOffer(offer)
        if (!candidate.usable || candidate.author !== author || await sha256(candidate.key) !== target) continue
        await save(target, slot = { offer })
      }
      if (!slot.ticket) {
        t = await api.sync(id)
        const offerHash = await sha256(slot.offer)
        const invited = () => Object.values(t.invites).find((invite) => invite.offerHash === offerHash && enrolled(t.model, invite.key))
        if (!invited()) {
          // Another of our devices may have been faster.
          if (unavailable()) { await save(target); continue }
          await api.invite(id, slot.offer, author, true)
          t = await db.get('threads', id)
        }
        await save(target, slot = { ...slot, key: invited().key, ticket: await api.invitation(t, invited().key) })
      }
      await depositTicket(location.origin, author, slot.ticket)
      await save(target)
    } catch (error) {
      if (lost(error)) throw error // Offline. The saved step resumes next time.
      if (error.status === 429) continue
      // The relay will never take this ticket. Free the place and start afresh.
      if (slot?.ticket) await api.remove(id, author, slot.key, true).catch(() => {})
      if (slot) await save(target)
    }
  }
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

const waiting = (t) => Boolean(startOf(t)) && !t.start.ticket
const queueKey = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
// Before the recipient is in the group they could not decrypt a message, so it
// waits, on all our own devices, and follows the invitation.
const publicReceiptKey = (author, thread, target) => 'private-release:' + author + ':' + thread + ':' + target

export async function privateReleaseReceipt(author, id, target) {
  return withThread(author, async (_api, db) => {
    const proposal = await db.get('local', 'release-proposal:' + id + ':' + target)
    const post = proposal && await readLocalPublicationReceipt(hostedPreview, publicReceiptKey(author, id, target))
    return post ? { proposal, post } : null
  })
}

export async function publishPrivateMessage(author, id, target, proposalId, fallbackProfile) {
  return withThread(author, async (api, db) => {
    const receiptKey = publicReceiptKey(author, id, target)
    const slot = 'release-proposal:' + id + ':' + target
    const staged = await readLocalPublicationReceipt(hostedPreview, receiptKey)
    let thread = await db.get('threads', id)
    if (!staged) thread = await api.sync(id)
    const message = thread?.model.messages.find(row => row.id === target)
    if (message?.author !== author) throw Error('Only the original author can publish this message.')
    const resolvedId = staged ? await db.get('local', slot) : proposalId
    const review = publicationReview(thread.model, message, undefined, resolvedId)
    if (review.published) {
      if (thread.model.draftWorkspace && !thread.model.draftClosed &&
          thread.model.messages.find(row => row.author === author)?.id === target) {
        thread = await api.send(id, { type: 'draft-close' })
      }
      return { id: review.published.post, relayed: true, thread }
    }
    if (!review.proposal || review.proposal.key !== thread.clientKey) {
      throw Error('Publish from the device that requested sign-off.')
    }
    if (!staged) {
      const latest = publicationReview(thread.model, message)
      if (latest.proposal?.id !== proposalId || !review.ready || !thread.ready || thread.blockedEpoch) {
        throw Error('Get sign-off from every writer on the current draft before publishing.')
      }
      await db.put('local', proposalId, slot)
    }
    const { credits, writers } = review.proposal
    const result = await publishPost(hostedPreview, author, review.text.trim(), {
      ...(credits.length && { credits }),
      ...(writers.length && { writers }),
    }, { fallbackProfile, localReceiptKey: receiptKey })
    if (result.relayed) {
      try {
        thread = await api.send(id, { type: 'publication-complete', target, proposal: resolvedId, post: result.id })
        if (thread.model.draftWorkspace && thread.model.messages.find(row => row.author === author)?.id === target) {
          thread = await api.send(id, { type: 'draft-close' })
        }
      } catch {
        // The public outbox receipt stays durable. Reopening the review can record
        // the link privately once the conversation is available again.
        return { ...result, thread, receiptPending: true }
      }
    }
    return { ...result, thread }
  })
}

export async function sendMessage(author, id, event) {
  return withThread(author, async (api, db) => {
    const t = await db.get('threads', id)
    if (t.archived) {
      delete t.archived
      await db.put('threads', t, id)
    }
    if (waiting(t)) {
      if (event.media !== undefined) throw Error('You can send attachments once the recipient has been invited.')
      if (event.type === 'message-revision' || event.writers?.length) throw Error('Writer access is available when the recipient joins.')
      return api.send(id, { ...event, type: 'queue', key: queueKey() })
    }
    if (queuedIn(t.model).length) await api.sendQueued(id)
    return api.send(id, event)
  })
}
export const unqueueMessage = (author, id, key) =>
  withThread(author, (api) => api.send(id, { type: 'unqueue', key }))

// Profile Message: no keys are copied by either person; first
// contact lands as a request on their side. The thread opens even while its
// invitation is still on the way, and says so.
// The two-person thread with `peer`, however it began. A group, or a
// thread either side was removed from, is not a direct conversation with them.
function isDirect(t, author, peer) {
  if (t.blockedEpoch || isGroup(t, author)) return false
  const others = othersIn(t, author)
  if (others.length) return others[0] === peer
  return t.peer === peer && !t.model.people[peer] // Not invited yet.
}
export async function startPrivateWith(author, { peer, peerName, ownerName, advertisement, onReady }) {
  return withThread(author, async (api, db) => {
    const threads = []
    for (const id of await db.keys()) {
      const t = await db.get('threads', id)
      if (t && !t.start?.failed && isDirect(t, author, peer)) threads.push(t)
    }
    for (const existing of threads.sort((a, b) => (b.active || 0) - (a.active || 0))) {
      const { id } = existing
      delete existing.archived
      existing.peer ||= peer // Invited by hand, so it never had a name.
      existing.peerName ||= peerName
      await db.put('threads', existing, id)
      onReady?.(existing)
      return resumeStart(api, db, id, () => advertisement?.inbox)
    }
    // Without an advertisement, watch this site's inbox until they turn messages on.
    const thread = await api.create({
      peer, peerName, ownerName, seen: 0, active: Date.now(),
      start: { inbox: advertisement?.inbox || location.origin },
      awaiting: { author: peer, name: peerName, inbox: advertisement?.inbox || location.origin },
    })
    // Let the sender type while invitation delivery still holds the account lock.
    onReady?.(thread)
    return resumeStart(api, db, thread.id)
  })
}

const invitees = (people) => Object.fromEntries(
  people.map(({ key, name, inbox }) => [key, { name, inbox: inbox || location.origin }]))

export async function shareComposerDraft(author, draft, people) {
  if (!draft.body.trim() || !people.length || people.length > writerLimit) throw Error('Write a draft and choose contributors first.')
  if (draft.attachments?.length) throw Error('Shared drafts currently support text only.')
  return withThread(author, async (api, db, _keys, host) => {
    const slot = 'shared:' + draft.key + ':' + draft.revision
    let id = await db.get('local', slot)
    if (!id) {
      const thread = await api.create({ seen: 0, active: Date.now() })
      id = thread.id
      await db.put('local', id, slot)
    }
    let thread = await db.get('threads', id)
    if (!thread.model.draftWorkspace) {
      await api.send(id, { type: 'draft-workspace', title: draft.body.trim().split('\n')[0] })
    }
    if (!thread.model.messages.some(message => message.author === author)) {
      // Start the room on our devices before granting anyone editing access.
      const registration = await db.get('local', 'activity-registration')
      const activity = registration && await db.get('threads', registration.room)
      const approved = Object.keys(activity?.model.authorized || {}).filter(key => activity.model.authorized[key].on)
      await shareWithDevices(api, db, id, author, host, approved)
      thread = await api.send(id, { type: 'message', text: draft.body })
    }
    const wanted = people.filter(({ key }) => !thread.model.roles[key] && !thread.adding?.[key])
    thread.adding = { ...thread.adding, ...invitees(wanted) }
    await db.put('threads', thread, id)
    thread = await resumeAll(api, db, id)
    if (Object.keys(thread.adding || {}).length) throw Error('Some contributors are unavailable. Retry sharing when they can receive private messages.')
    return thread
  })
}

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
  if (!isGroup(t, author) && others.length && key !== author && !others.includes(key))
    throw Error('This conversation stays between the two of you. Start a group to include someone else.')
}
export async function renamePrivateDevice(author, name) {
  if (!validDeviceName(name)) throw Error('Enter a device name of up to 40 characters.')
  return withThread(author, (_api, db) => db.put('local', name.trim(), 'deviceName'))
}

// The user sends this code to the owner through a channel they already use.
export async function requestRejoin(author, id) {
  return withThread(author, async (_api, db, _keys, { client }) => {
    const thread = await db.get('threads', id)
    if (!thread?.ready && !thread?.rejoinPending) throw Error('Open a saved conversation to request rejoining.')
    const slot = 'rejoin:' + id
    let keys = await db.get('local', slot)
    if (!keys || packageExpires(keys) <= Date.now()) {
      keys = await newPackage(client)
      await db.put('local', keys, slot)
    }
    const name = await db.get('local', 'deviceName')
    return JSON.stringify({ rejoin: 1, id, offer: keys.offer, ...(name !== undefined ? { name } : {}) })
  })
}

async function readRejoinRequest(id, code) {
  let request
  try { request = JSON.parse(code) } catch { throw Error('Paste the complete rejoin code.') }
  if (request?.rejoin !== 1 || request.id !== id) throw Error('This rejoin request is for a different conversation.')
  const { author, key, usable } = await readOffer(request.offer)
  if (!usable) throw Error('This rejoin code expired. Ask the person to create a new one.')
  return { ...request, author, key }
}

export async function reviewRejoin(author, id, code) {
  return withThread(author, async (api, db) => {
    if (!(await db.get('threads', id))?.manager) throw Error('Only the owner can review rejoin requests.')
    const t = await api.sync(id)
    if (!t.manager || t.blockedEpoch) throw Error('Only the owner can review rejoin requests.')
    const request = await readRejoinRequest(id, code)
    if (request.key === t.clientKey || t.model.devices[request.key]?.author !== request.author)
      throw Error('This request is not from an existing device in this conversation.')
    const name = t.model.devices[request.key].name || ''
    return {
      author: request.author,
      label: deviceLabel(t.model, request.key),
      ...(validDeviceName(request.name) && request.name.trim() !== name ? { requestedName: request.name.trim() } : {}),
    }
  })
}

export async function approveRejoin(author, id, code) {
  return withThread(author, async (api) => {
    const { author: recipient, offer } = await readRejoinRequest(id, code)
    return api.invite(id, offer, recipient, true, true)
  })
}

export async function rejoinWithTicket(author, id, ticket) {
  return withThread(author, async (api, db) => {
    const saved = await db.get('threads', id)
    const data = await verifyTicket(ticket, author)
    if (!saved || data.id !== id || data.sender !== saved.model.owner || data.ownerRejoin !== true)
      throw Error('This invitation is not an owner approval for this conversation.')
    const keys = await db.get('local', 'rejoin:' + id)
    if (!keys) throw Error('Create a rejoin request on this device first.')
    const thread = await api.join(ticket, keys, saved.model.owner)
    await db.delete('local', 'rejoin:' + id)
    await announce(api, id)
    return thread
  })
}

export function parseGroupJoin(id) {
  const match = /^join\/([a-f0-9]{64})\/([^/]+)$/.exec(id)
  if (!match) return null
  try {
    const owner = decodeURIComponent(match[2])
    return publicKey.test(owner) ? { token: match[1], owner } : null
  } catch {
    return null
  }
}

export async function groupJoinLink(author, id, create = false) {
  return withThread(author, async (api, db, _keys, { inbox }) => {
    const thread = await db.get('threads', id)
    if (!thread?.manager || thread.blockedEpoch || !isGroup(thread, author)) throw Error('Only the group owner can share a join code.')
    const slot = 'group-join:' + id
    let link = await db.get('local', slot)
    if ((!link?.expires || link.expires <= Date.now()) && create) {
      if (!link || link.expires) {
        link = { token: queueKey() }
        await db.put('local', link, slot)
      }
      const { expires } = await inbox.groupJoin({ verb: 'create', token: link.token, owner: author })
      link = { ...link, expires }
      await db.put('local', link, slot)
    }
    if (!link?.expires || link.expires <= Date.now()) return null
    const { requests } = await inbox.groupJoin({ verb: 'review', token: link.token, owner: author })
    return { ...link, requests }
  })
}

export async function revokeGroupJoinLink(author, id, token) {
  return withThread(author, async (_api, db, _keys, { inbox }) => {
    await inbox.groupJoin({ verb: 'revoke', token, owner: author })
    await db.delete('local', 'group-join:' + id)
  })
}

export async function reviewGroupJoin(author, id, token, request, approve) {
  return withThread(author, async (api, db, _keys, { inbox }) => {
    const thread = await api.sync(id)
    const link = await db.get('local', 'group-join:' + id)
    if (!thread.manager || thread.blockedEpoch || !isGroup(thread, author) || link?.token !== token) {
      throw Error('This join link is unavailable.')
    }
    const { author: requester, offer } = request
    let ticket
    if (approve) {
      if (!await checkOffer(offer, requester)) throw Error('Their join request expired.')
      const offerHash = await sha256(offer)
      const invited = Object.values(thread.invites || {}).find(invite => invite.recipient === requester && invite.offerHash === offerHash)
      if (!invited && thread.model.people[requester]?.on) throw Error('This person is already a member.')
      ticket = invited ? await api.invitation(thread, invited.key) : await api.invite(id, offer, requester)
    }
    return inbox.groupJoin({ verb: approve ? 'approve' : 'decline', token, owner: author, requester, offer, ...(ticket && { ticket }) })
  })
}

export async function requestGroupJoin(author, owner, token, submit = false) {
  return withThread(author, async (api, db, _keys, { client, inbox }) => {
    const slot = 'group-request:' + token
    let keys = await db.get('local', slot)
    if (!keys && !submit) return { state: 'new' }
    if (!keys) {
      keys = await newPackage(client)
      await db.put('local', keys, slot)
    }
    const response = await inbox.groupJoin({ verb: submit ? 'request' : 'status', token, owner, offer: keys.offer })
    if (response.state !== 'approved' || !response.ticket) return response
    const data = await verifyTicket(response.ticket, author)
    if (data.sender !== owner || data.owner !== owner || data.ownerRejoin) throw Error('Invalid approval from the group owner.')
    const thread = await api.join(response.ticket, keys, owner)
    await announce(api, thread.id)
    await db.delete('local', slot)
    return { state: 'joined', id: thread.id }
  })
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
    if (t.model.draftClosed) throw Error('This shared draft is closed.')
    if (t.model.draftWorkspace && new Set([...othersIn(t, author), ...people.map(person => person.key)]).size > writerLimit) {
      throw Error('This draft already has the maximum number of writers.')
    }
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
    if ((await verifyTicket(ticket, author)).kind) throw Error('This invitation is for device sync.')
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
    const { deposits, available, closed, devices = [], access = [] } = await inbox.poll(await deviceId(client))
    await db.put('local', Object.fromEntries(access.map(row => [row.device, row])), 'device-access')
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
      if (data.kind === activityRoomKind) continue
      // Another of our devices may hold the key. Leave it on the relay for that one.
      const keys = await heldPackage(db, data.offerHash)
      if (!keys) continue
      const joined = await db.get('threads', data.id)
      if (data.sender === author || (joined && !joined.blockedEpoch)) { // Signed by this identity, so one of our devices sent it.
        try {
          // Two of their devices may both have invited us.
          if (joined && !joined.blockedEpoch) {
            await api.join(deposit.ticket, keys, data.owner)
            await dropPackage(db, keys.offer)
          } else if (data.kind === historyRoomKind) {
            if (data.origin !== location.origin) continue
            await api.join(deposit.ticket, keys, author)
            await dropPackage(db, keys.offer)
          } else await joinAsDevice(api, db, author, deposit.ticket, data, keys)
        } catch (error) {
          if (lost(error)) continue // Still on the relay for the next check.
        }
        acked.push(deposit.id)
        continue
      }
      await db.put(
        'local',
        { ticket: deposit.ticket, owner: data.owner, received: deposit.created, draft: data.draft === true },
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
  await api.join(ticket, keys, data.owner)
  const t = await db.get('threads', data.id)
  const others = othersIn(t, author)
  t.peer = !isGroup(t, author) && others.length ? others[0] : undefined
  const { awaiting } = t.model
  if (awaiting && !others.length) { // Not reached yet. This device can keep trying too.
    t.peer = awaiting.author
    t.peerName = awaiting.name
    t.start = { inbox: awaiting.inbox || location.origin }
  }
  t.seen ??= 0
  t.active = Date.now()
  await db.put('threads', t, data.id)
  await dropPackage(db, keys.offer)
}
// This signed lookup contains the room ID and eligible device IDs. The room
// capability is delivered only with a same-identity DMLS Welcome.
export const syncActivityRoom = (author, pending) => syncIdentityRoom(author, pending, [], () => []).then(result => result?.activity)
export const syncDraftRoom = (author, pending, partsFor) => syncIdentityRoom(author, [], pending, partsFor)

async function syncIdentityRoom(author, pending, drafts, partsFor) {
  return withThread(author, async (api, db, _keys, host) => {
    const { client, inbox } = host
    const device = await deviceId(client)
    const cached = await db.get('local', 'activity-registration')
    let id = cached?.room
    let thread = id && await db.get('threads', id)
    if (!thread?.ready || thread.blockedEpoch || Date.now() - cached.checked >= 15000) {
      let registration = await inbox.activityRoom(device)
      let candidate = await db.get('local', 'activity-candidate')
      if (!registration.room) {
        if (!candidate) {
          candidate = (await api.create({ kind: activityRoomKind })).id
          await db.put('local', candidate, 'activity-candidate')
        }
        registration = await inbox.activityRoom(device, candidate)
      }
      id = registration.room
      if (candidate && candidate !== id) await db.delete('threads', candidate)
      if (candidate) await db.delete('local', 'activity-candidate')

      thread = await db.get('threads', id)
      const { deposits, available } = await inbox.poll(device)
      for (const deposit of deposits) {
        const data = await verifyTicket(deposit.ticket, author).catch(() => null)
        if (data?.kind !== activityRoomKind || data.id !== id || data.origin !== location.origin) continue
        const keys = await heldPackage(db, data.offerHash)
        if (!keys) continue
        thread = await api.join(deposit.ticket, keys, author)
        await inbox.ack([deposit.id])
        await dropPackage(db, keys.offer)
      }
      if (available < poolTarget) await replenish(db, author, client, inbox, available)
      if (thread?.kind !== activityRoomKind || !thread.ready || thread.blockedEpoch) return null
      await shareWithDevices(api, db, id, author, host, registration.devices)
      await db.put('local', { room: id, checked: Date.now() }, 'activity-registration')
    }

    thread = await api.sync(id)
    if (thread.blockedEpoch) return null
    const access = await db.get('local', 'device-access')
    if (thread.model.authorized?.[device]?.on === false || (access?.[device] && access[device].state !== 'authorized')) return null
    // After a lost reply, only finish a decision this client actually made
    // and the inbox still records. Older clients queued plain booleans.
    const queuedAuth = await db.get('local', 'device-auth-pending')
    if (queuedAuth && Object.keys(queuedAuth).length) {
      const latest = (await inbox.poll(device)).access || []
      for (const [target, decision] of Object.entries(queuedAuth)) {
        const current = latest.find(row => row.device === target)
        const legacy = typeof decision === 'boolean'
        if (legacy ? current : current?.at !== decision.at || current.state !== decision.state) continue
        const on = legacy ? decision : decision.state === 'authorized'
        if (thread.model.authorized?.[target]?.on !== on)
          thread = await api.send(id, { type: 'device-auth', device: target, on })
      }
      await db.delete('local', 'device-auth-pending')
    }
    const paused = Object.keys(thread.model.authorized || {}).filter(key => !thread.model.authorized[key].on)
    if (paused.length) {
      await shareWithDevices(api, db, id, author, host, [])
      thread = await db.get('threads', id)
    }
    const unsent = pending.filter(entry => newerActivityEntry(entry, thread.model.activity[activitySlot(entry)]))
    for (const entries of activityBatches(unsent)) {
      thread = await api.send(id, { type: 'activity', entries })
    }
    // send() saves the ciphertext before reporting success. A failed delivery
    // stays in the DMLS outbox, even after the UI hands off its local queue.
    for (const entry of drafts) {
      if (!newerDraft(entry, thread.model.drafts?.[entry.key])) continue
      for await (const part of partsFor(entry, thread.model.draftParts || {})) {
        if (!thread.model.draftParts?.[draftPartKey(part)]) thread = await api.send(id, { type: 'draft-part', part })
      }
      thread = await api.send(id, { type: 'draft', entry })
    }
    // Old releases stored broadcast history here. Discard it without importing it.
    if ('history' in thread.model) {
      delete thread.model.history
      await db.put('threads', thread, id)
    }
    const self = await deviceId(client)
    // Bring siblings into the room promptly, so an authorization decision
    // made on any device can reach the others. A turned-away device stays out.
    // Siblings come from conversation membership too, not only the relay's
    // KeyPackage list: a device already added to a conversation may have no
    // packages left in the pool, and it still needs the room to receive history.
    const known = new Set()
    for (const [key, info] of Object.entries(thread.model.devices)) {
      if (!info.suspended) known.add(await sha256(key))
    }
    const unknown = [...await ownDeviceIds(db, author)]
      .filter((device) => device !== self && !known.has(device) && thread.model.authorized?.[device]?.on !== false)
    if (unknown.length) {
      await shareWithDevices(api, db, id, author, host, unknown)
      thread = await api.sync(id)
    }
    await syncDeviceHistory(api, db, author, host, thread, self)
    return { activity: thread.model.activity, drafts: thread.model.drafts || {}, parts: thread.model.draftParts || {} }
  })
}

const historyRetryMs = 60_000
const maxHistoryRetryMs = 3600_000
const historyWelcomeLifetime = 30 * 86400_000

async function receiveDeviceHistory(api, db, room, author) {
  for (const [batch, entry] of Object.entries(room.model.historyInbox)) {
    const target = await db.get('threads', entry.thread)
    if (!isAvailableConversation(target)) continue
    const unread = unreadIn(target, author)
    if (mergeHistory(target.model, entry)) {
      target.seen = Math.max(0, target.model.count - unread)
      await db.put('threads', target, entry.thread)
    }
    const received = (await db.get('local', 'history-received')) || {}
    if (!received[entry.thread]) {
      received[entry.thread] = Date.now()
      await db.put('local', received, 'history-received')
    }
    // Save the merge before acknowledging it. Both the merge and the receipt can be retried.
    room = await api.send(room.id, { type: 'history-ack', batch })
    delete room.model.historyInbox[batch]
    await db.put('threads', room, room.id)
  }
}

async function sendDeviceHistory(api, db, room, conversations, device) {
  for (const target of conversations) {
    if (!isAvailableConversation(target) || !enrolled(target.model, room.historyPeer)) continue
    const marker = 'history-confirmed:' + device + ':' + target.id
    // A receipt covers one batch. Older messages may arrive after a reply.
    const batches = historyBatches(target.model)
    if (!batches.length) continue
    let confirmed = true
    for (const contents of batches) {
      const batch = await sha256(JSON.stringify([target.id, contents]))
      if (room.model.historyAcks[batch]) continue
      confirmed = false
      const previous = room.historyAttempts?.[batch]
      if (room.out.length || previous?.next > Date.now()) continue
      room = await api.send(room.id, { type: 'history-batch', batch, thread: target.id, ...contents })
      const delay = Math.min(previous ? previous.delay * 2 : historyRetryMs, maxHistoryRetryMs)
      room.historyAttempts ??= {}
      room.historyAttempts[batch] = { delay, next: Date.now() + delay }
      await db.put('threads', room, room.id)
    }
    if (confirmed && !(await db.get('local', marker))) await db.put('local', Date.now(), marker)
  }
}

async function syncDeviceHistory(api, db, author, host, activity, self) {
  const conversations = [], outgoing = new Map()
  for (const id of await db.keys()) {
    const thread = await db.get('threads', id)
    if (thread?.kind === 'conversation') conversations.push(thread)
    if (thread?.kind !== historyRoomKind) continue
    if (activity.model.authorized?.[await sha256(thread.historyPeer)]?.on === false) {
      if (!thread.blockedEpoch && enrolled(thread.model, thread.historyPeer))
        await api.remove(id, author, thread.historyPeer, 'suspend')
      continue
    }
    if (thread.historyOutgoing) {
      const key = thread.historyPeer
      if (!outgoing.has(key) || outgoing.get(key).historyCreated < thread.historyCreated) outgoing.set(key, thread)
    } else if (!thread.blockedEpoch) {
      await receiveDeviceHistory(api, db, await api.sync(id), author)
    }
  }
  for (const [key, info] of Object.entries(activity.model.devices)) {
    if (info.author !== author || !enrolled(activity.model, key)) continue
    const device = await sha256(key)
    if (device === self || activity.model.authorized?.[device]?.on !== true ||
        !conversations.some(t => isAvailableConversation(t) && enrolled(t.model, key) && t.model.messages.length)) continue
    let room = outgoing.get(key)
    if (room) room = await api.sync(room.id)
    const replied = room && Object.values(room.logs).some(log => log.key === key)
    if (!room || room.blockedEpoch || room.model.devices[room.historyPeer]?.suspended || (!replied && Date.now() - room.historyCreated >= historyWelcomeLifetime)) {
      room = await api.create({ kind: historyRoomKind, historyPeer: key, historyOutgoing: true, historyCreated: Date.now() })
    }
    await shareWithDevices(api, db, room.id, author, host, [device])
    room = await db.get('threads', room.id)
    if (enrolled(room.model, key)) await sendDeviceHistory(api, db, room, conversations, device)
  }
}

// Every device of this identity this device knows about. The relay list
// ('siblings') only names devices with KeyPackages still in the pool, so a
// device already added to conversations can be missing from it; membership
// in those conversations is proof it exists, so it counts too.
async function ownDeviceRows(db, author) {
  const rows = new Map()
  const row = (id) => {
    if (!rows.has(id)) rows.set(id, { id, name: '', fingerprint: '', conversations: 0, lastSeen: 0 })
    return rows.get(id)
  }
  for (const id of (await db.get('local', 'siblings')) || []) row(id)
  const room = (await db.get('local', 'activity-registration'))?.room
  const authorized = (room && (await db.get('threads', room))?.model.authorized) || {}
  for (const id of Object.keys(authorized)) row(id)
  const queued = (await db.get('local', 'device-auth-pending')) || {}
  for (const id of Object.keys(queued)) row(id)
  for (const threadId of await db.keys()) {
    const t = await db.get('threads', threadId)
    if (!t?.model?.devices || t.kind === historyRoomKind) continue
    for (const [key, device] of Object.entries(t.model.devices)) {
      if (device.author !== author || (!device.suspended && !enrolled(t.model, key))) continue
      const entry = row(await sha256(key))
      entry.fingerprint ||= key.slice(0, 6)
      if (device.name && (device.named || 0) >= (entry.named || 0)) {
        entry.name = device.name
        entry.named = device.named || 0
      }
      entry.lastSeen = Math.max(entry.lastSeen, device.fresh || 0, device.at || 0)
      if (t.kind === 'conversation' && enrolled(t.model, key)) entry.conversations++
    }
  }
  const access = await db.get('local', 'device-access') || {}
  for (const id of Object.keys(access)) row(id)
  return { rows, authorized, queued, access }
}
const ownDeviceIds = async (db, author) => new Set((await ownDeviceRows(db, author)).rows.keys())

// Devices signed in with this identity that nobody has authorized yet.
// History is shared with a device only after its owner says it is theirs.
export async function pendingDevices(author) {
  if (!author) return []
  return withThread(author, async (_api, db, _keys, { client }) => {
    const self = await deviceId(client)
    const { rows, authorized, queued, access } = await ownDeviceRows(db, author)
    return [...rows.keys()].filter((device) => device !== self && (access[device]?.requested || (!access[device] && !authorized[device] && !(device in queued))))
  }).catch(() => [])
}

// This person's devices and how history sync stands between them, for the
// Devices view: authorization state, and which way history has moved.
export async function ownDevices(author) {
  if (!author) return []
  return withThread(author, async (_api, db, _keys, { client }) => {
    const self = await deviceId(client)
    const { rows, authorized, queued, access } = await ownDeviceRows(db, author)
    const registration = await db.get('local', 'activity-registration')
    const mine = rows.get(self) || { id: self, name: '', fingerprint: clientKey(client).slice(0, 6), conversations: 0, lastSeen: 0 }
    mine.name ||= (await db.get('local', 'deviceName')) || ''
    rows.set(self, mine)
    const confirmed = {}
    for (const key of await db.localKeys()) {
      const match = /^history-confirmed:([a-f0-9]{64}):/.exec(key)
      if (!match) continue
      const entry = confirmed[match[1]] ||= { conversations: 0, at: 0 }
      entry.conversations++
      entry.at = Math.max(entry.at, (await db.get('local', key)) || 0)
    }
    const received = Object.values((await db.get('local', 'history-received')) || {})
    const order = { pending: 0, authorized: 1, suspended: 2, declined: 3 }
    return [...rows.values()].map((row) => {
      const { named: _named, ...entry } = row
      const decision = authorized[entry.id] || (typeof queued[entry.id] === 'boolean' ? { on: queued[entry.id], at: 0 } : null)
      const status = access[entry.id]
      const restricted = status && status.state !== 'authorized' ? status.state : decision?.on === false ? 'declined' : null
      const state = entry.id === self ? 'this' : status?.requested ? 'pending' : restricted || (decision?.on ? 'authorized' : 'pending')
      return {
        ...entry, state, restricted, awaitingRoom: entry.id === self && !registration && rows.size > 1,
        requested: Boolean(status?.requested), decidedAt: decision?.at || 0,
        historyConfirmed: confirmed[entry.id] || null,
        ...(entry.id === self && received.length
          ? { historyReceived: { conversations: received.length, at: Math.max(...received) } } : {}),
      }
    }).filter(row => row.state !== 'removed').sort((a, b) => (a.state === 'this' ? -1 : b.state === 'this' ? 1 : order[a.state] - order[b.state]) ||
      b.lastSeen - a.lastSeen || a.id.localeCompare(b.id))
  }).catch(() => [])
}
export async function requestDeviceReview(author) {
  return withThread(author, async (_api, _db, _keys, { client, inbox }) => {
    const self = await deviceId(client)
    await inbox.deviceAccess(await deviceAccess(client, author, self, 'request'))
  })
}

export async function authorizeDevice(author, device, on = true) {
  const state = on === true ? 'authorized' : on === false ? 'declined' : on
  if (!['authorized', 'declined', 'removed', 'suspended'].includes(state)) throw Error('Unknown device action.')
  on = state === 'authorized'
  await syncActivityRoom(author, []).catch(() => null)
  await withThread(author, async (api, db, _keys, host) => {
    const { client, inbox } = host
    const self = await deviceId(client)
    const room = (await db.get('local', 'activity-registration'))?.room
    const thread = room && await db.get('threads', room)
    if (self === device || thread?.blockedEpoch || thread?.model.authorized?.[self]?.on === false)
      throw Error('Use another active device to review access.')
    const action = await deviceAccess(client, author, device, state)
    // Persist intent before either transport, including the case where the
    // inbox accepted it but the response never reached this device.
    const queued = (await db.get('local', 'device-auth-pending')) || {}
    await db.put('local', { ...queued, [device]: { state, at: action.at } }, 'device-auth-pending')
    await inbox.deviceAccess(action)
    const access = await db.get('local', 'device-access') || {}
    await db.put('local', { ...access, [device]: { state, at: action.at } }, 'device-access')
    if (thread?.ready) {
      await api.send(room, { type: 'device-auth', device, on })
      delete queued[device]
      if (Object.keys(queued).length) await db.put('local', queued, 'device-auth-pending')
      else await db.delete('local', 'device-auth-pending')
      await shareWithDevices(api, db, room, author, host, on ? [device] : [])
    }
  })
  if (on) await pollPrivateInbox(author)
  await syncPrivateThreads(author)
  await syncIdentityRoom(author, [], [], () => [])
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
  // Two of their devices may both have invited us to the same conversation.
  const seen = new Set()
  return requests.sort((a, b) => a.received - b.received).filter(({ ticket }) => {
    const { id } = JSON.parse(ticket).data
    return !seen.has(id) && seen.add(id)
  })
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
async function dropRequests(db, thread) {
  for (const key of await db.localKeys()) if (key.startsWith('request:'))
    if (JSON.parse((await db.get('local', key)).ticket).data.id === thread) await db.delete('local', key)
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
    await dropRequests(db, thread.id)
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
    await dropRequests(db, JSON.parse(request.ticket).data.id)
  })
}
