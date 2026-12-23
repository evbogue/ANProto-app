// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-about-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { an } from '../../shared/vendor/anproto/an.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'anproto-about-'))
const recordSource = await readFile(new URL('../../shared/vendor/anproto/lib/record.js', import.meta.url), 'utf8')
const author = (await an.gen()).slice(0, 44)
let relay, app, browser
const stopApp = async () => {
  if (!app || app.exitCode !== null || app.signalCode !== null) return
  const stopped = once(app, 'exit')
  app.kill()
  await stopped
}

try {
  relay = await launchAPDS(join(dir, 'apds'))
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  for (const authorHome of [false, true]) {
    const socket = createServer().listen(0, '127.0.0.1')
    await once(socket, 'listening')
    const port = socket.address().port
    await new Promise(done => socket.close(done))
    const origin = 'http://127.0.0.1:' + port
    const appPath = authorHome ? '/app' : '/'
    app = spawn(process.execPath, ['serve-app-node.js'], { env: {
      ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app-' + authorHome),
      NOTIFICATIONS_RELAY_POLL_MS: '0', APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
      APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), APDS_ALTERNATE_RELAY_URL: '',
      PUBLIC_SHARE_ORIGIN: origin, SITE_FEED_AUTHOR: authorHome ? author : '',
    } })
    await new Promise((ready, fail) => {
      let logs = ''
      const timeout = setTimeout(() => fail(Error('App startup timed out: ' + logs)), 10000)
      app.stderr.on('data', chunk => { logs += chunk })
      app.stdout.on('data', chunk => {
        logs += chunk
        if (logs.includes('ANProto App listening on 127.0.0.1:' + port)) { clearTimeout(timeout); ready() }
      })
      app.once('error', error => { clearTimeout(timeout); fail(error) })
      app.once('exit', code => { clearTimeout(timeout); fail(Error('App exited: ' + code + '\n' + logs)) })
    })
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(origin + '/about', { method, redirect: 'manual' })
      assert.equal(response.status, 302)
      assert.equal(response.headers.get('location'), appPath + '#about')
    }
    for (const [width, colorScheme] of [[320, 'dark'], [390, 'dark'], [1024, 'light']]) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width < 640, hasTouch: width < 640, colorScheme, serviceWorkers: 'block' })
      // Keep all network activity in the disposable test. Stub only the
      // external browser key storage; the App and APDS server are real.
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      await context.routeWebSocket('**/*', route => route.close())
      await context.route('https://esm.sh/gh/evbogue/apds@*/apds.js', route => route.fulfill({
        contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
        body: `let key = sessionStorage.getItem('fixture-key') || '';
          const values = new Map();
          export const apds = { start: async () => {}, pubkey: async () => key.slice(0, 44),
            keypair: async () => key, getOpenedLog: async () => [], getHashLog: async () => [],
            getLatest: async () => null, query: async () => [], get: async id => values.get(id) ?? null,
            put: async (id, value) => { values.set(id, value); if (id === 'keypair') {
              key = value; sessionStorage.setItem('fixture-key', value);
            } } }`,
      }))
      const page = await context.newPage()
      await page.goto(origin + appPath)
      const aboutLink = page.getByRole('link', { name: 'About', exact: true })
      const heading = page.getByRole('heading', { name: 'Social networking you can take with you.' })
      await aboutLink.click()
      await heading.waitFor()
      assert.equal(new URL(page.url()).hash, '#about')
      assert.equal(await aboutLink.getAttribute('aria-current'), 'page')
      assert.ok(await page.locator('section[aria-label="Social feed"]').isHidden())
      assert.equal(await page.getByRole('button', { name: 'New post', exact: true }).count(), 0)
      assert.ok(await page.getByRole('heading', { name: 'Work with AI assistants' }).isVisible())
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.getByRole('button', { name: 'Try ANProto' }).click()
      const demo = page.getByRole('dialog', { name: 'Try ANProto' })
      await demo.getByRole('button', { name: 'Generate keypair' }).click()
      const demoTab = demo.getByRole('tab', { name: 'Demo' })
      const sourceTab = demo.getByRole('tab', { name: 'Source code' })
      const message = demo.getByRole('textbox', { name: 'Demo message' })
      await message.fill('Hello, ANProto!')
      const source = demo.locator('pre code')
      assert.ok(await source.isHidden())
      await demoTab.focus()
      await page.keyboard.press('ArrowRight')
      await source.waitFor()
      assert.equal(await source.textContent(), recordSource)
      assert.ok(await demo.evaluate(element => element.scrollWidth <= element.clientWidth))
      assert.equal(await sourceTab.getAttribute('aria-selected'), 'true')
      assert.ok(await message.isHidden())
      await demoTab.click()
      assert.ok(await source.isHidden())
      assert.equal(await message.inputValue(), 'Hello, ANProto!')
      for (const name of ['Generate hash', 'Sign message', 'Open signed record', 'Retrieve message']) {
        await demo.getByRole('button', { name, exact: true }).click()
      }
      await demo.locator('output').getByText('Hello, ANProto!', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await demo.waitFor({ state: 'hidden' })
      assert.equal(await page.evaluate(() => sessionStorage.getItem('fixture-key')), null)
      await page.getByRole('button', { name: 'Choose a key' }).click()
      const dialog = page.getByRole('dialog', { name: 'Choose your public key' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: 'Close' }).click()
      await page.getByRole('link', { name: 'Explore the feed' }).click()
      await page.locator('section[aria-label="Social feed"]').waitFor()
      assert.ok(await heading.isHidden())
      await page.goto(origin + '/about')
      await heading.waitFor()
      assert.equal(new URL(page.url()).hash, '#about')
      if (process.env.ABOUT_SCREENSHOT && width === 390 && !authorHome) {
        await page.getByRole('button', { name: 'Choose a key' }).waitFor()
        await page.screenshot({ path: process.env.ABOUT_SCREENSHOT, fullPage: true, animations: 'disabled' })
      }
      await page.getByRole('button', { name: 'Choose a key' }).click()
      await dialog.getByRole('button', { name: 'Generate key', exact: true }).click()
      await dialog.getByRole('button', { name: 'Use this key' }).click()
      await page.getByRole('link', { name: 'View my profile', exact: true }).last().waitFor()
      await aboutLink.click()
      await heading.waitFor()
      assert.equal(await page.getByRole('button', { name: 'Choose a key' }).count(), 0)
      assert.ok(await page.getByRole('button', { name: 'Try ANProto' }).isVisible())
      assert.ok(await page.getByRole('link', { name: 'Explore the feed' }).isVisible())
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await context.close()
      console.log(`About verified: ${authorHome ? 'author homepage' : 'normal app'}, ${width}px, ${colorScheme}`)
    }
    await stopApp()
    app = undefined
  }
} finally {
  await browser?.close()
  await stopApp()
  await relay?.stop()
  await rm(dir, { recursive: true, force: true })
}
