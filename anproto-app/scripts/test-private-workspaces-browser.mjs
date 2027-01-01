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
import { createAndFsMediaService } from '../../shared/andfs_media_server.js'

const dir = await mkdtemp(join(tmpdir(), 'private-workspace-ui-'))
const order = privateOrder(dir)
const inbox = privateInbox(dir)
const posts = []
const blocks = new Map()
const uploadManifests = []
let rejectChunk = false
const mediaService = await createAndFsMediaService({
  dataDir: join(dir, 'media'), minFreeBytes: 0, apdsOrigin: 'http://relay.test',
  async fetchImpl(url, options) {
    if (url.pathname === '/andfs/media' && !options.method) return Response.json([])
    if (!url.pathname.startsWith('/andfs/blocks/')) return new Response(null, { status: 404 })
    const id = url.pathname.split('/').at(-1)
    if (options.method === 'PUT') {
      blocks.set(id, options.body)
      return new Response(null, { status: 204 })
    }
    const bytes = blocks.get(id)
    return new Response(bytes ?? null, { status: bytes ? 200 : 404 })
  },
})
const protocol = createProtocol({ an, yaml })
const server = createNodeServer(async (req) => {
  const { pathname } = new URL(req.url)
  if (pathname.startsWith('/api/private-inbox/')) return inbox(req)
  if (pathname.startsWith('/api/private-threads/')) return order(req)
  if (pathname.startsWith('/api/media') || pathname.startsWith('/blobs/')) {
    if (pathname === '/api/media/chunks' && req.method === 'POST') {
      uploadManifests.push(JSON.parse(req.headers.get('X-ANProto-Content')))
    }
    if (rejectChunk && req.method === 'PUT') {
      rejectChunk = false
      return Response.json({ error: 'Fixture interrupted the upload' }, { status: 507 })
    }
    return (await mediaService.handleRequest(req)) ?? new Response(null, { status: 404 })
  }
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
  for (const width of process.argv.includes('--mobile') ? [390] : process.argv.includes('--desktop') ? [1200] : [1200, 390]) {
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
      await composer.locator('input[type=file]').setInputFiles({
        name: 'draft-photo.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA4sAAAAASUVORK5CYII=', 'base64'),
      })
      await composer.getByRole('button', { name: 'Remove draft-photo.png' }).waitFor()
      const savedBody = await textbox.inputValue()
      assert.match(savedBody, /^Autosaved public post\n+\[draft-photo\.png\]\(attachment:/)
      await page.keyboard.press('Escape')
      const saved = page.getByRole('button', { name: 'Autosaved public post Only you', exact: true })
      await saved.click()
      await textbox.waitFor()
      assert.equal(await textbox.inputValue(), savedBody)
      await page.keyboard.press('Escape')
      const sibling = await browser.newContext({ serviceWorkers: 'block' })
      try {
        await sibling.route('**/*', r => r.request().url().startsWith(origin) ? r.continue() : r.abort())
        await sibling.routeWebSocket('**/*', r => r.close())
        await seedBrowserIdentity(sibling, origin, ownerIdentity)
        const other = await sibling.newPage()
        await other.goto(origin)
        await other.getByRole('banner').getByRole('button', { name: 'Workspaces', exact: true }).click()
        const synced = other.getByRole('button', { name: 'Autosaved public post Only you', exact: true })
        await synced.waitFor({ timeout: 45000 })
        await synced.click()
        await other.getByRole('dialog', { name: 'New post' }).getByRole('button', { name: 'Remove draft-photo.png' }).waitFor()
        const syncedEditor = other.getByRole('textbox', { name: 'Message', exact: true }).last()
        assert.equal(await syncedEditor.inputValue(), savedBody)
        await syncedEditor.fill(savedBody.replace('Autosaved public post', 'Edited on the second device'))
        await other.keyboard.press('Escape')
        await page.getByRole('button', { name: 'Edited on the second device Only you', exact: true }).waitFor({ timeout: 25000 })
        const remove = other.getByRole('button', { name: 'Delete draft: Edited on the second device', exact: true })
        const open = other.getByRole('button', { name: 'Edited on the second device Only you', exact: true })
        await remove.waitFor()
        const row = await open.boundingBox()
        const icon = await remove.boundingBox()
        assert.ok(icon.x >= row.x + row.width && Math.abs(icon.y + icon.height / 2 - row.y - row.height / 2) < 2)
        await remove.click()
        await open.waitFor({ state: 'hidden' })
        assert.equal(await other.getByRole('dialog', { name: 'New post' }).count(), 0)
        await page.getByRole('button', { name: /^Archived \(1\)$/ }).waitFor({ timeout: 25000 })
        await page.getByRole('button', { name: /^Archived \(1\)$/ }).click()
        await page.getByRole('button', { name: 'Edited on the second device Deleted', exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: /^Delete draft:/ }).count(), 0)
        await page.getByRole('button', { name: 'Back to recent', exact: true }).click()
      } finally {
        await sibling.close()
      }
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
    await page.getByRole('button', { name: 'Open distraction-free writing' }).click()
    const writing = page.getByRole('dialog', { name: 'Distraction-free writing' })
    await writing.getByRole('textbox', { name: 'Message', exact: true }).fill('Before the QR request')
    await writing.getByRole('button', { name: 'Preview', exact: true }).click()
    await writing.getByRole('button', { name: 'Send message', exact: true }).click()
    await writing.waitFor({ state: 'hidden' })
    await page.getByText('Before the QR request', { exact: true }).waitFor()
    const groupHash = new URL(page.url()).hash
    if (width !== 390) {
      const textbox = page.getByRole('textbox', { name: 'Message', exact: true })
      await page.getByRole('button', { name: 'Open distraction-free writing' }).click()
      const writing = page.getByRole('dialog', { name: 'Distraction-free writing' })
      const focusedEditor = writing.getByRole('textbox', { name: 'Message', exact: true })
      await focusedEditor.fill('Unsent workspace reply')
      await focusedEditor.press('End')
      await focusedEditor.press('Enter')
      await focusedEditor.press('A')
      assert.equal(await focusedEditor.inputValue(), 'Unsent workspace reply\nA')
      await writing.getByRole('button', { name: 'Preview', exact: true }).click()
      await writing.getByRole('region', { name: 'Draft preview' }).getByText('Unsent workspace reply', { exact: false }).first().waitFor()
      await writing.getByRole('button', { name: 'Return to composer' }).click()
      assert.equal(await textbox.inputValue(), 'Unsent workspace reply\nA')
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
    assert.equal(await page.getByText('Members can read the conversation from the first message.', { exact: true }).count(), 0)
    await members.getByRole('button', { name: 'About conversation members' }).click()
    await page.getByText('Members can read the conversation from the first message.', { exact: true }).waitFor()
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
      assert.equal(await guestPage.getByText('Before the QR request', { exact: true }).count(), 1)
      await page.keyboard.press('Escape')
      await invite.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await members.waitFor({ state: 'hidden' })
      await send(page, 'After QR approval')
      await guestPage.getByText('After QR approval', { exact: true }).waitFor()

      if (width === 1200) {
        const photo = {
          name: 'private-fixture.png', mimeType: 'image/png', buffer: Buffer.alloc(3 * 1024 * 1024),
        }
        Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXGQAAAAASUVORK5CYII=', 'base64').copy(photo.buffer)
        await page.getByRole('button', { name: 'Open distraction-free writing' }).click()
        const attachmentWriting = page.getByRole('dialog', { name: 'Distraction-free writing' })
        const chooser = page.waitForEvent('filechooser')
        await attachmentWriting.getByRole('button', { name: 'Attach media' }).click()
        await (await chooser).setFiles(photo)
        await attachmentWriting.getByRole('textbox', { name: 'Alt text for photo 1' }).fill('Private fixture photo')
        await attachmentWriting.getByRole('button', { name: 'Return to composer' }).click()
        await page.reload()
        await page.getByRole('button', { name: 'Remove private-fixture.png' }).waitFor()
        await page.getByRole('button', { name: 'Open distraction-free writing' }).click()
        await attachmentWriting.getByRole('button', { name: 'Preview', exact: true }).click()
        await attachmentWriting.getByRole('img', { name: 'Private fixture photo' }).waitFor()
        rejectChunk = true
        const sendAttachment = attachmentWriting.getByRole('button', { name: 'Send message' })
        await sendAttachment.click()
        await attachmentWriting.getByRole('alert').getByText('Fixture interrupted the upload').waitFor()
        const relayWrite = page.waitForRequest(req => req.method() === 'POST' &&
          new URL(req.url()).pathname.startsWith('/api/private-threads/') &&
          req.postData()?.includes('"envelope"') && req.postData().length < 8000, { timeout: 15000 })
        await sendAttachment.click()
        const payload = (await relayWrite).postData()
        assert.ok(!payload.includes(photo.name))
        await attachmentWriting.waitFor({ state: 'hidden' })
        assert.ok(uploadManifests.length >= 2)
        assert.equal(new Set(uploadManifests.map(row => row.andfs)).size, 1)
        const authorization = uploadManifests[0]
        assert.equal(authorization.mime, 'application/octet-stream')
        assert.ok(authorization.media_size > photo.buffer.length)
        assert.deepEqual(Object.keys(authorization).sort(), ['action', 'andfs', 'media_size', 'mime'])
        const manifest = JSON.parse(Buffer.from(blocks.get(authorization.andfs)).toString())
        assert.ok(manifest.chunks.length > 1)
        assert.notDeepEqual(Buffer.from(blocks.get(manifest.chunks[0])).subarray(0, 32), photo.buffer.subarray(0, 32))
        const received = guestPage.getByRole('button', { name: photo.name, exact: true })
        await received.waitFor()
        const download = guestPage.waitForEvent('download')
        await received.click()
        const saved = await download
        assert.equal(saved.suggestedFilename(), photo.name)
        assert.deepEqual(await readFile(await saved.path()), photo.buffer)
        assert.equal(posts.length, initialPostCount)
        await send(page, 'Long conversation history\n' + 'Earlier line\n'.repeat(75))
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
        await page.getByRole('button', { name: 'New draft', exact: true }).click()
        const draftDialog = page.getByRole('dialog', { name: 'New post' })
        await draftDialog.getByRole('textbox', { name: 'Message', exact: true }).fill('Autosaved note')
        await page.keyboard.press('Escape')
        const note = page.getByRole('button', { name: 'Autosaved note Only you', exact: true })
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
        await guestCard.getByRole('button', { name: 'Open distraction-free writing' }).click()
        const editWriting = guestPage.getByRole('dialog', { name: 'Distraction-free writing' })
        await editWriting.getByRole('textbox', { name: 'Edit private message' }).fill('Revised by the invited writer')
        await editWriting.getByRole('button', { name: 'Preview', exact: true }).click()
        await editWriting.getByRole('button', { name: 'Save', exact: true }).click()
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
        const credit = page.getByRole('group', { name: 'Public credits' }).getByRole('checkbox')
        await credit.press('Space')
        assert.equal(await credit.isChecked(), false)
        await credit.press('Space')
        assert.equal(await credit.isChecked(), true)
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
        assert.deepEqual(publicPost.parsed.writers, [writer])
        for (const field of ['edit', 'editBase', 'writerGrant', 'reply', 'target', 'approvals', 'proposal']) {
          assert.equal(publicPost.parsed[field], undefined, field)
        }
        assert(!publicRecord.content.includes(groupHash.slice(9)))
        assert(!publicRecord.content.includes('After QR approval'))
        await page.keyboard.press('Escape')
        await revised.getByRole('link', { name: 'Published post' }).waitFor()
        await guestPage.getByRole('dialog', { name: 'Published' }).getByRole('link', { name: 'View public post' }).waitFor()


        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
        await page.getByRole('button', { name: 'New draft', exact: true }).click()
        const sharedComposer = page.getByRole('dialog', { name: 'New post' })
        const field = sharedComposer.getByRole('textbox', { name: 'Message', exact: true })
        await field.fill('Earlier private version')
        await field.fill('Current version for contributors')
        await sharedComposer.getByRole('button', { name: 'Add writers' }).click()
        const share = page.getByRole('dialog', { name: 'Add writers' })
        await share.getByRole('textbox', { name: 'Search people' }).fill(writer)
        await share.getByRole('list', { name: 'People' }).getByRole('button').click()
        await share.getByRole('button', { name: 'Share draft', exact: true }).click()
        await page.getByRole('heading', { name: 'Current version for contributors', exact: true }).waitFor({ timeout: 30000 })
        await guestPage.goto(origin)
        const guestWorkspaces = guestPage.getByRole('banner').getByRole('button', { name: 'Workspaces', exact: true })
        if (await guestWorkspaces.getAttribute('aria-expanded') !== 'true') await guestWorkspaces.click()
        await guestPage.getByRole('link', { name: /^Requests/ }).click({ timeout: 30000 })
        await guestPage.getByRole('button', { name: 'Accept', exact: true }).click()
        await guestPage.getByRole('article').getByText('Current version for contributors', { exact: true }).waitFor({ timeout: 25000 })
        assert.equal(await guestPage.getByText('Earlier private version', { exact: true }).count(), 0)
        const sharedCard = page.getByRole('article').filter({ hasText: 'Current version for contributors' })
        await sharedCard.getByRole('button', { name: 'More private message actions' }).click()
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
        await page.getByRole('textbox', { name: 'Edit private message' }).fill('Current version for the late writer')
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        const late = await browser.newContext({ serviceWorkers: 'block' })
        try {
          await late.route('**/*', r => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
          await late.routeWebSocket('**/*', r => r.close())
          const lateIdentity = await an.gen()
          await seedBrowserIdentity(late, origin, lateIdentity)
          const latePage = await late.newPage()
          await Promise.all([
            latePage.waitForResponse(response => new URL(response.url()).pathname.endsWith('/packages') && response.ok()),
            latePage.goto(origin),
          ])
          await page.getByRole('button', { name: 'Add writers', exact: true }).click()
          const picker = page.getByRole('dialog', { name: 'Add writers', exact: true })
          await picker.getByRole('textbox', { name: 'Search people' }).fill(lateIdentity.slice(0, 44))
          await picker.getByRole('list', { name: 'People' }).getByRole('button').click()
          await picker.getByRole('button', { name: 'Invite writers', exact: true }).click()
          await picker.waitFor({ state: 'hidden' })
          await latePage.reload()
          const lateToggle = latePage.getByRole('banner').getByRole('button', { name: 'Workspaces', exact: true })
          if (await lateToggle.getAttribute('aria-expanded') !== 'true') await lateToggle.click()
          await latePage.getByRole('link', { name: /^Draft invitation/ }).click()
          await latePage.getByRole('button', { name: 'Accept', exact: true }).click()
          const current = latePage.getByRole('article').filter({ hasText: 'Current version for the late writer' })
          await current.waitFor()
          await current.getByRole('button', { name: 'Edit history', exact: true }).click()
          const versions = latePage.getByRole('dialog', { name: 'Edit history' })
          await versions.getByRole('listitem').filter({ hasText: 'Original' }).getByText('Current version for contributors', { exact: true }).waitFor()
          await latePage.keyboard.press('Escape')
          assert.equal(await latePage.getByText('Earlier private version', { exact: true }).count(), 0)
          await current.getByRole('button', { name: 'More private message actions' }).click()
          await latePage.getByRole('menuitem', { name: 'Edit', exact: true }).click()
          await latePage.getByRole('textbox', { name: 'Edit private message' }).fill('Edit from the late writer')
          await latePage.getByRole('button', { name: 'Save', exact: true }).click()
          await page.getByRole('article').getByText('Edit from the late writer', { exact: true }).waitFor({ timeout: 20000 })
        } finally {
          await late.close()
        }
        await page.getByRole('button', { name: 'Draft actions' }).click()
        await page.getByRole('menuitem', { name: 'Rename draft' }).click()
        const rename = page.getByRole('dialog', { name: 'Rename draft' })
        await rename.getByRole('textbox', { name: 'Draft title' }).fill('Project notes')
        await rename.getByRole('button', { name: 'Save title' }).click()
        await guestPage.getByRole('heading', { name: 'Project notes', exact: true }).waitFor({ timeout: 20000 })
        await page.setViewportSize({ width: 390, height: 844 })
        const draftHeader = page.getByRole('heading', { name: 'Project notes', exact: true }).locator('..').locator('..')
        const addWriters = draftHeader.getByRole('button', { name: 'Add writers', exact: true })
        const draftActions = draftHeader.getByRole('button', { name: 'Draft actions' })
        assert.equal(await addWriters.innerText(), '')
        assert.ok(Math.abs((await addWriters.boundingBox()).y - (await draftActions.boundingBox()).y) < 2)
        await draftActions.click()
        await page.getByRole('menuitem', { name: 'About shared drafts' }).click()
        await page.getByRole('dialog', { name: 'About shared drafts' }).waitFor()
        await page.keyboard.press('Escape')
        await draftActions.click()
        await page.getByRole('menuitem', { name: 'Close draft for everyone' }).click()
        await guestPage.getByRole('textbox', { name: 'Message', exact: true }).and(guestPage.locator(':disabled')).waitFor({ timeout: 25000 })
      }
    } finally {
      await guest.close()
    }
    if (width === 390) {
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await page.getByRole('button', { name: 'New draft', exact: true }).click()
      const composer = page.getByRole('dialog', { name: 'New post' })
      const textbox = composer.getByRole('textbox', { name: 'Message', exact: true })
      await textbox.fill('Mobile draft with a title long enough to fill the entire workspace drawer')
      await page.keyboard.press('Escape')
      await composer.waitFor({ state: 'hidden' })
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      const trash = page.getByRole('button', { name: /^Delete draft: Mobile draft/ })
      await trash.waitFor()
      const bounds = await trash.boundingBox()
      assert.ok(bounds.x + bounds.width <= width)
      await trash.click()
      await trash.waitFor({ state: 'hidden' })
      await page.getByRole('button', { name: 'New draft', exact: true }).click()
      await textbox.fill('Solo draft final copy')
      await composer.getByRole('button', { name: 'Preview', exact: true }).click()
      const skip = composer.getByRole('button', { name: 'Skip', exact: true })
      await skip.or(composer.getByRole('button', { name: 'Publish', exact: true })).waitFor()
      if (await skip.isVisible()) await skip.click()
      await composer.getByRole('button', { name: 'Publish', exact: true }).click()
      await composer.waitFor({ state: 'hidden' })
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
      await page.getByRole('button', { name: /^Archived \([1-9]\d*\)$/ }).click()
      await page.getByRole('button', { name: 'Solo draft final copy Published', exact: true }).waitFor()
      assert.equal(posts.length, initialPostCount + 1)
    }
    await context.close()
  }
  console.log('DMLS draft text and attachment sync, contributor sharing, publish/delete archiving, and private messaging passed.')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  await rm(dir, { recursive: true, force: true })
}
