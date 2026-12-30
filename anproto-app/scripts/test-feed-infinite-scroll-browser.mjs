// Build the app first, then run this script from the repository root.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { seedBrowserIdentity, seedBrowserRecords } from '../../shared/tests/fixtures/browser-identity.cjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const fixture = await mkdtemp(join(tmpdir(), 'feed-infinite-scroll-'))
let relay, child, browser
try {
  relay = await launchAPDS(join(fixture, 'relay'))
  const protocol = createProtocol({ an, yaml })
  const author = await an.gen()
  const records = []
  for (let i = 0; i < 65; i++) {
    records.push(await protocol.compose(author, 'Scroll history fixture ' + i, {
      name: 'Scroll fixture', ...(i ? { previous: records.at(-1).id } : {}),
    }))
    await new Promise(done => setTimeout(done, 3))
  }
  for (const record of records) {
    const response = await fetch(relay.origin + '/records', { method: 'POST', body: JSON.stringify(record) })
    assert.equal(response.status, 201, await response.text())
  }
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  const localOnly = `const original = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== '127.0.0.1') {
        throw Error('Nonlocal fetch in feed scroll fixture');
      }
      return original(input, { ...options, redirect: 'error' });
    };`
  child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(localOnly), 'serve-app-node.js'], {
    env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(fixture, 'app'),
      APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_BOOTSTRAP_AUTHOR: '', SITE_FEED_AUTHOR: '',
      ANPROTO_RECORD_SYNC: '0', NOTIFICATIONS_RELAY_POLL_MS: '0', APDS_RELAY_URL: '', APDS_ALTERNATE_RELAY_URL: '',
    },
  })
  await new Promise((resolve, reject) => {
    let logs = ''
    const timer = setTimeout(() => reject(Error('App startup timed out: ' + logs)), 10000)
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => {
      logs += data
      if (logs.includes('ANProto App listening')) { clearTimeout(timer); resolve() }
    })
    child.once('error', reject)
    child.once('exit', code => reject(Error('App exited ' + code + ': ' + logs)))
  })
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  for (const mobile of [true, false]) {
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 680 } : { width: 1280, height: 800 },
      isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block',
    })
    try {
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      await context.routeWebSocket('**/*', route => route.close())
      await seedBrowserIdentity(context, origin, author)
      await seedBrowserRecords(context, origin, records)
      const page = await context.newPage()
      await page.goto(origin + '/')
      const feed = page.getByRole('tablist', { name: 'Social feed' })
      const newest = page.getByText('Scroll history fixture 64', { exact: true })
      const oldest = page.getByText('Scroll history fixture 0', { exact: true })
      await newest.waitFor({ timeout: 20000 })
      async function walk(label) {
        assert.equal(await oldest.count(), 0, label + ' should start paged')
        // Only scroll; never click Load more. Each scroll near the end must
        // advance the virtualized list until the earliest signed post appears.
        for (let i = 0; i < 12; i++) {
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
          if (await oldest.isVisible()) break
          await page.waitForTimeout(500)
        }
        assert.ok(await oldest.isVisible(), label + ' did not reach the oldest post automatically')
        assert.equal(await page.getByRole('button', { name: 'Load more posts' }).count(), 0)
      }
      // Switching tabs before the first feed has been fully paged is essential:
      // the Radix panel replaces the sentinel DOM node during this transition.
      await feed.getByRole('tab', { name: 'Following' }).click()
      await newest.waitFor()
      await walk('Following after tab switch')
      await page.evaluate(() => window.scrollTo(0, 0))
      await feed.getByRole('tab', { name: 'Everyone' }).click()
      await newest.waitFor()
      await walk('Everyone after tab switch')
      console.log('Passed ' + (mobile ? 'mobile' : 'desktop') + ' feed pagination: both tabs reached all 65 posts without a tap.')
    } finally { await context.close() }
  }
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
