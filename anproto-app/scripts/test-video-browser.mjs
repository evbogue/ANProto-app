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
  await modal.locator('input[type=file]').setInputFiles(file)
  await modal.getByRole('textbox').first().fill('A long video')
  await modal.getByRole('button', { name: 'Preview', exact: true }).click()
  await modal.getByRole('button', { name: 'Skip', exact: true }).click()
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
  assert.equal(/^poster: .*\/#[A-Za-z0-9_-]{43}/m.test(record.content), !blankPoster, 'only a real picture is signed as the poster')
  if (blankPoster) {
    // The author's browser has history: here a leftover upload whose copy is
    // unreadable, and an older worker that does not know about streams yet.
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
    await page.addInitScript(() => {
      const load = window.fetch
      let old = true
      window.fetch = (url, options) => {
        if (!old || !String(url).startsWith('/media-stream/')) return load(url, options)
        old = false
        return Promise.resolve(new Response(null, { status: 404 }))
      }
    })
    await page.reload()
    await showsStill().catch(() => { throw Error('an older worker must not hide the still') })
    console.log('author: still shown with history in the browser')
  }
  await author.close()

  const webID = id.replaceAll('+', '-').replaceAll('/', '_').replace(/=$/, '')
  for (const [name, options] of [['streaming', {}], ['full download', { serviceWorkers: 'block' }]]) {
    const reader = await context(options)
    const blocks = new Set()
    reader.on('request', request => {
      const match = /\/blobs\/([A-Za-z0-9_-]{43})$/.exec(new URL(request.url()).pathname)
      if (match) blocks.add(match[1])
    })
    const page = await reader.newPage()
    if (blankReader) await page.addInitScript(noVideoDrawing)
    await page.goto(origin + '/#' + id)
    const play = page.getByRole('button', { name: /^Play .*MB$/ }).first()
    if (blankPoster && process.env.FFMPEG_PATH) {
      // The server's still appears with or without a worker, before any video.
      const still = play.locator('img')
      await still.waitFor({ timeout: 20000 })
      assert.match(await still.getAttribute('src'), /\/still\.jpg$/)
      if (process.env.EXPECT_SQUARE) assert.ok(await still.evaluate(element => Math.abs(element.naturalWidth / element.naturalHeight - 1) < 0.05))
      assert.equal(blocks.size, 0)
      await play.click()
      await page.waitForFunction(() => document.querySelector('.media-post > video')?.currentTime > 0.5, null, { timeout: 60000 })
      if (process.env.EXPECT_SQUARE && !blankReader) assert.ok(await page.locator('.media-post > video').evaluate(element => Math.abs(element.clientWidth / element.clientHeight - 1) < 0.05), 'the player hides the bars')
      console.log(`${name}: server still without video, then played`)
      await reader.close(); continue
    }
    // Without the server's still, taking one needs the streaming worker.
    if (blankPoster && options.serviceWorkers) { await reader.close(); continue }
    if (blankPoster) {
      // The browser shows the frame itself, without a canvas or the whole file.
      const still = play.locator('video')
      await still.waitFor({ timeout: 40000 })
      await page.waitForFunction(() => document.querySelector('.media-load video')?.readyState >= 2, null, { timeout: 20000 })
      await new Promise(done => setTimeout(done, 2000))
      assert.ok(blocks.size < 40, 'the still must not download the video: ' + blocks.size)
      if (process.env.EXPECT_SQUARE && !blankReader) assert.ok(await still.evaluate(element => Math.abs(element.clientWidth / element.clientHeight - 1) < 0.05), 'the still hides the bars')
      const stillBlocks = blocks.size
      // A hard reload bypasses the worker; the still must come back anyway.
      await (await reader.newCDPSession(page)).send('Page.reload', { ignoreCache: true })
      await page.waitForFunction(() => document.querySelector('.media-load video')?.readyState >= 2, null, { timeout: 20000 })
      await page.screenshot({ path: join(tmpdir(), 'anproto-video-native-still.png') })
      await play.click()
      await page.waitForFunction(() => document.querySelector('.media-post > video')?.currentTime > 0.5, null, { timeout: 20000 })
      assert.equal(await page.locator('.media-load').count(), 0)
      console.log(`${name}: native still after ${stillBlocks} of ${total} blocks, then played`)
      await reader.close(); continue
    }
    await play.locator('img').waitFor({ timeout: 20000 })
    const range = await play.locator('img').evaluate(async image => {
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0, 32, 32)
      const { data } = context.getImageData(0, 0, 32, 32)
      return Math.max(...data.filter((_, index) => index % 4 !== 3)) - Math.min(...data.filter((_, index) => index % 4 !== 3))
    })
    assert.ok(range > 12, 'the still shows a picture')
    if (!options.serviceWorkers) await page.waitForFunction(() => navigator.serviceWorker.controller)
    const beforeClick = blocks.size
    assert.ok(beforeClick < (blankPoster ? 40 : 12), 'the video must not download before a click: ' + beforeClick)
    await page.screenshot({ path: join(tmpdir(), 'anproto-video-poster.png') })
    await play.click()
    const video = page.locator('video')
    await video.waitFor({ timeout: 60000 })
    await page.waitForFunction(() => document.querySelector('video').currentTime > 0.5, null, { timeout: 20000 })
    const streamed = (await video.getAttribute('src')).startsWith('/media-stream/')
    assert.equal(streamed, !options.serviceWorkers, name)
    if (streamed) {
      const early = blocks.size - beforeClick
      assert.ok(early < total * 0.75, `playback started after ${early} of ${total} chunks`)
      const duration = await video.evaluate(element => element.duration)
      if (Number.isFinite(duration)) {
        await video.evaluate(element => { element.currentTime = element.duration * 0.9 })
        await page.waitForFunction(() => { const v = document.querySelector('video'); return !v.seeking && v.readyState >= 2 && v.currentTime >= v.duration * 0.9 }, null, { timeout: 20000 })
      }
      const shape = await video.evaluate(element => [element.classList.contains('media-fitted'), element.clientWidth / element.clientHeight])
      if (process.env.EXPECT_SQUARE) assert.ok(shape[0] && Math.abs(shape[1] - 1) < 0.05, 'the player hides the bars: ' + shape)
      console.log(`${name}: playing after ${early} of ${total} chunks; duration ${duration}`)
    } else assert.ok(blocks.size >= total)
    await reader.close()
  }

  const response = await fetch(origin + '/' + webID)
  const html = await response.text()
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
