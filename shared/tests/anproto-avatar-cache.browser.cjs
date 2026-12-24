// Build anproto-app before running. This browser test serves that exact app
// bundle from fixtures and does not connect to live relays.
const assert = require('node:assert/strict')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { readFile } = require('node:fs/promises')
const { chromium } = require('playwright')
const root = path.resolve(__dirname, '../..')
// Seed with the same APDS version the app loads.
const [apds, apdsRevision] = readFileSync(path.join(root, 'anproto-app/src/social.js'), 'utf8')
  .match(/https:\/\/esm\.sh\/gh\/evbogue\/apds@([0-9a-f]+)\//)
const url = 'http://127.0.0.1:8796'
const anproto = 'https://esm.sh/gh/evbogue/anproto@ddc040c/'
const idb = 'https://cdn.jsdelivr.net/npm/idb@8.0.3/+esm'
const dir = path.join(root, 'anproto-app/dist')
const selector = '[data-slot="avatar-image"]'
const fallback = '[data-slot="avatar-fallback"]'

async function fixtureDependency(address) {
  if (process.env.WIREDOVE_TEST_APDS_CHECKOUT && address.startsWith(apds)) {
    return execFileSync('git', ['-C', process.env.WIREDOVE_TEST_APDS_CHECKOUT, 'show', apdsRevision + ':' + address.slice(apds.length)])
  }
  if (process.env.WIREDOVE_TEST_IDB_PATH && address === idb) return readFile(process.env.WIREDOVE_TEST_IDB_PATH)
  const response = await fetch(address.replace(apds, 'https://raw.githubusercontent.com/evbogue/apds/' + apdsRevision + '/'), {
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw Error('Fixture dependency unavailable: ' + response.status)
  return response.text()
}

;(async () => {
  const { an } = await import(path.join(root, 'shared/vendor/anproto/an.js'))
  const { default: nacl } = await import(path.join(root, 'shared/vendor/anproto/lib/nacl-fast-es.js'))
  const { yaml } = await import(path.join(root, 'shared/vendor/apds/yaml.js'))
  const { createProtocol } = await import(path.join(root, 'shared/client/protocol.js'))
  const { createAndFS } = await import(path.join(root, 'shared/vendor/andfs/andfs.js'))
  const { memoryStore } = await import(path.join(root, 'shared/vendor/andfs/stores.js'))
  nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0vQAAAAASUVORK5CYII=', 'base64')
  const alternatePNG = Buffer.concat([png, Buffer.from([0])])
  const store = memoryStore()
  const files = createAndFS({ store })
  const imageA = (await files.add(png)).manifestHash
  const imageB = (await files.add(alternatePNG)).manifestHash
  const protocol = createProtocol({ an, yaml })
  const key1 = await an.gen(), key2 = await an.gen()
  const postA = await protocol.compose(key1, 'First signed avatar fixture', { name: 'Same name', image: '/#' + imageA })
  const postB = await protocol.compose(key2, 'Second signed avatar fixture', { name: 'Same name', image: '/#' + imageB })
  const html = (await readFile(path.join(dir, 'index.html'), 'utf8'))
    .replace('</head>', '<meta name="author-homepage" content="1"></head>')
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WIREDOVE_TEST_CHROMIUM })
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' })
    await context.routeWebSocket(/.*/, socket => socket.close())
    await context.addInitScript(() => {
      const NativeObserver = window.IntersectionObserver
      const waiting = new Map()
      window.holdAvatarObservers = true
      window.releaseAvatarObservers = () => {
        window.holdAvatarObservers = false
        for (const [element, observer] of waiting) {
          if (element.isConnected) observer.observe(element)
        }
        waiting.clear()
      }
      window.IntersectionObserver = class extends NativeObserver {
        observe(element) {
          if (window.holdAvatarObservers && element.matches('[data-slot="avatar"]')) waiting.set(element, this)
          else super.observe(element)
        }
      }
    })
    let mediaReads = 0, mediaOffline = false
    const dependencies = new Map()
    await context.route('**/*', async route => {
      const address = route.request().url()
      if (address.startsWith(url + '/')) {
        const request = new URL(address)
        const resource = request.pathname
        if (resource === '/seed') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local fixture</title>' })
        if (resource === '/') return route.fulfill({ contentType: 'text/html', body: html })
        if (resource === '/records/sync') {
          const ids = request.searchParams.getAll('id')
          if (ids.length) return route.fulfill({ json: { records: [postA, postB].filter(post => ids.includes(post.id)) } })
          return route.fulfill({ json: { ids: request.searchParams.has('cursor') ? [] : [postA.id, postB.id], cursor: '00000000-0000-4000-8000-000000000001:2', reset: false, more: false } })
        }
        if (resource.startsWith('/assets/')) return route.fulfill({ path: path.join(dir, resource) })
        if (resource.startsWith('/blobs/')) {
          mediaReads++
          const bytes = !mediaOffline && await store.get(resource.slice(7))
          return bytes ? route.fulfill({ contentType: 'application/octet-stream', body: Buffer.from(bytes) })
            : route.fulfill({ status: 404 })
        }
        return route.fulfill({ status: 404 })
      }
      let dependency
      if (address === idb || address === 'https://cdn.jsdelivr.net/npm/idb@8/+esm') dependency = idb
      else if (address.startsWith(apds)) dependency = address
      else if (address.startsWith(anproto)) {
        return route.fulfill({ contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
          path: path.join(root, 'shared/vendor/anproto', address.slice(anproto.length)) })
      } else return route.abort()
      if (!dependencies.has(dependency)) dependencies.set(dependency, fixtureDependency(dependency))
      const body = await dependencies.get(dependency)
      return route.fulfill({ contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' }, body })
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(url + '/seed')
    await page.evaluate(async ([source, key]) => {
      const { apds } = await import(source)
      await apds.start('wiredove-shadcn-preview-archive')
      await apds.put('keypair', key)
    }, [apds + 'apds.js', await an.gen()])
    await page.goto(url)
    const first = page.locator('[data-post-id="' + postA.id + '"]')
    const second = page.locator('[data-post-id="' + postB.id + '"]')
    await first.locator(fallback).waitFor()
    await second.locator(fallback).waitFor()
    assert.equal(mediaReads, 0, 'Cold offscreen avatars should not request bytes')
    await second.evaluate(row => {
      const avatar = row.querySelector('[data-slot="avatar"]')
      row.style.transform = `translateY(${innerHeight + 300 - avatar.getBoundingClientRect().top}px)`
    })
    assert.ok((await second.locator('[data-slot="avatar"]').boundingBox()).y > page.viewportSize().height)
    await page.evaluate(() => window.releaseAvatarObservers())
    await first.locator(selector).waitFor({ state: 'visible' })
    await second.locator(selector).waitFor({ state: 'visible' })
    const firstSrc = await first.locator(selector).getAttribute('src')
    const secondSrc = await second.locator(selector).getAttribute('src')
    assert.notEqual(firstSrc, secondSrc, 'Two signing keys with the same name must retain their own images')
    const fetched = mediaReads
    assert.ok(fetched > 0)
    await page.evaluate(() => {
      window.holdAvatarObservers = true
      location.hash = '#?No avatar should match this text'
    })
    await first.waitFor({ state: 'detached' })
    await second.waitFor({ state: 'detached' })
    await page.evaluate(() => { location.hash = '#' })
    await first.locator(selector).waitFor({ state: 'visible' })
    assert.equal(await first.locator(selector).getAttribute('src'), firstSrc)
    assert.equal(await first.locator(fallback).count(), 0)
    assert.equal(await second.locator(selector).getAttribute('src'), secondSrc)
    assert.equal(mediaReads, fetched, 'Warm remounts should render without another observer or fetch')

    mediaOffline = true
    await page.reload()
    await first.locator(fallback).waitFor()
    await page.evaluate(() => window.releaseAvatarObservers())
    await first.locator(selector).waitFor({ state: 'visible' })
    assert.equal(await first.locator(selector).getAttribute('src'), firstSrc)
    assert.equal(mediaReads, fetched, 'Fresh documents should reuse verified AndFS bytes from browser storage')
    assert.deepEqual(errors, [])
    console.log('Pass: lazy cold avatars, correct identity, immediate warm remount, and offline reload from local AndFS.')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
