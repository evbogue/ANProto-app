import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { an } from '../../shared/vendor/anproto/an.js'
import { privateOrder } from '../../shared/server/private-order.js'
import { createNodeServer } from '../../shared/server/node-http.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'

const dir = await mkdtemp(join(tmpdir(), 'private-workspace-ui-'))
const order = privateOrder(dir)
const posts = []
let failPublication = false
const server = createNodeServer(async (req) => {
  const { pathname } = new URL(req.url)
  if (pathname.startsWith('/api/private-threads/')) return order(req)
  if (pathname === '/api/application' && req.method === 'POST') {
    const post = await req.json()
    posts.push(post)
    return Response.json({ saved: true, relayed: !failPublication, id: post.id })
  }
  if (pathname === '/api/application') return Response.json({ records: [] })
  if (pathname === '/records/sync') return Response.json({ records: [], ids: [], more: false })
  const path = pathname === '/' ? '/index.html' : pathname
  if (pathname === '/' || pathname.startsWith('/assets/')) {
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html' }[extname(path)]
    return new Response(await readFile('anproto-app/dist' + path), {
      headers: { 'content-type': type || 'application/octet-stream' },
    })
  }
  return new Response(null, { status: 404 })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const agentIdentity = await an.gen()
const agentPath = join(dir, 'identity.json')
await writeFile(
  agentPath,
  JSON.stringify({ keypair: agentIdentity, publicKey: agentIdentity.slice(0, 44) }),
  { mode: 0o600 },
)
async function agent(command) {
  const child = spawn(process.execPath, [
    'anproto-app/scripts/private-workspace-agent.mjs',
    origin,
    join(dir, 'agent'),
    agentPath,
  ])
  let output = '',
    error = ''
  child.stdout.on('data', (chunk) => {
    output += chunk
  })
  child.stderr.on('data', (chunk) => {
    error += chunk
  })
  child.stdin.end(JSON.stringify(command))
  const [code] = await once(child, 'close')
  assert.equal(code, 0, error)
  return JSON.parse(output)
}
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
})
try {
  for (const width of [1200, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 880 }, serviceWorkers: 'block' })
    await context.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
    await context.routeWebSocket('**/*', (r) => r.close())
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => console.error(e.message))
    await page.goto(origin)
    const ownerIdentity = await an.gen()
    await page.evaluate(
      (keypair) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('wiredove-shadcn-preview-archive-private-v1', 1)
          req.onupgradeneeded = () => req.result.createObjectStore('kv')
          req.onsuccess = () => {
            const db = req.result,
              tx = db.transaction('kv', 'readwrite')
            tx.objectStore('kv').put(keypair, 'keypair')
            tx.oncomplete = () => {
              db.close()
              resolve()
            }
            tx.onerror = () => reject(tx.error)
          }
        }),
      ownerIdentity,
    )
    await page.reload()
    const toggle = page.getByRole('button', { name: 'Workspaces', exact: true })
    await toggle.click()
    await page.getByRole('button', { name: 'New shared draft', exact: true }).waitFor()
    await toggle.click()
    await toggle.click()
    await page.getByRole('button', { name: 'New conversation', exact: true }).click()
    await page.getByRole('button', { name: 'Start empty and invite by hand' }).click()
    await page.getByRole('heading', { name: 'Private conversation' }).waitFor()
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('local private reply')
    await page.getByRole('button', { name: 'Send message' }).click()
    await page.getByText('local private reply', { exact: true }).waitFor()
    if (width === 1200) {
      const request = await agent({ action: 'request' })
      await page.getByRole('button', { name: /^Members, / }).click()
      await page.getByText('Invite with a code', { exact: true }).click()
      await page.getByLabel('Invitee ANProto public key').fill(request.author)
      await page.getByLabel('Invitee’s join request').fill(request.offer)
      await page.getByRole('button', { name: 'Create invitation' }).click()
      const ticket = await page.getByLabel('Send this invitation to the recipient').inputValue()
      await page.keyboard.press('Escape')
      const joined = await agent({ action: 'join', owner: ownerIdentity.slice(0, 44), ticket })
      assert.equal(joined.model.messages.length, 0)
      await agent({ action: 'send', thread: joined.thread, event: { type: 'message', text: 'agent reply' } })
      await page.getByText('agent reply', { exact: true }).waitFor()
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill('reply to agent')
      await page.getByRole('button', { name: 'Send message' }).click()
      await page.getByText('reply to agent', { exact: true }).waitFor()
      const read = await agent({ action: 'read', thread: joined.thread })
      assert.equal(read.model.messages.at(-1).text, 'reply to agent')
    }
    if (width < 768) await toggle.click()
    await page.getByRole('button', { name: 'New shared draft', exact: true }).click()
    await page.getByRole('button', { name: 'Start empty and invite by hand' }).click()
    await page.getByRole('heading', { name: 'Shared draft' }).waitFor()
    await page.getByLabel('Draft text').fill('selected text only')
    await page.getByRole('button', { name: 'Save revision' }).click()
    await page.getByText('selected text only', { exact: true }).waitFor()
    assert.equal(posts.length, 0)
    await page.getByRole('button', { name: 'Preview public post' }).click()
    failPublication = true
    await page.getByRole('button', { name: 'Publish post' }).click()
    await page.getByRole('button', { name: 'Retry signed post' }).waitFor()
    failPublication = false
    await page.getByRole('button', { name: 'Retry signed post' }).click()
    await page.getByText(/^Published post /).waitFor()
    assert.equal(posts.length, 2)
    assert.deepEqual(posts[0], posts[1])
    const parsed = await yaml.parse(posts[0].content)
    assert.equal(parsed.body, 'selected text only')
    assert.ok(!Object.keys(parsed).some((k) => /thread|member|revision/.test(k)))
    posts.length = 0
    await context.close()
  }
  console.log('Desktop and mobile creation, private messages and retry-safe publication passed.')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
}
