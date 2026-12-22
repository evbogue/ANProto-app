import test from 'node:test'
import assert from 'node:assert/strict'
import { makeWs, sendWs, stopNetwork, getRelayStatus } from '../websocket.js'

test('HTTP fallback preserves backoff, outgoing order and exact bytes', async t => {
  const originalFetch = globalThis.fetch
  const OriginalWebSocket = globalThis.WebSocket
  const sent = []
  let attempts = 0
  globalThis.WebSocket = class {
    static OPEN = 1
    static CONNECTING = 0
    readyState = 0
    close() { this.readyState = 3; this.onclose?.() }
  }
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') {
      sent.push(options.body)
      if (++attempts === 1) return new Response('', { status: 503 })
      return Response.json({ messages: [] })
    }
    assert.equal(new URL(url).pathname, '/records/sync')
    return Response.json({ ids: [], cursor: '00000000-0000-4000-8000-000000000001:0', reset: false, more: false })
  }
  t.after(() => { stopNetwork(); globalThis.fetch = originalFetch; globalThis.WebSocket = OriginalWebSocket })
  const relay = 'wss://relay.example/'
  await makeWs(relay, { waitForReady: false, waitForInitialPoll: true })
  assert.equal(getRelayStatus(relay).polling, 'Active')
  const body = 'signed fixture bytes'
  const second = 'another signed fixture'
  await sendWs(body)
  await sendWs(second)
  assert.deepEqual(sent, [body], 'new outgoing bytes should not bypass retry backoff')
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.deepEqual(sent, [body, body, second])
})

test('HTTP fallback receives social, image and Git envelopes on the same path', async t => {
  const { apds } = await import('./gossip-apds-stub.mjs')
  const { an } = await import('../vendor/anproto/an.js')
  const { default: nacl } = await import('../vendor/anproto/lib/nacl-fast-es.js')
  const { yaml } = await import('../vendor/apds/yaml.js')
  nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
  const originalFetch = globalThis.fetch
  const OriginalWebSocket = globalThis.WebSocket
  const held = new Map()
  const key = await an.gen()
  const mixed = []
  for (const [fields, body] of [
    [{}, 'Plain post'], [{}, '![](/#' + 'b'.repeat(43) + ')'],
    [{ anbot: 1, type: 'git-repo', name: 'Same protocol' }, ''],
  ]) {
    const content = await yaml.create(fields, body)
    const signature = await an.sign(await an.hash(content), key)
    mixed.push({ id: await an.hash(signature), signature, content })
  }
  Object.assign(apds, {
    get: async id => held.get(id), open: an.open, hash: an.hash,
    make: async value => held.set(await an.hash(value), value),
    add: async value => held.set(await an.hash(value), value),
  })
  globalThis.WebSocket = class {
    static OPEN = 1
    static CONNECTING = 0
    readyState = 0
    close() { this.readyState = 3 }
  }
  globalThis.fetch = async url => {
    const { pathname, searchParams } = new URL(url)
    assert.equal(pathname, '/records/sync')
    const ids = searchParams.getAll('id')
    return Response.json(ids.length ? { records: mixed.filter(record => ids.includes(record.id)) } :
      { ids: mixed.map(record => record.id), cursor: '00000000-0000-4000-8000-000000000002:3', reset: false, more: false })
  }
  t.after(() => {
    stopNetwork(); globalThis.fetch = originalFetch; globalThis.WebSocket = OriginalWebSocket
    for (const key of Object.keys(apds)) delete apds[key]
  })
  const relay = 'wss://records-mixed.example/'
  await makeWs(relay, { waitForReady: false, waitForInitialPoll: true })
  assert.equal(getRelayStatus(relay).polling, 'Active')
  for (const record of mixed) {
    assert.equal(held.get(record.id), record.signature)
    assert.equal(held.get(await an.hash(record.content)), record.content)
  }
})
