// From the repo root: node anproto-app/scripts/test-image-slideshow-browser.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'

import { createAndFS } from '../../shared/vendor/andfs/andfs.js'
import { memoryStore } from '../../shared/vendor/andfs/stores.js'

const portrait = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAAECAIAAAArjXluAAAAEElEQVR4nGP4z8AARAzYKAB3pAf53le34gAAAABJRU5ErkJggg==', 'base64')
const landscape = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAD0lEQVR4nGNg+M+AQMgcAGeyB/k29YCoAAAAAElFTkSuQmCC', 'base64')
const square = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDSsAAAAASUVORK5CYII=', 'base64')
const store = memoryStore()
const files = createAndFS({ store })
const portraitID = (await files.add(portrait)).manifestHash
const landscapeID = (await files.add(landscape)).manifestHash
const largeID = (await files.add(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGNcEHqJARtgwipKlgQAr/ABz2YsIO0AAAAASUVORK5CYII=', 'base64'))).manifestHash



const squareID = (await files.add(square)).manifestHash
const sharedGalleryURL = '/@fs' + fileURLToPath(new URL('../../shared/client/ui/share-gallery.js', import.meta.url))
const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [{
    name: 'slideshow-browser-fixture',
    configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        if (req.url.split('?')[0] !== '/gallery-fixture.html') return next()
        const html = '<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>' +
          '<script type="module" src="/gallery-fixture.mjs"></script>'
        res.writeHead(200, { 'content-type': 'text/html' }).end(await vite.transformIndexHtml(req.url, html))
      })
    },
    resolveId(id) { if (id === '/gallery-fixture.mjs') return root + 'gallery-fixture.mjs' },
    load(id) {
      if (id !== root + 'gallery-fixture.mjs') return
      return `
        import React from 'react'
        import { createRoot } from 'react-dom/client'
        import '/src/index.css'
        import { PostBody } from '/src/PostBody.jsx'
        import { DraftAttachmentsPreview } from '/src/MediaAttachments.jsx'
        const png = new Uint8Array([...atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDSsAAAAASUVORK5CYII=')].map(c => c.charCodeAt(0)))
        const photo = new Blob([png], { type: 'image/png' })
        const urls = Array.from({ length: 5 }, () => URL.createObjectURL(photo))
        URL.revokeObjectURL(urls[4])
        const body = [
          '![First description](' + urls[0] + ' "Explicit caption")',
          '![Second caption](' + urls[1] + ')',
          '![](' + urls[2] + ')',
          '![' + 'Long caption '.repeat(80).trim() + '](' + urls[3] + ')',
          '![Photo unavailable](' + urls[4] + ')',
        ].join('\\n')
        if (matchMedia('(prefers-color-scheme: dark)').matches) document.documentElement.classList.add('dark')
        if (location.search === '?thumbnails') {
          createRoot(document.getElementById('app')).render(React.createElement('main', {
            style: { paddingTop: 'calc(100vh + 150px)' },
          }, React.createElement(PostBody, {
            body: '![Original photo](/#${largeID})',
          })))
        } else if (location.search === '?square') {
          createRoot(document.getElementById('app')).render(React.createElement('section', { id: 'square-app' },
            React.createElement(PostBody, { body: '![Square photo](/#${squareID})' })))
          const share = document.createElement('section')
          share.id = 'square-share'
          share.innerHTML = '<div data-share-gallery><template data-gallery-image><img src="/media/${squareID}" alt="Square photo"></template></div>'
          document.body.append(share)
          import('${sharedGalleryURL}')
        } else if (location.search === '?lookahead') {
          createRoot(document.getElementById('app')).render(React.createElement('main', {
            style: { paddingTop: 'calc(100vh + 150px)', display: 'grid', gridTemplateColumns: '1fr 1fr' },
          },
          React.createElement('section', { id: 'portrait' }, React.createElement(PostBody, {
            body: '![Portrait](/#${portraitID})',
          })),
          React.createElement('section', { id: 'landscape' }, React.createElement(PostBody, {
            body: '![Landscape](/#${landscapeID})',
          }))))
        } else createRoot(document.getElementById('app')).render(React.createElement('main', null,
          React.createElement('section', { id: 'post' }, React.createElement(PostBody, { body })),
          React.createElement('section', { id: 'draft' }, React.createElement(DraftAttachmentsPreview, {
            attachments: [{ file: new File([png], 'draft.png', { type: 'image/png' }), alt: 'Draft caption' }],
          }))))
      `
    },
  }],
})
let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  for (const colorScheme of ['light', 'dark']) {
    const mobile = colorScheme === 'dark'
    const context = await browser.newContext({
      colorScheme, reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile,
      viewport: mobile ? { width: 390, height: 360 } : { width: 1200, height: 800 },
    })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await context.route(/^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/, route => route.fulfill({
      contentType: 'application/javascript',
      headers: { 'access-control-allow-origin': '*' },
      body: `
        const blocks = new Map()
        export const apds = {
          start: async () => {},
          get: async id => blocks.get(id),
          put: async (id, value) => { blocks.set(id, value) },
        }
      `,
    }))
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/gallery-fixture.html')
    const secondTile = page.locator('#post').getByRole('button', { name: /^Open image 2 of 5/ })
    await secondTile.click()
    const viewer = page.getByRole('dialog', { name: 'Image viewer' })
    const selected = viewer.locator('[data-slot=carousel-item]:not([inert])')
    const activePhoto = selected.getByRole('img')
    await viewer.getByText('2 of 5', { exact: true }).waitFor({ timeout: 8000 })
    await selected.getByText('Second caption', { exact: true }).waitFor()
    await selected.getByRole('link', { name: 'Open original' }).waitFor()
    assert.equal(await activePhoto.getAttribute('alt'), 'Second caption')
    const rect = await viewer.boundingBox()
    assert.ok(rect.x >= 0 && rect.x + rect.width <= (mobile ? 390 : 1200))
    await page.keyboard.press('ArrowLeft')
    await selected.getByText('Explicit caption', { exact: true }).waitFor()
    await activePhoto.waitFor()
    assert.equal(await activePhoto.getAttribute('alt'), 'First description')
    assert.equal(await viewer.getByRole('button', { name: 'Previous image' }).isDisabled(), true)
    const next = viewer.getByRole('button', { name: 'Next image' })
    if (mobile) {
      const session = await context.newCDPSession(page)
      const area = await viewer.locator('[data-slot=carousel-content]').boundingBox()
      const y = Math.round(area.y + 100)
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 310, y }] })
      for (const x of [280, 240, 190, 140, 85]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await viewer.getByText('2 of 5', { exact: true }).waitFor({ timeout: 8000 })
    } else await next.click()
    await next.click()
    await viewer.getByText('3 of 5', { exact: true }).waitFor()
    assert.equal(await selected.locator('figcaption p').count(), 0)
    await next.click()
    const longCaption = selected.getByText(/^Long caption/)
    await longCaption.waitFor()
    assert.ok(await longCaption.evaluate(element => element.scrollHeight > element.clientHeight))
    assert.ok(await next.evaluate(button => button.getBoundingClientRect().bottom <= window.innerHeight))
    const dialogSize = await viewer.evaluate(dialog => ({ content: dialog.scrollHeight, available: dialog.clientHeight }))
    assert.ok(dialogSize.content <= dialogSize.available + 1, `A long caption must scroll independently of the viewer (${dialogSize.content} > ${dialogSize.available})`)
    await next.click()
    await viewer.getByText('5 of 5', { exact: true }).waitFor()
    await selected.getByText('Image hasn’t arrived', { exact: true }).waitFor()
    await selected.getByRole('button', { name: 'Retry image' }).click()
    await selected.getByRole('button', { name: 'Retry image' }).waitFor()
    await page.keyboard.press('Escape')
    await viewer.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Open image 2 of 5'))
    const corners = await page.locator('#post .image-gallery-cell, #draft .image-gallery-cell')
      .evaluateAll(cells => cells.map(cell => getComputedStyle(cell).borderRadius))
    assert.ok(corners.length > 1, 'Fixture must show both post and draft images')
    assert.ok(corners.every(radius => radius === '0px'), 'Every image tile must have square corners')

    await page.locator('#draft .image-gallery-tile').scrollIntoViewIfNeeded()
    await page.locator('#draft').getByRole('button', { name: /^Open image 1 of 1/ }).click()
    await viewer.getByText('Draft caption', { exact: true }).waitFor()
    await viewer.getByRole('button', { name: 'Close', exact: true }).click()
    await viewer.waitFor({ state: 'hidden' })
    const thumbnailRequests = []
    const blobRoute = async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      const id = url.pathname.split('/').at(-1)
      thumbnailRequests.push(id)
      const block = await store.get(id)
      return block ? route.fulfill({ body: Buffer.from(block) }) : route.fulfill({ status: 404 })
    }
    await page.route('**/blobs/*', blobRoute)
    const cachedPreview = await page.evaluate(async ({ hash, moduleURL }) => {
      const { photoPreviewCache, photoPreviewKey, postPhotoPreview, rememberPhotoPreview } =
        await import(moduleURL)
      const canvas = document.createElement('canvas')
      canvas.width = 1440
      canvas.height = 1080
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#6027b3'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      const original = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
      const image = new Image()
      image.src = URL.createObjectURL(original)
      await image.decode()
      const oldKey = photoPreviewKey('/#' + hash, location.origin)
      await rememberPhotoPreview(oldKey, image)
      const key = photoPreviewKey('/#' + hash, location.origin, postPhotoPreview.variant)
      await rememberPhotoPreview(key, image, undefined, undefined, postPhotoPreview)
      URL.revokeObjectURL(image.src)
      const cache = await caches.open(photoPreviewCache)
      const response = await cache.match(key)
      if (!response) throw Error('Fixture did not produce a thumbnail')
      const bitmap = await createImageBitmap(await response.blob())
      const size = { width: bitmap.width, height: bitmap.height }
      bitmap.close()
      return size
    }, { hash: largeID, moduleURL: '/@fs' + fileURLToPath(new URL('../../shared/client/ui/image-thumbnail.js', import.meta.url)) })
    assert.deepEqual(cachedPreview, { width: 1280, height: 960 })
    await page.goto(origin + '/gallery-fixture.html?thumbnails')
    const preview = page.locator('.image-gallery-tile img')
    await page.waitForFunction(element => element.naturalWidth === 1280, await preview.elementHandle(), { timeout: 8000 })
    assert((await preview.boundingBox()).y > (mobile ? 360 : 800), 'Thumbnail must load before scrolling to it')
    assert.deepEqual(thumbnailRequests, [], 'Cached thumbnails must render without a network request')
    await page.getByRole('button', { name: /^Open image 1 of 1/ }).click()
    await viewer.getByText('Original photo', { exact: true }).waitFor()
    await page.waitForFunction(element => element.naturalWidth === 8, await activePhoto.elementHandle())
    assert(thumbnailRequests.includes(largeID), 'Viewer must request the original')
    await page.evaluate(async () => {
      const cache = await caches.open('wiredove-shadcn:photo-previews-v1')
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname.startsWith('/.photo-preview/post-hd/')) await cache.delete(request)
      }
    })
    await page.goto(origin + '/gallery-fixture.html?thumbnails')
    await page.waitForFunction(element => element.naturalWidth === 8, await preview.elementHandle(), { timeout: 8000 })
    await page.unroute('**/blobs/*', blobRoute)
    let releaseImages
    const imageGate = new Promise(resolve => { releaseImages = resolve })
    let requestedBlocks = 0
    let requestedFiles = 0
    await page.route('**/blobs/*', async route => {
      if (new URL(route.request().url()).origin !== origin) return route.abort()
      requestedBlocks++
      await imageGate
      const id = new URL(route.request().url()).pathname.split('/').at(-1)
      const block = id === landscapeID ? null : await store.get(id)
      return block ? route.fulfill({ body: Buffer.from(block) }) : route.fulfill({ status: 404 })
    })
    await page.route('**/media/' + landscapeID, async route => {
      requestedFiles++
      await route.fulfill({ contentType: 'image/png', body: landscape })
    })
    try {
      await page.goto(origin + '/gallery-fixture.html?lookahead')
      const cells = page.locator('.image-gallery-cell')
      await cells.first().waitFor()
      const bounds = await cells.evaluateAll(elements => elements.map(element => {
        const { width, height, top } = element.getBoundingClientRect()
        return { width, height, top }
      }))
      assert.equal(bounds.length, 2)
      for (const { width, height, top } of bounds) {
        assert.ok(top > (mobile ? 360 : 800), 'Image must start below the viewport')
        assert.ok(Math.abs(width - height * 4 / 3) < 1, 'Image must reserve a 4:3 frame')
      }
      if (requestedBlocks === 0) await page.waitForRequest(request =>
        request.url().startsWith(origin + '/blobs/'), { timeout: 3000 })
      releaseImages()
      for (const [index, [width, height]] of [[2, 4], [4, 2]].entries()) {
        const cell = cells.nth(index)
        const image = cell.locator('img')
        await page.waitForFunction(element => element.naturalWidth > 0, await image.elementHandle(), { timeout: 8000 })
          .catch(async error => {
            throw new Error(`Fixture ${width}×${height} failed after ${requestedBlocks} block and ${requestedFiles} file requests: ${await cell.innerText()}`, { cause: error })
          })
        const actual = await image.evaluate(element => ({
          width: element.naturalWidth, height: element.naturalHeight, fit: getComputedStyle(element).objectFit,
        }))
        assert.deepEqual(actual, { width, height, fit: 'contain' })
        const loaded = await cell.boundingBox()
        assert.equal(loaded.width, bounds[index].width)
        assert.equal(loaded.height, bounds[index].height)
        assert.equal(loaded.y, bounds[index].top)
      }
      assert.equal(requestedFiles, 1, 'Image without blocks must load from its verified file URL')
    } finally {
      releaseImages()
    }
    await page.route('**/blobs/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      const block = await store.get(url.pathname.split('/').at(-1))
      return block ? route.fulfill({ body: Buffer.from(block) }) : route.fulfill({ status: 404 })
    })
    await page.route('**/media/' + squareID, route => route.fulfill({ contentType: 'image/png', body: square }))
    await page.goto(origin + '/gallery-fixture.html?square')
    for (const section of ['#square-app', '#square-share']) {
      const gallery = page.locator(section + ' .image-gallery')
      const cell = gallery.locator('.image-gallery-square')
      await cell.waitFor()
      const box = await cell.boundingBox()
      const frame = await gallery.boundingBox()
      assert.ok(Math.abs(box.width - frame.width) < 1, 'Square photo fills the content width')
      assert.ok(Math.abs(box.height - box.width) < 1, 'Square photo keeps its shape')
      assert.equal(await cell.locator('img').evaluate(img => getComputedStyle(img).objectFit), 'contain')
    }
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('Slideshow, local thumbnail generation, cached loading, fallback, square layouts (app and share), and AndFS image lookahead passed desktop/light and touch mobile/dark.')
} finally {
  await browser?.close()
  await server.close()
}
