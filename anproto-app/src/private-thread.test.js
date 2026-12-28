import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { privateOrder } from '../../shared/server/private-order.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { newClient, newPackage, seal, roster } from './private-mls.js'
import { threadClient } from './private-thread-client.js'

test('owner and agent join, write, reconnect and remove using ordered MLS envelopes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'an-private-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const serve = privateOrder(directory)
  const request = (url, options) => serve(new Request(url, options))
  async function participant(keypair = null) {
    keypair ||= await an.gen()
    const author = keypair.slice(0, 44)
    const client = await newClient(keypair),
      records = new Map()
    const options = {
      origin: 'http://localhost',
      author,
      keypair,
      client,
      request,
      load: async (id) => structuredClone(records.get(id)),
      save: async (id, value) => records.set(id, structuredClone(value)),
    }
    return { api: threadClient(options), keys: await newPackage(client), author, options }
  }
  const a = await participant(),
    b = await participant()
  const { id } = await a.api.create()
  let loseReceipt = true
  const posted = []
  const interrupted = threadClient({
    ...a.options,
    request: async (url, options) => {
      const response = await request(url, options)
      if (options.method === 'POST') {
        posted.push(options.body)
        if (loseReceipt) {
          loseReceipt = false
          throw Error('Interrupted after receipt')
        }
      }
      return response
    },
  })
  await assert.rejects(interrupted.send(id, { type: 'message', text: 'before invite' }), /Interrupted/)
  assert.equal((await interrupted.sync(id)).model.messages.length, 1)
  assert.equal(posted.length, 2)
  assert.equal(posted[0], posted[1])
  await assert.rejects(a.api.invite(id, b.keys.offer, a.author))
  const ticket = await a.api.invite(id, b.keys.offer, b.author)
  let mine = await b.api.join(ticket, b.keys, a.author)
  assert.equal(mine.model.messages.length, 0)
  await assert.rejects(b.api.send(id, { type: 'role', author: b.author, role: null }), /unavailable for your role/)
  await b.api.send(id, { type: 'message', text: 'after invite' })
  const fresh = threadClient(b.options)
  assert.equal((await fresh.sync(id)).model.messages.length, 1)
  const otherDevice = await participant(b.options.keypair)
  const secondTicket = await a.api.invite(id, otherDevice.keys.offer, b.author)
  const later = await otherDevice.api.join(secondTicket, otherDevice.keys, a.author)
  assert.equal(later.model.roles[b.author], 'member')
  assert.equal(later.model.messages.length, 0)
  await otherDevice.api.send(id, { type: 'message', text: 'from the other device' })
  assert.equal((await b.api.sync(id)).model.messages.at(-1).text, 'from the other device')
  const changed = await a.api.remove(id, b.author, later.clientKey)
  assert.equal((await roster(changed.group)).length, 2)
  assert.equal(changed.model.roles[b.author], 'member')
  const replacement = await participant(b.options.keypair)
  await assert.rejects(a.api.invite(id, replacement.keys.offer, b.author), /Explicitly approve/)
  const newTicket = await a.api.invite(id, replacement.keys.offer, b.author, true)
  await replacement.api.join(newTicket, replacement.keys, a.author)
  await b.api.sync(id)
  await Promise.all([
    b.api.send(id, { type: 'message', text: 'simultaneous B' }),
    a.api.send(id, { type: 'message', text: 'simultaneous A' }),
  ])
  mine = await b.api.sync(id)
  const theirs = await a.api.sync(id)
  assert.deepEqual(theirs.model.messages.slice(1), mine.model.messages)
  assert.deepEqual(mine.model.messages.map((m) => m.text).slice(-2).sort(), ['simultaneous A', 'simultaneous B'])
  const old = mine.group
  const active = await a.api.remove(id, b.author)
  assert.equal((await roster(active.group)).length, 1)
  await a.api.send(id, { type: 'message', text: 'after removal' })
  const removed = await b.api.sync(id)
  assert.deepEqual(removed.model.messages, mine.model.messages)
  const stale = await seal(old, { type: 'message', text: 'blocked' })
  const url = 'http://localhost/api/private-threads/' + id
  const headers = { Authorization: 'Bearer ' + mine.token, 'If-Match': String(removed.pos) }
  assert.equal((await request(url, { method: 'POST', headers, body: stale.envelope })).status, 409)
  const stored = await (await request(url, { method: 'GET', headers })).text()
  assert.doesNotMatch(stored, /before invite|after removal|after invite|simultaneous/)
})
