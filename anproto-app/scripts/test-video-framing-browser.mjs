// Build the app before running. No network, identity, or public posts needed.
// A real WebM has a square picture baked into a portrait frame; a simulated
// server supplies the cropped still. Android-like canvas failure must not
// revert the inline player to the encoded portrait ratio. A signed poster still
// has its bars, and a dark scene must not bring them back during playback.
// Set BROWSER=firefox to run the same checks there; its image sizes lag behind
// a source change. This page never loads the app, so nothing dials a relay.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { firefox } from '../../shared/node_modules/playwright/index.mjs'
import { chromium } from './isolated-browser.mjs'

const root = resolve(import.meta.dirname, '../..')
const assets = await readdir(resolve(root, 'anproto-app/dist/assets'))
const css = assets.find(file => file.startsWith('index-') && file.endsWith('.css'))
assert.ok(css, 'build the app first')
const files = new Map()
const fixtures = [
  { id: 'A'.repeat(43), width: 360, height: 640, picture: 360, ratio: 1 },
  { id: 'B'.repeat(43), width: 360, height: 640, ratio: 360 / 640 },
  { id: 'C'.repeat(43), width: 640, height: 360, ratio: 640 / 360 },
]
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname
    const media = /^\/media\/([A-C]{43})(\/still\.jpg|\/poster\.jpg)?$/.exec(path)
    if (media) {
      const file = files.get(media[1])
      if (!file) { res.writeHead(404).end(); return }
      const data = media[2] === '/poster.jpg' ? file.poster : media[2] ? file.still : file.video
      res.writeHead(200, { 'content-type': media[2] ? 'image/jpeg' : 'video/webm', 'content-length': data.length }).end(data)
      return
    }
    if (path.startsWith('/signed/')) {
      const id = path.split('/').at(-1)
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/${css}"><main class="preview-post-body" style="width:100%;max-width:650px;padding:8px"><div id="target"></div></main><script type="module">
        import {renderAndFSMedia} from '/shared/client/ui/media-render.js'
        import {describeAndFSFile} from '/shared/client/andfs.js'
        const bytes = new Uint8Array(await (await fetch('/media/${id}/poster.jpg')).arrayBuffer())
        const { manifestHash } = await describeAndFSFile(new File([bytes], 'poster.jpg', {type:'image/jpeg'}))
        renderAndFSMedia({type:'video',andfs:'${id}',mime:'video/webm',media_name:'Test picture',poster:'/#'+manifestHash},document.querySelector('#target'),{fetchImpl:async()=>new Response(null,{status:404}),fetchFile:async()=>bytes,serverMedia:async()=>'/media/${id}'})
      </script>`)
      return
    }
    // Older posts reach a signed-out page from its next page while scrolling.
    if (path.startsWith('/paged/')) {
      res.writeHead(200, { 'content-type': 'text/html' }).end(`<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/shared/public-share.css"><main data-profile-posts></main><div data-profile-pagination><a href="/static/${path.split('/').at(-1)}">Older</a><span role="status"></span></div><script type="module" src="/shared/client/ui/share-pagination.js"></script>`)
      return
    }
    if (path.startsWith('/app/') || path.startsWith('/static/')) {
      const id = path.split('/').at(-1)
      const isApp = path.startsWith('/app/')
      res.writeHead(200, { 'content-type': 'text/html' }).end(isApp
        ? `<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/assets/${css}"><main class="preview-post-body" style="width:100%;max-width:650px;padding:8px"><div id="target"></div></main><script type="module">import {renderAndFSMedia} from '/shared/client/ui/media-render.js';renderAndFSMedia({type:'video',andfs:'${id}',mime:'video/webm',media_name:'Test picture'},document.querySelector('#target'),{stillURL:()=>'/media/${id}/still.jpg',serverMedia:async()=>'/media/${id}'});</script>`
        : `<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/shared/public-share.css"><main data-profile-posts><div class="body" style="width:100%;max-width:650px;padding:8px"><div class="playback playback-video"><span class="playback-label">Test picture · 102 MB</span><video controls playsinline preload="metadata" src="/media/${id}#t=0.1"></video></div></div></main><script type="module" src="/shared/client/ui/share-video.js"></script>`)
      return
    }
    if (path === '/') { res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>'); return }
    const file = path.startsWith('/assets/') ? resolve(root, 'anproto-app/dist', '.' + path) : resolve(root, '.' + path)
    if (!file.startsWith(root + '/')) { res.writeHead(403).end(); return }
    const type = path.endsWith('.js') || path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'application/octet-stream'
    res.writeHead(200, { 'content-type': type }).end(await readFile(file))
  } catch { if (!res.headersSent) res.writeHead(404); res.end() }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
let browser, reader
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] })
  // Fixtures always come from Chromium, so both browsers check the same files.
  reader = process.env.BROWSER === 'firefox'
    ? await firefox.launch({ firefoxUserPrefs: { 'media.autoplay.default': 0 } }) : browser
  const maker = await browser.newPage()
  await maker.goto(origin)
  for (const fixture of fixtures) {
    const data = await maker.evaluate(async ({width, height, picture}) => {
      const canvas = document.createElement('canvas')
      canvas.width = width; canvas.height = height
      const still = document.createElement('canvas')
      still.width = width; still.height = picture || height
      const draw = canvas.getContext('2d')
      const frame = dark => {
        draw.fillStyle = '#000'; draw.fillRect(0, 0, width, height)
        draw.fillStyle = '#c54'; draw.fillRect(0, (height-still.height)/2, width, still.height)
        draw.fillStyle = '#8df'; draw.fillRect(width / 4, (height-still.height)/2+10, width/2, still.height/3)
        // Only the lower part of the picture stays lit.
        if (dark) { draw.fillStyle = '#000'; draw.fillRect(0, 0, width, height*.6) }
      }
      frame()
      still.getContext('2d').drawImage(canvas, 0, (height-still.height)/2, width, still.height, 0, 0, width, still.height)
      const poster = canvas.toDataURL('image/jpeg').split(',')[1]
      const recorder = new MediaRecorder(canvas.captureStream(15), { mimeType: 'video/webm;codecs=vp8' })
      const parts = []
      recorder.ondataavailable = e => parts.push(e.data)
      const stopped = new Promise(done => recorder.onstop = done)
      recorder.start()
      for (let i=0; i<45; i++) { frame(picture && i > 15); await new Promise(r => setTimeout(r, 67)) }
      recorder.stop(); await stopped
      return { poster, video: [...new Uint8Array(await new Blob(parts).arrayBuffer())], still: still.toDataURL('image/jpeg').split(',')[1] }
    }, fixture)
    files.set(fixture.id, { video: Buffer.from(data.video), still: Buffer.from(data.still, 'base64'), poster: Buffer.from(data.poster, 'base64') })
  }
  await maker.close()
  for (const width of [390, 1100]) for (const view of ['app', 'signed', 'static', 'paged']) {
    const context = await reader.newContext({ viewport: { width, height: 844 } })
    if (view !== 'signed') await context.addInitScript(() => {
      const draw = CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage = function(source, ...args) {
        if (!(source instanceof HTMLVideoElement)) return draw.call(this, source, ...args)
      }
    })
    for (const { id, ratio } of fixtures) {
      const page = await context.newPage()
      await page.goto(origin + '/' + view + '/' + id)
      const player = view === 'static' || view === 'paged' ? '.playback video' : '.media-post > video'
      if (!['static', 'paged'].includes(view)) {
        await page.locator('.media-load img').waitFor()
        const before = await page.locator('.media-load').evaluate(el => el.clientWidth/el.clientHeight)
        assert.ok(Math.abs(before-ratio)<0.05, 'preview follows picture: '+before)
        await page.getByRole('button', { name: 'Play Test picture' }).click()
      } else {
        // A paused player may already show its own frame instead of the still.
        await page.waitForFunction(([selector, ratio]) => {
          const el = document.querySelector(selector)
          return el && Math.abs(el.clientWidth/el.clientHeight - ratio) < 0.05
        }, [player, ratio])
        if (width === 1100 && process.env.SHOT) await page.screenshot({ path: process.env.SHOT + view + ratio.toFixed(1) + '.png' })
        const layout = await page.evaluate(() => {
          const box = selector => document.querySelector(selector).getBoundingClientRect()
          const video = box('.playback video'), start = box('.playback-start'), label = box('.playback-label')
          return { cover: ['left', 'top', 'right', 'bottom'].map(edge => Math.abs(video[edge] - start[edge])),
            left: label.left - video.left, bottom: video.bottom - label.bottom }
        })
        assert.ok(layout.cover.every(gap => gap <= 1), 'the preview covers the picture: ' + JSON.stringify(layout))
        assert.ok(Math.abs(layout.left - 8) <= 1 && Math.abs(layout.bottom - 8) <= 1, 'the title sits at the bottom left: ' + JSON.stringify(layout))
        await page.getByRole('button', { name: 'Play Test picture' }).click()
        assert.equal(await page.locator('.playback-start').count(), 0)
        assert.equal(await page.locator(player).evaluate(el => el.controls), true)
      }
      await page.waitForFunction(selector => document.querySelector(selector)?.currentTime > .3, player)
      const observed = await page.locator(player).evaluate(el => ({ aspect:el.clientWidth/el.clientHeight, native:el.videoWidth/el.videoHeight }))
      assert.ok(Math.abs(observed.aspect-ratio)<0.05, `${view} ${width}: expected ${ratio}, got ${JSON.stringify(observed)}`)
      await page.waitForFunction(selector => document.querySelector(selector)?.currentTime > 2, player)
      const later = await page.locator(player).evaluate(el => el.clientWidth/el.clientHeight)
      assert.ok(Math.abs(later-ratio)<0.05, `${view} ${width}: a dark scene changed the shape to ${later}`)
      console.log(`${view} ${width}px: visible ${observed.aspect.toFixed(2)}, encoded ${observed.native.toFixed(2)}`)
      await page.close()
    }
    await context.close()
  }
  console.log('PASS: square, portrait and landscape preview and playback in ' + (process.env.BROWSER || 'chromium'))
} finally {
  await reader?.close()
  await browser?.close()
  server.close()
}
