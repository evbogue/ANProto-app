import { an } from '../../shared/vendor/anproto/an.js'
import * as mls from './private-mls.js'
import { newThread, applyEvent, notice } from './private-events.js'

const random = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('')
const hash = async (input) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
const roomFrom = (group, id) => new TextDecoder().decode(group.groupContext.groupId) === id
const welcomePayload = (data) => 'ANProto private workspace welcome v1\n' + JSON.stringify(data)

// Signed by a person to let one more of their own devices into one thread. That
// device joins without asking only if it finds this, so nobody else can place
// it in a conversation by calling the invitation a device.
const devicePayload = (id, offerHash) => 'ANProto private device v1\n' + id + '\n' + offerHash
export const approveDevice = async (id, offer, keypair) =>
  an.sign(await an.hash(devicePayload(id, await hash(offer))), keypair)
// Whether an already verified invitation comes from this person's own device.
export async function fromOwnDevice(data, author) {
  if (data.owner === author) return true
  if (typeof data.approval !== 'string' || data.approval.slice(0, 44) !== author) return false
  try {
    return (await an.open(data.approval)).slice(13) === (await an.hash(devicePayload(data.id, data.offerHash)))
  } catch {
    return false
  }
}

// Throws unless the named owner signed this exact invitation for this recipient.
export async function verifyTicket(ticket, recipient) {
  const { data, proof } = JSON.parse(ticket)
  if (
    typeof proof !== 'string' ||
    data.owner !== proof.slice(0, 44) ||
    data.recipient !== recipient ||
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

// Browser and agent hosts supply durable per-identity storage and serialize calls per thread.
export function threadClient({ origin, author, keypair, load, save, client, request = fetch }) {
  async function api(thread, method, body) {
    const headers = { Authorization: 'Bearer ' + thread.token, 'If-Match': String(thread.pos) }
    if (method !== 'GET') {
      headers['X-Thread-Writer'] = await mls.writerToken(thread.group)
      if (thread.manager) headers['X-Thread-Manager'] = thread.manager
      if (thread.pending?.next.groupContext.epoch > thread.group.groupContext.epoch) {
        headers['X-Next-Writer-Hash'] = await hash(await mls.writerToken(thread.pending.next))
      }
    }
    const url = new URL('/api/private-threads/' + thread.id, thread.origin || origin)
    url.searchParams.set('after', thread.pos)
    const response = await request(url, {
      method,
      headers,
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
  // Extra fields are saved with the thread from its first write, so an
  // interrupted start always knows whom it was for.
  async function create(extra = {}) {
    const token = random(),
      id = await hash(token)
    const thread = {
      ...extra,
      id,
      token,
      manager: random(),
      pos: 0,
      model: newThread(author),
      group: await mls.startGroup(client, id),
      kind: 'conversation',
      invites: {},
      revoked: [],
    }
    thread.clientKey = (await mls.roster(thread.group))[0].key
    await api(thread, 'PUT')
    await save(id, thread)
    return thread
  }
  async function sync(id) {
    const t = await load(id)
    if (!t) throw Error('This thread is unavailable for this identity on this device.')
    if (t.left) return t
    if (t.pending) {
      const p = t.pending
      let receipt
      try {
        receipt = await api(t, 'POST', p.envelope)
      } catch (e) {
        if (e.status !== 409) throw e
        if (p.rejectedState) t.group = p.rejectedState
        t.pending = null
        if (p.event && !p.control && !p.outbox) t.retryEvent = p.event
        await save(id, t)
        if (!p.event && !p.departed)
          throw Object.assign(Error('Membership changed concurrently. Review the current roster before retrying.'), { code: 'concurrent' })
      }
      if (receipt) {
        if (receipt.pos !== t.pos + 1 || receipt.id !== (await hash(p.envelope)))
          throw Error('Invalid ordering receipt')
        t.group = p.next
        t.pos = receipt.pos
        if (p.control) t.controls.shift()
        if (p.outbox) t.outbox.shift()
        t.active = Date.now()
        if (p.controls) t.controls = p.controls
        if (p.event) applyEvent(t.model, author, p.event, receipt.id)
        if (p.invite) {
          t.invites[p.invite.key] = { ...p.invite, pos: t.pos }
          t.revoked = t.revoked.filter((client) => client.key !== p.invite.key)
        }
        if (p.revoked) t.revoked.push(...p.revoked)
        t.pending = null
        if (t.model.left?.[author]) return leave(t)
        await save(id, t)
      }
    }
    for (;;) {
      const rows = await api(t, 'GET')
      for (const row of rows) {
        if (row.pos !== t.pos + 1 || row.id !== (await hash(row.envelope)))
          throw Error('Invalid private event order')
        try {
          const result = await mls.receive(structuredClone(t.group), row.envelope, t.model.owner)
          t.group = result.state
          // The commit that removes this client opens normally and ends its access.
          if (result.state.groupActiveState.kind === 'removedFromGroup') t.blockedEpoch = true
          if (result.event && applyEvent(t.model, result.author, result.event, row.id) &&
              result.event.type === 'device' && t.manager) {
            const { offer, approval, inbox } = result.event
            t.devices = { [mls.offerKey(offer)]: { recipient: result.author, offer, approval, inbox }, ...t.devices }
          }
        } catch {
          // Only the manager can submit a commit to the ordering service. A removed
          // client cannot open it. Never retry writes against that obsolete epoch.
          if (row.commit) t.blockedEpoch = true
        }
        t.pos = row.pos
        if (t.model.left?.[author]) return leave(t) // Left from another device.
      }
      if (rows.length) {
        t.active = Date.now()
        await save(id, t)
      }
      if (rows.length < 16) break
    }
    if (t.retryEvent) {
      const event = t.retryEvent
      const active = (await mls.roster(t.group)).some((member) => member.key === t.clientKey)
      if (t.blockedEpoch || !active || !applyEvent(structuredClone(t.model), author, event, 'retry')) {
        t.unsent = event
        delete t.retryEvent
        await save(id, t)
        throw Error('Membership or permissions changed. Your unsent message is saved on this device.')
      }
      const sealed = await mls.seal(structuredClone(t.group), event)
      delete t.retryEvent
      return stage(t, { next: sealed.state, rejectedState: sealed.state, envelope: sealed.envelope, event })
    }
    if (t.controls?.length) {
      const event = t.controls[0]
      const sealed = await mls.seal(structuredClone(t.group), event)
      return stage(t, {
        next: sealed.state,
        rejectedState: sealed.state,
        envelope: sealed.envelope,
        event,
        control: true,
      })
    }
    // Someone left. Only this device can change the keys, so finish it here.
    const departed = t.manager && Object.keys(t.model.left || {}).length
      ? (await mls.roster(t.group)).filter((person) => t.model.left[person.author]) : []
    if (departed.length) return stage(t, { ...(await removal(t, departed, true)), departed: true })
    return t
  }
  // Forget the keys, so nothing sent from now on can be read here.
  async function leave(t) {
    Object.assign(t, { left: true, blockedEpoch: true, group: null, pending: null, active: Date.now() })
    delete t.retryEvent
    await save(t.id, t)
    return t
  }
  async function removal(t, members, readmit = false) {
    const change = await mls.removeClients(structuredClone(t.group), members.map((p) => p.index))
    return {
      next: change.newState,
      rejectedState: change.newStateOnReject,
      envelope: mls.pack(change.commit),
      revoked: readmit ? members.map((member) => ({ ...member, readmit })) : members,
    }
  }
  async function stage(t, p) {
    t.pending = p
    await save(t.id, t)
    return sync(t.id)
  }
  async function send(id, content) {
    const event = { at: Date.now(), ...content }
    const t = await sync(id)
    if (t.blockedEpoch) throw Error('This device is no longer enrolled in the current epoch.')
    if (!applyEvent(structuredClone(t.model), author, event, 'preview'))
      throw Error('This action is unavailable for your role.')
    const sealed = await mls.seal(structuredClone(t.group), event)
    return stage(t, { next: sealed.state, rejectedState: sealed.state, envelope: sealed.envelope, event })
  }
  // Send messages written before the recipient could be invited. Each leaves the
  // outbox in the same write that records its receipt, so none is sent twice.
  async function flush(id) {
    let t = await sync(id)
    while (t.outbox?.length) {
      if (t.blockedEpoch) throw Error('This device is no longer enrolled in the current epoch.')
      const { event } = t.outbox[0]
      const sealed = await mls.seal(structuredClone(t.group), event)
      t = await stage(t, { next: sealed.state, rejectedState: sealed.state, envelope: sealed.envelope, event, outbox: true })
    }
    return t
  }
  async function invite(id, offer, recipient, approveReplacement = false, approval) {
    let t = await sync(id)
    if (!t.manager || t.model.owner !== author) throw Error('Only the owner can invite clients')
    const change = await mls.addClient(structuredClone(t.group), offer, recipient)
    const prior = await mls.roster(t.group)
    const added = (await mls.roster(change.newState)).find(
      (person) => !prior.some((p) => p.key === person.key),
    )
    if (!added || added.author !== recipient) throw Error('Duplicate client')
    if (!approveReplacement && t.revoked.some((p) => p.author === recipient))
      throw Error('Explicitly approve this replacement client')
    const roles = {
      ...t.model.roles,
      [recipient]: recipient === author ? 'owner' : 'member',
    }
    const welcome = mls.pack(change.welcome)
    const controls = []
    if (recipient !== author) controls.push({ type: 'role', author: recipient, role: roles[recipient] })
    // The name goes to the new member encrypted, never in the invitation the relay can read.
    if (t.model.isGroup) controls.push({ type: 'title', text: t.model.title || '' })
    t = await stage(t, {
      next: change.newState,
      rejectedState: change.newStateOnReject,
      envelope: mls.pack(change.commit),
      controls,
      invite: { key: added.key, welcome, recipient, roles, offerHash: await hash(offer), approval },
    })
    return invitation(t, added.key)
  }
  async function invitation(t, key) {
    const saved = t.invites?.[key]
    if (!saved || !t.manager || t.revoked.some((p) => p.key === key)) throw Error('Invitation unavailable')
    const data = { id: t.id, token: t.token, owner: author, ownerName: t.ownerName, origin: t.origin || origin, kind: t.kind, ...saved }
    return JSON.stringify({ data, proof: await an.sign(await an.hash(welcomePayload(data)), keypair) })
  }
  async function join(ticket, keys, expectedOwner, device = false) {
    const data = await verifyTicket(ticket, author)
    if (data.owner !== expectedOwner) throw Error('Invalid owner invitation')
    const existing = await load(data.id)
    let former = null
    if (existing) {
      if (existing.clientKey !== data.key || existing.model.owner !== expectedOwner)
        throw Error('Already joined on this device')
      const current = await sync(data.id)
      if (!current.blockedEpoch) return current
      former = current.model // Removed earlier and now added back.
    }
    const group = await mls.enterGroup(keys, data.welcome)
    if (!roomFrom(group, data.id)) throw Error('Unexpected group')
    const model = newThread(expectedOwner)
    model.roles = data.roles
    if (former) {
      // What this device already received stays. The time away leaves a gap.
      model.messages = former.messages
      model.reactions = former.reactions || []
      model.notices = former.notices || []
    }
    notice(model, { id: 'here:' + data.pos, type: device ? 'device' : former ? 'returned' : 'here', author, at: Date.now() })
    const t = {
      id: data.id,
      token: data.token,
      group,
      pos: data.pos,
      model,
      kind: 'conversation',
      origin: data.origin,
      peer: expectedOwner,
      clientKey: data.key,
    }
    await save(t.id, t)
    return sync(t.id)
  }
  // Removing one device on purpose keeps it out. Removing a person does not
  // count against their devices if they are invited again.
  async function remove(id, recipient, key, readmit = !key) {
    let t = await sync(id)
    if (!t.manager || (recipient === author && !key)) throw Error('Only the owner can remove another member')
    const members = (await mls.roster(t.group)).filter(
      (p) => p.author === recipient && (!key || p.key === key),
    )
    if (!members.length) throw Error('No matching client')
    if (members.some((m) => m.index === t.group.privatePath.leafIndex))
      throw Error('The active owner client must remain enrolled')
    t = await stage(t, {
      ...(await removal(t, members, readmit)),
      controls: key ? [] : [{ type: 'role', author: recipient, role: null }],
    })
    return t
  }
  return { create, sync, send, flush, invite, invitation, join, remove }
}
