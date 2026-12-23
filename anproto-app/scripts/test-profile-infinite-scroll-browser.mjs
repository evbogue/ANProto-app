// Build the app first, then run this script from the repository root.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'

const bulk = process.argv.includes('--bulk')
const publicRelay = 'https://profile-fixture.invalid'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const fixture = await mkdtemp(join(tmpdir(), 'profile-infinite-scroll-'))
let child, browser, relay
try {
  relay = await launchAPDS(join(fixture, 'relay'))
  const protocol = createProtocol({ an, yaml })
  const author = await an.gen()
  const records = []
  for (let i = 0; i < 30; i++) {
    const body = 'Profile history fixture ' + i + (i === 29
      ? '\n\n> The quote keeps its Markdown.\n\n[Source](https://example.org/source) ' + 'Details follow. '.repeat(30)
      : '')
    records.push(await protocol.compose(author, body, {
      name: 'History fixture', ...(i ? { previous: records.at(-1).id } : {}),
    }))
    // Preserve deterministic chronology even on fast machines.
    await new Promise(done => setTimeout(done, 3))
  }
  const byId = new Map(records.map(record => [record.id, record]))
  const key = author.slice(0, 44)
  const recent = records.slice(18)
  const opened = recent.map(({ id, signature, content }) => ({ hash: id, sig: signature, text: content }))
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  child = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(fixture, 'app'), APDS_ORIGIN: relay.origin,
    APDS_RELAY_URL: bulk ? publicRelay.replace('https:', 'wss:') : '', ANPROTO_BOOTSTRAP_AUTHOR: key, ANPROTO_RECORD_SYNC: '0', NOTIFICATIONS_RELAY_POLL_MS: '0',
  } })
  await new Promise((ready, fail) => {
    const timer = setTimeout(() => fail(Error('App did not start')), 10000)
    child.stdout.on('data', chunk => {
      if (String(chunk).includes('ANProto App listening')) { clearTimeout(timer); ready() }
    })
    child.stderr.on('data', chunk => process.stderr.write(chunk))
    child.once('exit', code => { clearTimeout(timer); fail(Error('App exited ' + code)) })
  })

  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const context = await browser.newContext({ viewport: { width: 390, height: 680 },
    isMobile: true, hasTouch: true, serviceWorkers: 'block' })
  const requested = []
  let bulkRequests = 0
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.route(/^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `const rows = ${JSON.stringify(opened)};
      export const apds = { start: async () => {}, pubkey: async () => null,
        getOpenedLog: async () => rows, getHashLog: async () => rows.map(r => r.hash),
        get: async () => null, getLatest: async () => null, make: async () => {}, add: async () => {} };`,
  }))
  await context.route('**/records/sync?*', route => {
    const id = new URL(route.request().url()).searchParams.get('id')
    if (!byId.has(id)) return route.fulfill({ json: { records: [] } })
    requested.push(id)
    return route.fulfill({ json: { records: [byId.get(id)] } })
  })
  if (bulk) await context.route(publicRelay + '/**', route => {
    if (decodeURIComponent(new URL(route.request().url()).pathname.slice(1)) !== key) return route.abort()
    bulkRequests++
    return route.fulfill({ headers: { 'access-control-allow-origin': '*' },
      json: records.map(record => ({ sig: record.signature, text: record.content })) })
  })
  await context.routeWebSocket('**/*', route => route.close())
  const page = await context.newPage()
  await page.goto(origin + '/#author/' + encodeURIComponent(key))
  await page.getByText('Profile history fixture 29', { exact: true }).waitFor({ timeout: 15000 })
  const featured = page.locator('[data-post-id="' + records[29].id + '"]')
  await featured.locator('blockquote').getByText('The quote keeps its Markdown.').waitFor()
  assert.equal(await featured.getByRole('link', { name: 'Source', exact: true }).getAttribute('href'), 'https://example.org/source')
  const more = featured.getByRole('button', { name: 'Show more' })
  assert.equal(await more.getAttribute('aria-expanded'), 'false')
  await more.click()
  await featured.getByRole('button', { name: 'Show less' }).click()
  await featured.locator('blockquote').getByText('The quote keeps its Markdown.').waitFor()
  const button = page.getByRole('button', { name: /load (older|more) posts/i })
  assert.equal(await button.count(), 0)
  assert.equal(requested.includes(records[17].id), false, 'older history should wait until near the bottom')
  const firstBatch = records.slice(3, 18).reverse().map(record => record.id)
  const received = bulk
    ? page.waitForResponse(response => new URL(response.url()).origin === publicRelay, { timeout: 16000 })
    : page.waitForResponse(response => new URL(response.url()).searchParams.get('id') === firstBatch.at(-1), { timeout: 16000 })
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await received
  if (bulk) {
    await page.waitForFunction(id => [...document.querySelectorAll('[data-post-id]')].some(el => el.dataset.postId === id), records[17].id)
    assert.equal(bulkRequests, 1, 'history should come from a single author request')
    assert.deepEqual(requested, [], 'no exact predecessor requests on the bulk path')
  } else {
    assert.deepEqual(requested, firstBatch, 'one scroll should fetch exactly 15 predecessors')
  }
  await page.getByText('Profile history fixture 17', { exact: true }).waitFor()
  assert.equal(await page.locator('[data-post-id="' + records[17].id + '"]').count(), 1)
  assert.equal(await button.count(), 0)
  console.log('Passed signed profile history: 15 verified predecessors in one batch, on scroll, with no button or duplicate requests.')
} finally {
  await browser?.close()
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit')
    child.kill('SIGTERM')
    await exited
  }
  await relay?.stop()
  await rm(fixture, { recursive: true, force: true })
}
