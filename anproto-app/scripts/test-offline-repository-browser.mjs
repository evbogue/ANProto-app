// Build the application, then run this from the repository root.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { waitForOfflineShell } from './wait-in-page.mjs'

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  if (pathname === '/' || pathname === '/post-notifications.js' || pathname === '/media-stream.js' || pathname.startsWith('/assets/')) {
    const file = pathname === '/' ? '/index.html' : pathname
    const bytes = await readFile('anproto-app/dist' + file).catch(() => null)
    if (bytes) {
      const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[extname(file)]
      response.writeHead(200, { 'Content-Type': type || 'application/octet-stream' })
      return response.end(bytes)
    }
  }
  if (pathname === '/records/sync') {
    response.writeHead(200, { 'Content-Type': 'application/json' })
    return response.end(JSON.stringify({ ids: [], records: [], more: false, reset: false, cursor: '0:0' }))
  }
  response.writeHead(404).end()
})
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port + '/')
  await waitForOfflineShell(page)
  await page.reload()
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller))
  await context.setOffline(true)
  await page.evaluate(() => { location.hash = '#workspace/git/' + 'A'.repeat(43) })
  await page.reload()
  await page.getByText('We couldn’t find the Git data for this repository.', { exact: true }).waitFor()
  assert.ok(await page.getByRole('region', { name: 'Repository' }).isVisible())
  console.log('Offline feed shell loads the Git viewer for an unknown repository.')
} finally {
  await browser?.close()
  await new Promise(resolve => server.close(resolve))
}
