// The Distributed MLS session on its own: devices, a disposable relay, and no app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { privateOrder } from '../../shared/server/private-order.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { newClient, newPackage, deviceKeys } from './private-mls.js'
import { applyEvent, devicesOf, privateDocument } from './private-events.js'
import { threadClient } from './private-thread-client.js'
import { publicationReview } from './private-publication.js'

function relay(t) {
  const directory = mkdtempSync(join(tmpdir(), 'an-dmls-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const serve = privateOrder(directory), net = { serve, bodies: [] }
  net.device = async (keypair) => {
    keypair ||= await an.gen()
    const author = keypair.slice(0, 44), client = await newClient(keypair), records = new Map()
    const me = { keypair, author, client, records, offline: false, drop: null, shuffle: null }
    me.api = threadClient({
      origin: 'http://localhost', author, keypair, client,
      load: async (id) => structuredClone(records.get(id)),
      save: async (id, value) => { records.set(id, structuredClone(value)) },
      request: async (url, options) => {
        if (me.offline || me.drop?.(options) === 'before') throw new TypeError('offline')
        if (options.body) net.bodies.push(options.body)
        const response = await serve(new Request(url, { ...options, signal: undefined }))
        if (me.drop?.(options) === 'after') throw new TypeError('response lost')
        if (options.method !== 'GET' || !me.shuffle || !response.ok) return response
        const rows = await response.json()
        return Response.json(me.shuffle(rows))
      },
    })
    return me
  }
  return net
}
const say = (who, id, text) => who.api.send(id, { type: 'message', text })
const texts = async (who, id) => (await who.api.sync(id)).model.messages.map((m) => m.text)
const state = (who, id) => who.records.get(id)
const add = async (by, id, who, approve = true) => {
  const keys = await newPackage(who.client)
  const ticket = await by.api.invite(id, keys.offer, who.author, approve)
  return who.api.join(ticket, keys, state(by, id).model.owner)
}
const settle = async (id, ...all) => { for (let i = 0; i < 3; i++) for (const who of all) await who.api.sync(id) }
const agree = (id, ...all) => {
  const view = (who) => {
    const { model } = state(who, id)
    return { messages: model.messages.map(({ id, text, at }) => [id, text, at]), reactions: model.reactions, people: model.people, devices: devicesOf(model).map((d) => d.key).sort() }
  }
  for (const who of all.slice(1)) assert.deepEqual(view(who), view(all[0]))
}

test('every device writes in its own Send Group and reads all the others', async (t) => {
  const net = relay(t), a = await net.device(), a2 = await net.device(a.keypair), b = await net.device(), b2 = await net.device(b.keypair)
  const { id } = await a.api.create()
  await say(a, id, 'before anyone')
  await add(a, id, b)
  await add(b, id, b2) // Nobody waits for the device that started it.
  await add(b2, id, a2).then(() => assert.fail('only my own devices'), (error) => assert.match(error.message, /Only the owner/))
  await add(a, id, a2)
  await settle(id, a, a2, b, b2)
  for (const [who, text] of [[a, 'a'], [a2, 'a2'], [b, 'b'], [b2, 'b2']]) await say(who, id, text)
  await settle(id, a, a2, b, b2)
  for (const who of [a2, b2]) assert.deepEqual(await texts(who, id), ['a', 'a2', 'b', 'b2'])
  assert.deepEqual(await texts(b, id), await texts(a, id))
  assert.deepEqual(await texts(a, id), ['before anyone', 'a', 'a2', 'b', 'b2'])
  const groups = [a, a2, b, b2].map((who) => state(who, id).send)
  assert.equal(new Set(groups.map((send) => send.log)).size, 4)
  for (const send of groups) assert.equal(deviceKeys(send.group).length, 4)
  assert.doesNotMatch(net.bodies.join(), /before anyone/)
  assert.ok(![...b2.records.values()].some((row) => inspect(row, { depth: null, maxStringLength: null }).includes('before anyone')))
})

test('a multi-batch transcript arriving before membership keeps replies and reactions', async t => {
  const net = relay(t), owner = await net.device(), guest = await net.device()
  const { id } = await owner.api.create()
  const root = (await say(owner, id, 'Opening message')).model.messages[0]
  for (let i = 0; i < 4; i++) await owner.api.send(id, {
    type: 'message', text: i + 'x'.repeat(15000), reply: root.id,
  })
  await owner.api.send(id, { type: 'reaction', emoji: '👍', target: root.id, active: true })
  guest.shuffle = rows => {
    const logs = [...new Set(rows.map(row => row.log))].reverse()
    return logs.flatMap(log => rows.filter(row => row.log === log)).map((row, i) => ({ ...row, seq: rows[i].seq }))
  }
  const joined = await add(owner, id, guest)
  assert.equal(joined.historyLog, undefined)
  assert.equal(joined.held.length, 0)
  assert.equal(joined.model.messages.length, 5)
  assert.equal(joined.model.messages[0].id, root.id)
  assert.ok(joined.model.messages.every(row => row.forwarded))
  assert.ok(joined.model.messages.slice(1).every(row => row.reply === root.id))
  assert.deepEqual(joined.model.reactions, state(owner, id).model.reactions)
  assert.doesNotMatch(net.bodies.join(), /Opening message/)
})

test('Activity rooms send current state to late same-identity devices only', async (t) => {
  const net = relay(t)
  const laptop = await net.device()
  const phone = await net.device(laptop.keypair)
  const stranger = await net.device()
  const { id } = await laptop.api.create({ kind: 'activity' })
  const notification = 'A'.repeat(43) + '='
  const change = (device, field, value, at, stamp) => device.api.send(id, {
    type: 'activity', entries: [{ id: notification, field, value, at, stamp }],
  })
  const now = Date.now()
  await change(laptop, 'read', true, now, 'first')
  await change(laptop, 'read', false, now + 1, 'undo')
  await assert.rejects(add(laptop, id, stranger), /identity’s devices only/)
  await assert.rejects(say(laptop, id, 'ordinary conversation'), /unavailable/)
  await add(laptop, id, phone)
  await settle(id, laptop, phone)
  const readSlot = 'read:' + notification
  const archiveSlot = 'archive:' + notification
  assert.equal(state(phone, id).kind, 'activity')
  assert.equal(state(phone, id).model.activity[readSlot].value, false)
  assert.deepEqual(state(phone, id).model.messages, [])
  phone.offline = true
  await change(phone, 'archive', true, now + 2, 'archive')
  await change(laptop, 'read', true, now + 3, 'read-again')
  phone.offline = false
  await settle(id, laptop, phone)
  assert.deepEqual(state(phone, id).model.activity, state(laptop, id).model.activity)
  assert.equal(state(laptop, id).model.activity[archiveSlot].value, true)
  assert.equal(state(laptop, id).model.activity[readSlot].value, true)
  assert.doesNotMatch(net.bodies.join(), /read-again|AAAAAA=/)
})

test('writing offline keeps the message and everyone ends up with the same conversation', async (t) => {
  const net = relay(t), a = await net.device(), b = await net.device(), c = await net.device()
  const { id } = await a.api.create()
  await add(a, id, b)
  await add(a, id, c)
  await settle(id, a, b, c)
  a.offline = b.offline = c.offline = true
  for (let i = 0; i < 5; i++) for (const [who, name] of [[a, 'a'], [b, 'b'], [c, 'c']]) await say(who, id, name + i)
  assert.equal(state(a, id).out.length, 5)
  c.offline = false
  await c.api.sync(id)
  b.offline = false
  await b.api.sync(id)
  a.offline = false
  await settle(id, a, b, c)
  assert.equal(state(a, id).model.messages.length, 15)
  agree(id, a, b, c)
})

for (const when of ['before', 'after']) test(`a write interrupted ${when} the relay answers is sent once`, async (t) => {
  const net = relay(t), a = await net.device(), b = await net.device()
  const { id } = await a.api.create()
  await add(a, id, b)
  a.drop = (options) => options.method === 'POST' && when
  await say(a, id, 'one')
  await say(a, id, 'two')
  a.drop = null
  await a.api.sync(id)
  assert.equal(state(a, id).out.length, 0)
  assert.deepEqual(await texts(b, id), ['one', 'two'])
})

test('logs may arrive in any order relative to each other', async (t) => {
  const net = relay(t), a = await net.device(), b = await net.device(), c = await net.device(), d = await net.device()
  const real = Date.now
  t.after(() => { Date.now = real })
  let shift = 0
  Date.now = () => real() + shift
  const { id } = await a.api.create()
  for (const who of [b, c, d]) await add(a, id, who)
  await settle(id, a, b, c, d)
  // Two days pass, so everyone renews and imports the others' updates while d is away.
  for (let round = 0; round < 3; round++) {
    shift += 2 * 86400000
    for (const who of [a, b, c]) await say(who, id, 'round ' + round)
  }
  assert.ok(Object.keys(state(c, id).send.imported).length >= 2, 'updates were imported')
  // d gets whole logs back to front. `seq` stays increasing, as the relay promises nothing else.
  d.shuffle = (rows) => {
    const logs = [...new Set(rows.map((row) => row.log))].reverse()
    const seqs = rows.map((row) => row.seq)
    return logs.flatMap((log) => rows.filter((row) => row.log === log)).map((row, i) => ({ ...row, seq: seqs[i] }))
  }
  await d.api.sync(id)
  assert.equal(state(d, id).held.length, 0)
  await settle(id, a, b, c, d)
  agree(id, a, b, c, d)
  assert.equal(state(d, id).model.messages.length, 9)
})

test('an update replaces the leaf everywhere and locks out a stolen old state', async (t) => {
  const net = relay(t), a = await net.device(), b = await net.device(), c = await net.device()
  const real = Date.now
  t.after(() => { Date.now = real })
  const { id } = await a.api.create()
  await add(a, id, b)
  await add(a, id, c)
  await settle(id, a, b, c)
  const stolen = structuredClone(state(b, id)) // Everything b holds now.
  Date.now = () => real() + 2 * 86400000
  await say(b, id, 'b renews') // The thief sees this commit too, but not b's new keys.
  await say(a, id, 'a imports it')
  await say(c, id, 'c imports it')
  await b.api.sync(id)
  assert.deepEqual(state(b, id).model.messages.map((m) => m.text), ['b renews', 'a imports it', 'c imports it'])
  // The thief replays b's reading from the stolen state.
  const thief = threadClient({
    origin: 'http://localhost', author: b.author, keypair: b.keypair, client: b.client,
    load: async () => structuredClone(stolen), save: async (_id, value) => { stolen.after = value },
    request: (url, options) => options.method === 'GET' ? net.serve(new Request(url, { ...options, signal: undefined })) : (() => { throw new TypeError('offline') })(),
  })
  await thief.sync(id).catch(() => {})
  const seen = (stolen.after?.model.messages || []).map((m) => m.text)
  assert.ok(!seen.includes('a imports it') && !seen.includes('c imports it'), 'healed: ' + seen)
})

test('concurrent membership changes converge, and removal wins a tie', async (t) => {
  const net = relay(t), a = await net.device(), a2 = await net.device(a.keypair), b = await net.device(), c = await net.device(), d = await net.device()
  const { id } = await a.api.create()
  for (const who of [a2, b, c]) await add(a, id, who)
  await settle(id, a, a2, b, c)
  // The owner's two devices act at once, each unaware of the other.
  const keys = await newPackage(d.client)
  a2.offline = true
  await a.api.remove(id, b.author)
  a2.offline = false
  const [ticket] = await Promise.all([a2.api.invite(id, keys.offer, d.author, true), a.api.send(id, { type: 'title', text: 'Renamed' })])
  await d.api.join(ticket, keys, a.author)
  await settle(id, a, a2, c, d)
  agree(id, a, a2, c, d)
  for (const who of [a, a2, c, d]) {
    assert.equal(state(who, id).model.title, 'Renamed')
    assert.ok(!deviceKeys(state(who, id).send.group).includes(state(b, id).clientKey))
    assert.equal(deviceKeys(state(who, id).send.group).length, 4)
  }
  await b.api.sync(id)
  assert.equal(state(b, id).blockedEpoch, true)
  assert.equal(state(b, id).send, null)
  assert.deepEqual(state(b, id).logs, {})
  await say(c, id, 'without b')
  assert.ok((await texts(d, id)).includes('without b'))
  assert.ok(!(await texts(b, id)).includes('without b'))
})

test('members cannot change what only the owner may, even with their own client', async (t) => {
  const net = relay(t), a = await net.device(), b = await net.device(), c = await net.device(), eve = await net.device()
  const { id } = await a.api.create()
  await add(a, id, b)
  await add(a, id, c)
  await settle(id, a, b, c)
  // b's client claims b owns the conversation, then removes c, renames it and adds eve.
  const rogue = state(b, id)
  rogue.manager = true
  rogue.model.owner = b.author
  const keys = await newPackage(eve.client)
  await b.api.remove(id, c.author).catch(() => {})
  await b.api.send(id, { type: 'title', text: 'Mine now' }).catch(() => {})
  await b.api.invite(id, keys.offer, eve.author, true).catch(() => {})
  await settle(id, a, c)
  for (const who of [a, c]) {
    const { model } = state(who, id)
    assert.equal(model.people[c.author].on, true)
    assert.equal(model.people[eve.author], undefined)
    assert.equal(model.title, undefined)
    assert.equal(devicesOf(model).length, 3)
  }
  // And nobody can write in someone else's log.
  const { log, pos } = state(a, id).send, { token } = state(b, id)
  const response = await net.serve(new Request(`http://localhost/api/private-threads/${id}/${log}`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'X-Log-Writer': '0'.repeat(64), 'If-Match': String(pos) }, body: '{}',
  }))
  assert.equal(response.status, 403)
})

test('a removed device stays out until approved, and a returning person receives the full room', async (t) => {
  const net = relay(t), a = await net.device(), b = await net.device(), b2 = await net.device(b.keypair)
  const { id } = await a.api.create()
  await add(a, id, b)
  await add(b, id, b2)
  await settle(id, a, b, b2)
  await say(a, id, 'one')
  await a.api.remove(id, b.author, state(b2, id).clientKey)
  await b2.api.sync(id)
  assert.equal(state(b2, id).blockedEpoch, true)
  await assert.rejects(add(a, id, await net.device(b.keypair), false), /Explicitly approve/)
  await b.api.sync(id)
  await a.api.remove(id, b.author)
  await b.api.sync(id)
  await say(a, id, 'while away')
  await add(a, id, b)
  await say(a, id, 'three')
  await settle(id, a, b)
  assert.deepEqual(await texts(b, id), ['one', 'while away', 'three'])
  await say(b, id, 'back')
  assert.deepEqual(await texts(a, id), ['one', 'while away', 'three', 'back'])
  assert.equal(devicesOf(state(a, id).model).length, 2, 'their other devices do not return by themselves')
})

test('an oversized waiting message is rejected before it enters the outbox', async (t) => {
  const net = relay(t), a = await net.device()
  const { id } = await a.api.create()
  const key = 'a'.repeat(64)
  await assert.rejects(a.api.send(id, { type: 'queue', key, text: 'x'.repeat(16001) }))
  assert.equal(state(a, id).model.queued[key], undefined)
  await a.api.send(id, { type: 'queue', key, text: 'x'.repeat(16000) })
  assert.equal(state(a, id).model.queued[key].text.length, 16000)
})

test('a relay rejection after saving leaves one message for retry', async (t) => {
  const net = relay(t), a = await net.device()
  const { id } = await a.api.create()
  a.drop = ({ method }) => { if (method === 'POST') throw Object.assign(Error('Relay rejected the message'), { status: 429 }) }
  const result = await say(a, id, 'Keep my message')
  assert.equal(result.deliveryError, 'rejected')
  assert.equal(state(a, id).out.length, 1)
  a.drop = null
  assert.deepEqual(await texts(a, id), ['Keep my message'])
  assert.equal(state(a, id).out.length, 0)
})

test('private writers can revise messages and new members receive their encrypted revisions', async t => {
  const net = relay(t)
  const owner = await net.device(), writer = await net.device(), observer = await net.device()
  const { id } = await owner.api.create()
  await add(owner, id, writer)
  await settle(id, owner, writer)
  await add(owner, id, observer)
  await settle(id, owner, writer, observer)
  let model = (await say(owner, id, 'Private document original')).model
  const original = model.messages.at(-1)
  await settle(id, owner, writer, observer)
  const edit = { type: 'message-revision', target: original.id, editBase: original.id }
  await assert.rejects(writer.api.send(id, { ...edit, text: 'Too early' }), /unavailable/)
  model = (await owner.api.send(id, { ...edit, writers: [writer.author], text: original.text })).model
  const grant = privateDocument(model, original).policy.id
  await settle(id, owner, writer, observer)
  const base = { ...edit, editBase: grant, writerGrant: grant }
  await assert.rejects(observer.api.send(id, { ...base, text: 'Unauthorized' }), /unavailable/)

  writer.offline = true
  await writer.api.send(id, { ...base, text: 'Private competing writer revision' })
  await owner.api.send(id, { ...base, text: 'Private owner revision' })
  writer.offline = false
  await settle(id, owner, writer, observer)
  const docs = [owner, writer, observer].map(device => privateDocument(state(device, id).model, original))
  for (const document of docs) {
    assert.equal(document.current.id, docs[0].current.id)
    assert.equal(document.conflicts.size, 1)
    assert.equal(document.versions.length, 3)
  }
  const accepted = docs[0].current
  await owner.api.send(id, { ...base, editBase: accepted.id, writers: [], text: accepted.parsed.body })
  await settle(id, owner, writer, observer)
  await assert.rejects(writer.api.send(id, { ...base, text: 'Revoked' }), /unavailable/)
  const revisedModel = state(owner, id).model
  assert.equal(revisedModel.messages[0].id, original.id)
  const reordered = { ...structuredClone(revisedModel), messages: [], revisions: {} }
  for (const row of [...revisedModel.revisions[original.id]].reverse()) {
    applyEvent(reordered, { author: row.author }, { ...row, type: 'message-revision' }, row.id)
  }
  applyEvent(reordered, { author: owner.author }, { type: 'message', at: original.at, text: original.text }, original.id)
  assert.equal(privateDocument(reordered, original).current.id, privateDocument(revisedModel, original).current.id)
  const late = await net.device()
  await add(owner, id, late)
  await settle(id, owner, writer, observer, late)
  const transcript = state(late, id).model
  assert.equal(transcript.messages[0].id, original.id)
  assert.deepEqual(transcript.revisions[original.id], JSON.parse(JSON.stringify(revisedModel.revisions[original.id])))
  assert.equal(privateDocument(transcript, original).current.id, privateDocument(revisedModel, original).current.id)
  assert(!JSON.stringify(net.bodies).includes('Private competing writer revision'))
})

test('private publication sign-off binds every writer to one version and credit list', async t => {
  const net = relay(t)
  const owner = await net.device(), first = await net.device(), second = await net.device()
  const { id } = await owner.api.create()
  await add(owner, id, first)
  await settle(id, owner, first)
  await add(owner, id, second)
  await settle(id, owner, first, second)
  const draft = (await owner.api.send(id, {
    type: 'message', text: 'Private start', writers: [first.author, second.author],
  })).model.messages.at(-1)
  await settle(id, owner, first, second)
  assert.deepEqual(privateDocument(state(owner, id).model, draft).contributors, [])
  const revise = { type: 'message-revision', target: draft.id, editBase: draft.id, writerGrant: draft.id }
  let thread = await first.api.send(id, { ...revise, text: 'Private revised text' })
  const doc = privateDocument(thread.model, draft)
  const current = doc.current.id
  assert.deepEqual(doc.contributors, [first.author])
  assert.deepEqual(doc.contributorsFor(draft.id), [])
  await settle(id, owner, first, second)

  const request = { type: 'publication-proposal', target: draft.id, head: current, version: current,
    grant: draft.id, writers: [first.author, second.author], credits: [{ author: first.author, name: 'First' }] }
  await assert.rejects(first.api.send(id, request), /unavailable/)
  thread = await owner.api.send(id, request)
  const proposal = publicationReview(thread.model, draft).proposal.id
  await settle(id, owner, first, second)
  const signoff = { type: 'publication-signoff', target: draft.id, proposal, approved: true }
  await first.api.send(id, signoff)
  await settle(id, owner, first, second)
  assert.equal(publicationReview(state(owner, id).model, draft).ready, false)
  await second.api.send(id, signoff)
  await settle(id, owner, first, second)
  assert.equal(publicationReview(state(owner, id).model, draft).ready, true)

  await assert.rejects(owner.api.send(id, { ...request, credits: [{ author: second.author, name: 'Second' }] }), /unavailable/)
  await assert.rejects(owner.api.send(id, { ...request, version: draft.id }), /unavailable/)
  const changedCredits = { ...request, credits: [] }
  thread = await owner.api.send(id, changedCredits)
  const revisedProposal = publicationReview(thread.model, draft).proposal.id
  assert.notEqual(revisedProposal, proposal)
  assert.equal(publicationReview(thread.model, draft).ready, false)
  await settle(id, owner, first, second)
  await assert.rejects(second.api.send(id, signoff), /unavailable/)
  await first.api.send(id, { ...signoff, proposal: revisedProposal })
  await second.api.send(id, { ...signoff, proposal: revisedProposal })
  await owner.api.send(id, { ...revise, editBase: current, text: 'Changed after approval' })
  await settle(id, owner, first, second)
  assert.equal(publicationReview(state(owner, id).model, draft).ready, false)

  const solo = (await say(owner, id, 'Solo draft')).model.messages.at(-1)
  const soloReview = await owner.api.send(id, {
    type: 'publication-proposal', target: solo.id, head: solo.id, version: solo.id, writers: [], credits: [],
  })
  assert.equal(publicationReview(soloReview.model, solo).ready, true)
})
