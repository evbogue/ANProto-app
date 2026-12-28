// Exercises private-browser.js, the layer between the MLS client and the relay,
// with in-memory storage and the real relay handlers. Nothing leaves the process.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { an } from '../../shared/vendor/anproto/an.js'
import { privateOrder } from '../../shared/server/private-order.js'
import { privateInbox } from '../../shared/server/private-inbox.js'

const stub = (source) => 'data:text/javascript,' + encodeURIComponent(source)
const stubs = {
  './social': stub(`export const hostedPreview = false
    export const openIdentity = async () => ({ keypair: async () => globalThis.device.keypair })
    export const publishPost = async () => ({ id: 'profile' })`),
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
const enable = (who) => as(who, (author) => app.enablePrivateMessages(author, 'Name'))
const poll = (who) => as(who, (author) => app.pollPrivateInbox(author))
const accept = (who, request) => as(who, (author) => app.acceptRequest(author, request, 'Sender'))
const start = (who, peer, kind = 'conversation') => as(who, (author) => app.startPrivateWith(author, {
  peer: peer.author, peerName: 'Peer', ownerName: 'Me', advertisement: { inbox: 'http://localhost' }, kind,
}))
const send = (who, id, text) => as(who, (author) => app.withThread(author, (api) => api.send(id, { type: 'message', text })))
const read = async (who, id) =>
  (await as(who, (author) => app.withThread(author, (api) => api.sync(id)))).model.messages.map((m) => m.text)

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
  await assert.rejects(start(await device(), bob), /until they next open the app/)
  await poll(bob)
  assert.equal((await start(await device(), bob)).start, undefined)
  assert.equal((await poll(bob)).length, 1)
})

test('an empty pool is not reported as disabled', async (t) => {
  relay(t)
  const bob = await device()
  await assert.rejects(start(await device(), bob), /hasn't enabled/)
  await enable(bob)
  for (let i = 0; i < 20; i++) await start(await device(), bob)
  const alice = await device()
  await assert.rejects(start(alice, bob), /until they next open the app/)
  assert.deepEqual(await as(alice, app.privateThreads), [])
})

test('forged invitations are never shown', async (t) => {
  relay(t)
  const bob = await device(), ev = await device(), mallory = await device()
  await enable(bob)
  const url = 'http://localhost/api/private-inbox/' + encodeURIComponent(bob.author)
  const post = async (action, body) => fetch(url + action, { method: 'POST', body: JSON.stringify(body) })
  const hash = async (value) => Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(value))).toString('hex')
  const forge = (offerHash) => JSON.stringify({
    data: { owner: ev.author, ownerName: 'Ev', recipient: bob.author, offerHash }, proof: ev.author + 'junk',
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
  for (const name of ['authorization', 'if-match', 'x-thread-writer', 'x-thread-manager', 'x-next-writer-hash'])
    assert.ok(response.headers.get('access-control-allow-headers').toLowerCase().includes(name), name)
})
