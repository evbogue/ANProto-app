// Build first, then run from the repository root:
// PLAYWRIGHT_CHROMIUM_EXECUTABLE=/path/to/chromium node anproto-app/scripts/test-reset-browser.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'

const prefix = 'wiredove-shadcn-preview-archive'
const resetKey = 'wiredove-shadcn:reset-requested'
const names = [prefix, prefix + ':application', prefix + ':feed', prefix + ':verified-site-records-v1',
  prefix + ':verified-head-records-v1', prefix + '-private-v1', prefix + ':future-v2',
  'wiredove-shadcn-preview-hosted:gateway-feed', 'wiredove-shadcn-background-sync-v1',
  'wiredove-shadcn-legacy-media', 'wiredove-shadcn-peer-records-hosted']
const dist = resolve('anproto-app/dist')
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' }
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname
  if (path === '/fixture') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Reset fixture</title>')
  try {
    const file = path === '/' ? 'index.html' : path.slice(1)
    const body = await readFile(resolve(dist, file))
    res.writeHead(200, { 'Content-Type': types[file.split('.').pop()] || 'application/octet-stream' }).end(body)
  } catch { res.writeHead(404).end() }
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  for (const blocked of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, serviceWorkers: 'block' })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await context.routeWebSocket('**/*', route => route.close())
    await context.route(/^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/, route => route.fulfill({
      contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
      body: 'export const apds = { start: async () => {}, pubkey: async () => null, getOpenedLog: async () => [], getHashLog: async () => [], query: async () => [], get: async () => null };',
    }))
    const page = await context.newPage()
    await page.goto(origin + '/fixture')
    await page.evaluate(async names => {
      for (const name of [...names, 'unrelated-app']) {
        await new Promise((resolve, reject) => {
          const request = indexedDB.open(name, 1)
          request.onupgradeneeded = () => {
            request.result.createObjectStore(name === 'wiredove-shadcn-legacy-media' ? 'blobs' : name === 'unrelated-app' || name === names[0] || name.endsWith('-private-v1') ? 'kv' : 'state').put('seeded', 'old')
          }
          request.onsuccess = () => { request.result.close(); resolve() }
          request.onerror = () => reject(request.error)
        })
        await (await caches.open(name)).put('/fixture', new Response('old'))
      }
      localStorage.setItem('wiredove-shadcn:theme', 'dark')
      sessionStorage.setItem('wiredove-shadcn:session', 'old')
      localStorage.setItem('other', 'keep')
      document.cookie = 'anproto-app=1; Path=/'
    }, names)
    let holder
    if (blocked) {
      holder = await context.newPage()
      await holder.goto(origin + '/fixture')
      await holder.evaluate(name => new Promise((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => { window.held = request.result; resolve() }
        request.onerror = () => reject(request.error)
      }), prefix)
    }
    // Freeze fresh sync at the final navigation, so we can inspect the actual
    // reset boundary before the app recreates empty DBs and downloads new posts.
    let navigations = 0
    await page.route(origin + '/', route => {
      if (route.request().isNavigationRequest() && ++navigations === 3)
        return route.fulfill({ contentType: 'text/html', body: '<h1>Reset finished</h1>' })
      return route.continue()
    })
    await page.goto(origin + '/')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('button', { name: 'Delete local data' }).click()
    await page.getByRole('button', { name: 'Confirm deletion' }).click()
    if (blocked) {
      await page.getByRole('alert').filter({ hasText: 'Close other ANProto' }).waitFor({ timeout: 18000 })
      assert.equal(await page.evaluate(key => sessionStorage.getItem(key), resetKey), 'yes')
      await holder.close()
      await page.getByRole('button', { name: 'Retry reset' }).click()
    }
    await page.getByRole('heading', { name: 'Reset finished' }).waitFor({ timeout: 18000 })
    const result = await page.evaluate(async key => ({
      dbs: (await indexedDB.databases()).map(db => db.name).sort(),
      caches: (await caches.keys()).sort(),
      reset: sessionStorage.getItem(key), session: sessionStorage.getItem('wiredove-shadcn:session'),
      theme: localStorage.getItem('wiredove-shadcn:theme'), other: localStorage.getItem('other'),
      cookie: document.cookie,
    }), resetKey)
    assert.deepEqual(result.dbs, ['unrelated-app'])
    assert.deepEqual(result.caches, ['unrelated-app'])
    assert.equal(result.reset, null)
    assert.equal(result.session, null)
    assert.equal(result.theme, null)
    assert.equal(result.other, 'keep')
    assert.ok(!result.cookie.includes('anproto-app='))
    await page.reload()
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
    console.log(blocked ? 'Blocked reset recovers after closing the other tab' : 'Settings reset clears all seeded data and returns signed out')
    await context.close()
  }
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
