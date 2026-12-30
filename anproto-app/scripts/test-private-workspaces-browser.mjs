import assert from 'node:assert/strict'
import jsQR from 'jsqr'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { privateInbox } from '../../shared/server/private-inbox.js'
import { seedBrowserIdentity } from '../../shared/tests/fixtures/browser-identity.cjs'
import { privateOrder } from '../../shared/server/private-order.js'
import { createNodeServer } from '../../shared/server/node-http.js'

const dir = await mkdtemp(join(tmpdir(), 'private-workspace-ui-'))
const order = privateOrder(dir)
const inbox = privateInbox(dir)
const posts = []
const protocol = createProtocol({ an, yaml })
let delayNextPublication = false
const server = createNodeServer(async (req) => {
  const { pathname } = new URL(req.url)
  if (pathname.startsWith('/api/private-inbox/')) return inbox(req)
  if (pathname.startsWith('/api/private-threads/')) return order(req)
  if (pathname === '/api/application' && req.method === 'POST') {
    const post = await req.json()
    posts.push(post)
    if (delayNextPublication) {
      delayNextPublication = false
      return Response.json({ saved: true, relayed: false, id: post.id })
    }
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
async function scanQr(code) {
  const { pixels, size } = await code.evaluate(svg => {
    const width = svg.viewBox.baseVal.width
    const scale = 6
    const size = width * scale
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const ctx = canvas.getContext('2d')
    ctx.scale(scale, scale)
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, width, width)
    ctx.fillStyle = 'black'
    ctx.fill(new Path2D(svg.querySelector('path').getAttribute('d')))
    return { pixels: Array.from(ctx.getImageData(0, 0, size, size).data), size }
  })
  const result = jsQR(Uint8ClampedArray.from(pixels), size, size)
  assert(result, 'the on-screen QR is scannable')
  return result.data
}

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
})
try {
  for (const width of [1200, 390]) {
    const initialPostCount = posts.length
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
    await page.goto(origin + '/#about')
    await page.getByRole('heading', { name: 'Private messaging with DMLS' }).waitFor()
    await page.getByRole('heading', { name: 'Collaborative messaging' }).waitFor()
    await page.goto(origin)
    const toggle = page.getByRole('banner').getByRole('button', { name: 'Workspaces', exact: true })
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    if (width === 1200) {
      await page.getByRole('button', { name: 'New post', exact: true }).click()
      const composer = page.getByRole('dialog', { name: 'New post' })
      const textbox = composer.getByRole('textbox', { name: 'Message', exact: true })
      await textbox.fill('Autosaved public post')
      await page.keyboard.press('Escape')
      const saved = page.getByRole('button', { name: 'Autosaved public post Only you · Public post', exact: true })
      await saved.click()
      await textbox.waitFor()
      assert.equal(await textbox.inputValue(), 'Autosaved public post')
      await textbox.fill('')
      await page.keyboard.press('Escape')
      await saved.waitFor({ state: 'detached' })
    }
    await page.getByRole('button', { name: 'New message', exact: true }).click()
    await page.getByRole('button', { name: 'New group', exact: true }).click()
    const newGroup = page.getByRole('dialog', { name: 'New group' })
    await newGroup.getByRole('button', { name: 'Start group', exact: true }).click()
    await newGroup.waitFor({ state: 'hidden' })
    await page.getByRole('heading', { name: 'Private group' }).waitFor()
    assert.equal(await page.getByText('Private messages are end-to-end encrypted.', { exact: false }).count(), 0)
    await page.getByRole('button', { name: 'About private messages' }).click()
    await page.getByText('Private messages are end-to-end encrypted.', { exact: false }).waitFor()
    await page.keyboard.press('Escape')
    const send = async (target, text) => {
      await target.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
      await target.getByRole('button', { name: 'Send message' }).click()
      await target.getByText(text, { exact: true }).waitFor()
    }
    await send(page, 'Before the QR request')
    const groupHash = new URL(page.url()).hash
    if (width !== 390) {
      const textbox = page.getByRole('textbox', { name: 'Message', exact: true })
      await textbox.fill('Unsent workspace reply')
      await page.getByRole('link', { name: /Private group.*Unsent draft.*Only you/ }).waitFor()
      await page.reload()
      await textbox.waitFor()
      assert.equal(await textbox.inputValue(), 'Unsent workspace reply')
      await textbox.fill('')
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await page.getByRole('button', { name: 'Archive Private group', exact: true }).click()
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await page.getByRole('button', { name: 'Archive Private group', exact: true }).waitFor()
    }
    assert.equal(await page.getByText('Request to rejoin', { exact: true }).count(), 0)
    await page.getByRole('button', { name: /^Members, / }).click()
    const members = page.getByRole('dialog', { name: 'Members' })
    assert.equal(await members.getByText('Request to rejoin', { exact: true }).count(), 0)
    assert.equal(await page.getByText('Members can read messages sent while they have access.', { exact: true }).count(), 0)
    await members.getByRole('button', { name: 'About conversation members' }).click()
    await page.getByText('Members can read messages sent while they have access.', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await members.waitFor()
    await members.getByRole('button', { name: 'Invite with a code', exact: true }).click()
    const invite = page.getByRole('dialog', { name: 'Invite with a code' })
    const qr = invite.getByRole('img', { name: 'QR code for the share link' })
    await qr.waitFor()
    const link = await scanQr(qr)
    assert(!link.includes(groupHash.slice(9)))
    assert.equal(await invite.getByRole('textbox').count(), 0, 'the invite is QR-only')

    const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' })
    try {
      await guest.route('**/*', r => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
      await guest.routeWebSocket('**/*', r => r.close())
      const guestIdentity = await an.gen()
      const writer = guestIdentity.slice(0, 44)
      await seedBrowserIdentity(guest, origin, guestIdentity)
      const guestPage = await guest.newPage()
      await guestPage.goto(link)
      await guestPage.getByRole('button', { name: 'Request to join' }).click()
      await guestPage.getByRole('status').filter({ hasText: 'Waiting for the owner to approve' }).waitFor()
      const pending = invite.getByRole('list', { name: 'Join requests' })
      await pending.getByText(writer, { exact: true }).waitFor()
      await pending.getByRole('button', { name: 'Approve', exact: true }).click()
      await guestPage.waitForURL(url => url.hash === groupHash)
      await guestPage.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
      assert.equal(await guestPage.getByText('Before the QR request', { exact: true }).count(), 0)
      await page.keyboard.press('Escape')
      await invite.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await members.waitFor({ state: 'hidden' })
      await send(page, 'After QR approval')
      await guestPage.getByText('After QR approval', { exact: true }).waitFor()

      if (width === 1200) {
        await send(page, 'Long conversation history\n' + 'Earlier line\n'.repeat(75))
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
        await page.getByRole('button', { name: 'New draft', exact: true }).click()
        await page.getByRole('heading', { name: 'Personal draft', exact: true }).waitFor()
        await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Autosaved note')
        const note = page.getByRole('link', { name: 'Autosaved note Only you', exact: true })
        await note.waitFor()
        const group = page.locator(`a[href="${groupHash}"]`)
        await group.click()
        await page.getByText('After QR approval', { exact: true }).waitFor()
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.waitForFunction(() => window.scrollY === 0)
        await send(guestPage, 'New reply while reading history')
        await page.getByRole('button', { name: '↓ 1 new message', exact: true }).waitFor()
        assert.equal(await page.evaluate(() => window.scrollY), 0)
        assert.equal(await note.evaluate(element => element.closest('li').previousElementSibling.querySelector('a').hash), groupHash)
        await page.getByRole('button', { name: '↓ 1 new message', exact: true }).click()
        async function chooseWriter(title, action) {
          const picker = page.getByRole('dialog', { name: title })
          await picker.getByRole('textbox', { name: 'Search people' }).fill(writer)
          await picker.getByRole('list', { name: 'People' }).getByRole('button').click()
          await picker.getByRole('button', { name: action, exact: true }).click()
          await picker.waitFor({ state: 'hidden' })
        }
        const card = page.getByRole('article').filter({ hasText: 'After QR approval' })
        await card.getByRole('button', { name: 'More private message actions' }).click()
        await page.getByRole('menuitem', { name: 'Manage writers' }).click()
        await chooseWriter('Manage writers', 'Save')
        assert.equal(await card.getByRole('button', { name: 'Edit history', exact: true }).count(), 0)
        assert.equal(await card.locator('[data-slot="card-title"]').getByText('Contributors:', { exact: false }).count(), 0)
        const guestCard = guestPage.getByRole('article').filter({ hasText: 'After QR approval' })
        await guestCard.getByRole('button', { name: 'More private message actions' }).click()
        await guestPage.getByRole('menuitem', { name: 'Edit', exact: true }).click()
        await guestPage.getByRole('textbox', { name: 'Edit private message' }).fill('Revised by the invited writer')
        await guestPage.getByRole('button', { name: 'Save', exact: true }).click()
        const revised = page.getByRole('article').filter({ hasText: 'Revised by the invited writer' })
        await revised.locator('[data-slot="card-title"]').getByText('Contributors:', { exact: false }).waitFor()
        await revised.getByRole('button', { name: 'Edit history', exact: true }).click()
        const history = page.getByRole('dialog', { name: 'Edit history' })
        await history.getByRole('listitem').filter({ hasText: 'Original' }).getByText('After QR approval', { exact: true }).waitFor()
        await page.keyboard.press('Escape')
        const writerAction = page.getByRole('button', { name: 'Add writers', exact: true })
        assert.equal(await writerAction.innerText(), '')
        assert.equal(await writerAction.locator('svg').count(), 1)
        await writerAction.click()
        await chooseWriter('Add writers', 'Done')
        await send(page, 'Shared private message at creation')
        const newCard = guestPage.getByRole('article').filter({ hasText: 'Shared private message at creation' })
        assert.equal(await newCard.locator('[data-slot="card-title"]').getByText('Contributors:', { exact: false }).count(), 0)
        await newCard.getByRole('button', { name: 'More private message actions' }).click()
        await guestPage.getByRole('menuitem', { name: 'Edit', exact: true }).waitFor()
        await guestPage.keyboard.press('Escape')

        await revised.getByRole('button', { name: 'More private message actions' }).click()
        await page.getByRole('menuitem', { name: 'Prepare to publish' }).click()
        await page.getByRole('button', { name: 'Request sign-off', exact: true }).click()
        const ownerReview = page.getByRole('dialog', { name: 'Publication review' })
        await ownerReview.getByText(/Awaiting sign-off/).waitFor()
        assert.equal(await ownerReview.getByRole('button', { name: 'Publish to feed' }).count(), 0)
        assert.equal(posts.length, initialPostCount)
        await guestPage.getByRole('button', { name: 'Publication review', exact: true }).click()
        const guestReview = guestPage.getByRole('dialog', { name: 'Publication review' })
        await guestReview.getByText('Revised by the invited writer', { exact: true }).waitFor()
        await guestReview.getByRole('button', { name: 'Approve for publication' }).click()
        await ownerReview.getByRole('button', { name: 'Publish to feed' }).click()
        await page.getByRole('dialog', { name: 'Published' }).getByRole('link', { name: 'View public post' }).waitFor()
        assert.equal(posts.length, initialPostCount + 1)
        const publicRecord = posts.at(-1)
        const publicPost = await protocol.verify(publicRecord.signature, publicRecord.content)
        assert.equal(publicPost.author, ownerIdentity.slice(0, 44))
        assert.equal(publicPost.parsed.body.trim(), 'Revised by the invited writer')
        assert.deepEqual(publicPost.parsed.credits.map(credit => credit.author), [writer])
        for (const field of ['edit', 'editBase', 'writerGrant', 'writers', 'reply', 'target', 'approvals', 'proposal']) {
          assert.equal(publicPost.parsed[field], undefined, field)
        }
        assert(!publicRecord.content.includes(groupHash.slice(9)))
        assert(!publicRecord.content.includes('After QR approval'))
        await page.keyboard.press('Escape')
        await revised.getByRole('link', { name: 'Published post' }).waitFor()
        await guestPage.getByRole('dialog', { name: 'Published' }).getByRole('link', { name: 'View public post' }).waitFor()

      }
    } finally {
      await guest.close()
    }
    if (width === 390) {
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await page.getByRole('button', { name: 'New draft', exact: true }).click()
      await page.getByRole('heading', { name: 'Personal draft', exact: true }).waitFor()
      await send(page, 'Solo draft first version')
      const edit = async (from, to) => {
        const card = page.getByRole('article').filter({ hasText: from })
        await card.getByRole('button', { name: 'More private message actions' }).click()
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
        await page.getByRole('textbox', { name: 'Edit private message' }).fill(to)
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.getByText(to, { exact: true }).waitFor()
      }
      await edit('Solo draft first version', 'Solo draft second version')
      await edit('Solo draft second version', 'Solo draft final copy')
      assert.equal(posts.length, initialPostCount)
      const card = page.getByRole('article').filter({ hasText: 'Solo draft final copy' })
      await card.getByRole('button', { name: 'More private message actions' }).click()
      await page.getByRole('menuitem', { name: 'Prepare to publish' }).click()
      const soloReview = page.getByRole('dialog', { name: 'Prepare to publish' })
      assert.equal(await soloReview.getByRole('button', { name: 'Request sign-off' }).count(), 0)
      delayNextPublication = true
      await soloReview.getByRole('button', { name: 'Publish to feed' }).click()
      await page.getByRole('button', { name: 'Retry publication' }).waitFor()
      await page.keyboard.press('Escape')
      await page.reload()
      const reopened = page.getByRole('article').filter({ hasText: 'Solo draft final copy' })
      await reopened.getByRole('button', { name: 'More private message actions' }).click()
      await page.getByRole('menuitem', { name: /Publication review|Prepare to publish/i }).click()
      await page.getByRole('button', { name: 'Retry publication' }).click()
      await page.getByRole('dialog', { name: 'Published' }).getByRole('link', { name: 'View public post' }).waitFor()
      assert.equal(posts.length, initialPostCount + 2)
      const [queued, retried] = posts.slice(initialPostCount)
      assert.deepEqual(queued, retried)
      const publicPost = await protocol.verify(retried.signature, retried.content)
      assert.equal(publicPost.parsed.body.trim(), 'Solo draft final copy')
      assert.equal(publicPost.parsed.credits, undefined)
      assert.equal(publicPost.parsed.edit, undefined)
    }
    await context.close()
  }
  console.log('Workspaces drafts, archive undo, live ordering, and desktop and mobile private messaging passed.')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
}
