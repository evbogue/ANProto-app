import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'
import { createWorkspaceGitGateway } from '../../shared/server/handler.js'
import { prepareAcceptance, sendAcceptance } from '../src/merge-acceptance.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const protocol = createProtocol({ an, yaml })
const keypair = await an.gen()
const identity = keypair.slice(0, 44)
const hash = n => Buffer.alloc(32, n).toString('base64')
const repository = { id: Buffer.alloc(32, 1).toString('base64url'), recordId: hash(1),
  owner: identity, updateId: hash(2), policyId: hash(3), ref: 'refs/heads/main' }
const fields = { anbot: 1, type: 'git-update', repo: { format: 'anproto', id: repository.recordId },
  previous: repository.updateId, policy: repository.policyId, ref: repository.ref, objectFormat: 'sha1',
  commit: 'ab'.repeat(20), bundle: { format: 'andfs-v1', id: Buffer.alloc(32, 4).toString('base64url') }, proposal: hash(5) }
let submissions = 0, signed
const received = []
const server = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json')
  if (req.url.startsWith('/api/git/' + repository.id + '/overview')) {
    res.end(JSON.stringify({ repository: { ...repository, name: 'Forge fixture', writers: [] },
      revision: { ref: repository.ref, commit: submissions >= 2 ? fields.commit : '11'.repeat(20) },
      path: '', entries: [] }))
    return
  }
  if (!req.url.startsWith('/api/git/' + repository.id + '/accept-proposal')) {
    res.statusCode = 404; res.end('{}'); return
  }
  if (req.method === 'GET') {
    assert.equal(new URL(req.url, 'http://test').searchParams.get('proposal'), fields.proposal)
    res.end(JSON.stringify({ owner: identity, fields: { ...fields, name: 'untrusted extras dropped' } }))
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const record = JSON.parse(Buffer.concat(chunks))
  received.push(record)
  const proof = await protocol.verify(record.signature, record.content)
  assert.equal(proof.author, identity)
  assert.equal(proof.id, record.id)
  assert.equal(proof.parsed.previous, repository.updateId)
  assert.equal(proof.parsed.proposal, fields.proposal)
  assert.equal(proof.parsed.name, undefined)
  if (++submissions === 1) { res.destroy(); return } // response lost after receipt
  res.end(JSON.stringify({ id: record.id, status: 'published' }))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const gateway = createWorkspaceGitGateway('http://127.0.0.1:' + server.address().port)
  const fetchImpl = (path, options) => gateway(new Request('http://test' + path, options))
  const pending = new Map()
  const store = { get: key => pending.get(key), set: (key, value) => pending.set(key, value),
    delete: key => pending.delete(key) }
  const sign = async data => {
    assert.equal(signed, undefined)
    const record = await protocol.compose(keypair, '', data)
    signed = record.id
    return { id: record.id, signature: record.signature, content: record.content }
  }
  const verify = record => protocol.verify(record.signature, record.content)
  const args = { repository, identity, proposal: Buffer.from(fields.proposal, 'base64').toString('base64url'), fetchImpl }
  const preview = await prepareAcceptance(args)
  assert.deepEqual(preview, fields)
  const delegate = hash(9)
  const granted = { ...repository, writers: [delegate] }
  assert.deepEqual(await prepareAcceptance({ ...args, repository: granted, identity: delegate }), fields)
  await assert.rejects(() => prepareAcceptance({ ...args, repository: { ...granted, ref: 'refs/heads/other' },
    identity: delegate }), /changed/)
  assert.equal(submissions, 0, 'review cannot publish')
  await assert.rejects(() => prepareAcceptance({ ...args, identity: hash(9) }), /owner/)
  const send = { ...args, fields: preview, store, sign, verify }
  await assert.rejects(() => sendAcceptance(send))
  assert.equal(pending.size, 1)
  assert.equal((await sendAcceptance(send)).id, signed)
  assert.deepEqual(received[0], received[1], 'retry must send the same bytes')
  assert.equal(pending.size, 0)
  await assert.rejects(() => sendAcceptance({ ...send, fields: { ...preview, previous: hash(6) } }), /changed/)
  const denied = await gateway(new Request('http://test/api/git/' + repository.id + '/accept-proposal', { method: 'DELETE' }))
  assert.equal(denied.status, 405)
  console.log('PASS: owner and ref-scoped writer review, exact Git predecessor, gateway POST, same-artifact retry and stale head rejection')
  if (process.env.ANPROTO_TEST_BROWSER === '1') {
    submissions = 0
    received.length = 0
    const dir = await mkdtemp(join(tmpdir(), 'forge-browser-'))
    let relay, app, browser
    try {
      relay = await launchAPDS(join(dir, 'apds'))
      const socket = createServer().listen(0, '127.0.0.1')
      await once(socket, 'listening')
      const port = socket.address().port
      await new Promise(done => socket.close(done))
      const origin = 'http://127.0.0.1:' + port
      app = spawn(process.execPath, ['serve-app-node.js'], { env: {
        ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
        APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
        WORKSPACE_GIT_UPSTREAM: 'http://127.0.0.1:' + server.address().port,
        APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), APDS_ALTERNATE_RELAY_URL: '',
      } })
      await new Promise((ready, fail) => {
        let logs = ''
        const timer = setTimeout(() => fail(Error('App startup timed out: ' + logs)), 10000)
        app.stderr.on('data', data => { logs += data })
        app.stdout.on('data', data => {
          logs += data
          if (logs.includes('ANProto App listening on 127.0.0.1:' + port)) {
            clearTimeout(timer); ready()
          }
        })
        app.once('exit', code => { clearTimeout(timer); fail(Error('App exited: ' + code + ' ' + logs)) })
      })
      browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', serviceWorkers: 'block' })
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      await context.route(/^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/, route => route.fulfill({
        contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
        body: `const key = ${JSON.stringify(keypair)}; const store = new Map();
          export const apds = { start: async () => {}, pubkey: async () => key.slice(0,44), keypair: async () => key,
            query: async () => [], get: async key => store.get(key), put: async (k,v) => store.set(k,v),
            getOpenedLog: async () => [], getHashLog: async () => [], getLatest: async () => null };`
      }))
      await context.routeWebSocket('**/*', route => route.close())
      const page = await context.newPage()
      page.on('pageerror', error => console.log('PAGE ERROR', error.message))
      page.on('console', message => { if (message.type() === 'error') console.log('BROWSER', message.text()) })
      await page.goto(origin + '/#git/' + repository.id)
      const skip = page.getByRole('button', { name: 'Skip', exact: true })
      if (await skip.isVisible({ timeout: 1000 })) await skip.click()
      await page.getByRole('button', { name: 'Accept merge', exact: true }).click({ timeout: 15000 }).catch(async error => { console.log('Browser URL:',page.url(),'body:',(await page.locator('body').innerText()).slice(0,1800)); throw error })
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Merge proposal ID').fill(fields.proposal)
      assert.equal(await dialog.getByLabel('Fork bundle ID').count(), 0)
      await dialog.getByRole('button', { name: 'Review proposal' }).click()
      await dialog.getByText(fields.commit, { exact: false }).waitFor()
      assert.equal(submissions, 0)
      await dialog.getByRole('button', { name: 'Accept merge', exact: true }).click()
      await dialog.getByRole('button', { name: 'Accept merge', exact: true }).waitFor()
      await dialog.getByRole('button', { name: 'Accept merge', exact: true }).click()
      await page.getByRole('link', { name: 'Permalink at commit ' + fields.commit }).waitFor()
      assert.deepEqual(received[0], received[1])
      console.log('PASS: mobile browser review, no manual bundle, owner signature, exact retry, updated repository')
    } finally {
      await browser?.close()
      if (app && app.exitCode === null) { app.kill(); await once(app, 'exit') }
      await relay?.stop()
      await rm(dir, { recursive: true, force: true })
    }
  }
} finally { await new Promise(done => server.close(done)) }
