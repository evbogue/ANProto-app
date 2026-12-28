import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { privateOrder } from '../../shared/server/private-order.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { newClient, newPackage, seal, roster } from './private-mls.js'
import { threadClient } from './private-thread-client.js'

test('owner and agent join, edit, reconnect and remove using ordered MLS envelopes', async (t) => {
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
  const { id } = await a.api.create('conversation')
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
  await a.api.send(id, { type: 'save', text: 'shared snapshot', base: null })
  await assert.rejects(a.api.invite(id, b.keys.offer, a.author, 'member', false))
  const ticket = await a.api.invite(id, b.keys.offer, b.author, 'member', (await a.api.sync(id)).model.draft)
  let mine = await b.api.join(ticket, b.keys, a.author)
  assert.equal(mine.model.messages.length, 0)
  assert.equal(mine.model.draft.text, 'shared snapshot')
  await assert.rejects(b.api.send(id, { type: 'save', base: mine.model.draft.id, text: 'forbidden' }))
  await b.api.send(id, { type: 'message', text: 'after invite' })
  await a.api.send(id, { type: 'role', author: b.author, role: 'editor' })
  await b.api.send(id, { type: 'suggest', text: 'suggested edit', base: mine.model.draft.id })
  await a.api.send(id, { type: 'role', author: b.author, role: 'member' })
  await assert.rejects(b.api.send(id, { type: 'save', text: 'revoked edit', base: mine.model.draft.id }))
  await a.api.send(id, { type: 'role', author: b.author, role: 'editor' })
  const base = mine.model.draft.id
  await a.api.send(id, { type: 'save', base, text: 'accepted' })
  mine = await b.api.send(id, { type: 'save', base, text: 'recover this' })
  assert.equal(mine.model.conflicts[0].text, 'recover this')
  assert.equal(mine.model.draft.text, 'accepted')
  const fresh = threadClient(b.options)
  assert.equal((await fresh.sync(id)).model.messages.length, 1)
  const otherDevice = await participant(b.options.keypair)
  const secondTicket = await a.api.invite(id, otherDevice.keys.offer, b.author, 'member', null)
  const later = await otherDevice.api.join(secondTicket, otherDevice.keys, a.author)
  assert.equal(later.model.roles[b.author], 'editor')
  assert.equal(later.model.draft, null)
  assert.equal(later.model.messages.length, 0)
  await otherDevice.api.send(id, { type: 'save', base: later.model.base, text: 'next revision' })
  assert.equal((await b.api.sync(id)).model.draft.text, 'next revision')
  const changed = await a.api.remove(id, b.author, later.clientKey)
  assert.equal((await roster(changed.group)).length, 2)
  assert.equal(changed.model.roles[b.author], 'editor')
  assert.equal((await otherDevice.api.sync(id)).model.draft.text, 'next revision')
  const replacement = await participant(b.options.keypair)
  await assert.rejects(
    a.api.invite(id, replacement.keys.offer, b.author, 'member', null),
    /Explicitly approve/,
  )
  const newTicket = await a.api.invite(id, replacement.keys.offer, b.author, 'member', null, true)
  await replacement.api.join(newTicket, replacement.keys, a.author)
  mine = await b.api.sync(id)
  const nextBase = mine.model.draft.id
  await Promise.all([
    b.api.send(id, { type: 'save', base: nextBase, text: 'simultaneous B' }),
    a.api.send(id, { type: 'save', base: nextBase, text: 'simultaneous A' }),
  ])
  mine = await b.api.sync(id)
  const theirs = await a.api.sync(id)
  assert.deepEqual(theirs.model.draft, mine.model.draft)
  assert.deepEqual(theirs.model.conflicts, mine.model.conflicts)
  assert.equal(mine.model.conflicts.length, 2)
  const old = mine.group
  const active = await a.api.remove(id, b.author)
  assert.equal((await roster(active.group)).length, 1)
  await a.api.send(id, { type: 'message', text: 'after removal' })
  const removed = await b.api.sync(id)
  assert.equal(removed.model.messages.length, 1)
  const stale = await seal(old, { type: 'message', text: 'blocked' })
  const url = 'http://localhost/api/private-threads/' + id
  const headers = { Authorization: 'Bearer ' + mine.token, 'If-Match': String(removed.pos) }
  assert.equal((await request(url, { method: 'POST', headers, body: stale.envelope })).status, 409)
  const stored = await (await request(url, { method: 'GET', headers })).text()
  assert.doesNotMatch(stored, /before invite|after removal|shared snapshot|recover this/)
})
