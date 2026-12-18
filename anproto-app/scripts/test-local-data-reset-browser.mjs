// Build the app first, then run this script from the repository root.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'

const dist = new URL('../dist/', import.meta.url)
const html = await readFile(new URL('index.html', dist), 'utf8')
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname
  if (path.startsWith('/assets/') && path.endsWith('.js')) {
    try {
      const asset = await readFile(new URL('.' + path, dist))
      response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(asset)
    } catch {
      response.writeHead(404).end()
    }
  } else {
    const page = path === '/reset'
      ? html.replace('</head>', '<meta name="apds-browser-database" content="wiredovedbversion1"></head>')
      : '<!doctype html><title>Reset fixture</title>'
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(page)
  }
}).listen(0, '127.0.0.1')
await once(server, 'listening')

let browser
try {
  browser = await chromium.launch({ channel: process.env.CHROMIUM_CHANNEL || undefined })
  const page = await browser.newPage()
  const origin = 'http://127.0.0.1:' + server.address().port
  await page.goto(origin)
  await page.evaluate(async () => {
    for (const name of ['wiredovedbversion1', 'wiredovedbversion1-private-v1', 'wiredove-shadcn-preview-archive', 'unrelated']) {
      await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1)
        request.onupgradeneeded = () => request.result.createObjectStore('kv').put('test keypair', 'keypair')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          request.result.close()
          resolve()
        }
      })
      await (await caches.open(name)).put('http://localhost:8000/keypair', new Response('test keypair'))
    }
    sessionStorage.setItem('wiredove-shadcn:reset-requested', 'yes')
  })
  // Pause normal startup after the reset so a database reopen cannot mask deletion.
  await page.route('**/assets/App-*.js', route => route.abort())
  const normalStartup = page.waitForRequest('**/assets/App-*.js')
  await page.goto(origin + '/reset')
  await normalStartup
  const remaining = await page.evaluate(async () => ({
    databases: (await indexedDB.databases()).map(db => db.name),
    caches: await caches.keys(),
  }))
  assert.deepEqual(remaining, { databases: ['unrelated'], caches: ['unrelated'] })
  console.log('Verified that browser reset deletes the configured and default identity databases.')
} finally {
  await browser?.close()
  server.close()
}
