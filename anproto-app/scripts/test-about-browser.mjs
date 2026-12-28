// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-about-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { seedBrowserIdentity } from '../../shared/tests/fixtures/browser-identity.cjs'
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
      APDS_BROWSER_DATABASE: authorHome ? 'fixture-custom-identity' : '',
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
      const cdnRequests = []
      context.on('request', request => {
        if (new URL(request.url()).hostname === 'esm.sh') cdnRequests.push(request.url())
      })
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      await context.routeWebSocket('**/*', route => route.close())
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
      await page.getByRole('button', { name: 'Create account' }).click()
      const dialog = page.getByRole('dialog', { name: 'Create account' })
      await dialog.waitFor()
      await dialog.getByRole('button', { name: 'Close' }).click()
      await page.getByRole('link', { name: 'Explore the feed' }).click()
      await page.locator('section[aria-label="Social feed"]').waitFor()
      assert.ok(await heading.isHidden())
      await page.goto(origin + '/about')
      await heading.waitFor()
      assert.equal(new URL(page.url()).hash, '#about')
      if (process.env.ABOUT_SCREENSHOT && width === 390 && !authorHome) {
        await page.getByRole('button', { name: 'Create account' }).waitFor()
        await page.screenshot({ path: process.env.ABOUT_SCREENSHOT, fullPage: true, animations: 'disabled' })
      }
      await page.getByRole('button', { name: 'Create account' }).click()
      await dialog.getByRole('button', { name: 'Restore from backup' }).click()
      await page.getByRole('dialog', { name: 'Restore backup' }).getByRole('button', { name: 'Back', exact: true }).click()
      await dialog.getByRole('textbox', { name: 'Display name' }).fill('Éva')
      await dialog.getByRole('button', { name: 'Create account' }).click()
      await page.getByRole('link', { name: 'View my profile', exact: true }).last().waitFor()
      await aboutLink.click()
      await heading.waitFor()
      assert.equal(await page.getByRole('button', { name: 'Create account' }).count(), 0)
      assert.ok(await page.getByRole('button', { name: 'Try ANProto' }).isVisible())
      assert.ok(await page.getByRole('link', { name: 'Explore the feed' }).isVisible())
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      const profile = page.getByRole('link', { name: 'View my profile', exact: true }).last()
      const profileURL = await profile.getAttribute('href')
      assert.ok(profileURL)
      await page.reload()
      await profile.waitFor()
      assert.equal(await profile.getAttribute('href'), profileURL)
      assert.deepEqual(cdnRequests, [])
      await context.close()
      console.log(`About verified: ${authorHome ? 'author homepage' : 'normal app'}, ${width}px, ${colorScheme}`)
    }
    for (const layout of ['legacy IndexedDB', 'partitioned IndexedDB', 'legacy Cache API']) {
      const existing = await browser.newContext({ serviceWorkers: 'block' })
      const external = []
      await existing.route('**/*', route => {
        if (new URL(route.request().url()).origin === origin) return route.continue()
        external.push(new URL(route.request().url()).hostname)
        return route.abort()
      })
      await existing.routeWebSocket('**/*', route => route.close())
      const existingKey = await an.gen()
      const database = authorHome ? 'fixture-custom-identity' : 'wiredove-shadcn-preview-archive'
      if (layout === 'legacy Cache API') {
        const fixture = await existing.newPage()
        await fixture.route(origin + '/identity-fixture', route => route.fulfill({
          contentType: 'text/html', body: '<!doctype html><title>Disposable identity</title>',
        }))
        await fixture.goto(origin + '/identity-fixture')
        await fixture.evaluate(async ({ database, existingKey }) => {
          await (await caches.open(database)).put('http://localhost:8000/keypair', new Response(existingKey))
        }, { database, existingKey })
        await fixture.close()
      } else await seedBrowserIdentity(existing, origin, existingKey,
        database + (layout === 'partitioned IndexedDB' ? '-private-v1' : ''))
      const restored = await existing.newPage()
      await restored.goto(origin + appPath)
      const profile = restored.getByRole('link', { name: 'View my profile', exact: true }).last()
      await profile.waitFor()
      assert.equal(await profile.getAttribute('href'), '#' + existingKey.slice(0, 44))
      await restored.reload()
      await profile.waitFor()
      assert.equal(await profile.getAttribute('href'), '#' + existingKey.slice(0, 44))
      assert.ok(!external.includes('esm.sh'))
      await existing.close()
      console.log('Existing identity restored without CDN:', layout, database)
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
