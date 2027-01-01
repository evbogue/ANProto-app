// A feed refresh reconstructs verified record objects. The active player and
// its poster must not be replaced unless its actual media or content changes.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { chromium } from './isolated-browser.mjs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const server = await createServer({ root, server: { host:'127.0.0.1', port:0 } })
let browser
try {
  await server.listen()
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args:['--no-sandbox','--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage({ viewport: { width:390, height:844 } })
  // Supply a square poster without contacting any real media server.
  await page.route('**/still.jpg', route => route.fulfill({
    contentType:'image/svg+xml', body:'<svg xmlns="http://www.w3.org/2000/svg" width="360" height="360"><rect width="360" height="360" fill="teal"/></svg>'
  }))
  await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/scripts/fixtures/video-rerender.html')
  await page.locator('.media-load img').waitFor()
  await page.evaluate(() => { window.preview = document.querySelector('.media-post'); window.renderRevision(undefined, 'Updated profile') })
  await page.waitForTimeout(250)
  assert.ok(await page.evaluate(() => window.preview === document.querySelector('.media-post')), 'equivalent revised media must preserve the original preview')
  const prior = await page.locator('.media-load').boundingBox()
  for (let i=0;i<5;i++) { await page.evaluate(() => window.renderRevision()); await page.waitForTimeout(50) }
  assert.deepEqual(await page.locator('.media-load').boundingBox(), prior, 'preview must not jump on feed re-indexing')
  await page.evaluate(() => window.renderRevision('B'.repeat(43)))
  await page.waitForFunction(() => window.preview !== document.querySelector('.media-post'))
  await page.locator('.media-load img').waitFor()
  // Encode a short fixture in the local browser, then play through the
  // regular AndFS server-source path. No public media or writes are needed.
  const clip = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 160
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(15)
    const recorder = new MediaRecorder(stream, { mimeType:'video/webm;codecs=vp8' })
    const parts = []
    recorder.ondataavailable = e => parts.push(e.data)
    const stopped = new Promise(done => { recorder.onstop = done })
    recorder.start()
    for (let i=0;i<60;i++) {
      ctx.fillStyle = '#168'; ctx.fillRect(0,0,160,160)
      ctx.fillStyle = '#eee'; ctx.fillRect(i,30,30,70)
      await new Promise(done => setTimeout(done,67))
    }
    recorder.stop(); await stopped; stream.getTracks().forEach(track => track.stop())
    return [...new Uint8Array(await new Blob(parts).arrayBuffer())]
  }))
  await page.route(url => /^\/media\/[A-B]{43}$/.test(url.pathname), route => route.fulfill({
    status:200, headers:{'content-type':'video/webm','content-length':String(clip.length)},
    ...(route.request().method() === 'HEAD' ? {} : {body:clip})
  }))
  await page.evaluate(size => window.renderRevision('A'.repeat(43),'Author',size),clip.length)
  await page.locator('.media-load img').waitFor()
  await page.getByRole('button',{name:/Play Fixture/}).click()
  await page.waitForFunction(() => document.querySelector('.media-player')?.currentTime > .1)
  await page.evaluate(() => { window.activePlayer = document.querySelector('.media-player'); window.renderRevision() })
  await page.waitForFunction(() => document.querySelector('.media-player')?.currentTime > .5)
  assert.ok(await page.evaluate(() => window.activePlayer === document.querySelector('.media-player')), 'playback must survive re-indexing')
  console.log('PASS: unchanged edits preserve preview and ongoing playback; a new attachment replaces them')
} finally { await browser?.close(); await server.close() }
