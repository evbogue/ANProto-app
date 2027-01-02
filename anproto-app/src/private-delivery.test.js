// Exercises private-browser.js, the layer between the MLS client and the relay,
// with in-memory storage and the real relay handlers. Nothing leaves the process.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { inspect } from 'node:util'
import { join } from 'node:path'
import { an } from '../../shared/vendor/anproto/an.js'
import { privateOrder } from '../../shared/server/private-order.js'
import { privateInbox } from '../../shared/server/private-inbox.js'
import { deviceRemovalTitle } from './private-events.js'

const stub = (source) => 'data:text/javascript,' + encodeURIComponent(source)
const stubs = {
  './social': stub(`export const hostedPreview = false
    export const openIdentity = async () => ({ keypair: async () => globalThis.device.keypair })
    export const publishPost = async () => { if (globalThis.device.outbox) throw Error('pending'); return { id: 'profile' } }
    export const readLocalPublicationReceipt = async () => undefined
    export const queuePrivateAdvertisement = async (_author, value) => { globalThis.device.queued = value }`),
  idb: stub(`export async function openDB() {
    const rows = globalThis.device.rows, at = (table, key) => table + '|' + JSON.stringify(key)
    return {
      get: async (table, key) => structuredClone(rows.get(at(table, key))),
      put: async (table, value, key) => { rows.set(at(table, key), structuredClone(value)) },
      delete: async (table, key) => { rows.delete(at(table, key)) },
      getAllKeys: async (table) => [...rows.keys()].filter((k) => k.startsWith(table + '|')).map((k) => JSON.parse(k.slice(table.length + 1))),
      close() {},
    }
  }`),
}
registerHooks({
  resolve(specifier, context, next) {
    if (stubs[specifier]) return { url: stubs[specifier], shortCircuit: true }
    return next(/^\.\/private-[a-z-]+$/.test(specifier) ? specifier + '.js' : specifier, context)
  },
})
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (_name, run) => run() } } })
globalThis.location = { origin: 'http://localhost' }
globalThis.IDBKeyRange = { bound() {} }
const app = await import('./private-browser.js')
const { devicesOf } = await import('./private-events.js')

const day = 86400000
function relay(t) {
  const directory = mkdtempSync(join(tmpdir(), 'an-delivery-'))
  const order = privateOrder(directory), inbox = privateInbox(directory)
  const realFetch = globalThis.fetch, realNow = Date.now
  const state = { drop: null, claims: [] }
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url).pathname
    if (state.drop?.(path, options) === 'before') throw new TypeError('network down')
    const request = new Request(url, { ...options, signal: undefined })
    const response = await (path.startsWith('/api/private-inbox/') ? inbox : order)(request)
    if (path.endsWith('/claim') && response.ok) state.claims.push((await response.clone().json()).offer)
    if (state.drop?.(path, options) === 'after') throw new TypeError('response lost')
    return response
  }
  state.later = (days) => { Date.now = () => realNow() + days * day }
  t.after(() => {
    globalThis.fetch = realFetch
    Date.now = realNow
    rmSync(directory, { recursive: true, force: true })
  })
  return state
}
async function device(keypair) {
  keypair ||= await an.gen()
  return { keypair, author: keypair.slice(0, 44), rows: new Map() }
}
async function as(who, action) {
  globalThis.device = who
  return action(who.author)
}
const enable = (who) => as(who, (author) => app.setPrivateAccepting(author, true, 'Name'))
const poll = (who, own) => as(who, (author) => app.pollPrivateInbox(author, undefined, own))
const accept = (who, request) => as(who, (author) => app.acceptRequest(author, request, 'Sender'))
const start = (who, peer) => as(who, (author) => app.startPrivateWith(author, {
  peer: peer.author, peerName: 'Peer', ownerName: 'Me', advertisement: { inbox: 'http://localhost' },
}))
const send = (who, id, text) => as(who, (author) => app.withThread(author, (api) => api.send(id, { type: 'message', text })))
const read = async (who, id) =>
  (await as(who, (author) => app.withThread(author, (api) => api.sync(id)))).model.messages.map((m) => m.text)

test('profile opens a writable conversation before invitation delivery and reuses it', async (t) => {
  const state = relay(t), sender = await device(), peer = await device()
  await enable(peer)
  const opened = []
  const open = () => as(sender, author => app.startPrivateWith(author, {
    peer: peer.author, peerName: 'Peer', ownerName: 'Me',
    onReady: thread => opened.push([thread.id, thread.ready, state.claims.length]),
  }))
  const first = await open()
  const second = await open()
  assert.equal(second.id, first.id)
  assert.deepEqual(opened, [[first.id, true, 0], [first.id, true, 1]])
})

test('each package is claimed once and every invitation can be accepted', async (t) => {
  const state = relay(t), bob = await device()
  await enable(bob)
  for (let i = 0; i < 25; i++) {
    await start(await device(), bob)
    await poll(bob)
  }
  assert.equal(new Set(state.claims).size, 25)
  const requests = await poll(bob)
  assert.equal(requests.length, 25)
  for (const request of requests) await accept(bob, request)
  assert.equal((await poll(bob)).length, 0)
})

test('an upload retried after a lost response cannot revive a claimed package', async (t) => {
  const state = relay(t), bob = await device()
  state.drop = (path) => path.endsWith('/packages') && 'after'
  await assert.rejects(enable(bob), /response lost/)
  await start(await device(), bob)
  state.drop = null
  await enable(bob)
  for (let i = 0; i < 19; i++) await start(await device(), bob)
  assert.equal(state.claims.length, 20)
  assert.equal(new Set(state.claims).size, 20)
})

test('an invitation waits for the device that can open it', async (t) => {
  const state = relay(t), laptop = await device(), phone = await device(laptop.keypair)
  await enable(laptop)
  state.later(0.01)
  await enable(phone)
  const alice = await device()
  const thread = await start(alice, phone) // The phone checked in last.
  assert.equal((await poll(laptop)).length, 0)
  const [request] = await poll(phone)
  await accept(phone, request)
  await send(alice, thread.id, 'found you')
  assert.deepEqual(await read(phone, thread.id), ['found you'])
  state.later(0.02)
  await poll(laptop)
  await start(await device(), laptop)
  assert.equal((await poll(phone)).length, 0)
  assert.equal((await poll(laptop)).length, 1)
})

for (const [step, matches] of [
  ['creating the room', (path, o) => path.includes('private-threads') && o.method === 'PUT'],
  ['committing the invite', (path, o) => path.includes('private-threads') && o.method === 'POST'],
  ['depositing the ticket', (path) => path.endsWith('/deposit')],
]) for (const when of ['before', 'after']) {
  test(`a start interrupted ${when} the relay handles ${step} is finished later`, async (t) => {
    const state = relay(t), alice = await device(), bob = await device()
    await enable(bob)
    state.drop = (path, options) => matches(path, options) && when
    const first = await start(alice, bob).catch(() => null) // Alice never enabled messages herself.
    if (first) assert.ok(first.start)
    state.drop = null
    if (first) await poll(alice)
    const thread = await start(alice, bob)
    assert.equal(thread.start, undefined)
    if (first) assert.equal(thread.id, first.id)
    const requests = await poll(bob)
    assert.equal(requests.length, 1)
    await accept(bob, requests[0])
    await send(alice, thread.id, 'made it')
    assert.deepEqual(await read(bob, thread.id), ['made it'])
    assert.equal((await poll(bob)).length, 0)
  })
}

test('people stay reachable after a long break, and expired packages are replaced', async (t) => {
  const state = relay(t), bob = await device()
  await enable(bob)
  state.later(60)
  assert.equal((await start(await device(), bob)).start, undefined)
  const [request] = await poll(bob)
  await accept(bob, request)
  state.later(160)
  assert.equal((await start(await device(), bob)).start.code, 'exhausted')
  await poll(bob)
  assert.equal((await start(await device(), bob)).start, undefined)
  assert.equal((await poll(bob)).length, 1)
})

test('an empty pool is not reported as disabled', async (t) => {
  relay(t)
  const bob = await device()
  assert.equal((await start(await device(), bob)).start.code, 'not-enabled')
  await enable(bob)
  for (let i = 0; i < 20; i++) await start(await device(), bob)
  const alice = await device()
  assert.equal((await start(alice, bob)).start.code, 'exhausted')
})

test('forged invitations are never shown', async (t) => {
  relay(t)
  const bob = await device(), ev = await device(), mallory = await device()
  await enable(bob)
  const url = 'http://localhost/api/private-inbox/' + encodeURIComponent(bob.author)
  const post = async (action, body) => fetch(url + action, { method: 'POST', body: JSON.stringify(body) })
  const hash = async (value) => Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(value))).toString('hex')
  const forge = (offerHash) => JSON.stringify({
    data: { v: 2, owner: ev.author, sender: ev.author, ownerName: 'Ev', recipient: bob.author, offerHash }, proof: ev.author + 'junk',
  })
  assert.equal((await post('/deposit', { ticket: forge('0'.repeat(64)) })).status, 403)
  const { offer } = await (await post('/claim', {})).json()
  assert.equal((await post('/deposit', { ticket: forge(await hash(offer)) })).status, 200)
  assert.equal((await poll(bob)).length, 0)
  await start(mallory, bob)
  const [real] = await poll(bob)
  assert.equal(real.owner, mallory.author)
  // One saved unverified by an older client stays hidden too.
  bob.rows.set('local|' + JSON.stringify([bob.author, 'request:old']), { ticket: forge(await hash(offer)), owner: ev.author, received: 1 })
  assert.equal((await as(bob, app.privateRequests)).length, 1)
})

test('another site may use a thread through its capability headers', async (t) => {
  relay(t)
  const response = await fetch('http://localhost/api/private-threads/' + '0'.repeat(64), { method: 'OPTIONS' })
  assert.equal(response.status, 204)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  for (const name of ['authorization', 'if-match', 'x-log-writer'])
    assert.ok(response.headers.get('access-control-allow-headers').toLowerCase().includes(name), name)
})

const write = (who, id, text) => as(who, (author) => app.sendMessage(author, id, { type: 'message', text }))
const list = (who) => as(who, app.privateThreads)
const sweep = (who) => as(who, app.syncPrivateThreads)

for (const when of [null, 'before', 'after']) {
  test(`messages written before someone can be reached arrive once, in order (${when || 'no'} interruption)`, async (t) => {
    const state = relay(t), alice = await device(), bob = await device()
    const thread = await start(alice, bob)
    await write(alice, thread.id, 'one')
    const queued = await write(alice, thread.id, 'oops')
    await write(alice, thread.id, 'two')
    await as(alice, (author) => app.unqueueMessage(author, thread.id, Object.entries(queued.model.queued).find(([, item]) => item.text === 'oops')[0]))
    for (let i = 0; i < 70; i++) await poll(alice) // Waiting must not use up Bob's hourly invitations.
    await enable(bob)
    if (when) {
      let posts = 0 // The invite commit is the first write, message "one" the second.
      state.drop = (path, options) => path.includes('private-threads') && options.method === 'POST' &&
        (when === 'before' ? ++posts > 1 : ++posts > 3) && when
      await poll(alice)
      state.drop = null
    }
    await poll(alice)
    const [request] = await poll(bob)
    await accept(bob, request)
    assert.deepEqual(await read(bob, thread.id), ['one', 'two'])
    await write(alice, thread.id, 'three')
    assert.deepEqual(await read(bob, thread.id), ['one', 'two', 'three'])
  })
}

test('archived threads leave the list and return when someone writes', async (t) => {
  relay(t)
  const alice = await device(), bob = await device()
  await enable(bob)
  const { id } = await start(alice, bob)
  await accept(bob, (await poll(bob))[0])
  await write(bob, id, 'hi')
  await sweep(alice)
  assert.deepEqual((await list(alice)).map(({ unread, archived }) => [unread, archived]), [[1, false]])
  await as(alice, (author) => app.archiveThread(author, id, true))
  await sweep(alice)
  assert.deepEqual((await list(alice)).map(({ unread, archived }) => [unread, archived]), [[0, true]])
  assert.equal((await list(bob))[0].archived, false)
  await write(bob, id, 'still there?')
  await sweep(alice)
  assert.deepEqual((await list(alice)).map(({ unread, archived }) => [unread, archived]), [[1, false]])
  await as(alice, (author) => app.markThreadRead(author, id))
  assert.equal((await list(alice))[0].unread, 0)
  await as(alice, (author) => app.archiveThread(author, id, true))
  assert.equal((await start(alice, bob)).id, id) // Message on their profile reopens it.
  assert.equal((await list(alice))[0].archived, false)
})

test('Message opens the existing conversation, including one made by hand', async (t) => {
  relay(t)
  const alice = await device(), bob = await device(), carol = await device()
  let offer, keys
  await as(bob, (author) => app.withThread(author, async (_api, _db, joining) => { keys = await joining(); offer = keys.offer }))
  const { id } = await as(alice, (author) => app.withThread(author, (api) => api.create()))
  const ticket = await as(alice, (author) => app.withThread(author, (api) => api.invite(id, offer, bob.author, false)))
  await as(bob, (author) => app.withThread(author, (api) => api.join(ticket, keys, alice.author)))
  const opened = await start(alice, bob)
  assert.equal(opened.id, id)
  assert.equal(opened.peerName, 'Peer')
  assert.equal((await start(bob, alice)).id, id)

  // Once someone else joins, it is no longer a direct conversation.
  await as(carol, (author) => app.withThread(author, async (_api, _db, joining) => { offer = (await joining()).offer }))
  await as(alice, (author) => app.withThread(author, (api) => api.invite(id, offer, carol.author, false)))
  const direct = await start(alice, bob)
  assert.notEqual(direct.id, id)
  assert.equal((await start(alice, bob)).id, direct.id)
})

test('a conversation someone was removed from is not reopened', async (t) => {
  relay(t)
  const alice = await device(), bob = await device()
  await enable(bob)
  const { id } = await start(alice, bob)
  await accept(bob, (await poll(bob))[0])
  await as(alice, (author) => app.withThread(author, (api) => api.remove(id, bob.author)))
  assert.notEqual((await start(alice, bob)).id, id)
})

test('messages carry a time, and reactions agree everywhere', async (t) => {
  relay(t)
  const alice = await device(), bob = await device()
  const { id } = await start(alice, bob)
  const before = Date.now()
  await write(alice, id, 'waiting')
  await enable(bob)
  await poll(alice)
  await accept(bob, (await poll(bob))[0])
  const model = async (who) => (await as(who, (author) => app.withThread(author, (api) => api.sync(id)))).model
  const [message] = (await model(bob)).messages
  assert.ok(message.at >= before && message.at <= Date.now())
  const react = (who, emoji, active, target = message.id) =>
    as(who, (author) => app.sendMessage(author, id, { type: 'reaction', target, emoji, active }))
  await react(bob, '🎉', true)
  await react(bob, '🎉', true)
  await react(alice, '🎉', true)
  await react(alice, '🚀', true)
  await react(alice, '🚀', false)
  for (const who of [alice, bob]) assert.deepEqual(
    (await model(who)).reactions.map(({ author, emoji }) => [author, emoji]), [[bob.author, '🎉'], [alice.author, '🎉']])
  await assert.rejects(react(bob, 'not an emoji', true))
  await assert.rejects(react(bob, '🎉', true, 'f'.repeat(64)))
  assert.equal((await list(alice))[0].unread, 0) // A reaction is not an unread message.
})

const inboxed = (who, name) => ({ key: who.author, name, inbox: 'http://localhost' })
const group = (who, people, title) => as(who, (author) => app.startGroupWith(author, { people, title, ownerName: 'Me' }))
const add = (who, id, people) => as(who, (author) => app.addPeople(author, id, people))
const look = (who, id) => as(who, (author) => app.withThread(author, (api) => api.sync(id)))
const acceptOnly = async (who) => {
  const requests = await poll(who)
  assert.equal(requests.length, 1)
  await accept(who, requests[0])
  return requests[0]
}
async function people(count) {
  const all = []
  for (let i = 0; i < count; i++) { all.push(await device()); await enable(all[i]) }
  return all
}

test('including someone else starts a new group and leaves the private chat alone', async (t) => {
  relay(t)
  const [alice, bob, carol] = await people(3)
  const chat = await start(alice, bob)
  await acceptOnly(bob)
  await send(alice, chat.id, 'between us')
  await assert.rejects(add(alice, chat.id, [inboxed(carol, 'Carol')]), /stays between the two of you/)
  await assert.rejects(as(alice, (author) => app.inviteByCode(author, chat.id, { offer: 'x', recipient: carol.author })), /stays between/)
  // Bob did not start the chat, and can still start the group.
  const party = await group(bob, [inboxed(alice, 'Alice'), inboxed(carol, 'Carol')])
  assert.notEqual(party.id, chat.id)
  await acceptOnly(alice)
  await acceptOnly(carol)
  await send(bob, party.id, 'hello both')
  for (const who of [alice, carol]) assert.deepEqual(await read(who, party.id), ['hello both'])
  assert.deepEqual(await read(bob, chat.id), ['between us'])
  assert.deepEqual(Object.keys((await look(alice, chat.id)).model.roles), [bob.author])
  // Message on a profile still means the one-to-one chat.
  assert.equal((await start(alice, bob)).id, chat.id)
})

test('a new member receives the group transcript in encrypted envelopes', async (t) => {
  relay(t)
  const [alice, bob, carol] = await people(3)
  const { id } = await group(alice, [inboxed(bob, 'Bob')], 'Secret plans')
  await acceptOnly(bob)
  await send(alice, id, 'early words')
  await add(alice, id, [inboxed(carol, 'Carol')])
  const request = await acceptOnly(carol)
  assert.ok(!request.ticket.includes('Secret plans'), 'the relay can read tickets')
  assert.ok(!request.ticket.includes('early words'))
  await send(bob, id, 'late words')
  assert.deepEqual(await read(carol, id), ['early words', 'late words'])
  assert.deepEqual(await read(bob, id), ['early words', 'late words'])
  const seen = await look(carol, id)
  assert.equal(seen.model.title, 'Secret plans')
  assert.deepEqual(seen.model.notices.filter((entry) => entry.type === 'here').length, 1)
  assert.ok((await look(alice, id)).model.notices.some((entry) => entry.type === 'joined' && entry.author === carol.author))
})

test('someone without private messages joins later, or the invitation is withdrawn', async (t) => {
  relay(t)
  const [alice, bob] = await people(2), carol = await device(), dan = await device()
  const { id } = await group(alice, [inboxed(bob, 'Bob'), inboxed(carol, 'Carol'), inboxed(dan, 'Dan')])
  const saved = await look(alice, id)
  assert.deepEqual(Object.keys(saved.adding).sort(), [carol.author, dan.author].sort())
  await as(alice, (author) => app.removePerson(author, id, dan.author))
  await enable(carol)
  await enable(dan)
  await poll(alice)
  await acceptOnly(carol)
  assert.equal((await poll(dan)).length, 0)
  assert.deepEqual((await look(alice, id)).adding, {})
})

test('removal blocks new messages until the owner shares the room again', async (t) => {
  relay(t)
  const [alice, bob, carol] = await people(3)
  const { id } = await group(alice, [inboxed(bob, 'Bob'), inboxed(carol, 'Carol')])
  await acceptOnly(bob)
  await acceptOnly(carol)
  await send(alice, id, 'one')
  assert.deepEqual(await read(bob, id), ['one'])
  await as(alice, (author) => app.removePerson(author, id, bob.author))
  assert.equal((await look(bob, id)).blockedEpoch, true, 'told at once, before anything else is sent')
  await send(alice, id, 'two')
  assert.deepEqual(await read(bob, id), ['one'])
  await assert.rejects(send(bob, id, 'still here'))
  assert.deepEqual(await read(carol, id), ['one', 'two'])
  await add(alice, id, [inboxed(bob, 'Bob')])
  await acceptOnly(bob) // The same device.
  await send(alice, id, 'three')
  assert.deepEqual(await read(bob, id), ['one', 'two', 'three'])
  const { model } = await look(bob, id)
  assert.ok(model.notices.some((entry) => entry.type === 'returned'))
  await send(bob, id, 'back')
  assert.deepEqual(await read(carol, id), ['one', 'two', 'three', 'back'])
})

const leave = (who, id) => as(who, (author) => app.leaveThread(author, id))
const enrolled = async (who, id) => devicesOf((await look(who, id)).model).map((member) => member.author).sort()

test('leaving ends access at once, whether or not the owner is around', async (t) => {
  relay(t)
  const [alice, bob, carol] = await people(3)
  const { id } = await group(alice, [inboxed(bob, 'Bob'), inboxed(carol, 'Carol')])
  await acceptOnly(bob)
  await acceptOnly(carol)
  await send(alice, id, 'one')
  await read(bob, id)
  await leave(bob, id)
  const mine = await look(bob, id)
  assert.equal(mine.left, true)
  assert.deepEqual([mine.send, mine.logs, mine.packages], [null, {}, []], 'no keys stay behind')
  await assert.rejects(send(bob, id, 'still here'))
  await send(carol, id, 'before the owner is back') // Carol drops Bob herself.
  assert.deepEqual(await read(bob, id), ['one'])
  assert.ok(!(await enrolled(carol, id)).includes(bob.author))
  await as(alice, (author) => app.syncPrivateThreads(author)) // Only opening the app.
  assert.deepEqual(await enrolled(alice, id), [alice.author, carol.author].sort())
  assert.deepEqual(await enrolled(carol, id), [alice.author, carol.author].sort())
  const { model } = await look(carol, id)
  assert.deepEqual(model.notices.filter((entry) => entry.author === bob.author).map((entry) => entry.type).slice(-1), ['left'])
  await send(alice, id, 'two')
  assert.deepEqual(await read(carol, id), ['one', 'before the owner is back', 'two'])
  await assert.rejects(leave(alice, id), /unavailable for your role/)
  // Added back on the same device: the owner fills the gap.
  await add(alice, id, [inboxed(bob, 'Bob')])
  await acceptOnly(bob)
  await send(bob, id, 'back')
  assert.deepEqual(await read(bob, id), ['one', 'before the owner is back', 'two', 'back'])
  assert.deepEqual((await read(alice, id)).at(-1), 'back')
  assert.ok((await enrolled(alice, id)).includes(bob.author))
})

test('leaving covers every device of the person', async (t) => {
  relay(t)
  const [alice, bob] = await people(2), laptop = await device(bob.keypair)
  const { id } = await group(alice, [inboxed(bob, 'Bob')])
  await acceptOnly(bob)
  const offer = await as(laptop, (author) => app.withThread(author, async (_api, _db, keys) => (await keys()).offer))
  const ticket = await as(alice, (author) => app.inviteByCode(author, id, { offer, recipient: bob.author }))
  await as(laptop, (author) => app.joinWithTicket(author, ticket, alice.author))
  assert.equal((await enrolled(alice, id)).length, 3)
  await leave(bob, id)
  await send(alice, id, 'after')
  const other = await look(laptop, id)
  assert.equal(other.left, true)
  assert.equal(other.send, null)
  assert.deepEqual(other.model.messages, [])
  assert.deepEqual(await enrolled(alice, id), [alice.author])
})

for (const when of ['before', 'after']) {
  test(`leaving and the removal survive a connection lost ${when} the relay answers`, async (t) => {
    const state = relay(t)
    const [alice, bob, carol] = await people(3)
    const { id } = await group(alice, [inboxed(bob, 'Bob'), inboxed(carol, 'Carol')])
    await acceptOnly(bob)
    await acceptOnly(carol)
    const posts = (path, o) => path.includes('private-threads') && o.method === 'POST' && when
    state.drop = posts
    await leave(bob, id) // Takes effect here at once, and is told to the others when the relay answers.
    state.drop = null
    await as(bob, (author) => app.syncPrivateThreads(author))
    assert.equal((await look(bob, id)).left, true)
    state.drop = posts
    await assert.rejects(look(alice, id))
    state.drop = null
    await send(carol, id, 'meanwhile').catch(() => send(carol, id, 'meanwhile')) // Races the removal.
    assert.deepEqual(await enrolled(alice, id), [alice.author, carol.author].sort())
    assert.ok((await read(alice, id)).includes('meanwhile'))
    assert.deepEqual(await enrolled(carol, id), [alice.author, carol.author].sort())
  })
}

const threadsOf = (who) => as(who, (author) => app.privateThreads(author))
// One round of what each open app does every minute.
const check = async (...devices) => {
  for (const who of devices) {
    await poll(who)
    await as(who, (author) => app.syncPrivateThreads(author))
  }
}

test('my conversations reach my other device, whoever started them', async (t) => {
  relay(t)
  const laptop = await device(), phone = await device(laptop.keypair), friend = await device(), friendPhone = await device(friend.keypair)
  await check(friendPhone, friend, phone, laptop)
  const { id } = await start(laptop, friend)
  await send(laptop, id, 'before')
  await check(laptop, phone)
  assert.equal((await as(phone, app.privateRequests)).length, 0) // Mine already, so nothing to accept.
  const [mine] = await threadsOf(phone)
  assert.equal(mine.id, id)
  assert.equal(mine.peer, friend.author)
  assert.equal((await start(phone, friend)).id, id) // Message on their profile opens the same one.
  const [request] = await poll(friend)
  await accept(friend, request)
  // The friend's other device joins and writes while everyone else is away.
  await check(friend, friendPhone)
  assert.equal((await threadsOf(friendPhone)).length, 1)
  await check(laptop, phone, friend, friendPhone)
  assert.equal((await as(friendPhone, app.privateRequests)).length, 0)
  assert.equal((await threadsOf(friendPhone))[0].peer, laptop.author)
  assert.equal((await enrolled(laptop, id)).length, 4)
  for (const [who, text] of [[laptop, 'a'], [phone, 'b'], [friend, 'c'], [friendPhone, 'd']]) await send(who, id, text)
  assert.deepEqual(await read(phone, id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(await read(friendPhone, id), ['a', 'b', 'c', 'd'])
  assert.deepEqual(await read(laptop, id), ['before', 'a', 'b', 'c', 'd'])
  // Settled: later checks add nobody and write nothing.
  const { seq } = await look(laptop, id)
  assert.ok(seq > 0)
  await check(friend, laptop, phone, friendPhone)
  assert.equal((await look(laptop, id)).seq, seq)
})

test('history is confined to the approved device and confirmed after a late draft join', async (t) => {
  const state = relay(t)
  const [laptop, writer] = await people(2)
  const phone = await device(laptop.keypair), tablet = await device(laptop.keypair)
  const sync = (who) => as(who, (author) => app.syncActivityRoom(author, []))
  const save = (type, id, content = {}) => as(laptop, (author) =>
    app.withThread(author, (api) => api.send(id, { type, ...content })))
  const rows = (who) => [...who.rows.values()]
  const devices = () => as(laptop, app.ownDevices)
  const pending = () => as(laptop, app.pendingDevices)
  const approve = (id, on) => as(laptop, (author) => app.authorizeDevice(author, id, on))

  const { id } = await group(laptop, [], 'Shared draft')
  await save('draft-workspace', id, { title: 'Shared draft' })
  await send(laptop, id, 'Original private draft')
  await add(laptop, id, [inboxed(writer, 'Writer')])
  await save('draft-close', id)
  await poll(phone)
  await sync(phone)
  await check(laptop)
  await sync(laptop)

  // The phone has a conversation invitation, but cannot fetch the conversation yet.
  state.drop = (path) => globalThis.device === phone && path.startsWith('/api/private-threads/' + id) && 'before'
  await poll(phone)
  await sync(phone)
  assert.ok(!rows(phone).some(row => row.id === id && row.ready))
  const [phoneId] = await pending()
  assert.ok(phoneId)
  assert.ok(!rows(phone).some(row => inspect(row, { depth: null }).includes('Original private draft')))

  // The tablet is already in both shared rooms when we approve only the phone.
  await poll(tablet)
  await sync(laptop)
  await sync(tablet)
  await check(laptop, tablet)
  await sync(laptop)
  await sync(tablet)
  const tabletId = (await pending()).find(device => device !== phoneId)
  assert.ok(tabletId)
  assert.ok(rows(tablet).some(row => row.kind === 'activity' && row.ready))
  assert.ok(rows(tablet).some(row => row.id === id && row.ready))

  // Discover the phone from conversation membership even if it has no relay packages listed.
  laptop.rows.set('local|' + JSON.stringify([laptop.author, 'siblings']), [])
  assert.ok((await pending()).includes(phoneId))
  // An older version marked history as sent without a receipt. That marker must not suppress delivery.
  laptop.rows.set('local|' + JSON.stringify([laptop.author, 'history:' + phoneId + ':' + id]), Date.now())
  await approve(phoneId, true)
  await sync(tablet)
  assert.ok(!rows(tablet).some(row => inspect(row, { depth: null }).includes('Original private draft')))
  assert.equal((await devices()).find(row => row.id === phoneId).historyConfirmed, null)

  const room = rows(laptop).find(row => row.kind === 'device-history')
  assert.ok(room)
  assert.deepEqual(Object.keys(room.send.leaves), [room.historyPeer])
  await poll(phone)
  await sync(phone)
  const waiting = rows(phone).find(row => row.id === room.id)
  assert.ok(Object.values(waiting.model.historyInbox).some(batch => batch.thread === id))
  assert.equal((await devices()).find(row => row.id === phoneId).historyConfirmed, null)

  // Retry an unconfirmed batch after the retry interval. The tablet still has no copy.
  state.later(0.001)
  await sync(laptop)
  assert.ok(rows(laptop).find(row => row.id === room.id).send.pos > room.send.pos)
  await sync(tablet)
  assert.ok(!rows(tablet).some(row => inspect(row, { depth: null }).includes('Original private draft')))

  // The draft reaches the phone. Interrupt its receipt and let the saved outbox retry it.
  state.drop = (path, options) => globalThis.device === phone &&
    path.startsWith('/api/private-threads/' + room.id) && options.method === 'POST' && 'before'
  await check(phone)
  await sync(phone).catch(() => null)
  assert.deepEqual(await read(phone, id), ['Original private draft'])
  assert.equal((await devices()).find(row => row.id === phoneId).historyConfirmed, null)
  state.drop = null
  await sync(phone)
  await sync(laptop)
  assert.deepEqual(await read(phone, id), ['Original private draft'])
  assert.equal((await threadsOf(phone)).find(thread => thread.id === id).archived, true)
  assert.equal((await devices()).find(row => row.id === phoneId).historyConfirmed.conversations, 1)
  assert.equal((await as(phone, app.ownDevices))[0].historyReceived.conversations, 1)

  const sent = rows(laptop).find(row => row.id === room.id).send.pos
  state.later(0.002)
  await sync(laptop)
  assert.equal(rows(laptop).find(row => row.id === room.id).send.pos, sent)
  // Another device can supply a missing earlier message after confirmation.
  await as(laptop, author => app.withThread(author, async (_api, db) => {
    const target = await db.get('threads', id)
    const root = target.model.messages[0]
    target.model.messages.unshift({ ...root, id: 'a'.repeat(64), at: root.at - 1, text: 'Earlier message' })
    await db.put('threads', target, id)
  }))
  await sync(laptop)
  await sync(phone)
  assert.deepEqual(await read(phone, id), ['Earlier message', 'Original private draft'])
  await approve(tabletId, false)
  await sync(tablet)
  assert.ok(!rows(tablet).some(row => inspect(row, { depth: null }).includes('Original private draft')))
  const declined = (await devices()).find(row => row.id === tabletId)
  assert.equal(declined.state, 'declined')
  assert.equal(declined.historyConfirmed, null)
})

const queued = async (who, id) => Object.values((await look(who, id)).model.queued).sort((a, b) => a.at - b.at).map((item) => item.text)
const cancel = async (who, id, text) => {
  const [key] = Object.entries((await look(who, id)).model.queued).find(([, item]) => item.text === text)
  return as(who, (author) => app.unqueueMessage(author, id, key))
}

test('a conversation with someone not reachable yet is on all my devices, and any of them delivers it', async (t) => {
  relay(t)
  const laptop = await device(), phone = await device(laptop.keypair), muse = await device()
  await check(phone, laptop)
  const { id } = await start(laptop, muse)
  await write(laptop, id, 'one')
  await write(laptop, id, 'never mind')
  await check(laptop, phone)
  const [mine] = await threadsOf(phone)
  assert.deepEqual([mine.id, mine.peer], [id, muse.author])
  assert.equal((await start(phone, muse)).id, id)
  assert.ok(app.startOf(await look(phone, id)), 'the phone says it is waiting too')
  await write(phone, id, 'two')
  await cancel(phone, id, 'never mind')
  await check(laptop, phone)
  for (const who of [laptop, phone]) assert.deepEqual(await queued(who, id), ['one', 'two'])
  // Muse opens the app while only the phone is around.
  await poll(muse)
  await check(phone)
  const [request] = await poll(muse)
  await accept(muse, request)
  assert.deepEqual(await read(muse, id), ['one', 'two'])
  assert.ok(![...muse.rows.values()].some((row) => inspect(row, { depth: null, maxStringLength: null }).includes('never mind')))
  await check(laptop)
  assert.equal(app.startOf(await look(laptop, id)), undefined)
  assert.deepEqual(await queued(laptop, id), [])
  await write(laptop, id, 'three')
  await write(muse, id, 'hi')
  for (const who of [laptop, phone, muse]) assert.deepEqual(await read(who, id), ['one', 'two', 'three', 'hi'])
})

test('two of my devices delivering at once still send each message once', async (t) => {
  relay(t)
  const laptop = await device(), phone = await device(laptop.keypair), muse = await device()
  await check(phone, laptop)
  const { id } = await start(laptop, muse)
  await write(laptop, id, 'one')
  await write(laptop, id, 'two')
  await check(laptop, phone, laptop)
  await poll(muse)
  // Neither hears from the other while it invites Muse and sends.
  const real = globalThis.fetch
  globalThis.fetch = async (url, options) => options?.method === 'GET' ? Response.json([]) : real(url, options)
  await poll(laptop)
  await poll(phone)
  globalThis.fetch = real
  const requests = await poll(muse)
  assert.equal(requests.length, 1, 'one conversation, one request')
  await accept(muse, requests[0])
  await check(laptop, phone, muse, laptop, phone, muse)
  for (const who of [laptop, phone, muse]) assert.deepEqual(await read(who, id), ['one', 'two'])
  const ids = []
  for (const who of [laptop, phone, muse]) ids.push((await look(who, id)).model.messages.map((m) => m.id))
  assert.deepEqual(ids[1], ids[0])
  assert.deepEqual(ids[2], ids[0])
  assert.equal((await as(muse, app.privateRequests)).length, 0)
  for (const [who, text] of [[muse, 'm'], [phone, 'p'], [laptop, 'l']]) await write(who, id, text)
  for (const who of [laptop, phone, muse]) assert.deepEqual((await read(who, id)).slice(-3), ['m', 'p', 'l'])
})

test('a waiting conversation saved by the first release keeps its messages', async (t) => {
  relay(t)
  const laptop = await device(), phone = await device(laptop.keypair), muse = await device()
  await check(phone, laptop)
  const { id } = await start(laptop, muse)
  const row = laptop.rows.get('threads|' + JSON.stringify([laptop.author, id]))
  for (const field of ['queued', 'unqueued', 'awaiting']) delete row.model[field]
  row.outbox = [{ key: crypto.randomUUID(), event: { type: 'message', text: 'from before', at: Date.now() } }]
  await check(laptop, phone)
  assert.deepEqual(await queued(phone, id), ['from before'])
  await poll(muse)
  await check(phone)
  await accept(muse, (await poll(muse))[0])
  assert.deepEqual(await read(muse, id), ['from before'])
})

test('two of my devices adding a third at once settle on one', async (t) => {
  relay(t)
  const laptop = await device(), phone = await device(laptop.keypair), friend = await device(), tablet = await device(laptop.keypair)
  await check(friend, phone, laptop)
  const { id } = await start(laptop, friend)
  await check(laptop, phone, laptop, phone)
  await poll(tablet)
  await poll(laptop)
  await poll(phone)
  // Both have learned of the tablet and neither has heard from the other.
  const invite = async (who) => as(who, (author) => app.withThread(author, async (api, _db, _keys, { client, inbox }) => {
    const hex = async (key) => Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(key))).toString('hex')
    const { devices } = await inbox.poll(await hex(Buffer.from(client.signatureKeyPair.publicKey).toString('base64')))
    const known = await Promise.all(Object.keys((await api.sync(id)).model.devices).map(hex))
    return inbox.claimOwn('a'.repeat(64), devices.find((key) => !known.includes(key)))
  }))
  const offers = [await invite(laptop), await invite(phone)]
  assert.notEqual(offers[0].offer, offers[1].offer)
  const ticketOf = (who, offer) => as(who, (author) => app.inviteByCode(author, id, { offer, recipient: author, replace: true }))
  const first = await ticketOf(laptop, offers[0].offer)
  // The phone has not seen it: hide the laptop's news from it for one round.
  const real = globalThis.fetch
  globalThis.fetch = async (url, options) => options?.method === 'GET' ? Response.json([]) : real(url, options)
  const second = await ticketOf(phone, offers[1].offer).finally(() => { globalThis.fetch = real })
  const inbox = 'http://localhost/api/private-inbox/' + encodeURIComponent(laptop.author) + '/deposit'
  for (const ticket of [second, first]) assert.equal((await fetch(inbox, { method: 'POST', body: JSON.stringify({ ticket }) })).status, 200)
  await check(tablet, laptop, phone, tablet, laptop, phone)
  for (const [who, text] of [[laptop, 'l'], [phone, 'p'], [tablet, 't']]) await send(who, id, text)
  for (const who of [laptop, phone, tablet]) assert.deepEqual((await read(who, id)).slice(-3), ['l', 'p', 't'])
  assert.equal((await enrolled(tablet, id)).filter((author) => author === laptop.author).length, 3)
})

test('a device added later gets every conversation and group, and messages off does not stop it', async (t) => {
  relay(t)
  const [alice, bob] = await people(2)
  const direct = await start(alice, bob)
  const { id } = await group(alice, [inboxed(bob, 'Bob')])
  for (const request of await poll(bob)) await accept(bob, request)
  await as(bob, (author) => app.setPrivateAccepting(author, false, 'Bob'))
  const tablet = await device(bob.keypair)
  await check(tablet, bob, alice, tablet)
  assert.deepEqual((await threadsOf(tablet)).map((item) => item.id).sort(), [direct.id, id].sort())
  await send(alice, id, 'to the group')
  assert.deepEqual(await read(tablet, id), ['to the group'])
  assert.equal((await start(await device(), bob)).start.code, 'closed') // Still closed to others.
})

test('a removed device stays out, and a person invited again gets their devices back', async (t) => {
  relay(t)
  const [alice, bob] = await people(2), phone = await device(bob.keypair)
  const { id } = await group(alice, [inboxed(bob, 'Bob')])
  await acceptOnly(bob)
  await check(phone, bob, alice, phone)
  assert.equal((await enrolled(alice, id)).length, 3)
  const key = (await look(phone, id)).clientKey
  await as(alice, (author) => app.withThread(author, (api) => api.remove(id, bob.author, key)))
  bob.rows.forEach((value, name) => { if (name.startsWith('threads|')) delete value.asked })
  await check(phone, bob, alice, phone)
  assert.equal((await enrolled(alice, id)).length, 2)

  const carol = await device(), carolPhone = await device(carol.keypair)
  await check(carolPhone, carol)
  await as(alice, (author) => app.addPeople(author, id, [inboxed(carol, 'Carol')]))
  await acceptOnly(carol)
  await check(carol, alice, carolPhone)
  assert.equal((await enrolled(alice, id)).length, 4)
  await as(alice, (author) => app.removePerson(author, id, carol.author))
  await check(carolPhone, carol)
  await as(alice, (author) => app.addPeople(author, id, [inboxed(carol, 'Carol')]))
  await acceptOnly(carol)
  await check(carol, alice, carolPhone)
  await send(alice, id, 'welcome back')
  assert.ok((await read(carolPhone, id)).includes('welcome back'))
})

for (const [step, matches] of [
  ['claiming a package', (path) => path.endsWith('/claim-own')],
  ['writing to the conversation', (path, o) => path.includes('private-threads') && o.method === 'POST'],
  ['depositing the ticket', (path) => path.endsWith('/deposit')],
]) for (const when of ['before', 'after']) {
  test(`adding a device survives a connection lost ${when} the relay handles ${step}`, async (t) => {
    const state = relay(t)
    const [alice, bob] = await people(2), alicePhone = await device(alice.keypair), bobPhone = await device(bob.keypair)
    const { id } = await start(alice, bob)
    await accept(bob, (await poll(bob))[0])
    await check(alicePhone, bobPhone)
    state.drop = (path, options) => matches(path, options) && when
    await check(bob, alice)
    state.drop = null
    await check(bob, alice) // Both may have a write to finish, and only one can win.
    await check(bob, alice, alicePhone, bobPhone)
    assert.equal((await enrolled(alice, id)).length, 4)
    await send(alicePhone, id, 'everywhere')
    for (const who of [alice, bob, bobPhone]) assert.ok((await read(who, id)).includes('everywhere'))
  })
}

test('only my own devices skip the request, and only I can list or claim them', async (t) => {
  relay(t)
  const mallory = await device(), phone = await device(), laptop = await device(phone.keypair)
  await check(laptop, phone)
  await start(mallory, phone)
  const { verifyTicket } = await import('./private-thread-client.js')
  const [request] = await poll(phone)
  assert.ok(request) // Shown as a request, never joined by itself.
  assert.equal((await list(phone)).length, 0)
  // Mallory cannot pass an invitation off as coming from the phone's own identity.
  const { data, proof } = JSON.parse(request.ticket)
  for (const change of [{ sender: phone.author }, { owner: phone.author }, { after: data.after + 1 }, { id: '0'.repeat(64) }])
    await assert.rejects(verifyTicket(JSON.stringify({ data: { ...data, ...change }, proof }), phone.author))
  for (const action of ['poll', 'claim-own']) {
    const response = await fetch('http://localhost/api/private-inbox/' + encodeURIComponent(phone.author) + '/' + action,
      { method: 'POST', body: JSON.stringify({ device: 'a'.repeat(64), target: 'b'.repeat(64) }) })
    assert.equal(response.status, 403)
  }
})

test('a conversation the server lost says so and stays readable', async (t) => {
  relay(t)
  const [alice, bob] = await people(2)
  const { id } = await start(alice, bob)
  await send(alice, id, 'kept here')
  relay(t) // A different, empty server.
  await assert.rejects(send(alice, id, 'lost'), /no longer has this conversation/)
  const kept = await as(alice, (author) => app.withThread(author, (_api, db) => db.get('threads', id)))
  assert.deepEqual(kept.model.messages.map((m) => m.text), ['kept here'])
})

test('everyone is reachable without choosing anything', async (t) => {
  relay(t)
  const alice = await device(), bob = await device()
  assert.equal((await start(alice, bob)).start.code, 'not-enabled')
  await poll(bob) // Only opening the app.
  await poll(alice)
  assert.equal((await poll(bob)).length, 1)
  assert.equal(await as(bob, app.privateAccepting), true)
  assert.equal(bob.queued, undefined, 'a local copy never advertises itself')
})

test('a real site adds the profile note to the next post, once', async (t) => {
  relay(t)
  globalThis.location = { origin: 'https://site.example', protocol: 'https:' }
  t.after(() => { globalThis.location = { origin: 'http://localhost' } })
  const bob = await device(), ad = (accepts, timestamp) => ({ value: { v: 1, accepts, inbox: 'https://elsewhere.example' }, timestamp })
  await poll(bob)
  assert.equal(bob.queued, undefined, 'not before the profile is known')
  await poll(bob, null)
  assert.deepEqual(bob.queued, { v: 1, accepts: 'request', inbox: 'https://site.example' })
  bob.queued = 'untouched'
  await poll(bob, null)
  assert.equal(bob.queued, 'untouched')
  await poll(bob, ad('request', 5)) // Another device published first.
  assert.equal(bob.queued, null)
  const carol = await device()
  await poll(carol, ad('request', 5))
  assert.equal(carol.queued, undefined)
})

test('turning messages off holds on every device and keeps existing chats', async (t) => {
  relay(t)
  const [alice, bob] = await people(2), laptop = await device(bob.keypair), carol = await device()
  await poll(laptop)
  const { id } = await start(alice, bob)
  await acceptOnly(laptop) // It checked in last.
  bob.outbox = true // An earlier post is still waiting to be sent.
  assert.equal(await as(bob, (author) => app.setPrivateAccepting(author, false, 'Bob')), false)
  assert.equal(bob.queued.accepts, 'none', 'the next post carries it')
  await poll(laptop)
  await poll(bob)
  assert.equal(await as(laptop, app.privateAccepting), false)
  const blocked = await start(carol, bob)
  assert.equal(blocked.start.code, 'closed')
  await write(carol, blocked.id, 'in case you change your mind')
  await send(alice, id, 'still us')
  assert.deepEqual(await read(laptop, id), ['still us'])
  bob.outbox = false
  assert.equal(await as(bob, (author) => app.setPrivateAccepting(author, true, 'Bob')), true)
  await poll(laptop)
  assert.equal(await as(laptop, app.privateAccepting), true)
  await poll(carol)
  assert.equal((await poll(bob)).length + (await poll(laptop)).length, 1)
})

test('a profile that says no is respected on another site', async (t) => {
  relay(t)
  const bob = await device(), no = { value: { v: 1, accepts: 'none', inbox: 'https://elsewhere.example' }, timestamp: Date.now() - 1000 }
  await poll(bob, no)
  assert.equal(await as(bob, app.privateAccepting), false)
  assert.equal((await start(await device(), bob)).start.code, 'not-enabled')
  await enable(bob)
  await poll(bob, no) // The profile seen here is older than the choice.
  assert.equal(await as(bob, app.privateAccepting), true)
})

test('only the owner can close an inbox', async (t) => {
  relay(t)
  const [bob] = await people(1), mallory = await device()
  const { privateInboxClient } = await import('../../shared/client/private-inbox.js')
  await assert.rejects(privateInboxClient({ inbox: 'http://localhost', author: bob.author, keypair: mallory.keypair }).setAccepting(false), /403/)
  assert.equal((await start(await device(), bob)).start, undefined)
})

test('an inactive sibling retires and automatically rejoins with its saved history', async (t) => {
  const state = relay(t)
  const laptop = await device(), phone = await device(laptop.keypair), friend = await device()
  await check(friend, phone, laptop)
  const { id } = await start(laptop, friend)
  const [request] = await poll(friend)
  await accept(friend, request)
  await check(laptop, phone, friend)
  await send(laptop, id, 'saved on both devices')
  assert.deepEqual(await read(phone, id), ['saved on both devices'])
  const phoneKey = (await look(phone, id)).clientKey

  for (const days of [30, 60, 90, 119]) {
    state.later(days)
    await check(laptop, friend)
  }
  assert.equal((await look(laptop, id)).model.devices[phoneKey].on, true)
  state.later(121)
  await check(laptop, friend)
  const retired = (await look(laptop, id)).model.devices[phoneKey]
  assert.equal(retired.on, false)
  assert.equal(retired.retired, true)
  await send(laptop, id, 'sent while retired')
  await check(friend)

  // The invitation can arrive before the phone has seen its retirement.
  await poll(phone)
  await check(laptop, phone, friend, laptop, phone)
  assert.equal((await as(phone, app.privateRequests)).length, 0)
  assert.deepEqual(await read(phone, id), ['saved on both devices'])
  await send(laptop, id, 'after rejoining')
  await send(phone, id, 'back on my phone')
  assert.deepEqual(await read(phone, id), ['saved on both devices', 'after rejoining', 'back on my phone'])
  assert.deepEqual(await read(friend, id), ['saved on both devices', 'sent while retired', 'after rejoining', 'back on my phone'])
})

test('only owner approval lets a removed device rejoin with saved history and unsent text', async (t) => {
  relay(t)
  const owner = await device(), member = await device()
  await check(member, owner)
  const { id } = await start(owner, member)
  const [request] = await poll(member)
  await accept(member, request)
  await check(owner, member)
  const rename = (name) => as(member, (author) => app.withThread(author, (api) => api.send(id, { type: 'device-name', name })))
  await rename('Old phone')
  await rename('')
  const memberKey = (await look(member, id)).clientKey
  assert.equal((await look(owner, id)).model.devices[memberKey].name, '')
  await rename('Pocket phone')
  assert.equal((await look(owner, id)).model.devices[memberKey].name, 'Pocket phone')
  await send(owner, id, 'saved history')
  await read(member, id)
  // Keep an outbox item locally while this device is offline.
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => { throw new TypeError('offline') }
  try { await send(member, id, 'unsent text') } finally { globalThis.fetch = originalFetch }

  const key = (await as(member, (author) => app.withThread(author, (_api, db) => db.get('threads', id)))).clientKey
  await as(owner, (author) => app.withThread(author, (api) => api.remove(id, member.author, key)))
  await send(owner, id, 'during removal')
  const code = await as(member, (author) => app.requestRejoin(author, id))
  assert.equal(await as(member, (author) => app.requestRejoin(author, id)), code)
  await assert.rejects(as(member, (author) => app.approveRejoin(author, id, code)), /Only the owner/)
  const review = await as(owner, (author) => app.reviewRejoin(author, id, code))
  assert.deepEqual(review, { author: member.author, label: 'Pocket phone · Device ' + key.slice(0, 6) })
  const approval = await as(owner, (author) => app.approveRejoin(author, id, code))
  assert.deepEqual(JSON.parse(await as(owner, (author) => app.approveRejoin(author, id, code))).data, JSON.parse(approval).data)

  const recovered = await as(member, (author) => app.rejoinWithTicket(author, id, approval))
  assert.deepEqual(recovered.model.messages.map((message) => message.text), ['saved history', 'unsent text', 'during removal'])
  assert.deepEqual(recovered.recovered.map((message) => message.text), ['unsent text'])
  assert.equal(recovered.model.devices[key].name, 'Pocket phone')
  await assert.rejects(as(member, (author) => app.rejoinWithTicket(author, id, approval)), /Create a rejoin request/)
  await send(member, id, 'back')
  await send(owner, id, 'welcome back')
  assert.deepEqual(await read(member, id), ['saved history', 'unsent text', 'during removal', 'back', 'welcome back'])
  assert.deepEqual(await read(owner, id), ['saved history', 'during removal', 'back', 'welcome back'])
})

test('one device name follows existing and new conversations and is used in rejoin and removal', async (t) => {
  relay(t)
  const phone = await device(), first = await device(), second = await device(), later = await device()
  await check(phone, first, second, later)
  async function connect(owner) {
    const { id } = await start(owner, phone)
    const [request] = await poll(phone)
    await accept(phone, request)
    await check(phone, owner)
    return id
  }
  const firstId = await connect(first), secondId = await connect(second)
  const key = (await look(phone, firstId)).clientKey
  const rename = (name) => as(phone, (author) => app.renamePrivateDevice(author, name))
  await rename('Pocket phone')
  await check(phone, first, second)
  assert.equal((await look(first, firstId)).model.devices[key].name, 'Pocket phone')
  assert.equal((await look(second, secondId)).model.devices[key].name, 'Pocket phone')

  const laterId = await connect(later)
  assert.equal((await look(later, laterId)).model.devices[key].name, 'Pocket phone')
  await rename('Travel phone')
  await check(phone, first, second, later)
  const short = key.slice(0, 6)
  const { model } = await look(first, firstId)
  assert.equal(deviceRemovalTitle(model, key, 'Member'), `Remove Travel phone · Device ${short} for Member?`)
  await as(second, (author) => app.withThread(author, (api) => api.remove(secondId, phone.author, key)))
  await look(phone, secondId)
  await rename('New phone label')
  const code = await as(phone, (author) => app.requestRejoin(author, secondId))
  assert.deepEqual(await as(second, (author) => app.reviewRejoin(author, secondId, code)), {
    author: phone.author, label: `Travel phone · Device ${short}`, requestedName: 'New phone label',
  })
  const approval = await as(second, (author) => app.approveRejoin(author, secondId, code))
  await as(phone, (author) => app.rejoinWithTicket(author, secondId, approval))
  await check(phone, first, second, later)
  assert.equal((await look(second, secondId)).model.devices[key].name, 'New phone label')
  assert.equal(deviceRemovalTitle((await look(second, secondId)).model, key, 'Member'),
    `Remove New phone label · Device ${short} for Member?`)
  await rename('')
  await check(phone, first, second, later)
  for (const [owner, id] of [[first, firstId], [second, secondId], [later, laterId]])
    assert.equal((await look(owner, id)).model.devices[key].name, '')
})

test('a late draft writer receives the current copy and edits the same draft', async (t) => {
  relay(t)
  const owner = await device(), first = await device(), late = await device()
  await enable(first)
  await enable(late)
  const { id } = await as(owner, author => app.shareComposerDraft(author, {
    key: 'draft', revision: 'first', body: 'Initial shared text',
  }, [{ key: first.author }]))
  await accept(first, (await poll(first))[0])
  const root = await as(owner, author => app.withThread(author, api => api.sync(id))).then(thread => thread.model.messages[0])
  const grant = (await look(owner, id)).model.revisions[root.id][0]
  await as(owner, author => app.sendMessage(author, id, {
    type: 'message-revision', target: root.id, editBase: grant.id, writerGrant: grant.id, text: 'Text for the late writer',
  }))
  await as(owner, author => app.sendMessage(author, id, { type: 'title', text: 'Previous title' }))
  await as(owner, author => app.sendMessage(author, id, { type: 'title', text: 'Current title' }))
  await as(owner, author => app.addPeople(author, id, [{ key: late.author }]))
  const request = (await poll(late))[0]
  assert.equal(request.draft, true)
  await accept(late, request)
  const { privateDocument } = await import('./private-events.js')
  const joined = await as(late, author => app.withThread(author, api => api.sync(id)))
  assert.equal(joined.model.draftTitle.text, 'Current title')
  assert.equal(JSON.stringify(joined.model).includes('Previous title'), false)
  await assert.rejects(as(late, author => app.sendMessage(author, id, { type: 'title', text: 'Unauthorized title' })), /unavailable/)
  assert.deepEqual(joined.model.messages.map(({ id, text }) => [id, text]), [[root.id, 'Initial shared text']])
  const document = privateDocument(joined.model, joined.model.messages[0])
  assert.deepEqual(document.versions.map(row => row.parsed.body), ['Text for the late writer', 'Text for the late writer', 'Initial shared text'])
  await as(late, author => app.sendMessage(author, id, {
    type: 'message-revision', target: root.id, editBase: document.current.id, writerGrant: document.policy.id,
    text: 'Saved by the late writer',
  }))
  const updated = await as(owner, author => app.withThread(author, api => api.sync(id)))
  assert.equal(privateDocument(updated.model, updated.model.messages[0]).current.parsed.body, 'Saved by the late writer')
  assert.equal(updated.model.draftTitle.text, 'Current title')
  assert.equal(updated.model.messages[0].text, 'Initial shared text')
})

test('the approved sibling gets the draft root before a contributor accepts and replies', async t => {
  relay(t)
  const owner = await device(), phone = await device(owner.keypair), writer = await device()
  await enable(writer)
  await check(phone, owner)
  const sync = who => as(who, author => app.syncActivityRoom(author, []))
  await sync(owner)
  await sync(phone)
  const [phoneId] = await as(owner, app.pendingDevices)
  assert.ok(phoneId)
  await as(owner, author => app.authorizeDevice(author, phoneId, true))
  const draft = { key: 'first', revision: 'one', body: 'Opening draft' }
  const share = () => as(owner, author => app.shareComposerDraft(author, draft, [{ key: writer.author }]))
  const { id } = await share()
  assert.equal((await share()).id, id)
  await check(phone)
  assert.deepEqual(await read(phone, id), [draft.body])
  await acceptOnly(writer)
  assert.deepEqual(await read(writer, id), [draft.body])
  await send(writer, id, 'Received')
  await check(owner, phone, writer)
  for (const who of [owner, phone, writer]) assert.deepEqual(await read(who, id), [draft.body, 'Received'])
})

test('declined devices stay removed until a signed review and approval, then can be suspended and resumed', async t => {
  relay(t)
  const laptop = await device(), phone = await device(laptop.keypair)
  const sync = who => as(who, author => app.syncActivityRoom(author, []))
  const list = who => as(who, app.ownDevices)
  await check(phone, laptop)
  await sync(laptop)
  await sync(phone)
  const [phoneId] = await as(laptop, app.pendingDevices)
  const decide = value => as(laptop, author => app.authorizeDevice(author, phoneId, value))
  const { id } = await group(laptop, [], 'Device controls')
  await check(laptop, phone)
  await send(laptop, id, 'shared')
  assert.deepEqual(await read(phone, id), ['shared'])
  await decide(false)
  await check(phone, laptop)
  await sync(phone)
  assert.equal((await list(phone))[0].restricted, 'declined')
  await decide('removed')
  await check(phone, laptop)
  assert.equal((await list(laptop)).length, 1)
  assert.deepEqual(await as(laptop, app.pendingDevices), [])
  await assert.rejects(as(phone, author => app.authorizeDevice(author, phoneId)), /another active device/)
  await as(phone, app.requestDeviceReview)
  await check(laptop)
  assert.deepEqual(await as(laptop, app.pendingDevices), [phoneId])
  assert.equal((await list(laptop))[1].requested, true)
  await send(laptop, id, 'while removed')
  assert.deepEqual(await read(phone, id), ['shared'])
  await decide(true)
  await check(phone)
  await sync(phone)
  await sync(laptop)
  await check(phone)
  await sync(phone)
  assert.deepEqual(await read(phone, id), ['shared', 'while removed'])
  await decide('suspended')
  await check(phone, laptop)
  await sync(phone)
  assert.equal((await list(laptop))[1].state, 'suspended')
  assert.equal((await list(phone))[0].restricted, 'suspended')
  await send(laptop, id, 'while suspended')
  assert.deepEqual(await read(phone, id), ['shared', 'while removed'])
  await decide(true)
  await check(phone)
  await sync(phone)
  await sync(laptop)
  await check(phone)
  await sync(phone)
  await send(phone, id, 'resumed')
  assert.deepEqual(await read(laptop, id), ['shared', 'while removed', 'while suspended', 'resumed'])
  assert.deepEqual(await read(phone, id), await read(laptop, id))
})

test('review proof is bound to the requesting device and does not release its packages', async t => {
  relay(t)
  const { deviceAccess } = await import('./private-mls.js')
  const laptop = await device(), phone = await device(laptop.keypair)
  await check(phone, laptop)
  const [phoneId] = await as(laptop, app.pendingDevices)
  const laptopId = (await as(laptop, app.ownDevices))[0].id
  await as(laptop, author => app.authorizeDevice(author, phoneId, false))
  await as(phone, author => app.withThread(author, async (_api, _db, _keys, { client, inbox }) => {
    const request = await deviceAccess(client, author, phoneId, 'request')
    await assert.rejects(inbox.deviceAccess({ ...request, target: laptopId }), { status: 403 })
    await assert.rejects(inbox.deviceAccess(await deviceAccess(client, author, phoneId, 'authorized')), { status: 403 })
    await assert.rejects(inbox.deviceAccess(await deviceAccess(client, author, laptopId, 'suspended')), { status: 403 })
    await inbox.deviceAccess(request)
    await assert.rejects(inbox.deviceAccess(request), { status: 409 })
    await assert.rejects(inbox.claimOwn(phoneId, laptopId), { status: 403 })
  }))
  await as(laptop, author => app.withThread(author, async (_api, _db, _keys, { inbox }) => {
    await assert.rejects(inbox.claimOwn(laptopId, phoneId), { status: 404 })
    assert.ok(!(await inbox.poll(laptopId)).devices.includes(phoneId))
  }))
})

test('a suspension accepted just before losing the reply still removes the device on sync', async t => {
  const state = relay(t)
  const laptop = await device(), phone = await device(laptop.keypair)
  const sync = who => as(who, author => app.syncActivityRoom(author, []))
  await check(phone, laptop)
  await sync(laptop)
  await sync(phone)
  const [target] = await as(laptop, app.pendingDevices)
  const { id } = await group(laptop, [], 'Interrupted suspension')
  await check(laptop, phone)
  await as(laptop, author => app.authorizeDevice(author, target))
  state.drop = path => path.endsWith('/device-access') && 'after'
  await assert.rejects(as(laptop, author => app.authorizeDevice(author, target, 'suspended')), /response lost/)
  state.drop = null
  await sync(laptop)
  await check(laptop, phone)
  assert.equal((await look(phone, id)).blockedEpoch, true)
  assert.equal((await as(laptop, app.ownDevices))[1].state, 'suspended')
})
