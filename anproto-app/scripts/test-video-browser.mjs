// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-video-browser.mjs [video.webm]
// Publishes a video over 32 MiB, interrupts and resumes its upload, then plays
// it as a new reader. Without an argument it records and pads a short clip.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { seedBrowserIdentity } from '../../shared/tests/fixtures/browser-identity.cjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { an } from '../../shared/vendor/anproto/an.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const chunkSize = 262144
// BLANK_POSTER=1 publishes from a browser that cannot draw video frames, so
// readers must take their own still from the start of the video.
// EXPECT_SQUARE=1 checks a file whose square picture sits between black bars.
const blankPoster = process.env.BLANK_POSTER === '1'
// BLANK_READER=1 does the same to readers.
const blankReader = process.env.BLANK_READER === '1'
function noVideoDrawing() {
  const draw = CanvasRenderingContext2D.prototype.drawImage
  CanvasRenderingContext2D.prototype.drawImage = function (source, ...rest) {
    if (!(source instanceof HTMLVideoElement)) return draw.call(this, source, ...rest)
  }
}
const dir = await mkdtemp(join(tmpdir(), 'anproto-video-'))
let relay, app, browser

async function recordClip() {
  const page = await browser.newPage()
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 640; canvas.height = 360
    const context = canvas.getContext('2d')
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm;codecs=vp8' })
    const parts = []
    recorder.ondataavailable = event => parts.push(event.data)
    const stopped = new Promise(done => { recorder.onstop = done })
    recorder.start()
    for (let frame = 0; frame < 90; frame++) {
      context.fillStyle = `hsl(${frame * 4} 80% 50%)`; context.fillRect(0, 0, 640, 360)
      context.fillStyle = '#fff'; context.fillRect(100 + frame, 80, 200, 200)
      await new Promise(requestAnimationFrame)
    }
    recorder.stop(); await stopped
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
  })
  await page.close()
  // An EBML Void element is ignored by players and brings the file over 32 MiB.
  const size = 40 * 1024 * 1024
  const header = Buffer.alloc(9); header[0] = 0xec
  header.writeBigUInt64BE(0x0100000000000000n | BigInt(size), 1)
  const padding = Buffer.alloc(size)
  for (let offset = 0; offset < size; offset += chunkSize) padding.writeUInt32LE(offset + 1, offset)
  const file = join(dir, 'recorded.webm')
  await writeFile(file, Buffer.concat([Buffer.from(bytes), header, padding]))
  return file
}

try {
  relay = await launchAPDS(join(dir, 'apds'))
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
  const file = process.argv[2] ? resolve(process.argv[2]) : await recordClip()
  const { size } = await stat(file)
  const total = Math.ceil(size / chunkSize)
  assert.ok(size > 32 * 1024 * 1024, 'the fixture must exceed the previous limit')
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  app = spawn(process.execPath, ['serve-app-node.js'], { stdio: ['ignore', 'pipe', 'inherit'], env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
    NOTIFICATIONS_RELAY_POLL_MS: '0', APDS_ORIGIN: relay.origin, APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'),
    APDS_ALTERNATE_RELAY_URL: '', PUBLIC_SHARE_ORIGIN: origin, PUBLIC_SHARE_APP_ORIGIN: origin,
  } })
  await once(app.stdout, 'data')

  const context = async (options = {}) => {
    const created = await browser.newContext({ viewport: { width: 1024, height: 844 }, ...options })
    await created.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    created.setDefaultTimeout(10000)
    return created
  }
  const key = await an.gen()
  const author = await context()
  await seedBrowserIdentity(author, origin, key)
  const sent = []
  author.on('requestfinished', request => { if (request.method() === 'PUT') sent.push(request.url()) })
  let page = await author.newPage()
  // Browsers that draw too early return blank frames at first.
  if (blankPoster) await page.addInitScript(noVideoDrawing)
  await page.goto(origin)
  await page.getByRole('button', { name: 'New post', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'New post' })
  await modal.locator('input[type=file]').setInputFiles({ name: 'broken.avi', mimeType: 'video/x-msvideo', buffer: Buffer.from('avi') })
  await modal.getByText('broken.avi is not a supported photo, audio, or video format.').waitFor()
  const editor = modal.getByRole('textbox').first()
  await editor.fill('Before the video\n\nAfter the video')
  await editor.evaluate(field => field.setSelectionRange('Before the video'.length, 'Before the video'.length))
  await modal.locator('input[type=file]').setInputFiles(file)
  await modal.getByRole('button', { name: 'Preview', exact: true }).click()
  await modal.getByRole('button', { name: 'Skip', exact: true }).click()
  await modal.locator('video').waitFor()
  assert.deepEqual(await modal.locator('p, video').evaluateAll(nodes => nodes
    .map(node => node.tagName === 'VIDEO' ? 'Player' : node.textContent.trim())
    .filter(value => ['Before the video', 'Player', 'After the video'].includes(value))),
  ['Before the video', 'Player', 'After the video'])
  // Hold the upload part way through, then close the tab.
  const holdAfter = Math.floor(total / 3)
  let started = 0
  await author.route(url => /^\/api\/media\/.{43}\/.{43}$/.test(url.pathname), route => {
    if (++started <= holdAfter) return route.continue()
  })
  await modal.getByRole('button', { name: 'Publish', exact: true }).click()
  await page.getByText(/Uploading .*: \d+% of/).waitFor()
  while (sent.length < holdAfter) await new Promise(done => setTimeout(done, 50))
  await page.close()
  await author.unrouteAll({ behavior: 'ignoreErrors' })
  const stored = new Set(sent.slice(0, holdAfter))
  const interrupted = stored.size
  const resumedFrom = sent.length
  assert.ok(interrupted < total)

  page = await author.newPage()
  await page.goto(origin)
  await page.getByRole('button', { name: /retry/i }).first().click()
  await page.getByText('Published', { exact: true }).waitFor({ timeout: 60000 })
  // The server only publishes complete files. A chunk that was in flight when
  // the tab closed can arrive unreported, so compare against confirmed ones.
  const resumed = sent.slice(resumedFrom)
  assert.ok(!resumed.some(url => stored.has(url)), 'no stored chunk was sent twice')
  assert.equal(new Set(resumed).size, resumed.length)
  const { ids } = await (await fetch(relay.origin + '/records/sync?recent=1')).json()
  const id = ids.at(-1)
  const { records: [record] } = await (await fetch(relay.origin + '/records/sync?id=' + encodeURIComponent(id))).json()
  assert.match(record.content, /Before the video\n+\[Play video\]\(\/#.{43}\)\n+After the video/)
  assert.equal(/^poster: .*\/#[A-Za-z0-9_-]{43}/m.test(record.content), !blankPoster, 'only a real picture is signed as the poster')
  if (blankPoster) {
    // The author's browser has history: here a leftover upload whose copy is
    // unreadable.
    const showsStill = () => page.waitForFunction(() => document.querySelector('.media-load video')?.readyState >= 2 || document.querySelector('.media-load img')?.naturalWidth > 0, null, { timeout: 20000 })
    await page.goto(origin + '/#' + id)
    await showsStill()
    const file = /^andfs: (\S+)/m.exec(record.content)[1]
    await page.evaluate(async ([author, file]) => {
      const name = (await indexedDB.databases()).map(db => db.name).find(name => /preview-.*:application$/.test(name))
      const db = await new Promise((done, fail) => { const open = indexedDB.open(name); open.onsuccess = () => done(open.result); open.onerror = fail })
      const store = db.objectStoreNames[0]
      const write = db.transaction(store, 'readwrite')
      write.objectStore(store).put({ file: new File(['lost'], 'lost.mp4', { type: 'video/mp4' }) }, 'media-upload:' + author + ':' + file)
      await new Promise((done, fail) => { write.oncomplete = done; write.onerror = fail })
      db.close()
    }, [key.slice(0, 44), file])
    await page.reload()
    await showsStill().catch(() => { throw Error('an unreadable local copy must not hide the still') })
    await page.getByRole('button', { name: /^Play .*MB$/ }).first().click()
    await page.waitForFunction(() => document.querySelector('.media-post > video')?.currentTime > 0.5, null, { timeout: 20000 })
    console.log('author: still shown with history in the browser')
  }
  await author.close()

  const webID = id.replaceAll('+', '-').replaceAll('/', '_').replace(/=$/, '')
  const response = await fetch(origin + '/' + webID)
  const html = await response.text()
  assert.match(html, /Before the video[\s\S]*?<video controls[\s\S]*?After the video/)
  const videoID = /^andfs: (\S+)/m.exec(record.content)[1]
  // Playback never depends on the service worker, so readers run without one.
  for (const serverHasFile of [true, false]) {
    const reader = await context({ serviceWorkers: 'block' })
    const blocks = new Set()
    reader.on('request', request => {
      const match = /\/blobs\/([A-Za-z0-9_-]{43})$/.exec(new URL(request.url()).pathname)
      if (match) blocks.add(match[1])
    })
    const isFile = url => url.pathname === '/media/' + videoID
    if (!serverHasFile) await reader.route(isFile, route => route.fulfill({ status: 404 }))
    let page = await reader.newPage()
    if (blankReader) await page.addInitScript(noVideoDrawing)
    await page.goto(origin + '/#' + id)
    const start = () => page.getByRole('button', { name: /^Play .*MB$/ }).first()
    await start().waitFor()
    assert.deepEqual(await page.locator('.preview-post-body p, .preview-post-body .media-post').evaluateAll(nodes => nodes
      .map(node => node.matches('.media-post') ? 'Player' : node.textContent.trim())
      .filter(value => ['Before the video', 'Player', 'After the video'].includes(value))),
    ['Before the video', 'Player', 'After the video'])
    console.log('The published video stays between paragraphs in the app and signed-out view.')
    const status = text => page.locator('.media-status', { hasText: text }).waitFor({ timeout: 60000 })
    const playing = () => page.waitForFunction(() => document.querySelector('.media-post > video')?.currentTime > 0.5, null, { timeout: 60000 })
    const source = () => page.locator('.media-post > video').getAttribute('src')
    const serverStill = blankPoster && process.env.FFMPEG_PATH
    if (!blankPoster || serverStill) {
      const still = start().locator('img')
      await still.waitFor({ timeout: 20000 })
      assert.equal((await still.getAttribute('src')).endsWith('/still.jpg'), Boolean(serverStill))
      const [range, shape] = await still.evaluate(async image => {
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 32
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0, 32, 32)
        const light = context.getImageData(0, 0, 32, 32).data.filter((_, index) => index % 4 !== 3)
        return [Math.max(...light) - Math.min(...light), image.naturalWidth / image.naturalHeight]
      })
      assert.ok(range > 12, 'the still shows a picture')
      if (process.env.EXPECT_SQUARE) assert.ok(Math.abs(shape - 1) < 0.05, 'the still hides the bars')
    } else if (serverHasFile) {
      // Without any picture, a paused player shows the first frame itself.
      await start().locator('video').waitFor({ timeout: 20000 })
      await page.waitForFunction(() => document.querySelector('.media-load video')?.readyState >= 2, null, { timeout: 20000 })
    }
    await page.screenshot({ path: join(tmpdir(), 'anproto-video-poster.png') })
    assert.ok(blocks.size < 12, 'the video must not sync before a click: ' + blocks.size)
    assert.equal(await page.getByText('Direct video link').count(), 0, 'the link stays out of the post')
    await page.getByRole('button', { name: 'More message actions' }).first().click()
    const direct = page.getByRole('menuitem', { name: 'Direct video link' })
    assert.equal(await direct.evaluate(link => link.href), origin + '/media/' + videoID)
    assert.equal(await direct.getAttribute('target'), '_blank')
    await page.keyboard.press('Escape')
    await start().click()
    await playing()
    if (!serverHasFile) {
      assert.match(await source(), /^blob:/)
      assert.ok(blocks.size >= total)
      console.log('blocks only: played after a verified sync')
      await reader.close(); continue
    }
    assert.equal(await source(), origin + '/media/' + videoID + (extname(file) === '.mov' ? '?as=mp4' : ''))
    const early = blocks.size
    const video = page.locator('.media-post > video')
    const duration = await video.evaluate(element => element.duration)
    if (Number.isFinite(duration)) {
      await video.evaluate(element => { element.currentTime = element.duration * 0.9 })
      await page.waitForFunction(() => { const v = document.querySelector('.media-post > video'); return !v.seeking && v.readyState >= 2 && v.currentTime >= v.duration * 0.9 }, null, { timeout: 20000 })
    }
    if (process.env.EXPECT_SQUARE && !blankReader) assert.ok(await video.evaluate(element =>
      element.classList.contains('media-fitted') && Math.abs(element.clientWidth / element.clientHeight - 1) < 0.05), 'the player hides the bars')
    await status('Synced to this device')
    assert.ok(blocks.size >= total)

    // From now on the video plays from this device, even if the server is gone.
    const revisit = async () => { await page.close(); blocks.clear(); page = await reader.newPage(); await page.goto(origin + '/#' + id); await start().click(); await playing() }
    const gone = url => isFile(url) || url.pathname.startsWith('/blobs/')
    await reader.route(gone, route => route.abort())
    await revisit()
    assert.match(await source(), /^blob:/)
    await status('Playing from this device')
    await reader.unroute(gone)

    // A copy that lost a block falls back to the server and syncs only that block.
    await page.evaluate(async videoID => {
      const db = await new Promise((done, fail) => { const open = indexedDB.open('anproto-andfs-media-v1'); open.onsuccess = () => done(open.result); open.onerror = fail })
      const blocks = db.transaction('blocks').objectStore('blocks')
      const manifest = await new Promise(done => { blocks.get(videoID).onsuccess = event => done(JSON.parse(new TextDecoder().decode(event.target.result))) })
      const write = db.transaction('blocks', 'readwrite')
      write.objectStore('blocks').put(new Uint8Array(262144), manifest.chunks[3])
      await new Promise(done => { write.oncomplete = done })
      db.close()
    }, videoID)
    await revisit()
    assert.equal(new URL(await source()).pathname, '/media/' + videoID)
    await status('Synced to this device')
    console.log(`server first: playing after ${early} of ${total} blocks; synced, replayed from this device, repaired`)
    await reader.close()
  }

  const preview = /<meta property="og:image" content="([^"]+)"/.exec(html)[1]
  // Set FFMPEG_PATH to check the server's own still for a post without a poster.
  if (!blankPoster || process.env.FFMPEG_PATH) {
    assert.equal(preview.endsWith('/still.jpg'), blankPoster)
    const image = await fetch(preview)
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('content-type'), 'image/jpeg')
    console.log('link preview:', (await image.arrayBuffer()).byteLength, 'byte picture')
  }
  if (!blankReader) for (const width of [390, 1024]) {
    const visitor = await context({ viewport: { width, height: 844 } })
    const page = await visitor.newPage()
    await page.goto(origin + '/' + webID)
    if (process.env.EXPECT_SQUARE) await page.waitForFunction(() => {
      const video = document.querySelector('.playback video.media-fitted')
      return video && Math.abs(video.clientWidth / video.clientHeight - 1) < 0.05
    })
    await page.screenshot({ path: join(tmpdir(), `anproto-video-share-${width}.png`) })
    const app = await visitor.newPage()
    await app.goto(origin + '/#' + id)
    if (blankPoster) { await visitor.close(); continue }
    const still = app.locator('.media-load img')
    await still.waitFor({ timeout: 20000 })
    if (process.env.EXPECT_SQUARE) assert.ok(await still.evaluate(async image => { await image.decode(); return Math.abs(image.naturalWidth / image.naturalHeight - 1) < 0.05 }), 'the still hides the bars')
    await app.screenshot({ path: join(tmpdir(), `anproto-video-app-${width}.png`) })
    await visitor.close()
  }
  if (blankPoster) assert.match(html, /<video controls playsinline preload="metadata" src="[^"]+#t=0\.1"/)
  else assert.match(html, /<video controls playsinline poster="\/media\/[A-Za-z0-9_-]{43}" preload="none"/)
  if (!blankPoster) assert.match(html, /<meta property="og:image" content="[^"]+\/media\/[A-Za-z0-9_-]{43}">/)
  console.log(`PASS: ${basename(file)} (${extname(file)}, ${(size / 1e6).toFixed(0)} MB) uploaded, resumed after ${interrupted} of ${total} chunks, and played`)
} catch (error) {
  const pages = browser?.contexts().flatMap(item => item.pages()) || []
  await pages.at(-1)?.screenshot({ path: join(tmpdir(), 'anproto-video-failure.png') }).catch(() => {})
  throw error
} finally {
  await browser?.close()
  if (app && app.exitCode === null) { const stopped = once(app, 'exit'); app.kill(); await stopped }
  await relay?.stop()
  await rm(dir, { recursive: true, force: true })
}
