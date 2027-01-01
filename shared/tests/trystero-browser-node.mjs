// Real browser/headless interoperability, matching transport versions and
// a private loopback Nostr fixture. No public peer or service is contacted.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const shared = fileURLToPath(new URL('../', import.meta.url))
const app = resolve(shared, '../anproto-app')
const apds = resolve(process.env.APDS_TEST_CHECKOUT || '../apds')
const requireApp = createRequire(resolve(app, 'package.json'))
const requireAPDS = createRequire(resolve(apds, 'package.json'))
const requireShared = createRequire(resolve(shared, 'package.json'))
const load = (require, name) => import(pathToFileURL(require.resolve(name)).href)
const { createServer: viteServer } = await load(requireApp, 'vite')
const { joinRoom } = await load(requireAPDS, 'trystero')
const { RTCPeerConnection } = await load(requireAPDS, 'werift')
const { WebSocketServer } = requireAPDS('ws')
assert.equal(requireAPDS('trystero/package.json').version, requireShared('trystero/package.json').version)
const signaling = createServer()
const nostr = new WebSocketServer({ server: signaling })
const subs = new Map()
const signalCounts = { connections: 0, req: 0, event: 0, forwarded: 0 }
nostr.on('connection', socket => {
  signalCounts.connections++
  const filters = new Map()
  subs.set(socket, filters)
  socket.on('close', () => subs.delete(socket))
  socket.on('message', data => {
    const [op, value, filter] = JSON.parse(data)
    if (op === 'REQ') { signalCounts.req++; filters.set(value, filter); socket.send(JSON.stringify(['EOSE', value])) }
    else if (op === 'CLOSE') filters.delete(value)
    else if (op === 'EVENT') {
      signalCounts.event++
      socket.send(JSON.stringify(['OK', value.id, true, '']))
      for (const [target, queries] of subs) for (const [id, query] of queries) {
        if (value.tags.some(([tag, topic]) => tag === 'x' && query['#x']?.includes(topic))) {
          signalCounts.forwarded++
          target.send(JSON.stringify(['EVENT', id, value]))
        }
      }
    }
  })
})
signaling.listen(0, '127.0.0.1')
await once(signaling, 'listening')
const relay = 'ws://127.0.0.1:' + signaling.address().port
const roomName = 'fixture-' + randomUUID()
let vite, browser, room
try {
  vite = await viteServer({
    root: shared, configFile: false,
    resolve: { alias: {
      apds: resolve(shared, 'tests/trystero-browser-apds.mjs'),
      './moderation.js': resolve(shared, 'tests/gossip-moderation-stub.mjs')
    } },
    server: { host: '127.0.0.1', port: 0, strictPort: true },
  })
  await vite.listen()
  const port = vite.httpServer.address().port
  room = joinRoom({ appId: 'anproto.com/apds-sync-v1', rtcPolyfill: RTCPeerConnection,
    relayConfig: { urls: [relay], redundancy: 1 }, rtcConfig: { iceServers: [], iceAdditionalHostAddresses: ['127.0.0.1'] } }, roomName)
  room.onError(err => console.warn('Node room error:', err))
  const hash = room.makeAction('hash')
  const blob = room.makeAction('blob')
  const requested = new Promise(resolve => hash.onMessage((value, ctx) => resolve({ value, peer: ctx.peerId })))
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns'] })
  const page = await browser.newPage()
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort())
  page.on('pageerror', error => console.error('Browser error:', error.message))
  page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') console.warn('Browser:',message.text()) })
  page.on('websocket', socket => console.log('Browser signaling:', new URL(socket.url()).origin))
  await page.goto('http://127.0.0.1:' + port + '/tests/trystero-browser-fixture.html?'+ new URLSearchParams({ relay, room: roomName }))
  try { await page.waitForFunction(() => globalThis.transport?.getPeers().length === 1, null, { timeout: 30_000 }) }
  catch (error) { console.log('Discovery diagnostics', signalCounts, 'browser', await page.evaluate(() => ({ loaded: !!globalThis.transport, peerCount: globalThis.transport?.getPeers().length })), 'node', Object.keys(room.getPeers())); throw error }
  await page.evaluate(() => globalThis.transport.sendTry('A'.repeat(44)))
  const { value, peer } = await Promise.race([requested, new Promise((_, reject) => setTimeout(() => reject(Error('No hash request')), 8000))])
  assert.equal(value, 'A'.repeat(44))
  await blob.send('fixture-blob-' + 'a'.repeat(100), { target: peer })
  await page.waitForFunction(() => globalThis.transport.received.includes('fixture-blob-' + 'a'.repeat(100)), null, { timeout: 8000 })
  await page.evaluate(() => globalThis.transport.stopRoom())
  console.log('PASS: Chromium gossip joined the same Nostr room as a headless APDS peer; hash and blob transferred bidirectionally')
} finally {
  await browser?.close()
  await room?.leave()
  await vite?.close()
  for (const socket of nostr.clients) socket.terminate()
  await new Promise(resolve => signaling.close(resolve))
}
