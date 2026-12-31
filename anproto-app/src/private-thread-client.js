import { activityBatches, activityRoomKind } from './activity-sync-state.js'
import { canSendPrivatePublication } from './private-publication.js'
import { an } from '../../shared/vendor/anproto/an.js'
import * as mls from './private-mls.js'
import { historyBatches, mergeHistory, newThread, applyEvent, enrolled, devicesOf, notice, snapshot, queuedIn, canSendPrivateRevision, privatePublicationTypes, historyRoomKind } from './private-events.js'

const day = 86400000
const renewAfter = day // A sender renews its keys before writing if they are older than this,
const renewCount = 100 // or have protected this many messages.
const offerLife = 30 * day // Replace this device's KeyPackage even if it never writes.
const keepRetired = 30 * day // Someone may still use the previous KeyPackage meanwhile.
const retireAfter = 120 * day
const keepUpdates = 8
const maxHeld = 5000

const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
export const hash = async (input) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const welcomePayload = (data) => 'ANProto private invitation v2\n' + JSON.stringify(data)
// Nothing answered, or the relay itself is in trouble. Worth trying again.
export const lost = (error) => error instanceof TypeError || error.name === 'TimeoutError' || error.status >= 500

// Throws unless the named sender signed this exact invitation for this recipient.
// The owner invites people. Anyone may invite their own other devices.
export async function verifyTicket(ticket, recipient) {
  const { data, proof } = JSON.parse(ticket)
  if (
    typeof proof !== 'string' ||
    data.v !== 2 ||
    data.sender !== proof.slice(0, 44) ||
    data.recipient !== recipient ||
    (data.sender !== data.owner && data.sender !== recipient) ||
    (data.kind !== undefined && (![activityRoomKind, historyRoomKind].includes(data.kind) || data.owner !== recipient ||
      data.sender !== recipient || !Array.isArray(data.members) || data.members.length)) ||
    (data.kind === historyRoomKind && (!/^[A-Za-z0-9+/]{43}=$/.test(data.historySender) || data.historySender === data.key)) ||
    !Number.isSafeInteger(data.after) || data.after < 0 ||
    (await an.open(proof)).slice(13) !== (await an.hash(welcomePayload(data))) ||
    (await hash(data.token)) !== data.id
  )
    throw Error('Invalid owner invitation')
  const origin = new URL(data.origin)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if (origin.origin !== data.origin || (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && loopback)))
    throw Error('Invalid owner invitation')
  return data
}

// One conversation is a Distributed MLS session: a Send Group for each device.
// This device writes only in its own (`t.send`) and reads the rest (`t.logs`).
// Hosts supply durable storage per identity and serialize calls. `pool` lists
// KeyPackages this device has offered that no conversation has taken yet.
export function threadClient({ origin, author, keypair, load, save, client, request = fetch, privatePushHints = false, pool = async () => [], deviceName = async () => undefined }) {
  const clientKey = mls.clientKey(client)

  async function api(t, method, { log = '', headers = {}, body } = {}) {
    const url = new URL('/api/private-threads/' + t.id + (log && '/' + log), t.origin || origin)
    if (method === 'GET') url.searchParams.set('after', t.seq)
    const response = await request(url, {
      method,
      headers: { Authorization: 'Bearer ' + t.token, ...headers },
      body,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (!response.ok)
      throw Object.assign(Error(response.status === 404
        ? 'The server no longer has this conversation. You can still read it here, but nobody can send to it. Start a new one to keep talking.'
        : 'Private sync returned ' + response.status), { status: response.status })
    return response.json()
  }

  const tick = (t) => (t.clock = Math.max(Date.now(), (t.clock || 0) + 1))
  const members = (t) => mls.deviceKeys(t.send.group).filter((key) => key !== clientKey)
  const psksOf = (t) => [t.send, ...Object.values(t.logs)].flatMap((log) => log?.updates || [])

  // Writing. Nobody else writes in this Send Group, so a change takes effect here
  // at once and waits in `t.out` until the relay has it. Nothing can reject it.
  async function put(t, { state, envelope, welcome = null }) {
    t.send.group = state
    const id = await hash(envelope + '\n' + (welcome || ''))
    t.out.push({ log: t.send.log, secret: t.send.secret, pos: t.send.pos++, id, envelope, welcome })
    return id
  }
  async function say(t, content) {
    await startSendGroup(t)
    const event = { at: tick(t), ...content }
    const id = await put(t, await mls.seal(structuredClone(t.send.group), event))
    t.send.count++
    if (privatePushHints && content.type === 'message' && t.kind === 'conversation' &&
        !t.personalDraft && !t.model.draftWorkspace && (t.origin || origin) === origin) {
      t.out.at(-1).notify = await hash(t.token + '\n' + author)
    }
    applyEvent(t.model, { author, key: clientKey, trusted: true }, event, t.out.at(-1).shows = await eventId(author, event, id))
  }
  // Two of my devices may both send a message that was waiting. It has one ID.
  const eventId = async (who, event, id) =>
    event.type === 'message' && typeof event.key === 'string' ? hash(who + '\n' + event.key) : id
  async function flush(t) {
    while (t.out.length) {
      const { log, secret, pos, id, envelope, welcome, notify } = t.out[0]
      const receipt = await api(t, 'POST', {
        log, headers: { 'X-Log-Writer': secret, 'If-Match': String(pos), 'Content-Type': 'application/json' },
        body: JSON.stringify({ envelope, welcome, notify }),
      })
      if (receipt.pos !== pos + 1 || receipt.id !== id) throw Error('Invalid receipt')
      t.out.shift()
      await save(t.id, t)
    }
  }
  async function startSendGroup(t) {
    if (t.send) return
    const secret = random(), log = await hash(secret)
    t.send = { log, secret, pos: 0, group: await mls.startGroup(client, log), updates: [], leaves: {}, imported: {}, count: 0, renewed: Date.now(), offered: Date.now() }
  }

  // Bring this device's Send Group in line with who belongs. When about to write,
  // also take in the key updates others have announced (a DMLS Commit).
  async function reconcile(t, writing = false) {
    if (!t.ready || t.blockedEpoch) return
    await startSendGroup(t)
    const { devices } = t.model
    const present = members(t), wanted = devicesOf(t.model).map(({ key }) => key).filter((key) => key !== clientKey)
    const remove = present.filter((key) => !wanted.includes(key)), offers = [], psks = []
    // A device invited again after losing its keys has a newer entry than its leaf.
    for (const key of wanted) if (present.includes(key) && t.send.leaves[key]?.since !== devices[key].at) remove.push(key)
    const adding = []
    for (const key of wanted) if (!present.includes(key) || remove.includes(key)) {
      const { offer } = devices[key]
      // Out of date: this device is away. It is added once it announces a new one.
      if (offer && (await mls.readOffer(offer)).usable) adding.push(key)
    }
    const newcomers = adding.length > 0
    const final = [...present.filter((key) => !remove.includes(key)), ...adding]
    if (writing) for (const [log, { key, updates }] of Object.entries(t.logs)) {
      const update = updates?.at(-1)
      if (!update || !final.includes(key) || adding.includes(key) || t.send.imported[log] === update.id) continue
      // Everyone reading this commit must have been there for that update.
      if (!final.every((member) => update.keys.includes(member) && devices[member].at < update.at)) continue
      // The replacement must come from the same update as the exported PSK.
      const device = devices[key]
      if (device.fresh !== update.at || !device.offer || !(await mls.readOffer(device.offer)).usable) continue
      t.send.imported[log] = update.id
      psks.push(update)
      if (device.fresh !== t.send.leaves[key].fresh) {
        remove.push(key)
        adding.push(key)
      }
    }
    if (!remove.length && !adding.length && !psks.length) return
    for (const key of remove) delete t.send.leaves[key]
    for (const key of adding) {
      offers.push(devices[key].offer)
      t.send.leaves[key] = { since: devices[key].at, fresh: devices[key].fresh }
    }
    await put(t, await mls.commit(structuredClone(t.send.group), { remove, offers, psks }))
    if (newcomers) {
      await say(t, snapshot(t.model))
      if (t.kind === activityRoomKind) {
        for (const entries of activityBatches(Object.values(t.model.activity))) {
          await say(t, { type: 'activity', entries })
        }
        for (const part of Object.values(t.model.draftParts || {})) {
          await say(t, { type: 'draft-part', part })
        }
        for (const entry of Object.values(t.model.drafts || {})) {
          await say(t, { type: 'draft', entry })
        }
      }
    }
  }
  // A DMLS Update: new keys for this device, and a new KeyPackage so that others
  // can replace its leaf in their Send Groups.
  async function renew(t) {
    await put(t, await mls.commit(structuredClone(t.send.group)))
    const keys = await mls.newPackage(client)
    for (const old of t.packages) old.retired ||= Date.now()
    t.packages = [...t.packages.filter((old) => old.retired + keepRetired > Date.now()), keys]
    await say(t, { type: 'update', offer: keys.offer })
    await remember(t.send, t.send.group, t.clock)
    Object.assign(t.send, { count: 0, renewed: Date.now(), offered: Date.now() })
  }
  async function remember(log, state, at) {
    log.updates = [...(log.updates || []), { ...(await mls.exportPsk(state)), keys: mls.deviceKeys(state), at }].slice(-keepUpdates)
  }

  // Reading. Each log is read in its own order. A row that needs something from
  // another log waits in `t.held` without holding up the rest.
  async function fetchRows(t) {
    let changed = false
    for (;;) {
      const rows = await api(t, 'GET')
      for (const row of rows) {
        const head = t.heads[row.log]
        if (row.seq <= t.seq || (head !== undefined && row.pos !== head + 1) ||
            row.id !== (await hash(row.envelope + '\n' + (row.welcome || ''))))
          throw Error('Invalid private event order')
        t.seq = row.seq
        t.heads[row.log] = row.pos
        if (row.log !== t.send?.log) t.held.push(row)
        changed = true
      }
      if (rows.length < 16) return changed
    }
  }
  async function readRows(t) {
    for (let progress = true; progress && t.held.length && !t.blockedEpoch;) {
      progress = false
      const waiting = new Set(), kept = []
      for (const row of t.held) {
        if (t.blockedEpoch) break
        if (waiting.has(row.log) || !(await readRow(t, row))) {
          waiting.add(row.log)
          kept.push(row)
        } else progress = true
      }
      if (!t.blockedEpoch) t.held = kept
    }
    // A log nobody vouches for must not fill this device.
    if (t.held.length > maxHeld) t.held = t.held.slice(-maxHeld)
  }
  // Returns false if the row has to wait.
  async function readRow(t, row) {
    // Logs can arrive in either order. Wait for the signed inviter's
    // membership snapshot before consuming the transcript's Welcome.
    if (row.log === t.historyLog && !t.ready) return false
    let log = t.logs[row.log]
    if (!log) return enter(t, row)
    const vouched = enrolled(t.model, log.key) || (!t.ready && log.author === t.inviter)
    // Its owner may have been added by someone we have not heard from yet. Once
    // removed, they are followed but no longer listened to.
    if (!vouched && !log.accepted) return false
    if (vouched) log.accepted = true
    let result
    try {
      result = await mls.receive(structuredClone(log.group), row.envelope, psksOf(t))
    } catch (error) {
      if (error.code === 'psk') return false
      if (mls.isCommit(row.envelope)) delete t.logs[row.log] // Unreadable until they add us again.
      return true
    }
    if (result.removed) {
      delete t.logs[row.log]
      return enter(t, row, log) // The same commit may give this device a new leaf.
    }
    log.group = result.state
    if (result.event && vouched) {
      if (row.log === t.historyLog) {
        const event = result.event
        if (t.ready && log.author === t.model.owner && enrolled(t.model, log.key) &&
            event.type === 'room-history' && event.thread === t.id && event.recipient === clientKey &&
            [event.messages, event.reactions, ...Object.values(event.revisions || {})]
              .every(rows => Array.isArray(rows) && rows.length <= 200)) {
          // Only the log bound to this owner's signed invitation may forward
          // other people's messages. Never import roles, notices or approvals.
          mergeHistory(t.model, { messages: event.messages, revisions: event.revisions, reactions: event.reactions }, true)
          if (event.last) {
            delete t.logs[row.log]
            delete t.historyLog
          }
        }
      } else await accept(t, log, result.event, row.id)
    }
    return true
  }
  async function enter(t, row, former) {
    if (!row.welcome) return true
    try {
      let keys = await mls.addressee(row.welcome, t.packages)
      const taken = Boolean(keys)
      keys ||= await mls.addressee(row.welcome, await pool())
      if (!keys) return true // For someone else.
      const { state, author: owner, key } = await mls.enterGroup(keys, row.welcome, row.log, psksOf(t))
      if (former && former.key !== key) return true
      if (!taken) t.packages.push(keys)
      t.logs[row.log] = { updates: [], ...former, group: state, author: owner, key }
    } catch (error) {
      if (error.code !== 'psk') return true
      if (former) t.logs[row.log] = former
      return false
    }
    return true
  }
  async function accept(t, log, event, id) {
    const first = !t.ready
    if (first && event.type !== 'state') return
    if (t.kind === historyRoomKind && log.key !== t.historyPeer) return
    if (event.type === 'state') {
      if (t.kind === historyRoomKind && (Object.keys(event.devices || {}).some(key => key !== clientKey && key !== t.historyPeer) ||
          Object.keys(event.people || {}).some(key => key !== author))) return
      event = { ...event, devices: await provenDevices(t.model, event.devices) }
    }
    if (event.type === 'device-auth' && event.device === await hash(log.key)) return
    if (event.type === 'update') {
      const offer = await mls.readOffer(event.offer).catch(() => null)
      if (offer?.key !== log.key) return
    }
    const before = t.model.messages.length
    if (!applyEvent(t.model, { author: log.author, key: log.key, trusted: log.author === author, first, historyPeer: t.historyPeer }, event, await eventId(log.author, event, id))) return
    t.clock = Math.max(t.clock || 0, event.at)
    if (t.model.messages.length > before) {
      t.active = Date.now()
      if (log.author !== author) delete t.archived
    }
    if (event.type === 'update') await remember(log, log.group, event.at)
    const inside = enrolled(t.model, clientKey)
    if (first && inside) {
      t.ready = true
      delete t.rejoinPending
      notice(t.model, { id: 'here:' + t.seq, type: t.joining, author, at: tick(t) })
    } else if (!first && !inside) forget(t)
  }
  // A new offer counts only if its credential names the same person and key.
  async function provenDevices(model, devices) {
    const proven = {}
    for (const [key, device] of Object.entries(devices || {})) {
      if (device?.offer && device.offer !== model.devices[key]?.offer) {
        const offer = await mls.readOffer(device.offer).catch(() => null)
        if (offer?.key !== key || offer.author !== device.author) continue
      }
      proven[key] = device
    }
    return proven
  }
  // Removed, or left. Drop every key, so nothing sent from now on can be read here.
  function forget(t) {
    Object.assign(t, { blockedEpoch: true, send: null, logs: {}, held: [], packages: [] })
    if (t.model.people[author]?.left) t.left = true
  }

  async function retireInactiveSiblings(t) {
    if (!t.ready || t.blockedEpoch || !enrolled(t.model, clientKey)) return
    // A device that just returned cannot decide which siblings are inactive.
    if (!t.send || Date.now() - t.send.renewed > offerLife + day) return
    const cutoff = Date.now() - retireAfter
    const inactive = devicesOf(t.model).filter(({ key, author: who }) =>
      who === author && key !== clientKey && t.model.devices[key].fresh < cutoff)
    if (!inactive.length) return
    const at = tick(t)
    await say(t, { type: 'state', devices: Object.fromEntries(inactive.map(({ key }) =>
      [key, { author, on: false, at, void: true, retired: true }])) })
  }

  async function catchUp(t) {
    await flush(t)
    if (t.blockedEpoch) return
    const changed = await fetchRows(t)
    if (changed || t.held.length) await readRows(t)
    const { length } = t.out
    await retireInactiveSiblings(t)
    await reconcile(t)
    if (t.ready && !t.blockedEpoch && Date.now() - t.send.offered > offerLife) await renew(t)
    if (t.ready && !t.blockedEpoch && enrolled(t.model, clientKey)) {
      const name = await deviceName()
      const device = t.model.devices[clientKey]
      if (name !== undefined && name !== (device.name || '') && (name || device.named))
        await say(t, { type: 'device-name', name })
    }
    if (changed || t.out.length !== length) await save(t.id, t)
    await flush(t)
  }
  async function open(id) {
    const t = await load(id)
    if (!t) throw Error('This thread is unavailable for this identity on this device.')
    return t
  }
  async function sync(id) {
    const t = await open(id)
    await catchUp(t)
    return t
  }

  // Extra fields are saved with the thread from its first write, so an
  // interrupted start always knows whom it was for.
  async function create({ awaiting, ...extra } = {}) {
    const token = random(), id = await hash(token), keys = await mls.newPackage(client)
    const t = blank({ ...extra, id, token, owner: author, seq: 0 })
    const at = tick(t)
    t.model.devices[clientKey] = { author, on: true, at, offer: keys.offer, fresh: at }
    const name = await deviceName()
    if (name !== undefined) Object.assign(t.model.devices[clientKey], { name, named: at })
    if (awaiting) t.model.awaiting = awaiting
    t.packages = [keys]
    t.ready = true
    await startSendGroup(t)
    await api(t, 'PUT')
    await save(id, t)
    return t
  }
  const blank = ({ owner, kind = 'conversation', ...rest }) => ({
    logs: {}, heads: {}, held: [], out: [], packages: [], invites: {}, send: null, ready: false,
    kind, manager: owner === author, clientKey, model: newThread(owner, kind), ...rest,
  })

  async function prepareSend(t) {
    await reconcile(t, true)
    if (members(t).length && (Date.now() - t.send.renewed > renewAfter || t.send.count >= renewCount)) await renew(t)
  }

  // Works offline: what is written is kept and follows once the relay answers.
  async function send(id, content) {
    const t = await open(id)
    await catchUp(t).catch((error) => { if (!lost(error)) throw error })
    if (t.blockedEpoch || !t.ready) throw Error('This device is not enrolled in this conversation.')
    const denied = () => Error('This action is unavailable for your role.')
    if (content.type === 'device-auth' && content.device === await hash(clientKey)) throw denied()
    if (t.model.draftClosed && ['message', 'message-revision', 'publication-proposal', 'publication-signoff'].includes(content.type)) {
      throw Error('This shared draft is closed.')
    }
    if (content.type === 'draft-workspace' || content.type === 'draft-close') {
      if (!t.manager || (content.type === 'draft-close' && !t.model.draftWorkspace)) throw denied()
      content = content.type === 'draft-workspace'
        ? { type: 'state', draftWorkspace: true, title: { text: content.title.slice(0, 80), at: tick(t) } }
        : { type: 'state', draftClosed: true }
    } else if (content.type === 'title') {
      if (!t.manager || typeof content.text !== 'string' || content.text.length > 80) throw denied()
      const at = tick(t)
      content = t.model.draftWorkspace
        ? { type: 'state', draftTitle: { text: content.text, at } }
        : { type: 'state', title: { text: content.text, at } }
    } else if (content.type === 'leave') {
      if (t.manager) throw denied()
      const at = tick(t)
      content = { type: 'state', people: { [author]: { on: false, left: true, at, off: at } } }
    } else if (content.type === 'reaction' && !t.model.messages.some((message) => message.id === content.target)) throw denied()
    else if (!['message', 'message-revision', 'reaction', 'joined', 'queue', 'unqueue', 'device-name', 'activity', 'draft', 'draft-part', 'device-auth', 'history-batch', 'history-ack', ...privatePublicationTypes].includes(content.type) ||
        (privatePublicationTypes.includes(content.type) && !canSendPrivatePublication(t.model, { author, key: clientKey }, content)) ||
        !canSendPrivateRevision(t.model, author, content) ||
        !applyEvent(structuredClone(t.model), { author, key: clientKey, trusted: true }, { at: Date.now(), ...content }, 'preview')) throw denied()
    // Someone else is here now, so nothing may wait where they could read it.
    if (content.type === 'queue' && Object.keys(t.model.roles).length) content = { ...content, type: 'message' }
    await prepareSend(t)
    await say(t, content)
    if (['message', 'message-revision', 'queue'].includes(content.type)) t.active = Date.now()
    if (!enrolled(t.model, clientKey)) forget(t)
    await save(id, t)
    // The message is already saved. Retry the same outbox row after a relay failure.
    await flush(t).catch((error) => {
      t.deliveryError = lost(error) ? 'offline' : 'rejected'
    })
    return t
  }
  // Send messages written before the recipient could be invited.
  async function sendQueued(id) {
    const t = await sync(id)
    const waiting = queuedIn(t.model)
    if (waiting.length && !t.blockedEpoch && Object.keys(t.model.roles).length) {
      for (const item of waiting) {
        await prepareSend(t)
        await say(t, { ...item, type: 'message' })
      }
      await save(id, t)
      await flush(t)
    }
    return t
  }

  // A short-lived Send Group isolates the transcript from any unapproved
  // sibling devices on the normal log. Queue both logs in the same durable
  // outbox, after the membership snapshot and before issuing the ticket.
  async function shareRoomHistory(t, offer, recipient) {
    const unsent = new Set((t.recovered || []).map(row => row.id))
    const messages = t.model.messages.filter(row => !unsent.has(row.id))
    const revisions = Object.fromEntries(Object.entries(t.model.revisions || {}).filter(([id]) => !unsent.has(id)))
    const batches = historyBatches({ messages, revisions, reactions: t.model.reactions, notices: [] })
    if (!batches.length) return
    const transfer = { out: t.out, send: null }
    await startSendGroup(transfer)
    await put(transfer, await mls.commit(transfer.send.group, { offers: [offer] }))
    for (const batch of batches) {
      await put(transfer, await mls.seal(transfer.send.group, {
        type: 'room-history', thread: t.id, recipient, last: batch === batches.at(-1), ...batch,
      }))
    }
    return transfer.send.log
  }

  async function invite(id, offer, recipient, approveReplacement = false, ownerRejoin = false) {
    if (ownerRejoin && !(await open(id)).manager) throw Error('Only the owner can approve rejoining.')
    const t = await sync(id)
    if (!t.ready || t.blockedEpoch || (!t.manager && recipient !== author)) throw Error('Only the owner can invite clients')
    if (recipient !== author && t.model.draftWorkspace && !t.model.messages.some(row => row.author === t.model.owner))
      throw Error('Sync the opening draft on this device before inviting people.')
    if (t.kind === activityRoomKind && recipient !== author) throw Error('Activity uses this identity’s devices only')
    const { author: whose, key, usable } = await mls.readOffer(offer)
    if (t.kind === historyRoomKind && (!t.historyOutgoing || recipient !== author || key !== t.historyPeer)) throw Error('History invitation is for a different device')
    if (whose !== recipient) throw Error('Key package belongs to a different identity')
    if (!usable) throw Error('This key package has expired')
    const { people, devices } = t.model
    const offerHash = await hash(offer)
    if (ownerRejoin) {
      if (!t.manager || key === clientKey || devices[key]?.author !== recipient)
        throw Error('Only the owner can approve rejoining an existing device.')
      if (t.invites[key]?.ownerRejoin && t.invites[key].offerHash === offerHash) return invitation(t, key)
      if (t.rejoinOffers?.[offerHash]) throw Error('This rejoin request has already been used.')
    } else if (enrolled(t.model, key)) throw Error('Duplicate client')
    if (!approveReplacement && Object.values(devices).some((d) => d.author === recipient && !d.on && !d.void))
      throw Error('Explicitly approve this replacement client')
    const at = tick(t), after = t.seq
    const recovery = ownerRejoin || (recipient === author && (devices[key]?.retired || devices[key]?.suspended)) ? at : undefined
    await say(t, {
      type: 'state',
      ...(people[recipient]?.on ? {} : { people: { [recipient]: { on: true, at, off: people[recipient]?.off || 0 } } }),
      devices: { [key]: { author: recipient, on: true, at, offer, fresh: at } },
    })
    await reconcile(t)
    const historyLog = t.kind === 'conversation' && recipient !== author ? await shareRoomHistory(t, offer, key) : undefined
    t.invites[key] = { key, recipient, offerHash, after, historyLog, ...(recovery ? { recovery } : {}), ...(ownerRejoin ? { ownerRejoin: true } : {}) }
    if (ownerRejoin) (t.rejoinOffers ||= {})[offerHash] = true
    await save(id, t)
    await flush(t)
    return invitation(t, key)
  }
  // The relay can read this, so it names keys and never the conversation.
  async function invitation(t, key) {
    const invited = t.invites[key]
    if (!invited || !enrolled(t.model, key)) throw Error('Invitation unavailable')
    const data = {
      v: 2, id: t.id, token: t.token, origin: t.origin || origin, owner: t.model.owner, sender: author, ownerName: t.ownerName,
      members: Object.keys(t.model.roles), ...(t.model.draftWorkspace && { draft: true }), ...([activityRoomKind, historyRoomKind].includes(t.kind) && { kind: t.kind }),
      ...(t.kind === historyRoomKind && { historySender: clientKey }), ...invited,
    }
    return JSON.stringify({ data, proof: await an.sign(await an.hash(welcomePayload(data)), keypair) })
  }
  async function join(ticket, keys, expectedOwner) {
    const data = await verifyTicket(ticket, author)
    if (data.owner !== expectedOwner) throw Error('Invalid owner invitation')
    if (!keys || (await hash(keys.offer)) !== data.offerHash) throw Error('This invitation was for a different key package.')
    if (data.kind === historyRoomKind && data.key !== clientKey) throw Error('History invitation is for a different device')
    const former = await load(data.id)
    const ownerRejoin = data.ownerRejoin === true && data.sender === expectedOwner
    const recovery = former?.ready && (ownerRejoin || data.sender === author) && data.key === clientKey &&
      Number.isSafeInteger(data.recovery) && data.recovery > (former.model.devices[clientKey]?.at || 0)
    if (former && (former.model.owner !== expectedOwner || former.kind !== (data.kind || 'conversation'))) throw Error('Already joined on this device')
    if (former?.blockedEpoch && data.recovery && !recovery) throw Error('This recovery invitation is out of date.')
    if (former && !ownerRejoin && (recovery || former.blockedEpoch) && former.out.length) await flush(former)
    if (former && !former.blockedEpoch && !recovery) {
      // Two of my devices may both have invited this one.
      if (!former.packages.some((own) => own.offer === keys.offer)) former.packages.push(keys)
      await save(data.id, former)
      const t = await sync(data.id)
      if (!t.ready) throw Object.assign(Error('This conversation has not arrived yet. Try again in a moment.'), { status: 503 })
      return t
    }
    const t = blank({ id: data.id, token: data.token, origin: data.origin, owner: data.owner, kind: data.kind, seq: data.after, peer: data.owner, inviter: data.sender })
    if (data.kind === historyRoomKind) t.historyPeer = data.historySender
    if (t.kind === 'conversation' && data.sender === expectedOwner && data.sender !== author &&
        /^[a-f0-9]{64}$/.test(data.historyLog)) t.historyLog = data.historyLog
    t.packages = [keys]
    t.joining = former ? 'returned' : data.sender === author ? 'device' : 'here'
    if (ownerRejoin) t.rejoinPending = true
    if (former) {
      // Keep local copies and merge the returning member’s transcript by ID.
      const { messages, revisions, publications, reactions, unreacted, notices, count } = former.model
      Object.assign(t.model, { messages, revisions, publications, reactions, unreacted, notices, count })
      if (former.model.activity) t.model.activity = former.model.activity
      if (former.model.drafts) t.model.drafts = former.model.drafts
      if (former.model.draftParts) t.model.draftParts = former.model.draftParts
      t.clock = former.clock
      t.seen = former.seen
      t.archived = former.archived
      t.active = former.active
      t.recovered = former.recovered || []
      if (ownerRejoin) {
        const unsent = new Set(former.out.map((row) => row.shows || row.id))
        t.recovered = [...t.recovered, ...messages.filter((message) => message.author === author && unsent.has(message.id)),
          ...queuedIn(former.model)]
      }
    }
    await save(t.id, t)
    await catchUp(t)
    if (!t.ready) throw Object.assign(Error('This conversation has not arrived yet. Try again in a moment.'), { status: 503 })
    return t
  }
  // Without `key`, removes a person and all their devices. `again` frees the place
  // of a device that never got its invitation, so it can be invited afresh.
  async function remove(id, recipient, key, again = false) {
    const t = await sync(id)
    if (!t.manager && !(recipient === author && key)) throw Error('Only the owner can remove another member')
    if (!key && (recipient === t.model.owner || !t.model.people[recipient]?.on)) throw Error('No matching client')
    if (key === clientKey) throw Error('This device cannot remove itself')
    if (key && (!enrolled(t.model, key) || t.model.devices[key].author !== recipient)) throw Error('No matching client')
    const at = tick(t)
    // Said before the keys change, so the one removed is told as well.
    await say(t, { type: 'state', ...(key
      ? { devices: { [key]: { author: recipient, on: false, at, ...(again === 'suspend' ? { suspended: true } : again ? { void: true } : {}) } } }
      : { people: { [recipient]: { on: false, at, off: at } } }) })
    for (const invited of Object.values(t.invites)) if (!enrolled(t.model, invited.key)) delete t.invites[invited.key]
    await reconcile(t)
    await save(id, t)
    await flush(t)
    return t
  }
  return { create, sync, send, sendQueued, invite, invitation, join, remove }
}
