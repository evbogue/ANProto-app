import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { privateOrder } from '../../shared/server/private-order.js'
import { privateInbox } from '../../shared/server/private-inbox.js'
import { privateInboxClient, claimPackage, depositTicket } from '../../shared/client/private-inbox.js'
import { normalizePrivateAdvertisement } from '../../shared/client/private-advertisement.js'
import { mergeAuthorProfile } from '../../shared/client/author-profiles.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { newClient, newPackage } from './private-mls.js'
import { threadClient } from './private-thread-client.js'

test('profile advertisement validates and merges like other profile fields', () => {
  assert.deepEqual(
    normalizePrivateAdvertisement({ v: 1, accepts: 'request', inbox: 'https://anproto.com/path' }),
    { v: 1, accepts: 'request', inbox: 'https://anproto.com' },
  )
  assert.equal(normalizePrivateAdvertisement({ v: 1, accepts: 'request', inbox: 'http://evil.example' }), null)
  assert.equal(normalizePrivateAdvertisement({ v: 2, accepts: 'request', inbox: 'https://anproto.com' }), null)
  const profiles = new Map()
  mergeAuthorProfile(profiles, {
    author: 'a', id: '1', timestamp: 2,
    parsed: { name: 'A', private: { v: 1, accepts: 'anyone', inbox: 'https://anproto.com' } },
  })
  mergeAuthorProfile(profiles, { author: 'a', id: '2', timestamp: 1, parsed: { bio: 'older' } })
  assert.equal(profiles.get('a').private.value.accepts, 'anyone')
})

test('profile Message flow: pool, claim, deposit, request, accept, message', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'an-inbox-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const order = privateOrder(directory)
  const inbox = privateInbox(directory)
  const request = (url, options) =>
    String(url).includes('/api/private-inbox/') ? inbox(new Request(url, options)) : order(new Request(url, options))
  async function participant() {
    const keypair = await an.gen()
    const author = keypair.slice(0, 44)
    const client = await newClient(keypair)
    const records = new Map()
    return {
      author,
      client,
      api: threadClient({
        origin: 'http://localhost', author, keypair, client, request,
        load: async (id) => structuredClone(records.get(id)),
        save: async (id, value) => records.set(id, structuredClone(value)),
      }),
      inbox: privateInboxClient({ inbox: 'http://localhost', author, keypair, request }),
    }
  }
  const ev = await participant()
  const codex = await participant()

  // Codex enables: uploads a KeyPackage pool; only Codex can poll the inbox.
  const packages = [await newPackage(codex.client), await newPackage(codex.client)]
  await codex.inbox.uploadPackages(packages.map((pkg) => pkg.offer))
  await assert.rejects(
    privateInboxClient({ inbox: 'http://localhost', author: codex.author, keypair: await an.gen(), request }).poll(),
    /403/,
  )

  // Ev clicks Message on Codex's profile: claim one package, create, deposit.
  const { offer } = await claimPackage('http://localhost', codex.author, request)
  const thread = await ev.api.create()
  const ticket = await ev.api.invite(thread.id, offer, codex.author)
  await depositTicket('http://localhost', codex.author, ticket, request)
  // Claiming burned exactly one package.
  const status = await (await request(`http://localhost/api/private-inbox/${encodeURIComponent(codex.author)}/status`)).json()
  assert.equal(status.packages, 1)

  // The deposit lands as a request; Codex accepts with the matching device keys.
  const { deposits } = await codex.inbox.poll()
  assert.equal(deposits.length, 1)
  const { data } = JSON.parse(deposits[0].ticket)
  const hash = async (value) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
  const keys = packages.find((pkg) => pkg.offer === offer)
  assert.equal(await hash(keys.offer), data.offerHash)
  const joined = await codex.api.join(deposits[0].ticket, keys, ev.author)
  assert.equal(joined.kind, 'conversation')
  await codex.inbox.ack([deposits[0].id])
  assert.equal((await codex.inbox.poll()).deposits.length, 0)

  await ev.api.send(thread.id, { type: 'message', text: 'hi from your profile' })
  const synced = await codex.api.sync(thread.id)
  assert.equal(synced.model.messages.at(-1).text, 'hi from your profile')

  // Someone who never enabled has no pool to claim.
  const stranger = await participant()
  await assert.rejects(claimPackage('http://localhost', stranger.author, request), /not-enabled/)
})

test('QR join requests are visible only to the owner and their resolution only to the requester', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'an-group-join-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const inbox = privateInbox(directory)
  const participant = async () => {
    const keypair = await an.gen()
    const author = keypair.slice(0, 44)
    const api = privateInboxClient({ inbox: 'http://localhost', author, keypair, request: (url, options) => inbox(new Request(url, options)) })
    return { author, run: api.groupJoin }
  }
  const owner = await participant(), guest = await participant(), stranger = await participant()
  const link = { token: '1'.repeat(64), owner: owner.author }
  const offer = 'test-offer:'.padEnd(120, 'x')
  await assert.rejects(stranger.run({ ...link, verb: 'create' }), { status: 403 })
  const created = await owner.run({ ...link, verb: 'create' })
  assert.deepEqual(await owner.run({ ...link, verb: 'create' }), created)
  assert.deepEqual(await guest.run({ ...link, verb: 'request', offer }), { state: 'pending' })
  await assert.rejects(stranger.run({ ...link, verb: 'review' }), { status: 403 })
  await assert.rejects(stranger.run({ ...link, verb: 'revoke' }), { status: 403 })
  assert.deepEqual(await owner.run({ ...link, verb: 'review' }), { requests: [{ author: guest.author, offer }] })
  await assert.rejects(owner.run({ ...link, verb: 'decline', requester: guest.author, offer: 'different offer' }), { status: 404 })
  const decline = { ...link, verb: 'decline', requester: guest.author, offer }
  assert.deepEqual(await owner.run(decline), { state: 'declined' })
  assert.deepEqual(await owner.run(decline), { state: 'declined' })
  assert.deepEqual(await stranger.run({ ...link, verb: 'status', offer }), { state: 'new' })
  assert.deepEqual(await guest.run({ ...link, verb: 'status', offer }), { state: 'declined', ticket: null })
  await owner.run({ ...link, verb: 'revoke' })
  await owner.run({ ...link, verb: 'revoke' })
  await assert.rejects(guest.run({ ...link, verb: 'request', offer }), { status: 404 })
})
