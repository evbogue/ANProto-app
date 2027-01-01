// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-reply-preview-browser.mjs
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
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'
import { replyExcerpt, parentChangedSinceReply } from '../src/reply-preview.js'
import { feedPostExcerpt } from '../src/feed-post-excerpt.js'

const originalRevision = { id: 'original' }
const newerRevision = { id: 'newer' }
const olderRevision = { id: 'older' }
assert.equal(parentChangedSinceReply(undefined, originalRevision, [newerRevision]), false)
assert.equal(parentChangedSinceReply('newer', originalRevision, [newerRevision]), false)
assert.equal(parentChangedSinceReply('older', originalRevision, [newerRevision]), false)
assert.equal(parentChangedSinceReply('older', originalRevision, [newerRevision, olderRevision]), true)
assert.equal(parentChangedSinceReply('original', originalRevision, [newerRevision]), true)

const record = parsed => ({ parsed })
assert.equal(replyExcerpt(record({ body: '**Hello** [again](https://example.com)\n\n> next line' })), 'Hello again next line')
assert.equal(replyExcerpt(record({ body: '![](/#image)' })), 'Photo')
assert.equal(replyExcerpt(record({ body: '![Alt](/#image "Caption")' })), 'Caption')
assert.equal(replyExcerpt(record({ type: 'video', andfs: 'x', body: '/#video', media_url: '/#video' })), 'Video')
const long = replyExcerpt(record({ body: '🛶'.repeat(120) }))
assert.equal([...long].length, 100)
assert.ok(long.endsWith('…'))
assert.equal(feedPostExcerpt('x'.repeat(280)), null)
assert.equal(feedPostExcerpt('👨‍👩‍👧‍👦'.repeat(280)), null)
assert.equal(feedPostExcerpt('[short label](https://example.com/' + 'x'.repeat(300) + ')'), null)
assert.equal(feedPostExcerpt('x'.repeat(281))[0].units.map(unit => unit.text).join(''), 'x'.repeat(280) + '…')

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'reply-context-'))
let relay, app, browser
try {
  relay = await launchAPDS(join(dir, 'apds'))
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  const protocol = createProtocol({ an, yaml })
  const author = await an.gen()
  const replier = await an.gen()
  // Forbid outbound HTTP from the test server; signed fixture posts may only
  // be delivered to the disposable loopback relay.
  const localOnly = `const original = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== '127.0.0.1') {
        throw Error('Non-local network access in reply preview fixture');
      }
      return original(input, { ...options, redirect: 'error' });
    };`
  app = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(localOnly), 'serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
    // Use verified HTTP records; the preview test does not exercise WebSocket sync.
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    SITE_FEED_AUTHOR: author.slice(0, 44), PUBLIC_SHARE_ORIGIN: origin,
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), APDS_ALTERNATE_RELAY_URL: '',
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
  async function deliver({ id, signature, content }) {
    const r = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify({ id, signature, content }) })
    assert.ok(r.ok, await r.text())
    return id
  }
  async function publish(key, body, meta) {
    return deliver(await protocol.compose(key, body, meta))
  }
  async function signedInContext(key = replier) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', serviceWorkers: 'block' })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await seedBrowserIdentity(context, origin, key)
    await context.routeWebSocket('**/*', route => route.close())
    return context
  }
  async function verifySharedEdit() {
    const owner = await an.gen()
    const writer = await an.gen()
    const writerKey = writer.slice(0, 44)
    await publish(writer, 'Writer profile fixture', { name: 'Document writer' })
    const shared = await publish(owner, 'Shared document original', { name: 'Document owner' })
    const endpoint = r => new URL(r.url()).pathname === '/api/application' && r.request().method() === 'POST'
    async function expectPublish(page, control, key) {
      const posted = page.waitForResponse(endpoint, { timeout: 8000 })
      await control.click()
      const response = await posted
      assert.ok(response.ok(), await response.text())
      const { content, signature, id } = response.request().postDataJSON()
      assert.equal((await protocol.verify(signature, content)).author, key.slice(0, 44))
      return { id, parsed: await yaml.parse(content) }
    }
    async function selectWriter(picker, query = writerKey) {
      await picker.getByRole('textbox', { name: 'Search people' }).fill(query)
      await picker.getByRole('list', { name: 'People' }).getByRole('button').first().click()
    }
    const ownerContext = await signedInContext(owner)
    const ownerPage = await ownerContext.newPage()
    await ownerPage.goto(origin + '/app#' + shared)
    const card = ownerPage.getByRole('list', { name: 'Thread' }).locator('[data-slot="card"]')
    await card.getByRole('button', { name: 'More message actions' }).click()
    await ownerPage.getByRole('menuitem', { name: 'Manage writers' }).click()
    const manage = ownerPage.getByRole('dialog', { name: 'Manage writers' })
    assert.equal(await ownerPage.getByRole('textbox', { name: 'Edit message' }).count(), 0)
    await selectWriter(manage)
    const grant = await expectPublish(ownerPage, manage.getByRole('button', { name: 'Publish', exact: true }), owner)
    assert.deepEqual(grant.parsed.writers, [writerKey])
    assert.equal(grant.parsed.editBase, shared)
    assert.equal(grant.parsed.body.trim(), 'Shared document original')
    await manage.waitFor({ state: 'hidden' })

    const writerContext = await signedInContext(writer)
    try {
      const page = await writerContext.newPage()
      await page.goto(origin + '/app#' + shared)
      const card = page.getByRole('list', { name: 'Thread' }).locator('[data-slot="card"]')
      await card.locator('[data-slot="card-title"]').first().waitFor()
      assert.equal(await card.locator('[data-slot="card-title"]').getByText('Document writer', { exact: true }).count(), 0, 'permission alone does not credit the writer')
      await card.getByRole('button', { name: 'More message actions' }).click()
      assert.equal(await page.getByRole('menuitem', { name: 'Manage writers' }).count(), 0)
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click()
      await page.getByRole('textbox', { name: 'Edit message' }).fill('Saved by the invited writer')
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Attach media' }).click()
      await (await chooser).setFiles(photo)
      await page.getByRole('textbox', { name: 'Alt text for photo 1' }).fill('Edit photo')
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await page.getByRole('img', { name: 'Edit photo' }).waitFor()
      const save = await expectPublish(page, page.getByRole('region', { name: 'Preview · Edit message' })
        .getByRole('button', { name: 'Publish', exact: true }), writer)
      assert.match(save.parsed.body, /^Saved by the invited writer\s+!\[Edit photo\]\(\/#.{43}\)$/)
      await card.getByRole('img', { name: 'Edit photo' }).waitFor()
      const publicPage = await writerContext.newPage()
      await publicPage.goto(origin + '/' + Buffer.from(shared, 'base64').toString('base64url'))
      await publicPage.getByRole('img', { name: 'Edit photo' }).first().waitFor()
      assert.equal(save.parsed.writerGrant, grant.id)
      assert.equal(save.parsed.editBase, grant.id)
      assert.equal(save.parsed.edit, shared)
      await card.getByText('Saved by the invited writer', { exact: true }).waitFor()
      await card.locator('[data-slot="card-title"]').getByText('Document writer', { exact: true }).waitFor()
      assert.equal(new URL(page.url()).hash, '#' + shared)
    } finally {
      await writerContext.close()
    }
    await ownerPage.goto(origin + '/app#' + shared)
    await ownerPage.getByRole('list', { name: 'Thread' }).getByRole('button', { name: 'More message actions' }).click()
    await ownerPage.getByRole('menuitem', { name: 'Manage writers' }).click()
    await manage.getByRole('button', { name: 'Remove Document writer' }).click()
    const removal = await expectPublish(ownerPage, manage.getByRole('button', { name: 'Publish', exact: true }), owner)
    assert.deepEqual(removal.parsed.writers, [])
    assert.equal(removal.parsed.writerGrant, grant.id)
    assert.match(removal.parsed.body, /Saved by the invited writer\s+!\[Edit photo\]/)
    await ownerContext.close()
    console.log('The people picker grants writers on published posts, and writers save at the original URLs.')
  }
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
    const photo = {
      name: 'first.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXGQAAAAASUVORK5CYII=', 'base64'),
    }
  const firstKey = await an.gen()
  const firstContext = await signedInContext(firstKey)
  try {
    const page = await firstContext.newPage()
    await page.goto(origin + '/app')
    const pendingGit = await protocol.compose(firstKey, '', { type: 'git-repo', name: 'Pending' })
    const queued = { id: pendingGit.id, signature: pendingGit.signature, content: pendingGit.content }
    await page.evaluate(record => new Promise((resolve, reject) => {
      const request = indexedDB.open('wiredove-shadcn-preview-archive:application', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('state')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const tx = request.result.transaction('state', 'readwrite')
        tx.objectStore('state').put([record], 'outbox')
        tx.oncomplete = () => { request.result.close(); resolve() }
        tx.onabort = () => reject(tx.error)
      }
    }), queued)
    await page.reload()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save Git record' }).click()
    assert.deepEqual(JSON.parse(await readFile(await (await download).path(), 'utf8')), queued)
    await page.reload()
    const prose = 'Opening paragraph\n\nMiddle paragraph\n\nClosing paragraph'
    async function attach(scope, file) {
      const chooser = page.waitForEvent('filechooser')
      await scope.getByRole('button', { name: 'Attach media' }).click()
      await (await chooser).setFiles(file)
    }
    const inline = page.getByRole('textbox', { name: 'Message', exact: true })
    await inline.fill(prose)
    await inline.evaluate(field => field.setSelectionRange('Opening paragraph'.length, 'Opening paragraph'.length))
    await attach(page, photo)
    await page.getByRole('textbox', { name: 'Alt text for photo 1' }).fill('First photo')
    const firstMarker = (await inline.inputValue()).match(/\[first\.png\]\(attachment:[^)]+\)/)[0]
    assert.match(await inline.inputValue(), /^Opening paragraph\n+\[first\.png\].*\n+Middle paragraph/s)
    await page.getByRole('button', { name: 'Open distraction-free writing' }).click()
    const writing = page.getByRole('dialog', { name: 'Distraction-free writing' })
    const focused = writing.getByRole('textbox', { name: 'Message', exact: true })
    await focused.evaluate(field => {
      const at = field.value.indexOf('Closing paragraph')
      field.setSelectionRange(at, at)
    })
    await attach(writing, { ...photo, name: 'second.png' })
    await writing.getByRole('textbox', { name: 'Alt text for photo 2' }).fill('Second photo')
    const secondValue = await focused.inputValue()
    assert.match(secondValue, /Middle paragraph\n+\[second\.png\].*\n+Closing paragraph/s)
    const secondMarker = secondValue.match(/\[second\.png\]\(attachment:[^)]+\)/)[0]
    await focused.fill(['Opening paragraph', secondMarker, 'Middle paragraph', firstMarker, 'Closing paragraph'].join('\n\n'))
    await writing.getByRole('button', { name: 'Preview', exact: true }).click()
    const expected = ['Opening paragraph', 'Second photo', 'Middle paragraph', 'First photo', 'Closing paragraph']
    async function checkPhotoOrder(scope) {
      await scope.getByRole('img', { name: 'Second photo', exact: true }).waitFor()
      const order = await scope.locator('p, img').evaluateAll((nodes, labels) => nodes
        .map(node => node.tagName === 'IMG' ? node.alt : node.textContent.trim()).filter(text => labels.includes(text)), expected)
      assert.deepEqual(order, expected)
    }
    await checkPhotoOrder(writing.getByRole('region', { name: 'Draft preview' }))
    const publishAction = writing.getByRole('button', { name: 'Publish', exact: true })
    await publishAction.click()
    await writing.getByRole('heading', { name: 'Add a name and profile photo' }).waitFor()
    assert.equal(await publishAction.isDisabled(), true)
    await writing.getByRole('button', { name: 'Skip', exact: true }).click()
    const posted = page.waitForResponse(r => new URL(r.url()).pathname === '/api/application' && r.request().method() === 'POST' && r.ok())
    await publishAction.click()
    const { signature, content, id } = (await posted).request().postDataJSON()
    const { parsed } = await protocol.verify(signature, content)
    assert.match(parsed.body, /^Opening paragraph\n+!\[Second photo\]\(\/#.{43}\)\n+Middle paragraph\n+!\[First photo\]\(\/#.{43}\)\n+Closing paragraph$/)
    assert.equal(parsed.media_inline, 'images')
    await writing.waitFor({ state: 'hidden' })
    await page.goto(origin + '/app#' + id)
    await checkPhotoOrder(page.getByRole('list', { name: 'Thread' }))
    const staticPage = await firstContext.newPage()
    await staticPage.goto(origin + '/' + Buffer.from(id, 'base64').toString('base64url'))
    await checkPhotoOrder(staticPage.locator('article.card'))
    console.log('Both composers insert at the cursor; moving photo references preserves preview, app and signed-out post order.')
  } finally {
    await firstContext.close()
  }
  await verifySharedEdit()
  if (!process.argv.includes('--shared-posts')) await verifyReplyPreviews()

  async function verifyReplyPreviews() {
  const parent = await publish(author, 'Original parent text', { name: 'Parent Author' })
  await publish(replier, 'Reply with a visible parent', { name: 'Replier', reply: parent, replyto: author.slice(0, 44) })
  await publish(replier, 'Reply with an unavailable parent', { name: 'Replier', reply: 'a'.repeat(43) + '=' })
  const sameText = 'The **updated** parent [excerpt](https://example.com).'
  const earlierEdit = await protocol.compose(author, sameText, { name: 'Parent Author', edit: parent })
  await publish(replier, 'Reply to the delayed revision', { name: 'Replier', reply: parent, replyRevision: earlierEdit.id })
  const threadRoot = await publish(author, 'Hashlink test thread', { name: 'Parent Author' })
  const linkedReply = await publish(replier, 'This is the linked reply', { name: 'Replier', reply: threadRoot })
  await publish(author, 'A long reply below the target. '.repeat(140), { name: 'Parent Author', reply: linkedReply })
  const lateRoot = await protocol.compose(author, 'Late root. '.repeat(280), { name: 'Parent Author' })
  const lateParent = await protocol.compose(author, 'Late parent. '.repeat(260), { name: 'Parent Author', reply: lateRoot.id })
  const deepLink = await publish(replier, 'Linked before its ancestors arrive', { name: 'Replier', reply: lateParent.id })
  await publish(author, 'Scrollable content below the link. '.repeat(150), { name: 'Parent Author', reply: deepLink })
  // A fresh reader can see this message before receiving anything from its recipient.
  const undiscoveredRecipient = (await an.gen()).slice(0, 44)
  const longPostImage = 'a'.repeat(43) + '='
  const longPost = await publish(replier, 'A longer story. '.repeat(30) + '\n\nEnd of the long story.\n\n![Long post fixture](' + longPostImage + ')', { name: 'Replier' })
  const publicMessage = await publish(replier, 'Public message to an undiscovered recipient', {
    name: 'Replier', image: '', replyto: undiscoveredRecipient,
  })
  const youtubeURL = 'https://youtu.be/abcdefghijk?t=2m'
  const videoPost = await publish(await an.gen(), 'Watching: ' + youtubeURL + '\n\nhttps://www.youtube.com/shorts/abcdefghijk#t=10s', { name: 'Replier' })
  const expectedEmbed = 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&rel=0&playsinline=1&start=120'
  // Trap all player requests. No third-party video, thumbnail or script is
  // fetched by the browser regression test.
  async function verifyYouTube(context, page, path) {
    const requests = []
    const thumbnails = []
    await context.route('https://i.ytimg.com/vi/**', async route => {
      thumbnails.push({ url: route.request().url(), referrer: (await route.request().allHeaders()).referer })
      await route.fulfill({ contentType: 'image/png', headers: { 'cache-control': 'public, max-age=3600' }, body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXGQAAAAASUVORK5CYII=', 'base64') })
    })
    await context.route(/https:\/\/www\.youtube-nocookie\.com\/embed\//, async route => {
      requests.push({ url: route.request().url(), referrer: (await route.request().allHeaders()).referer })
      await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture player</title>' })
    })
    await page.goto(origin + path)
    const buttons = page.locator('button[data-youtube-embed]')
    await buttons.first().waitFor()
    assert.equal(await buttons.count(), 2)
    assert.equal(await page.locator('iframe.youtube-embed-frame').count(), 0)
    const thumbnail = buttons.first().locator('img.youtube-embed-thumbnail')
    await thumbnail.waitFor()
    await thumbnail.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('img.youtube-embed-thumbnail')?.naturalWidth > 0)
    assert.equal(await thumbnail.getAttribute('src'), 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg')
    assert.equal(await thumbnail.getAttribute('referrerpolicy'), 'no-referrer')
    assert.ok(thumbnails.length > 0 && thumbnails.every(request => !request.referrer), 'Thumbnail sends no post or site referrer')
    assert.equal(requests.length, 0, 'No player request before user activation')
    assert.equal(await buttons.first().getAttribute('data-youtube-embed'), expectedEmbed)
    assert.ok(await page.locator('a[href="' + youtubeURL + '"]').first().isVisible(), 'Original link remains usable')
    for (const width of [320, 390, 1100]) {
      await page.setViewportSize({ width, height: 844 })
      const box = await buttons.first().boundingBox()
      assert.ok(box.width >= 200 && box.height >= 200 && box.x + box.width <= width + 1, JSON.stringify({ width, box }))
    }
    await page.setViewportSize({ width: 320, height: 844 })
    const shortBox = await buttons.nth(1).boundingBox()
    assert.ok(Math.abs(shortBox.width / shortBox.height - 9 / 16) < 0.03, 'Shorts preserve portrait aspect ratio')
    await buttons.first().focus()
    await buttons.first().press('Enter')
    const frame = page.locator('iframe.youtube-embed-frame')
    await frame.waitFor()
    await page.waitForFunction(() => document.querySelector('iframe.youtube-embed-frame')?.src.includes('start=120'))
    await frame.contentFrame().locator('title').waitFor({ state: 'attached' })
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, expectedEmbed)
    assert.equal(requests[0].referrer, origin + '/', 'Player receives only the site origin')
    assert.equal(await frame.getAttribute('referrerpolicy'), 'strict-origin-when-cross-origin')
    assert.equal(await frame.getAttribute('title'), 'YouTube video player')
    assert.equal(await frame.getAttribute('allowfullscreen'), '')
    const frameBox = await frame.boundingBox()
    assert.ok(frameBox.width >= 200 && frameBox.height >= 200)
    assert.equal(await buttons.count(), 1, 'Other player remains dormant')
    await page.setViewportSize({ width: 390, height: 844 })
    await context.unroute(/https:\/\/www\.youtube-nocookie\.com\/embed\//)
  }
  // Signed repository, push, receipt and referencing update; no Git
  // pack/blob exists in this fixture, so summaries cannot depend on Git.
  const gitOwner = await an.gen(), gitWriter = await an.gen()
  const repo = await protocol.compose(gitOwner, '', { anbot:1, type:'git-repo', name:'Fixture Repo' })
  const commit = '12'.repeat(20), oldCommit = '34'.repeat(20), ref = 'refs/heads/master'
  const push = await protocol.compose(gitWriter, '', { anbot:1, type:'git-push', repoId:repo.id, ref, commit, name:'Fixture writer' })
  const receipt = await protocol.compose(gitOwner, '', { anbot:1, type:'git-push-receipt',
    repo:{format:'anproto',id:repo.id}, announcement:{id:push.id,signature:push.signature,content:push.content},
    count:5, commits:[{hash:commit,subject:'Make Git feed cards lightweight'},{hash:oldCommit,subject:'Keep the commit details on demand'},{hash:'9a'.repeat(20),subject:'Third signed commit'},{hash:'bc'.repeat(20),subject:'Fourth signed commit'},{hash:'de'.repeat(20),subject:'Fifth signed commit with a long subject that must wrap inside the card'}] })
  const update = await protocol.compose(gitOwner, '', { anbot:1,type:'git-update',repo:{format:'anproto',id:repo.id},
    ref,commit,pushId:receipt.id })
  const fallback = await protocol.compose(gitWriter, '', { anbot:1,type:'git-push',repoId:repo.id,ref,commit:'56'.repeat(20),name:'Fixture writer' })
  const commit2 = '78'.repeat(20)
  const push2 = await protocol.compose(gitWriter,'',{anbot:1,type:'git-push',repoId:repo.id,ref,commit:commit2,name:'Fixture writer'})
  const receipt2 = await protocol.compose(gitOwner,'',{anbot:1,type:'git-push-receipt',repo:{format:'anproto',id:repo.id},
    announcement:{id:push2.id,signature:push2.signature,content:push2.content},count:1,commits:[{hash:commit2,subject:'Recover a second subject from signed metadata'}]})
  const update2 = await protocol.compose(gitOwner,'',{anbot:1,type:'git-update',repo:{format:'anproto',id:repo.id},ref,commit:commit2,pushId:receipt2.id,previous:update.id})
  const directOwner = await an.gen()
  await publish(directOwner, '', {name:'Direct writer'})
  const directRepo = await protocol.compose(directOwner, '', {anbot:1,type:'git-repo',name:'Direct Repo'})
  const directRevision = await protocol.compose(directOwner, '', {anbot:1,type:'git-update',repo:{format:'anproto',id:directRepo.id},
    ref, commit:'ab'.repeat(20), name:'Direct writer'})
  for (const row of [push, receipt, update, repo, fallback, push2, receipt2, update2, directRepo, directRevision]) {
    const { id, signature, content } = row
    const response = await fetch(relay.origin + '/records', { method: 'POST', body: JSON.stringify({ id, signature, content }) })
    assert.ok(response.ok, await response.text())
  }
  async function checkGitCard(page, path, staticView) {
    const gitRequests = []
    const request = req => { if (/\/(?:api\/git|andfs\/blocks)\//.test(new URL(req.url()).pathname)) gitRequests.push(req.url()) }
    page.on('request',request)
    await page.goto(origin + path)
    const card = page.locator(staticView ? 'article.card' : '[data-slot="card"]').filter({ hasText:'Make Git feed cards lightweight' })
    await card.waitFor({timeout:25000})
    const title = card.getByText('Make Git feed cards lightweight', {exact:true})
    const row = title.locator('..')
    assert.ok((await row.getAttribute('href')).endsWith('/commit?rev='+commit))
    assert.equal(await card.getByText('master',{exact:true}).count(),1)
    assert.equal(await card.getByText(commit.slice(0,7),{exact:true}).count(),1)
    const copy = card.getByRole('button',{name:'Copy full commit hash '+commit,exact:true})
    const diff = card.getByRole('link',{name:'View diff for commit '+commit,exact:true})
    assert.equal(await copy.count(),1)
    assert.ok((await diff.getAttribute('href')).endsWith('/commit?rev='+commit))
    assert.equal(await card.locator('.git-commit-list').count(),1)
    assert.equal(await card.getByText('5 commits',{exact:true}).count(),1)
    assert.equal(await card.getByText('Keep the commit details on demand',{exact:true}).count(),1)
    assert.equal(await card.getByText('Fixture Repo',{exact:true}).count(),1)
    for (const width of [320,390,1100]) {
      await page.setViewportSize({width,height:844})
      const box = await card.boundingBox()
      assert.ok(box.width > 0 && box.x + box.width <= width+1, JSON.stringify({width,box}))
      const layout = await card.locator('.git-feed-row').first().evaluate(row => {
        const icon = row.querySelector('.git-commit-icon').getBoundingClientRect()
        const title = row.querySelector('.git-feed-commit')
        const firstLineCenter = title.getBoundingClientRect().top + parseFloat(getComputedStyle(title).lineHeight) / 2
        const list = row.closest('.git-commit-list')
        return {alignment:Math.abs(icon.top + icon.height / 2 - firstLineCenter),
          border:getComputedStyle(list).borderTopWidth,background:getComputedStyle(list).backgroundColor}
      })
      assert.ok(layout.alignment <= 1, JSON.stringify({width,layout}))
      assert.equal(layout.border,'0px')
      assert.equal(layout.background,'rgba(0, 0, 0, 0)')

    }
    await page.setViewportSize({width:390,height:844})
    // Exactly one toggle label visible; subjects stay inside the card.
    const summary = card.locator('details.git-more > summary')
    assert.equal(await summary.count(),1)
    assert.equal(await card.locator('.git-more-label:visible').count(),1)
    assert.equal(await card.locator('.git-fewer-label:visible').count(),0)
    assert.match(await summary.innerText(),/^Show 2 more$/)
    await summary.click()
    assert.equal(await card.locator('.git-more-label:visible').count(),0)
    assert.equal(await card.locator('.git-fewer-label:visible').count(),1)
    assert.match(await summary.innerText(),/^Show fewer commits$/)
    assert.equal(await card.getByText('Fifth signed commit with a long subject that must wrap inside the card',{exact:true}).count(),1)
    const overflow = await card.evaluate(el => {
      const cardBox = el.getBoundingClientRect()
      return [...el.querySelectorAll('.git-feed-row, .git-feed-commit, details.git-more > summary')]
        .map(node => { const r = node.getBoundingClientRect(); return {right:r.right, cardRight:cardBox.right, left:r.left, cardLeft:cardBox.left} })
        .filter(r => r.right > r.cardRight + 1 || r.left < r.cardLeft - 1)
    })
    assert.deepEqual(overflow,[])
    await summary.click()
    assert.match(await summary.innerText(),/^Show 2 more$/)
    if (process.env.GIT_CARD_SCREENSHOT && !staticView) await card.screenshot({path:process.env.GIT_CARD_SCREENSHOT})
    if (!staticView) {
      await page.context().grantPermissions(['clipboard-read','clipboard-write'])
      await copy.click()
      assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),commit)

      // Verified cache replay must not need a functioning relay to recover
      // the commit subjects. No remote Git data exists in the fixture.
      const unavailable = origin + '/records/sync**'
      await page.context().route(unavailable, route => route.abort())
      await page.reload()
      await page.getByText('Make Git feed cards lightweight',{exact:true}).first().waitFor({timeout:10000})
      await page.context().unroute(unavailable)
    }
    await page.goto(origin + (staticView ? '/'+staticID(fallback.id) : '/app#'+fallback.id))
    await page.getByText('View commit',{exact:true}).first().waitFor()
    assert.equal(await page.getByText('Pushed '+fallback.parsed.commit.slice(0,7)+' to master',{exact:true}).count(),0)
    assert.deepEqual(gitRequests,[])
    page.off('request',request)
  }
  async function verifyCompactSpacing(page) {
    for (const width of [320, 390, 1100]) {
      await page.setViewportSize({ width, height: 844 })
      const rows = page.locator('.git-compact-row')
      await rows.first().waitFor()
      const spacing = await rows.first().evaluate(row => {
        const first = row.querySelector('.git-compact-line1').getBoundingClientRect()
        const second = row.querySelector('.git-compact-line2').getBoundingClientRect()
        const card = row.getBoundingClientRect()
        return { top: first.top - card.top, gap: second.top - first.bottom,
          bottom: card.bottom - second.bottom, height: card.height,
          left: first.left - card.left, right: card.right - first.right,
          overflow: document.documentElement.scrollWidth > innerWidth + 1 }
      })
      assert.ok(spacing.top >= 13 && spacing.bottom >= 13, JSON.stringify(spacing))
      assert.ok(spacing.gap >= 5, JSON.stringify(spacing))
      assert.ok(spacing.left >= 11 && spacing.right >= 11, JSON.stringify(spacing))
      assert.ok(!spacing.overflow, JSON.stringify(spacing))
    }
    await page.setViewportSize({ width: 390, height: 844 })
  }
  // Signed-out static profile uses the same reply card, before client sync.
  const staticContext = await browser.newContext({ viewport: { width: 390, height: 844 },
    isMobile: true, hasTouch: true, colorScheme: 'dark', serviceWorkers: 'block', javaScriptEnabled: false })
  await staticContext.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const staticPage = await staticContext.newPage()
  const staticID = id => id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  await staticPage.goto(origin + '/' + staticID(replier.slice(0, 44)))
  const staticReply = staticPage.locator('article.card').filter({ hasText: 'Reply with a visible parent' })
  const staticParent = staticReply.locator('.reply-context:visible')
  await staticParent.getByText('Original parent text', { exact: true }).waitFor()
  assert.equal(await staticParent.getAttribute('href'), '/' + staticID(parent))
  assert.equal(await staticParent.locator('.reply-context-avatar').count(), 1)
  assert.equal(await staticParent.evaluate(el => getComputedStyle(el).display), 'flex')
  assert.equal(await staticPage.locator('article.card').filter({ hasText: 'Reply with an unavailable parent' })
    .locator('.reply-context:visible').getAttribute('href'), '/' + 'a'.repeat(43))
  await staticParent.click()
  assert.equal(new URL(staticPage.url()).pathname, '/' + staticID(parent))
  await staticPage.getByText('Original parent text', { exact: true }).first().waitFor()
  await checkGitCard(staticPage, '/' + staticID(push.id), true)
  await staticPage.goto(origin + '/' + staticID(gitWriter.slice(0, 44)))
  await verifyCompactSpacing(staticPage)
  await staticPage.goto(origin + '/' + staticID(directOwner.slice(0, 44)))
  const staticDirect = staticPage.locator('.git-compact-row').filter({hasText:'Direct Repo'})
  assert.equal(await staticDirect.count(),2,'Repository and direct revision share the compact renderer')
  await verifyCompactSpacing(staticPage)
  await staticContext.close()
  const staticGitContext = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark',serviceWorkers:'block'})
  await staticGitContext.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
  await staticGitContext.grantPermissions(['clipboard-read','clipboard-write'])
  const staticGitPage = await staticGitContext.newPage()
  await staticGitPage.goto(origin+'/'+staticID(push.id))
  const copyStatic = staticGitPage.getByRole('button',{name:'Copy full commit hash '+commit,exact:true})
  await copyStatic.click()
  assert.equal(await staticGitPage.evaluate(()=>navigator.clipboard.readText()),commit)
  await staticGitContext.close()
  const videoContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: 'dark', serviceWorkers: 'block' })
  await videoContext.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await verifyYouTube(videoContext, await videoContext.newPage(), '/' + staticID(videoPost))
  await videoContext.close()
  // Reproduce a phone's old cache: only signed push announcements are
  // available. Receipts/update/repo records cannot arrive through the
  // background archive until explicitly released.
  const partialContext = await signedInContext()
  const partialPage = await partialContext.newPage()
  let releasePartial
  const partialGate = new Promise(done => { releasePartial = done })
  const partialSync = origin + '/records/sync**'
  const publicBatches = []
  const partialRoute = async route => {
    const params = new URL(route.request().url()).searchParams
    if (params.has('recent')) return route.fulfill({json:{ids:[push.id,push2.id]}})
    if (params.has('id') && params.getAll('id').every(id=>id===push.id || id===push2.id)) return route.continue()
    await partialGate
    return route.continue()
  }
  await partialContext.route(partialSync,partialRoute)
  await partialContext.route(origin+'/api/public-record**',route=>{
    const params=new URL(route.request().url()).searchParams
    if(params.get('compact')==='1') publicBatches.push(params.getAll('id'))
    return route.continue()
  })
  try {
    await partialPage.goto(origin+'/app#author/'+encodeURIComponent(gitWriter.slice(0,44)))
    await partialPage.getByText('Make Git feed cards lightweight',{exact:true}).first().waitFor({timeout:15000})
    await partialPage.getByText('Recover a second subject from signed metadata',{exact:true}).first().waitFor({timeout:15000})
    assert.equal(await partialPage.getByText('Fixture Repo',{exact:true}).count(),2,'Repository name also comes from verified receipt dependencies')
    // Feed/profile lists collapse pushes to two-line grouped rows: no
    // social footer until a row expands in place.
    const compactRows = partialPage.locator('.git-compact-row')
    assert.equal(await compactRows.count(),2)
    assert.equal(await partialPage.locator('.git-compact-row.git-group-first').count(),1)
    assert.equal(await partialPage.locator('.git-compact-row.git-group-last').count(),1)
    assert.equal(await compactRows.first().locator('.social-actions').count(),0)
    assert.match(await compactRows.filter({hasText:'Make Git feed cards lightweight'}).innerText(),/\+4 commits/)
    await verifyCompactSpacing(partialPage)
    const firstRow = compactRows.first()
    const firstBox = await firstRow.boundingBox(), secondBox = await compactRows.nth(1).boundingBox()
    assert.ok(secondBox.y - (firstBox.y + firstBox.height) <= 1, 'grouped rows share one container')
    await firstRow.getByRole('button',{name:'Expand push details',exact:true}).click()
    assert.equal(await firstRow.locator('.social-actions').count(),1)
    assert.equal(await firstRow.getByRole('button',{name:'Collapse push details',exact:true}).count(),1)
    await firstRow.getByRole('button',{name:'Collapse push details',exact:true}).click()
    assert.equal(await firstRow.locator('.social-actions').count(),0)
    assert.ok(publicBatches.some(ids=>ids.includes(staticID(push.id))&&ids.includes(staticID(push2.id))),
      'Missing historical push cards should batch a single lightweight signed-record request')
    const requestsBefore=publicBatches.length
    await partialContext.route(origin+'/api/public-record**',route=>route.abort())
    await partialPage.reload()
    await partialPage.getByText('Make Git feed cards lightweight',{exact:true}).first().waitFor({timeout:10000})
    await partialPage.getByText('Recover a second subject from signed metadata',{exact:true}).first().waitFor({timeout:10000})
    assert.equal(publicBatches.length,requestsBefore,'Warm verified dependencies render from cache')
    if (process.env.GIT_FEED_SCREENSHOT) await partialPage.screenshot({path:process.env.GIT_FEED_SCREENSHOT})
  } finally {
    releasePartial()
    await partialContext.close()
  }
  console.log('Partial phone cache recovered two missing signed subjects in one batch before archive catch-up; cached reload succeeds offline.')
  const gitContext = await signedInContext()
  const gitPage = await gitContext.newPage()
  // Simulate a cold recent-page reader: the repository record is
  // older than the entire recent page, and the old inventory is held.
  // Card titles must use the receipt + one exact repository record.
  let releaseInventory
  const inventoryGate = new Promise(done => { releaseInventory = done })
  let exactRepoRequested = false
  const syncRoute = origin + '/records/sync**'
  const coldSync = async route => {
    const params = new URL(route.request().url()).searchParams
    if (params.has('recent')) return route.fulfill({ json: {ids:[push.id,receipt.id,update.id,fallback.id]} })
    if (params.has('id')) {
      if (params.getAll('id').includes(repo.id)) exactRepoRequested = true
      return route.continue()
    }
    await inventoryGate
    return route.continue()
  }
  await gitContext.route(syncRoute,coldSync)
  try {
    await gitPage.goto(origin + '/app#' + push.id)
    await gitPage.getByText('Make Git feed cards lightweight',{exact:true}).first().waitFor({timeout:15000})
    assert.equal(exactRepoRequested,true,'Older repo metadata fetched by exact signed record ID')
  } finally {
    releaseInventory()
    await gitContext.unroute(syncRoute,coldSync)
  }
  await checkGitCard(gitPage, '/app#' + push.id, false)
  await gitPage.goto(origin+'/app#'+push.id)
  await gitPage.getByRole('link',{name:'View diff for commit '+commit,exact:true}).click()
  await gitPage.waitForURL(url=>url.hash==='#git/'+staticID(repo.id)+'/commit?rev='+commit)
  console.log('Copy full SHA works in app and static; the Diff button opens the exact pinned commit.')
  console.log('Git feed card receipts render on mobile and desktop, signed-out and signed-in, without Git or block requests.')
  await gitPage.goto(origin+'/app#author/'+encodeURIComponent(directOwner.slice(0,44)))
  const directRows = gitPage.locator('.git-compact-row').filter({hasText:'Direct Repo'})
  await directRows.nth(1).waitFor({timeout:15000})
  assert.equal(await directRows.count(),2,'Repository and direct revision share the compact renderer')
  await verifyCompactSpacing(gitPage)
  await gitContext.close()
  for (const hidden of [false, true]) {
    const context = await signedInContext()
    if (hidden) {
      await context.addInitScript(id => localStorage.setItem('wiredove-shadcn:message-moderation', JSON.stringify({ hidden: [id] })), parent)
    }
    const page = await context.newPage()
    const href = id => ':is([href="#' + id + '"], [href$="/' + staticID(id) + '"])'
    if (!hidden) {
      await verifyYouTube(context, page, '/app#' + videoPost)
      console.log('YouTube embed regression passed signed-out and signed-in; mobile sizing, keyboard activation, thumbnail loaded without referrer, origin-only player referrer and no player requests before activation.')
      await page.goto(origin + '/app#' + publicMessage)
      const shortRecipient = undiscoveredRecipient.slice(0, 12)
      await page.getByRole('link', { name: 'To ' + shortRecipient, exact: true }).click()
      assert.equal(new URL(page.url()).hash, '#author/' + encodeURIComponent(undiscoveredRecipient))
      await page.getByRole('heading', { name: shortRecipient, exact: true, level: 1 }).waitFor()
    }
    await page.goto(origin + '/app#author/' + encodeURIComponent(replier.slice(0, 44)))
    if (!hidden) {
      // Test the actual new-post dialog, including the viewport shrinking
      // when the keyboard is open. No signed test post leaves this fixture.
      const trigger = page.getByRole('button', { name: 'New post', exact: true })
      await trigger.click()
      const modal = page.getByRole('dialog', { name: 'New post' })
      const editor = modal.getByRole('textbox', { name: 'Message' })
      await editor.waitFor()
      await modal.getByText('Only you until published', { exact: true }).waitFor()
      await editor.fill('Starting draft')
      await editor.evaluate(field => field.setSelectionRange(2, 6))
      await modal.getByRole('button', { name: 'Open distraction-free writing' }).click()
      const writing = page.getByRole('dialog', { name: 'Distraction-free writing' })
      const focusedEditor = writing.getByRole('textbox', { name: 'Message' })
      assert.deepEqual(await focusedEditor.evaluate(field => [
        field === document.activeElement, field.selectionStart, field.selectionEnd,
      ]), [true, 2, 6])
      assert.equal(await focusedEditor.inputValue(), 'Starting draft')
      await focusedEditor.fill('Updated **draft**')
      await writing.getByRole('button', { name: 'Preview', exact: true }).click()
      const focusPreview = writing.getByRole('region', { name: 'Draft preview' })
      await focusPreview.locator('strong').getByText('draft', { exact: true }).waitFor()
      assert.equal(await focusedEditor.count(), 0)
      await writing.getByRole('button', { name: 'Back to editing' }).click()
      assert.equal(await focusedEditor.inputValue(), 'Updated **draft**')
      assert.ok(await focusedEditor.evaluate(field => field === document.activeElement))
      await writing.getByRole('button', { name: 'Preview', exact: true }).click()
      await page.keyboard.press('Escape')
      await writing.waitFor({ state: 'hidden' })
      await page.waitForFunction(() => document.activeElement === document.querySelector('[data-composer-dialog] textarea'))
      assert.equal(await editor.inputValue(), 'Updated **draft**')
      const captionedVideo = 'Watching: https://m.youtube.com/watch?v=abcdefghijk&pp=abc%3D'
      await editor.fill(captionedVideo)
      await modal.getByRole('button', { name: 'Preview', exact: true }).click()
      const videoReview = modal.getByRole('region', { name: 'Preview · Message' })
      await videoReview.getByRole('button', { name: 'Play YouTube video (loads from YouTube)' }).waitFor()
      assert.equal(await videoReview.locator('iframe').count(), 0)
      const draftThumbnail = videoReview.locator('img.youtube-embed-thumbnail')
      await draftThumbnail.waitFor()
      assert.equal(await draftThumbnail.getAttribute('src'), 'https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg')
      await page.waitForFunction(() => document.querySelector('[role="dialog"] img.youtube-embed-thumbnail')?.naturalWidth > 0)
      assert.equal(await videoReview.locator('[data-youtube-embed]').getAttribute('data-youtube-embed'), 'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&rel=0&playsinline=1')
      await videoReview.getByRole('button', { name: 'Back to editing' }).click()
      assert.equal(await editor.inputValue(), captionedVideo)
      await editor.fill('')
      console.log('Composer preview displays a captioned mobile YouTube URL with thumbnail, without publishing or loading the video player.')

      async function checkComposer(width, height, mobile) {
        await page.setViewportSize({ width, height })
        await page.waitForFunction(h => Math.abs(window.visualViewport.height - h) < 2 && Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--preview-viewport-height")) - h) < 2, height)
        const layout = await modal.evaluate(el => {
          const rect = target => {
            const { x, y, width, height, bottom, right } = target.getBoundingClientRect()
            return { x, y, width, height, bottom, right }
          }
          return { dialog: rect(el), header: rect(el.querySelector('.popup-composer-header')),
            editor: rect(el.querySelector('textarea')),
            footer: rect(el.querySelector('.popup-composer-actions')),
            close: rect(el.querySelector('[data-slot="dialog-close"]')),
            preview: rect(el.querySelector('button[type="submit"]')),
            attach: rect(el.querySelector('[aria-label="Attach media"]')),
            editorStyle: (() => { const s = getComputedStyle(el.querySelector('textarea'))
              return { paddingLeft: parseFloat(s.paddingLeft), paddingTop: parseFloat(s.paddingTop),
                background: s.backgroundColor, dialogPaddingLeft: parseFloat(getComputedStyle(el).paddingLeft) } })(),
            viewport: { width: visualViewport.width, height: visualViewport.height, top: visualViewport.offsetTop } }
        })
        const v = layout.viewport
        assert.ok(layout.dialog.bottom <= v.top + v.height + 2, JSON.stringify(layout))
        assert.ok(layout.header.y < layout.close.bottom && layout.close.y < layout.header.bottom, 'Close shares the author header')
        assert.ok(layout.footer.bottom <= v.top + v.height + 2, 'Actions above keyboard')
        assert.ok(layout.preview.x > layout.attach.right, 'Preview right, media left')
        assert.ok(layout.preview.right >= layout.footer.right - 3, 'Preview right-aligned')
        // Writing text is inset from the surface edge, never clipped
        // against the focus outline, on a visible writing surface.
        assert.ok(layout.editorStyle.paddingLeft >= 12, 'Editor text inset horizontally: ' + JSON.stringify(layout.editorStyle))
        assert.ok(layout.editorStyle.paddingTop >= 10, 'Editor text inset vertically')
        assert.notEqual(layout.editorStyle.background, 'rgba(0, 0, 0, 0)', 'Editor surface is visible')
        if (mobile) assert.ok(layout.editorStyle.dialogPaddingLeft >= 16, 'Mobile composer margin')
        if (mobile) {
          assert.ok(Math.abs(layout.dialog.width - v.width) <= 2, 'Mobile full width')
          assert.ok(Math.abs(layout.dialog.height - v.height) <= 2, 'Mobile fills visible viewport')
          assert.ok(layout.editor.height > Math.min(100, height * .25), 'Mobile editor has useful writing room')
        } else {
          assert.ok(layout.dialog.width <= 642 && layout.dialog.width >= 620, 'Desktop centered at 640px')
          assert.ok(layout.dialog.height < v.height, 'Desktop remains a dialog')
        }
      }
      await checkComposer(390, 410, true)
      await checkComposer(320, 285, true)
      await modal.getByRole('button', { name: 'Open distraction-free writing' }).click()
      const mediaWriting = page.getByRole('dialog', { name: 'Distraction-free writing' })
      const attach = mediaWriting.getByRole('button', { name: 'Attach media' })
      const chooseFiles = async files => {
        const chooser = page.waitForEvent('filechooser')
        await attach.click()
        await (await chooser).setFiles(files)
      }
      await chooseFiles({ name: 'broken.avi', mimeType: 'video/x-msvideo', buffer: Buffer.from('avi') })
      await mediaWriting.getByRole('alert').getByText(/broken.avi is not a supported/).waitFor()
      const photo = {
        name: 'test.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXGQAAAAASUVORK5CYII=', 'base64'),
      }
      await chooseFiles(photo)
      await mediaWriting.getByRole('textbox', { name: 'Alt text for photo 1' }).fill('Fixture photo')
      await mediaWriting.getByRole('button', { name: 'Preview', exact: true }).click()
      const mediaReview = mediaWriting.getByRole('region', { name: 'Draft preview' })
      await mediaReview.getByRole('img', { name: 'Fixture photo' }).waitFor()
      await chooseFiles({ ...photo, name: 'second.png' })
      await mediaWriting.getByRole('button', { name: 'Back to editing' }).click()
      await mediaWriting.getByRole('button', { name: 'Remove second.png' }).click()
      await mediaWriting.getByRole('button', { name: 'Return to composer' }).click()
      assert.equal(await modal.getByRole('textbox', { name: 'Alt text for photo 1' }).inputValue(), 'Fixture photo')
      assert.equal(await modal.getByRole('button', { name: 'Remove second.png' }).count(), 0)
      await checkComposer(390, 410, true)
      await modal.getByRole('button', { name: 'Remove test.png' }).click()
      await editor.fill('A longer draft. '.repeat(300))
      await checkComposer(390, 410, true)
      await modal.getByRole('button', { name: 'Preview', exact: true }).click()
      const review = modal.getByRole('region', { name: 'Preview · Message' })
      await review.waitFor()
      assert.ok(await review.getByRole('button', { name: 'Publish', exact: true }).evaluate(el => el.getBoundingClientRect().bottom <= visualViewport.offsetTop + visualViewport.height + 2), 'Publish remains visible')
      await review.getByRole('button', { name: 'Back to editing' }).click()
      assert.equal(await editor.inputValue(), 'A longer draft. '.repeat(300))
      await editor.fill('A short desktop draft.')
      await checkComposer(1100, 810, false)
      const shortHeight = (await editor.boundingBox()).height
      await editor.fill('More room for desktop writing.\n'.repeat(15))
      assert.ok((await editor.boundingBox()).height > shortHeight, 'Desktop editor grows with the draft')
      await checkComposer(1100, 810, false)
      await editor.fill('')
      await modal.getByRole('button', { name: 'Close', exact: true }).click()
      await page.setViewportSize({ width: 390, height: 844 })
      await trigger.waitFor()
      console.log('Composer layout passed 320px and 390px keyboard-sized viewports, long preview, and desktop.')
      const longCard = page.locator('[data-slot="card"]').filter({ has: page.locator('a' + href(longPost) + ' > time') })
      const toggle = longCard.getByRole('button', { name: 'Show more', exact: true })
      await toggle.waitFor()
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
      assert.equal(await longCard.getByText('End of the long story.', { exact: true }).count(), 0)
      assert.equal(await toggle.innerText(), 'Show more')
      const image = longCard.getByRole('group', { name: '1 image', exact: true })
      await image.waitFor()
      assert.equal(await image.locator('img').getAttribute('alt'), 'Long post fixture')
      await toggle.focus()
      await toggle.press('Enter')
      await longCard.getByText('End of the long story.', { exact: true }).waitFor()
      const collapse = longCard.getByRole('button', { name: 'Show less', exact: true })
      assert.equal(await collapse.getAttribute('aria-expanded'), 'true')
      assert.equal(await collapse.innerText(), 'Show less')
      await collapse.click()
      await toggle.waitFor()
      await image.waitFor()
      assert.equal(await longCard.getByText('End of the long story.', { exact: true }).count(), 0)
      await longCard.locator('a' + href(longPost) + ' > time').click()
      await page.getByRole('list', { name: 'Thread' }).getByText('End of the long story.', { exact: true }).waitFor()
      assert.equal(await page.getByRole('button', { name: 'Show more', exact: true }).count(), 0)
      await page.goto(origin + '/app#author/' + encodeURIComponent(replier.slice(0, 44)))
    }
    const missingLink = page.locator('a:visible').filter({ hasText: 'Replying to a message' }).and(page.locator(href('a'.repeat(43) + '=')))
    await missingLink.waitFor()
    assert.equal((await missingLink.textContent()).trim(), 'Replying to a message')
    assert.equal(await missingLink.getByText('Parent edited', { exact: true }).count(), 0)
    const cardFor = text => page.getByText(text, { exact: true }).locator('xpath=ancestor::*[@data-slot="card"][1]')
    const parentSelector = href(parent)
    const parentLink = cardFor('Reply with a visible parent').locator(parentSelector).filter({ visible: true })
    const delayedLink = cardFor('Reply to the delayed revision').locator(parentSelector).filter({ visible: true })
    const changedLabel = 'Changed since this reply'
    await parentLink.waitFor()
    if (hidden) {
      assert.equal((await parentLink.textContent()).trim(), 'Replying to a message')
      assert.equal(await page.getByText('The updated parent excerpt.', { exact: true }).count(), 0)
      assert.equal(await page.getByText('Parent edited', { exact: true }).count(), 0)
      assert.equal(await page.getByText(changedLabel, { exact: true }).count(), 0)
    } else {
      await parentLink.getByText('Original parent text', { exact: true }).waitFor()
      assert.equal(await parentLink.getByText('Parent edited', { exact: true }).count(), 0)
      const latestId = await publish(author, sameText, { name: 'Parent Author', edit: parent })
      assert.notEqual(latestId, earlierEdit.id)
      await page.reload()
      await parentLink.getByText('The updated parent excerpt.', { exact: true }).waitFor()
      await parentLink.getByText('Parent edited', { exact: true }).waitFor()
      await delayedLink.getByText('Parent edited', { exact: true }).waitFor()
      assert.equal(await parentLink.getByText(changedLabel, { exact: true }).count(), 0)
      assert.equal(await delayedLink.getByText(changedLabel, { exact: true }).count(), 0)
      await deliver(earlierEdit)
      await page.reload()
      await delayedLink.getByText(changedLabel, { exact: true }).waitFor()
      assert.equal(await parentLink.getByText(changedLabel, { exact: true }).count(), 0)
      assert.equal(await parentLink.getByText('Original parent text', { exact: true }).count(), 0)
      const replyCard = parentLink.locator('xpath=ancestor::*[@data-slot="card"][1]')
      assert.equal(await replyCard.getByText(/· Edited/).count(), 0)
      assert.equal(await parentLink.locator('a, img').count(), 0)
      await parentLink.click()
      await page.getByRole('list', { name: 'Thread' }).waitFor()
      assert.equal(new URL(page.url()).hash, '#' + parent)
      const parentCard = page.locator('[data-slot="card"]').filter({
        has: page.locator('a' + href(parent) + ' > time'),
      })
      await parentCard.getByRole('button', { name: 'Reply', exact: true }).click()
      const field = page.getByRole('textbox', { name: 'Replying to Parent Author' })
      const composerCard = field.locator('xpath=ancestor::*[@data-slot="card"][1]')
      const replyContext = composerCard.locator(parentSelector).filter({ visible: true })
      await replyContext.getByText('Replying to Parent Author', { exact: true }).waitFor()
      await replyContext.getByText('The updated parent excerpt.', { exact: true }).waitFor()
      await replyContext.getByText('Parent edited', { exact: true }).waitFor()
      assert.equal(await replyContext.getByText(changedLabel, { exact: true }).count(), 0)
      await field.fill('Reply composed in the app')
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      const preview = page.getByRole('region', { name: 'Preview · Replying to Parent Author' })
      await preview.waitFor()
      const previewCard = preview.locator('xpath=ancestor::*[@data-slot="card"][1]')
      await previewCard.locator(parentSelector).filter({ visible: true }).getByText('The updated parent excerpt.', { exact: true }).waitFor()
      await preview.getByRole('button', { name: 'Back to editing' }).click()
      assert.equal(await field.inputValue(), 'Reply composed in the app')
      await replyContext.getByText('The updated parent excerpt.', { exact: true }).waitFor()
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      // Seed the same pending head lookup as the identity import flow.
      await page.evaluate(async author => {
        await new Promise((resolve, reject) => {
          const request = indexedDB.open('wiredove-shadcn-preview-archive:application', 1)
          request.onupgradeneeded = () => request.result.createObjectStore('state')
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const transaction = request.result.transaction('state', 'readwrite')
            transaction.objectStore('state').put(author, 'identity-needs-pull')
            transaction.oncomplete = () => { request.result.close(); resolve() }
            transaction.onabort = () => reject(transaction.error)
          }
        })
      }, replier.slice(0, 44))
      await page.route('**/api/application?after=*', route => route.abort())
      const lookup = page.waitForResponse(r => new URL(r.url()).pathname === '/gossip/heads/v2'
        && new URL(r.url()).searchParams.get('author') === replier.slice(0, 44) && r.ok())
      const saved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/application' && r.request().method() === 'POST' && r.ok())
      await page.getByRole('button', { name: 'Publish', exact: true }).click()
      await lookup
      const artifact = (await saved).request().postDataJSON()
      await page.unroute('**/api/application?after=*')
      const signed = await protocol.verify(artifact.signature, artifact.content)
      assert.equal(signed.parsed.reply, parent)
      assert.equal(signed.parsed.replyRevision, latestId)
      assert.equal(signed.parsed.previous, publicMessage)
      assert.equal(signed.parsed.name, 'Replier')
      assert.equal(signed.parsed.image, '')

      const recipientKey = author.slice(0, 44)
      const recipientHref = '#author/' + encodeURIComponent(recipientKey)
      // Open the recipient via a bare profile link to catch accidental route
      // changes that would send the preview back to Write.
      await page.goto(origin + '/app#' + recipientKey)
      const profileHeading = page.getByRole('heading', { name: 'Parent Author', exact: true })
      await profileHeading.waitFor()
      await page.getByRole('button', { name: 'Write public post mentioning them' }).click()
      const publicBody = 'Public message composed in the app'
      const publicField = page.getByRole('textbox', { name: 'Public message to Parent Author' })
      const recipientLink = page.locator('p').filter({ hasText: /^Public message to Parent Author$/ })
        .getByRole('link', { name: 'Parent Author', exact: true })
      await publicField.fill(publicBody)
      assert.equal(await recipientLink.getAttribute('href'), recipientHref)
      await recipientLink.click()
      assert.equal(await profileHeading.evaluate(heading => document.activeElement === heading), true)
      assert.equal(await publicField.inputValue(), publicBody)
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      await recipientLink.click()
      await page.getByRole('region', { name: 'Preview · Public message to Parent Author' })
        .getByText(publicBody, { exact: true }).waitFor()
      const publicSaved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/application' && r.request().method() === 'POST' && r.ok())
      await page.getByRole('button', { name: 'Publish', exact: true }).click()
      const publicArtifact = (await publicSaved).request().postDataJSON()
      const publicSigned = await protocol.verify(publicArtifact.signature, publicArtifact.content)
      assert.equal(publicSigned.parsed.replyto, recipientKey)
      assert.equal(publicSigned.parsed.reply, undefined)
      assert.equal(publicSigned.parsed.body, publicBody)

      const assertThreadTarget = async (id, label) => {
        const thread = page.getByRole('list', { name: 'Thread' })
        const selected = thread.locator('[aria-current="location"]')
        await selected.locator('a' + href(id) + ' > time').waitFor()
        assert.equal(await selected.count(), 1)
        assert.equal(await selected.getAttribute('aria-label'), label)
        assert.equal(await page.getByText(/posts? in thread/).count(), 0)
        assert.equal(await selected.locator('[data-slot="card"]').evaluate(card =>
          card.classList.contains('ring-muted-foreground/40')), true)
        // Wait for navigation's scroll/focus, not Playwright's action auto-scroll.
        await page.waitForFunction(() => {
          const selected = document.activeElement
          if (selected?.getAttribute('aria-current') !== 'location') return false
          const top = selected.getBoundingClientRect().top
          const headerBottom = document.querySelector('header.sticky').getBoundingClientRect().bottom
          return top >= headerBottom && top <= headerBottom + 32
        })
      }
      // Load a nested reply directly, then follow its timestamp link to another
      // post in the same thread and use browser Back to revisit the reply.
      await page.goto(origin + '/app#' + linkedReply)
      await assertThreadTarget(linkedReply, 'Selected reply')
      const rootTimestamp = page.getByRole('list', { name: 'Thread' })
        .locator('a' + href(threadRoot)).filter({ has: page.locator('time') })
      await rootTimestamp.click()
      await assertThreadTarget(threadRoot, 'Selected post')
      await page.goBack()
      await assertThreadTarget(linkedReply, 'Selected reply')

      await page.goto(origin + '/app#' + deepLink)
      // Exercise a browser without native scroll anchoring (notably mobile).
      await page.addStyleTag({ content: 'html { overflow-anchor: none; }' })
      await assertThreadTarget(deepLink, 'Selected reply')
      const thread = page.getByRole('list', { name: 'Thread' })
      const target = thread.locator('[aria-current="location"]')
      const timestamp = id => thread.locator('a' + href(id) + ' > time')
      await deliver(lateParent)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await timestamp(lateParent.id).waitFor()
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      const top = (await target.boundingBox()).y
      assert.ok(top >= 48 && top <= 80, 'Late parent pushed linked reply out of its anchored position: ' + top)

      await page.mouse.move(190, 400)
      await page.mouse.wheel(0, 300)
      await page.waitForFunction(() => document.querySelector('[aria-current="location"]').getBoundingClientRect().top < 0)
      const readingPosition = await page.evaluate(() => scrollY)
      await deliver(lateRoot)
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await timestamp(lateRoot.id).waitFor()
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
      assert.ok(Math.abs(await page.evaluate(() => scrollY) - readingPosition) < 3,
        'The app snapped back to the link after the reader began scrolling')

      await page.goto(origin + '/app#' + parent)
      const react = parentCard.getByRole('button', { name: 'React', exact: true })
      await react.click()
      const thumbs = page.getByRole('dialog', {name:'Reactions'}).getByRole('button', { name: '👍', exact: true })
      const chip = parentCard.locator('.reaction-toggle').filter({hasText:'👍'})
      await page.getByRole('searchbox', {name:'Search emoji'}).fill('thumbs up')
      await thumbs.click()
      await chip.waitFor()
      await thumbs.waitFor({state:'detached'})
      await page.waitForFunction(() => !document.querySelector('.reaction-toggle')?.disabled)
      assert.equal(await page.evaluate(id => JSON.parse(localStorage.getItem('anproto:emoji-usage:' + id))[0].emoji, replier.slice(0,44)), '👍')
      await page.reload()
      await chip.waitFor()
      assert.equal(await chip.getAttribute('aria-pressed'), 'true')
      await chip.click()
      await chip.waitFor({state:'detached'})
      const repost = parentCard.getByRole('button', { name: 'Repost or quote' })
      await repost.click()
      await page.getByRole('menuitem', { name:'Repost', exact:true }).click()
      await page.getByRole('menu').waitFor({state:'detached'})
      const attribution = parentCard.locator('.repost-attribution')
      const reposter = attribution.getByRole('link')
      await reposter.waitFor()
      assert.equal(await reposter.getAttribute('href'), '#author/' + encodeURIComponent(replier.slice(0, 44)))
      assert.equal(await attribution.locator('svg').getAttribute('aria-hidden'), 'true')
      const authorHeader = parentCard.locator('[data-slot="card-title"]')
      assert.ok(Math.abs((await authorHeader.boundingBox()).x - (await reposter.boundingBox()).x) < 1)
      await repost.click()
      await page.getByRole('menuitem', { name:'Undo repost' }).click()
      await page.getByRole('menu').waitFor({state:'detached'})
      await attribution.waitFor({state:'hidden'})
      await repost.click()
      await page.getByRole('menuitem', { name:'Quote' }).click()
      const quoteField = page.getByRole('textbox', { name:'Quote post' })
      await page.getByRole('menu').waitFor({state:'detached'})
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Quote post', null, {timeout:2000})
      await page.getByRole('button', {name:'Close',exact:true}).click({timeout:4000})
      assert(await repost.evaluate(el => el === document.activeElement))
      await page.keyboard.press('Enter')
      await page.getByRole('menuitem', { name:'Quote' }).focus()
      await page.keyboard.press('Enter')
      await page.getByRole('menu').waitFor({state:'detached'})
      assert(await quoteField.evaluate(el => el === document.activeElement))
      await quoteField.fill('My comment on the original')
      await page.getByRole('button', { name: 'Preview', exact: true }).click()
      const quoteSaved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/application' && r.request().method() === 'POST' && r.ok())
      await page.getByRole('button', { name: 'Publish', exact: true }).click()
      const quoteRecord = (await quoteSaved).request().postDataJSON()
      const quote = await protocol.verify(quoteRecord.signature, quoteRecord.content)
      assert.equal(quote.parsed.type, 'quote')
      assert.equal(quote.parsed.target, parent)
      assert.equal(quote.parsed.body, 'My comment on the original')
      assert.equal(quote.parsed.reply, undefined)

      // A second author can react several ways without creating duplicate activity rows.
      const other = await an.gen()
      const reactToQuote = (emoji, active) => publish(other, '', {
        type: 'reaction', target: quote.id, emoji, active, name: 'Reader',
      })
      await reactToQuote('👍', true)
      await reactToQuote('❤️', true)
      const responseId = await publish(other, 'Can I try this on my **phone**?', {
        name: 'Reader', reply: quote.id, replyto: quote.author,
      })
      await publish(other, '', {name:'Reader',type:'repost',active:true,target:quote.id})
      await publish(other, 'A useful discussion', {name:'Reader',type:'quote',target:quote.id})
      await page.goto(origin + '/app')
      const tabs = page.getByRole('tablist', {name:'Social feed',exact:true})
      await tabs.getByRole('tab', {name:'Activity'}).click()
      const activity = page.getByRole('list', {name:'Post activity'})
      const reactions = activity.locator('[data-activity-kind=reaction]')
      await reactions.filter({hasText:'❤️'}).waitFor({timeout:8000})
      const responseRow = activity.locator('[data-activity-kind=reply]').filter({hasText:'Can I try this on my phone?'})
      const responseLink = responseRow.getByRole('link',{name:'Open reply'})
      await responseLink.waitFor({timeout:8000})
      await responseRow.getByText('My comment on the original',{exact:true}).waitFor()
      await activity.getByText('A useful discussion',{exact:true}).waitFor()
      assert.equal(await activity.locator('li[data-unread=true]').filter({
        has: page.getByText('My comment on the original',{exact:true}),
      }).count(),5)
      for (const width of [320, 390, 1100]) {
        await page.setViewportSize({width, height:844})
        await page.waitForFunction(() => {
          const inbox = document.querySelector('[aria-label="Post activity"]')
          return inbox && [...inbox.querySelectorAll('li')].every(card =>
            card.getBoundingClientRect().left >= -1 && card.getBoundingClientRect().right <= innerWidth + 1)
        })
        if (process.env.PREVIEW && width !== 320) {
          await page.evaluate(() => document.fonts.ready)
          await page.evaluate(() => window.scrollTo(0, 0))
          await page.screenshot({path:join(process.env.PREVIEW,width === 390 ? 'activity.png' : 'activity-desktop.png')})
        }
      }
      await page.setViewportSize({width:390, height:844})
      await responseLink.click()
      await page.getByRole('list', {name:'Thread'}).getByText('Can I try this on my phone?', {exact:true}).waitFor()
      assert.equal(new URL(page.url()).hash, '#' + responseId)
      await page.goBack()
      await responseRow.getByText('Can I try this on my phone?', {exact:true}).waitFor({timeout:4000})
      assert.equal(await responseRow.getAttribute('data-unread'),'false')
      await page.getByRole('button',{name:'Mark all as read'}).click()
      await activity.locator('[data-unread=true]').first().waitFor({state:'detached'})
      await page.reload()
      await responseLink.waitFor({timeout:8000})
      assert.equal(await activity.locator('[data-unread=true]').count(),0)
      await reactions.filter({hasText:'👍'}).getByRole('link').click()
      await page.getByRole('list', {name:'Thread'}).waitFor()
      assert.equal(new URL(page.url()).hash, '#' + quote.id)
      await page.goBack()
      await reactToQuote('👍', false)
      await page.reload()
      await reactions.filter({hasText:'❤️'}).waitFor({timeout:8000})
      await reactions.filter({hasText:'👍'}).waitFor({state:'detached',timeout:8000})
      await reactToQuote('❤️', false)
      await page.reload()
      await responseLink.waitFor({timeout:8000})
      await reactions.filter({hasText:'❤️'}).waitFor({state:'detached',timeout:8000})
      assert.equal(await activity.locator('[data-unread=true]').count(),0)
      await reactToQuote('🎉', true)
      await page.reload()
      await activity.locator('[data-unread=true]').filter({hasText:'🎉'}).waitFor({timeout:8000})
      await tabs.getByRole('tab', {name:'Everyone'}).click()
      await tabs.getByRole('tab', {name:'Everyone', selected:true}).waitFor()
      // A slow confirmation must not leave the already staged post in Preview.
      const text = 'Watching: https://youtu.be/abcdefghijk?t=2m'
      const inlineEditor = page.getByRole('textbox', { name: 'Message', exact: true })
      await inlineEditor.fill(text)
      await page.getByRole('button', { name: 'Open distraction-free writing' }).click()
      const pendingPreview = page.getByRole('dialog', { name: 'Distraction-free writing' })
      const previewAction = pendingPreview.getByRole('button', { name: 'Preview', exact: true })
      assert.equal(await previewAction.innerText(), '')
      await previewAction.click()
      assert.equal(await pendingPreview.getByRole('button', { name: 'Publish', exact: true }).innerText(), '')
      let releasePublish
      const barrier = new Promise(resolve => { releasePublish = resolve })
      const postRequest = page.waitForRequest(r => new URL(r.url()).pathname === '/api/application' && r.method() === 'POST')
      let responseFinished
      const finished = new Promise(resolve => { responseFinished = resolve })
      await page.route('**/api/application', async route => {
        if (route.request().method() !== 'POST') return route.fallback()
        try {
          const response = await route.fetch()
          await barrier
          await route.fulfill({ response })
        } finally { responseFinished() }
      })
      try {
        await pendingPreview.getByRole('button', { name: 'Publish', exact: true }).click()
        const request = await postRequest
        const record = request.postDataJSON()
        await pendingPreview.waitFor({ state: 'hidden', timeout: 3000 })
        const posted = page.locator('[data-post-id="' + record.id + '"]')
        await posted.waitFor({ timeout: 3000 })
        await page.getByText('Sending…', { exact: true }).first().waitFor({ timeout: 3000 })
        assert.equal(await posted.count(), 1, 'Exactly one staged post')
        assert.equal(await inlineEditor.inputValue(), '', 'Draft clears on durable staging')
        await inlineEditor.fill('Next draft while delivery is pending')
        releasePublish()
        await page.getByText('Sending…', { exact: true }).first().waitFor({ state: 'hidden' })
        assert.equal(await inlineEditor.inputValue(), 'Next draft while delivery is pending', 'Confirmation must not clear a newer draft')
        assert.equal(await posted.count(), 1)
      } finally {
        releasePublish()
        await finished
        await page.unroute('**/api/application')
      }
      console.log('Delayed confirmation leaves one staged post and an editable composer; newer draft survives confirmation.')
    }
    await context.close()
  }
  console.log('Reply and public-message previews passed, including recipient navigation, signed message content, and mobile thread hashlinks with late ancestors.')
  }
} finally {
  await browser?.close()
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit')
    app.kill('SIGTERM')
    await exited
  }
  await relay?.stop()
  await rm(dir, { recursive: true, force: true })
}
