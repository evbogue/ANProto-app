// Build the app first, then run this script from the repository root.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const fixture = await mkdtemp(join(tmpdir(), 'feed-authors-'))
let relay, child, browser
try {
  relay = await launchAPDS(join(fixture, 'relay'))
  const author = await an.gen()
  const record = await createProtocol({ an, yaml }).compose(author, 'Archive author fixture', { name: 'Archive author' })
  const response = await fetch(relay.origin + '/records', { method: 'POST', body: JSON.stringify(record) })
  assert.equal(response.status, 201, await response.text())
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(resolve => socket.close(resolve))
  const origin = 'http://127.0.0.1:' + port
  child = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(fixture, 'app'),
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_BOOTSTRAP_AUTHOR: '', SITE_FEED_AUTHOR: '',
    ANPROTO_RECORD_SYNC: '0', NOTIFICATIONS_RELAY_POLL_MS: '0', APDS_RELAY_URL: '', APDS_ALTERNATE_RELAY_URL: '',
  } })
  await new Promise((resolve, reject) => {
    let logs = ''
    const timer = setTimeout(() => reject(Error('App startup timed out: ' + logs)), 10000)
    const read = bytes => {
      logs += bytes
      if (logs.includes('ANProto App listening')) { clearTimeout(timer); resolve() }
    }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.once('error', reject)
    child.once('exit', code => reject(Error('App exited ' + code + ': ' + logs)))
  })
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', route => route.close())
  const page = await context.newPage()
  await page.goto(origin + '/')
  await page.getByText('Archive author fixture', { exact: true }).waitFor({ timeout: 15000 })
  const tabs = page.getByRole('tablist', { name: 'Social feed' })
  const following = page.getByRole('tabpanel', { name: 'Following' })
  assert.equal(await page.getByRole('button', { name: 'Choose people' }).count(), 0)
  await tabs.getByRole('tab', { name: 'Following' }).click()
  const empty = following.locator('[data-slot="empty"]').filter({ hasText: 'You aren’t following anyone yet' })
  await empty.getByRole('button', { name: 'Choose people' }).click()
  const sheet = page.getByRole('dialog', { name: 'Choose people' })
  const follow = sheet.getByRole('button', { name: 'Follow Archive author' })
  await follow.click({ timeout: 5000 })
  await sheet.getByRole('button', { name: 'Follow Archive author', pressed: true }).waitFor()
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'hidden' })
  await following.getByRole('button', { name: 'Choose people' }).waitFor()
  assert.equal(await following.getByRole('button', { name: 'Choose people' }).count(), 1)
  assert.equal(await empty.count(), 0)
  console.log('Verified Choose people in the Following empty state and toolbar, and located the archive author.')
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
