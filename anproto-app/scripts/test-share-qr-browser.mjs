// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-share-qr-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'
import jsQR from 'jsqr'
import { publicPathID } from '../../shared/client/share-link.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'anproto-share-qr-'))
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
  const post = await protocol.compose(author, 'Share QR fixture', { name: 'QR Author', bio: 'Profile for the QR test.' })
  const key = (await protocol.verify(post.signature, post.content)).author
  const secondPost = await protocol.compose(author, 'Another spacing fixture', { name: 'QR Author', bio: 'Profile for the QR test.' })
  app = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
    // Exercise share routes with the signed HTTP archive; gossip sync is tested separately.
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'),
    PUBLIC_SHARE_ORIGIN: origin, PUBLIC_SHARE_APP_ORIGIN: '', SITE_FEED_AUTHOR: key,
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
  const saved = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify(post) })
  assert.ok(saved.ok, await saved.text())
  const savedSecond = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify(secondPost) })
  assert.ok(savedSecond.ok, await savedSecond.text())
  for (let i = 0; i < 6; i++) {
    const fixture = await protocol.compose(author, 'Scroll test fixture ' + i + ': a post to make the feed scrollable.', { name: 'QR Author' })
    const response = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify(fixture) })
    assert.ok(response.ok, await response.text())
  }

  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    colorScheme: 'dark', serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'],
  })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.route(/^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/, route => route.fulfill({
    contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: 'export const apds = { start: async () => {}, pubkey: async () => null, getOpenedLog: async () => [], getHashLog: async () => [], get: async () => null, getLatest: async () => null }',
  }))
  await context.routeWebSocket('**/*', route => route.close())
  const page = await context.newPage()
  // Share must not preserve browsing or interaction parameters.
  await page.goto(origin + '/app?unrelated=1#author/' + encodeURIComponent(key))
  await page.getByRole('heading', { name: 'QR Author' }).waitFor()
  console.log('Guest app profile loaded.')
  const profileButton = page.getByRole('button', { name: 'Share profile' })
  // Public and app profiles should keep their primary controls together,
  // including when the visitor is signed in and also has a message button.
  async function assertMobileLayout(target, signedOutStatic, width) {
    await target.setViewportSize({ width, height: 844 })
    await target.evaluate(() => document.fonts.ready)
    assert.equal(await target.locator('.profile-key-row code').innerText(), key.slice(0, 8) + '…' + key.slice(-5))
    const layout = await target.locator('.profile-layout').evaluate(el => {
      const rect = node => {
        const { x, y, width, height } = node.getBoundingClientRect()
        return { x, y, width, height }
      }
      const controls = el.querySelector('.profile-controls')
      const buttons = [...controls.querySelectorAll('button, a, summary')].filter(node => node.getBoundingClientRect().width > 0)
      const key = el.querySelector('.profile-key-row')
      return { width: document.documentElement.scrollWidth, viewport: innerWidth,
        key: rect(key), copy: rect(key.querySelector('button')), controls: rect(controls),
        buttons: buttons.map(rect), bio: rect(el.parentElement.querySelector('.profile-bio')) }
    })
    assert.equal(layout.width, layout.viewport, 'no page overflow at ' + width)
    assert.ok(layout.controls.y >= layout.key.y + layout.key.height, 'controls should be below the identity')
    assert.ok(Math.abs(layout.bio.y - layout.controls.y - layout.controls.height - 16) < 1, 'bio follows controls with one consistent gap')
    assert.ok(layout.buttons.every(b => Math.abs(b.y - layout.buttons[0].y) < 1), 'actions must be on one row: ' + JSON.stringify(layout))
    assert.ok(layout.buttons.every(b => b.x >= 0 && b.x + b.width <= width), 'actions stay in viewport')
    assert.ok(Math.abs(layout.copy.y + layout.copy.height / 2 - (layout.key.y + layout.key.height / 2)) < 1)
    if (signedOutStatic) {
      const signin = target.locator('.bar-signin')
      assert.equal(await signin.evaluate(el => getComputedStyle(el).whiteSpace), 'nowrap')
      assert.ok(await signin.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      assert.equal(await target.locator('.bar-search:visible').count(), 1)
      assert.equal(await target.locator('.bar-search-link:visible').count(), 0)
      const qr = target.getByRole('button', { name: 'Profile QR code' })
      await qr.click()
      const modal = target.getByRole('dialog', { name: 'Profile QR code' })
      const code = modal.getByRole('img', { name: 'QR code for the share link' })
      await code.waitFor()
      const box = await code.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width, 'QR is in the viewport')
      assert.ok(box.width >= width - 68, 'QR uses available width')
      await target.keyboard.press('Escape')
      await modal.waitFor({ state: 'hidden' })
      assert.ok(await qr.evaluate(el => el === document.activeElement))

    }
  }
  const staticPage = await context.newPage()
  await staticPage.goto(origin + '/')
  await staticPage.getByRole('heading', { name: 'QR Author' }).waitFor()
  console.log('Static profile loaded.')
  const visitor = await an.gen()
  const signedInContext = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    colorScheme: 'dark', serviceWorkers: 'block', permissions: ['clipboard-read', 'clipboard-write'],
  })
  await signedInContext.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  const identityModule = /^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/
  const identityRoute = keypair => route => route.fulfill({
    contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: `export const apds = { start: async () => {}, pubkey: async () => ${JSON.stringify(keypair.slice(0, 44))},
      keypair: async () => ${JSON.stringify(keypair)}, getOpenedLog: async () => [], getHashLog: async () => [],
      get: async () => null, getLatest: async () => null, query: async () => [] }`,
  })
  const visitorRoute = identityRoute(visitor)
  await signedInContext.route(identityModule, visitorRoute)
  await signedInContext.routeWebSocket('**/*', route => route.close())
  const signedInPage = await signedInContext.newPage()
  await signedInPage.goto(origin + '/app#author/' + encodeURIComponent(key))
  await signedInPage.getByRole('heading', { name: 'QR Author' }).waitFor()
  await signedInPage.getByRole('button', { name: 'Write public message' }).waitFor()
  console.log('Signed-in app profile loaded.')
  for (const width of [320, 390, 430]) {
    await assertMobileLayout(staticPage, true, width)
    await assertMobileLayout(page, false, width)
    await assertMobileLayout(signedInPage, false, width)
    // Compare actual card bounds, not just CSS values. The app's virtual
    // row padding must match the signed-out feed's grid gap.
    async function postGap(target, selector) {
      const cards = target.locator(selector)
      await cards.nth(1).waitFor()
      return cards.evaluateAll(([first, second]) => second.getBoundingClientRect().top - first.getBoundingClientRect().bottom)
    }
    const loggedOutGap = await postGap(staticPage, '.profile-posts > article.card')
    const loggedInGap = await postGap(signedInPage, '[data-post-id] > [data-slot="card"]')
    assert.equal(loggedInGap, 8)
    assert.equal(loggedOutGap, loggedInGap, 'static and signed-in post spacing must match at ' + width)
  }
  // Start the physical touch gesture on the ellipsis itself, not beside it.
  // A pointer-down must never open a menu or steal the browser's scroll.
  for (const width of [320, 390]) {
    for (const [target, isStatic] of [[signedInPage, false], [staticPage, true]]) {
      await target.setViewportSize({ width, height: 480 })
      const trigger = target.getByLabel('More message actions', { exact: true }).first()
      const opened = () => trigger.evaluate(el => el.matches('summary')
        ? el.parentElement.open : el.getAttribute('aria-expanded') === 'true')
      const scrollPosition = () => trigger.evaluate(el => {
        for (let node = el.parentElement; node; node = node.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) {
            return { top: node.scrollTop, max: node.scrollHeight - node.clientHeight }
          }
        }
        const node = document.scrollingElement
        return { top: node.scrollTop, max: node.scrollHeight - node.clientHeight }
      })
      await trigger.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await target.waitForTimeout(200)
      const before = await scrollPosition()
      const box = await trigger.boundingBox()
      assert.ok(box && box.y >= 0 && box.y + box.height <= 480, 'trigger visible')
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      const direction = before.top > 100 ? 1 : -1
      assert.ok(direction === 1 || before.max - before.top > 100, 'fixture can scroll')
      const session = await target.context().newCDPSession(target)
      const dispatch = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints })
      try {
        await dispatch('touchStart', point)
        await target.waitForTimeout(100)
        assert.equal(await opened(), false, 'menu stays closed on initial touch: ' + width + ' / ' + isStatic)
        for (let offset = 15; offset <= 120; offset += 15) {
          await dispatch('touchMove', { ...point, y: point.y + offset * direction })
          await target.waitForTimeout(20)
        }
        await dispatch('touchEnd')
        await target.waitForTimeout(350)
        assert.equal(await opened(), false, 'menu stays closed after swipe')
        assert.ok(Math.abs((await scrollPosition()).top - before.top) > 30, 'swipe actually scrolled')
        await trigger.evaluate(el => el.scrollIntoView({ block: 'center' }))
        await target.waitForTimeout(200)
        const after = await trigger.boundingBox()
        const tap = { x: after.x + after.width / 2, y: after.y + after.height / 2 }
        await dispatch('touchStart', tap)
        await dispatch('touchCancel')
        assert.equal(await opened(), false, 'cancelled touch stays closed')
        await dispatch('touchStart', tap)
        await target.waitForTimeout(100)
        assert.equal(await opened(), false, 'deliberate touch also waits for release')
        await dispatch('touchEnd')
        await target.waitForFunction(({ isStatic }) => {
          const el = document.querySelector('[aria-label="More message actions"]')
          return isStatic ? el.parentElement.open : el.getAttribute('aria-expanded') === 'true'
        }, { isStatic })
        assert.ok(await opened(), 'deliberate tap opens menu')
        if (isStatic) {
          await trigger.focus()
          await target.keyboard.press('Enter')
        } else {
          await target.keyboard.press('Escape')
          await target.getByRole('menu').waitFor({ state: 'hidden' })
          await target.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'More message actions')
        }
        assert.equal(await opened(), false, 'keyboard closes menu')
        await trigger.focus()
        await target.keyboard.press('Enter')
        assert.ok(await opened(), 'keyboard can open menu')
        await target.keyboard.press(isStatic ? 'Enter' : 'Escape')
        if (!isStatic) await target.getByRole('menu').waitFor({ state: 'hidden' })
        assert.equal(await opened(), false, 'keyboard can close again')
      } finally {
        await session.detach()
      }
      console.log('Mobile menu swipe and tap: ' + width + 'px ' + (isStatic ? 'static' : 'signed-in'))
    }
  }

  if (process.env.PROFILE_LAYOUT_SCREENSHOTS) {
    await staticPage.setViewportSize({ width: 390, height: 844 })
    await signedInPage.setViewportSize({ width: 390, height: 844 })
    await staticPage.screenshot({ path: process.env.PROFILE_LAYOUT_SCREENSHOTS + '-static.png' })
    await signedInPage.screenshot({ path: process.env.PROFILE_LAYOUT_SCREENSHOTS + '-app.png' })
  }
  async function decodeVisibleCode(qr) {
    const { pixels, size } = await qr.evaluate(async element => {
      // Theme classes do not apply inside a standalone SVG image.
      const copy = element.cloneNode(true)
      const shapes = element.querySelectorAll('rect, path')
      copy.querySelectorAll('rect, path').forEach((shape, i) => shape.setAttribute('fill', getComputedStyle(shapes[i]).fill))
      const svg = new XMLSerializer().serializeToString(copy)
      const size = Number(element.viewBox.baseVal.width) * 8
      const img = new Image()
      const source = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
      img.src = source
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, size, size)
      URL.revokeObjectURL(source)
      return { pixels: Array.from(ctx.getImageData(0, 0, size, size).data), size }
    })
    // Some QR readers normalize inverted matrices before locating the
    // finder patterns. Test both polarities on the actual rendered colors.
    const original = Uint8ClampedArray.from(pixels)
    const inverted = original.map((value, i) => i % 4 === 3 ? value : 255 - value)
    return jsQR(original, size, size, { inversionAttempts: 'dontInvert' })?.data
      || jsQR(inverted, size, size, { inversionAttempts: 'dontInvert' })?.data
  }
  // The signed-out page already contains persisted short links, so copying
  // and showing a QR code do not require a session or a network round trip.
  const staticProfileLink = origin + '/' + publicPathID(key).slice(0, 8)
  const staticPostLink = origin + '/' + publicPathID(post.id).slice(0, 8)
  for (const [trigger, title, qrTitle, link] of [
    [staticPage.getByRole('button', { name: 'Share profile' }), 'Share profile', 'Profile QR code', staticProfileLink],
    [staticPage.locator('article.card').filter({ hasText: 'Share QR fixture' }).getByRole('button', { name: 'Share message' }), 'Share message', 'Post QR code', staticPostLink],
  ]) {
    await trigger.click()
    const share = staticPage.getByRole('dialog', { name: title })
    assert.equal(await share.getByRole('textbox', { name: 'Share link' }).inputValue(), link)
    if (process.env.PROFILE_LAYOUT_SCREENSHOTS && title === 'Share message') await staticPage.screenshot({ path: process.env.PROFILE_LAYOUT_SCREENSHOTS + '-static-share.png' })
    await share.getByRole('button', { name: 'Copy link' }).click()
    await share.getByText('Link copied.').waitFor()
    assert.equal(await staticPage.evaluate(() => navigator.clipboard.readText()), link)
    await share.getByRole('button', { name: 'QR code' }).click()
    const modal = staticPage.getByRole('dialog', { name: qrTitle })
    const code = modal.getByRole('img', { name: 'QR code for the share link' })
    await code.waitFor()
    assert.equal(await decodeVisibleCode(code), link)
    await staticPage.keyboard.press('Escape')
    await modal.waitFor({ state: 'hidden' })
    assert.ok(await trigger.evaluate(el => el === document.activeElement))
  }
  await staticPage.getByRole('button', { name: 'Copy public key' }).click()
  await staticPage.getByRole('button', { name: 'Copy public key' }).filter({ hasText: 'Copied' }).waitFor()
  assert.equal(await staticPage.evaluate(() => navigator.clipboard.readText()), key)
  assert.ok((await (await fetch(staticProfileLink)).text()).includes('Profile for the QR test.'))
  assert.ok((await (await fetch(staticPostLink)).text()).includes('Share QR fixture'))
  console.log('Signed-out profile, QR and post copy links use the same short URLs as the app.')
  // Actual sizes match for both renderers, across mobile and desktop.
  for (const [width, height] of [[320, 844], [390, 844], [430, 844], [1024, 768], [844, 390]]) {
    const bounds = []
    for (const target of [staticPage, signedInPage]) {
      await target.setViewportSize({ width, height })
      await target.emulateMedia({ colorScheme: width === 1024 ? 'light' : 'dark' })
      const trigger = target.getByRole('button', { name: 'Profile QR code' })
      await trigger.click()
      const modal = target.getByRole('dialog', { name: 'Profile QR code' })
      const code = modal.getByRole('img', { name: 'QR code for the share link' })
      await modal.getByText('Preparing short link…').waitFor({ state: 'hidden' })
      await code.waitFor()
      await modal.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))))
      const colors = await code.evaluate(el => ({
        background: getComputedStyle(el.closest('[role="dialog"],dialog')).backgroundColor,
        qrBg: getComputedStyle(el.querySelector('rect')).fill,
        qrFg: getComputedStyle(el.querySelector('path')).fill,
      }))
      assert.equal(colors.qrBg, colors.background, 'QR quiet zone blends into dialog')
      // App colors can be serialized as oklch(), so compare the actual
      // rasterized pixel brightness instead of interpreting those components.
      const inverted = await code.evaluate(el => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const ctx = canvas.getContext('2d')
        const mean = shape => {
          ctx.fillStyle = getComputedStyle(el.querySelector(shape)).fill
          ctx.fillRect(0,0,1,1)
          const [r,g,b] = ctx.getImageData(0,0,1,1).data
          return .2126*r + .7152*g + .0722*b
        }
        return mean('path') > mean('rect')
      })
      assert.equal(inverted, width !== 1024, 'dark inverts the QR modules')
      const box = await code.boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height)
      assert.equal(await decodeVisibleCode(code), staticProfileLink)
      bounds.push(box.width)
      if (process.env.PROFILE_LAYOUT_SCREENSHOTS && width === 390) {
        await target.screenshot({ path: process.env.PROFILE_LAYOUT_SCREENSHOTS + (target === staticPage ? '-static-qr.png' : '-app-qr.png') })
      }
      await target.keyboard.press('Escape')
      await modal.waitFor({ state: 'hidden' })
    }
    assert.ok(Math.abs(bounds[0] - bounds[1]) <= 2, 'same QR size in both views: ' + bounds)
  }
  await signedInPage.close()
  await signedInContext.unroute(identityModule, visitorRoute)
  await signedInContext.route(identityModule, identityRoute(author))
  const ownPage = await signedInContext.newPage()
  await ownPage.goto(origin + '/app#author/' + encodeURIComponent(key))
  await ownPage.getByRole('heading', { name: 'QR Author' }).waitFor()
  await ownPage.locator('.profile-controls').getByRole('button', { name: 'Edit profile' }).waitFor()
  for (const width of [320, 390, 430]) await assertMobileLayout(ownPage, false, width)
  await signedInContext.close()
  await staticPage.close()
  await page.setViewportSize({ width: 390, height: 844 })
  console.log('Mobile profile parity passed at 320, 390 and 430px (static, app guest, signed-in visitor and own profile).')
  assert.match(await profileButton.innerText(), /Share/)
  const profileQr = page.getByRole('button', { name: 'Profile QR code' })
  const postCard = page.locator('[data-post-id]').filter({ hasText: 'Share QR fixture' })
  const postButton = postCard.getByRole('button', { name: 'Share message' })
  const dialog = page.getByRole('dialog')
  const qr = dialog.getByRole('img', { name: 'QR code for the share link' })

  for (const [trigger, qrTrigger, title, qrTitle, id, expectedText] of [
    [profileButton, profileQr, 'Share profile', 'Profile QR code', key, 'Profile for the QR test.'],
    [postButton, null, 'Share message', 'Post QR code', post.id, 'Share QR fixture'],
  ]) {
    await trigger.click()
    await dialog.getByRole('heading', { name: title }).waitFor()
    await dialog.getByText('Preparing short link…').waitFor({ state: 'hidden' })
    assert.equal(await qr.count(), 0)
    // Posts have one compact button, with the QR code inside the share dialog.
    assert.equal(await dialog.getByRole('button', { name: 'QR code' }).count(), 1)
    const link = await dialog.getByRole('textbox', { name: 'Share link' }).inputValue()
    if (process.env.PROFILE_LAYOUT_SCREENSHOTS && title === 'Share message') await page.screenshot({ path: process.env.PROFILE_LAYOUT_SCREENSHOTS + '-app-share.png', animations: 'disabled' })
    assert.equal(new URL(link).origin, origin)
    assert.equal(new URL(link).pathname, '/' + publicPathID(id).slice(0, 8))
    const shared = await fetch(link)
    assert.ok(shared.ok)
    const html = await shared.text()
    assert.ok(html.includes(expectedText))
    assert.ok(html.includes('/' + publicPathID(id) + '">'))
    await dialog.getByRole('button', { name: 'Copy link' }).click()
    await dialog.getByText('Link copied.').waitFor()
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(await trigger.evaluate(el => el === document.activeElement), true)
    if (qrTrigger) {
      assert.equal(await trigger.evaluate((el, sibling) => el.nextElementSibling === sibling,
        await qrTrigger.elementHandle()), true)
      await qrTrigger.click()
    } else {
      await trigger.click()
      await dialog.getByText('Preparing short link…').waitFor({ state: 'hidden' })
      await dialog.getByRole('button', { name: 'QR code' }).click()
    }
    await page.getByRole('dialog', { name: qrTitle }).waitFor()
    assert.ok(await dialog.getByRole('heading', { name: qrTitle }).evaluate(el => el.classList.contains('sr-only')))
    await dialog.getByText('Preparing short link…').waitFor({ state: 'hidden' })
    await qr.waitFor()
    assert.equal(await decodeVisibleCode(qr), link)
    assert.ok((await qr.boundingBox()).width >= 320, 'large mobile QR')
    assert.equal(await qr.evaluate(el => getComputedStyle(el.parentElement).borderTopWidth), '0px')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    if (qrTrigger) assert.equal(await qrTrigger.evaluate(el => el === document.activeElement), true)
  }

  // An item absent on the public server can still be shared as a clean,
  // explicitly typed app route. No stale QR from a prior dialog should survive.
  await page.route('**/api/share?*', route => route.fulfill({ status: 404 }))
  await profileButton.click()
  await dialog.getByText('Not on the public share server.', { exact: false }).waitFor()
  assert.equal(await qr.count(), 0)
  const appLink = origin + '/app#author/' + encodeURIComponent(key)
  assert.equal(await dialog.getByRole('textbox', { name: 'App link' }).inputValue(), appLink)
  await page.keyboard.press('Escape')
  await profileQr.click()
  await dialog.getByText('Not on the public share server.', { exact: false }).waitFor()
  assert.equal(await decodeVisibleCode(qr), appLink)
  await page.keyboard.press('Escape')
  await page.unroute('**/api/share?*')
  let releaseRequest
  const heldRequest = new Promise(resolve => { releaseRequest = resolve })
  await page.route('**/api/share?*', async route => {
    await heldRequest
    await route.abort().catch(() => {})
  })
  try {
    await profileQr.click()
    const fullLink = origin + '/' + publicPathID(key)
    await dialog.getByText('Preparing short link…').waitFor()
    assert.equal(await decodeVisibleCode(qr), fullLink)
    const fallbackStatus = dialog.getByText('Using the full public link.')
    await fallbackStatus.waitFor({ timeout: 15000 })
    assert.ok(await fallbackStatus.evaluate(el => el.classList.contains('sr-only')))
    assert.equal(await decodeVisibleCode(qr), fullLink)
  } finally {
    releaseRequest()
  }
  if (process.env.SHARE_QR_SCREENSHOT) await page.screenshot({ path: process.env.SHARE_QR_SCREENSHOT })
  await context.close()
  console.log('Share QR passed: mobile profile and post links, QR decoding, clipboard, focus and unlisted profile fallback.')

} catch (error) {
  console.error(error)
  throw error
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
