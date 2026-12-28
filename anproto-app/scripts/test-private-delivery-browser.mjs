// Build first, then run from the repository root. APDS_TEST_CHECKOUT defaults to ../apds.
// Two people on two sites (separate servers and storage) sharing one disposable relay.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { an } from '../../shared/vendor/anproto/an.js'

process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'anproto-private-delivery-'))
const apps = []
let relay, browser
const limit = setTimeout(() => {
  console.error('Private delivery test exceeded 60 seconds.')
  for (const app of apps) app.kill('SIGKILL')
  Promise.allSettled([browser?.close(), relay?.stop()]).finally(() => process.exit(1))
}, 60000)
async function launchApp() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://localhost:' + port // Inbox advertisements allow plain HTTP only here.
  const app = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app-' + port),
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), NOTIFICATIONS_RELAY_URL: '',
    PUBLIC_SHARE_ORIGIN: origin, PUBLIC_SHARE_APP_ORIGIN: '', SITE_FEED_AUTHOR: '',
  } })
  apps.push(app)
  await new Promise((ready, fail) => {
    let logs = ''
    const timeout = setTimeout(() => fail(Error('App startup timed out: ' + logs)), 10000)
    app.stderr.on('data', chunk => { logs += chunk })
    app.stdout.on('data', chunk => {
      logs += chunk
      if (logs.includes('ANProto App listening on 127.0.0.1:' + port)) { clearTimeout(timeout); ready() }
    })
    app.once('exit', code => { clearTimeout(timeout); fail(Error('App exited: ' + code + '\n' + logs)) })
  })
  return origin
}
try {
  relay = await launchAPDS(join(dir, 'apds'))
  const here = await launchApp(), there = await launchApp()
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  async function open(origin, keypair) {
    const context = await browser.newContext({ viewport: { width: 1200, height: 880 }, serviceWorkers: 'block' })
    await context.route('**/*', route =>
      [here, there].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort())
    await context.routeWebSocket('**/*', route => route.close())
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => console.error(error.message))
    await page.goto(origin)
    await page.evaluate(key => new Promise((done, fail) => {
      const open = indexedDB.open('wiredove-shadcn-preview-archive-private-v1', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('kv')
      open.onerror = () => fail(open.error)
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', 'readwrite')
        tx.objectStore('kv').put(key, 'keypair')
        tx.oncomplete = () => { open.result.close(); done() }
      }
    }), keypair)
    await page.reload()
    return page
  }
  const showWorkspaces = async page => {
    const toggle = page.getByRole('button', { name: 'Workspaces', exact: true })
    await toggle.waitFor()
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  }
  const enable = async page => {
    await showWorkspaces(page)
    await page.getByRole('button', { name: 'Enable private messages' }).click()
    await page.getByText('Private messages enabled.', { exact: false }).waitFor()
  }
  const bobKey = await an.gen(), aliceKey = await an.gen()
  const laptop = await open(there, bobKey)
  await enable(laptop)
  const phone = await open(there, bobKey)
  await enable(phone)

  // Alice uses the other site and has never enabled messages herself. Her first
  // delivery attempt fails.
  const alice = await open(here, aliceKey)
  let blockDeposit = true
  await alice.route('**/api/private-inbox/*/deposit', route => blockDeposit ? route.abort() : route.fallback())
  await alice.goto(here + '/#' + bobKey.slice(0, 44))
  await alice.getByRole('button', { name: 'Message', exact: true }).click()
  await alice.getByText("hasn't been delivered yet", { exact: false }).waitFor()
  await alice.getByRole('textbox', { name: 'Message', exact: true }).fill('hello across sites')
  await alice.getByRole('button', { name: 'Send message' }).click()
  await alice.getByText('hello across sites', { exact: true }).waitFor()
  blockDeposit = false
  await alice.getByRole('button', { name: 'Retry now' }).click()
  await alice.getByText("hasn't been delivered yet", { exact: false }).waitFor({ state: 'detached' })

  // The laptop checks first and must leave the phone's invitation alone.
  await laptop.goto(there + '/#private/requests')
  await laptop.getByText('No requests.').waitFor()
  await laptop.reload()
  await laptop.getByText('No requests.').waitFor()
  await laptop.waitForTimeout(1500)
  assert.equal(await laptop.getByRole('button', { name: 'Accept' }).count(), 0)

  await phone.goto(there + '/#private/requests')
  await phone.getByRole('button', { name: 'Accept' }).click()
  await phone.getByText('hello across sites', { exact: true }).waitFor()
  await phone.getByRole('textbox', { name: 'Message', exact: true }).fill('hello back')
  await phone.getByRole('button', { name: 'Send message' }).click()
  await alice.getByText('hello back', { exact: true }).waitFor()
  if (process.env.SCREENSHOT_DIR) await phone.screenshot({ path: join(process.env.SCREENSHOT_DIR, 'private-delivery.png') })
  console.log('Cross-site invitation, delivery retry and two-device routing passed.')
} finally {
  await browser?.close()
  for (const app of apps) if (app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit')
    app.kill()
    await exited
  }
  await relay?.stop()
  clearTimeout(limit)
  await rm(dir, { recursive: true, force: true })
}
