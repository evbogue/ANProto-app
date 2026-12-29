import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { an } from '../../shared/vendor/anproto/an.js'
import { privateInbox } from '../../shared/server/private-inbox.js'
import { seedBrowserIdentity } from '../../shared/tests/fixtures/browser-identity.cjs'
import { privateOrder } from '../../shared/server/private-order.js'
import { createNodeServer } from '../../shared/server/node-http.js'

const dir = await mkdtemp(join(tmpdir(), 'private-workspace-ui-'))
const order = privateOrder(dir)
const inbox = privateInbox(dir)
const posts = []
const server = createNodeServer(async (req) => {
  const { pathname } = new URL(req.url)
  if (pathname.startsWith('/api/private-inbox/')) return inbox(req)
  if (pathname.startsWith('/api/private-threads/')) return order(req)
  if (pathname === '/api/application' && req.method === 'POST') {
    const post = await req.json()
    posts.push(post)
    return Response.json({ saved: true, relayed: true, id: post.id })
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
    const toggle = page.getByRole('banner').getByRole('button', { name: 'Messages', exact: true })
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await page.getByRole('button', { name: 'New message', exact: true }).click()
    await page.getByRole('button', { name: 'Start empty and invite by hand' }).click()
    await page.getByRole('heading', { name: 'Private conversation' }).waitFor()
    assert.equal(await page.getByRole('button', { name: /^(Conversation|Add draft|New shared draft)$/ }).count(), 0)
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('local private reply')
    await page.getByRole('button', { name: 'Send message' }).click()
    await page.getByText('local private reply', { exact: true }).waitFor()
    if (width === 1200) {
      const request = await agent({ action: 'request' })
      assert.equal(await page.getByText('Request to rejoin', { exact: true }).count(), 0)
      await page.getByRole('button', { name: /^Members, / }).click()
      assert.equal(await page.getByRole('dialog', { name: 'Members' }).getByText('Request to rejoin', { exact: true }).count(), 0)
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
      const original = read.model.messages.at(-1)
      const card = page.getByRole('article').filter({ hasText: 'reply to agent' })
      await card.getByRole('button', { name: 'More private message actions' }).click()
      await page.getByRole('menuitem', { name: 'Manage writers' }).click()
      const chooseWriter = async (title, action) => {
        const picker = page.getByRole('dialog', { name: title })
        await picker.getByRole('textbox', { name: 'Search people' }).fill(request.author)
        await picker.getByRole('list', { name: 'People' }).getByRole('button').click()
        await picker.getByRole('button', { name: action, exact: true }).click()
        await picker.waitFor({ state: 'hidden' })
      }
      await chooseWriter('Manage writers', 'Save')
      await card.locator('span').filter({hasText: /^ with |^with /}).first().waitFor()
      assert.equal(await card.getByRole('button', { name: 'Edit history', exact: true }).count(), 0, 'Adding writers leaves the text unedited')
      const granted = await agent({ action: 'read', thread: joined.thread })
      const grant = granted.model.revisions[original.id].at(-1)
      assert.deepEqual(grant.writers, [request.author])
      await agent({ action: 'send', thread: joined.thread, event: {
        type: 'message-revision', target: original.id, editBase: grant.id, writerGrant: grant.id,
        text: 'private text revised by writer',
      } })
      const revised = page.locator('#private-' + original.id)
      await revised.getByText('private text revised by writer', { exact: true }).waitFor()
      await revised.getByRole('button', { name: 'Edit history', exact: true }).click()
      const history = page.getByRole('dialog', { name: 'Edit history' })
      await history.getByRole('listitem').filter({ hasText: 'Original' }).getByText('reply to agent', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await revised.getByRole('button', { name: 'More private message actions' }).click()
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
      await revised.getByRole('textbox', { name: 'Edit private message' }).fill('edited inline by the author')
      await revised.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByText('edited inline by the author', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Add writers', exact: true }).click()
      await chooseWriter('Add writers', 'Done')
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill('shared private message at creation')
      await page.getByRole('button', { name: 'Send message' }).click()
      await page.getByText('shared private message at creation', { exact: true }).waitFor()
      const readInitial = await agent({ action: 'read', thread: joined.thread })
      assert.deepEqual(readInitial.model.messages.at(-1).writers, [request.author])

      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await page.getByRole('button', { name: 'New message', exact: true }).click()
      await page.getByRole('button', { name: 'New group', exact: true }).click()
      const newGroup = page.getByRole('dialog', { name: 'New group' })
      await newGroup.getByRole('textbox', { name: 'Search people' }).fill(request.author)
      await newGroup.getByRole('list', { name: 'People' }).getByRole('button').click()
      await newGroup.getByRole('button', { name: 'Start group', exact: true }).click()
      await newGroup.waitFor({ state: 'hidden' })
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Before the QR request')
      await page.getByRole('button', { name: 'Send message' }).click()
      await page.getByText('Before the QR request', { exact: true }).waitFor()
      const groupHash = new URL(page.url()).hash
      await page.getByRole('button', { name: /^Members, / }).click()
      const groupMembers = page.getByRole('dialog', { name: 'Members' })
      await groupMembers.getByText('Join QR code', { exact: true }).click()
      await groupMembers.getByRole('button', { name: 'Create join QR code' }).click()
      await groupMembers.getByRole('img', { name: 'QR code for the share link' }).waitFor()
      const link = await groupMembers.getByRole('textbox', { name: 'Join link' }).inputValue()
      assert(!link.includes(groupHash.slice(9)), 'The QR does not expose the group ID')
      const guest = await browser.newContext({ serviceWorkers: 'block' })
      try {
        await guest.route('**/*', r => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
        await guest.routeWebSocket('**/*', r => r.close())
        const guestIdentity = await an.gen()
        await seedBrowserIdentity(guest, origin, guestIdentity)
        const guestPage = await guest.newPage()
        await guestPage.goto(link)
        await guestPage.getByRole('button', { name: 'Request to join' }).click()
        await guestPage.getByRole('status').filter({ hasText: 'Waiting for the owner to approve' }).waitFor()
        assert.equal(await guestPage.getByText('Before the QR request', { exact: true }).count(), 0)
        const pending = groupMembers.getByRole('list', { name: 'Join requests' })
        await pending.getByText(guestIdentity.slice(0, 44), { exact: true }).waitFor()
        await pending.getByRole('button', { name: 'Approve', exact: true }).click()
        await guestPage.waitForURL(url => url.hash === groupHash)
        await guestPage.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
        assert.equal(await guestPage.getByText('Before the QR request', { exact: true }).count(), 0)
        await page.keyboard.press('Escape')
        await page.getByRole('textbox', { name: 'Message', exact: true }).fill('After QR approval')
        await page.getByRole('button', { name: 'Send message' }).click()
        await guestPage.getByText('After QR approval', { exact: true }).waitFor()
      } finally {
        await guest.close()
      }


    }
    assert.equal(posts.length, 0, 'nothing private is posted')
    await context.close()
  }
  console.log('Desktop and mobile private messages, code invitations and QR approval passed.')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
}
