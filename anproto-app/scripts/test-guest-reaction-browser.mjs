// Build first. Run with APDS_TEST_CHECKOUT=/path/to/apds from the repository root.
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
import { publicPathID } from '../../shared/client/share-link.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'anproto-guest-reaction-'))
const apps = []
let relay, browser
async function launchApp(siteAuthor) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  const app = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app-' + port),
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), NOTIFICATIONS_RELAY_URL: '',
    PUBLIC_SHARE_ORIGIN: origin, PUBLIC_SHARE_APP_ORIGIN: '', SITE_FEED_AUTHOR: siteAuthor || '',
  } })
  apps.push(app)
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
  return origin
}
try {
  relay = await launchAPDS(join(dir, 'apds'))
  const protocol = createProtocol({ an, yaml })
  const author = await an.gen()
  const post = await protocol.compose(author, 'React to this test post', { name: 'Fixture' })
  const key = (await protocol.verify(post.signature, post.content)).author
  const site = await launchApp(key)
  const normal = await launchApp()
  const saved = await fetch(site + '/api/application', { method: 'POST', body: JSON.stringify(post) })
  assert.ok(saved.ok, await saved.text())
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  for (const origin of [site, normal]) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      colorScheme: 'dark', serviceWorkers: 'block',
    })
    // Only the disposable app and its mock identity storage are reachable.
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await context.route(origin + '/vendor/apds/yaml.js', route => route.fulfill({
      contentType: 'application/javascript', path: 'shared/vendor/apds/yaml.js',
    }))
    await context.route(/^https:\/\/esm\.sh\/gh\/evbogue\/apds@[0-9a-f]+\/apds\.js$/, route => route.fulfill({
      contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
      body: `
        const values = new Map()
        const records = []
        let text
        const keypair = () => sessionStorage.getItem('fixture-keypair')
        export const apds = {
          start: async () => {}, pubkey: async () => keypair()?.slice(0,44) || null,
          keypair: async () => keypair(),
          getOpenedLog: async () => [], getHashLog: async () => [], getLatest: async () => null,
          get: async id => id === 'keypair' ? keypair() : values.get(id) ?? null,
          put: async (id, value) => id === 'keypair' ? sessionStorage.setItem('fixture-keypair', value) : values.set(id, value),
          query: async () => records,
          parseYaml: async content => (await import(${JSON.stringify(origin + '/vendor/apds/yaml.js')})).yaml.parse(content),
          createYaml: async (metadata, body) => (await import(${JSON.stringify(origin + '/vendor/apds/yaml.js')})).yaml.create(metadata, body),
          make: async content => { text = content }, add: async signature => {
            const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature))
            const hash = btoa(String.fromCharCode(...new Uint8Array(bytes)))
            values.set(hash, signature)
            records.push({ hash, author: signature.slice(0, 44), ts: Date.now(), text })
          },
        }
      `,
    }))
    await context.routeWebSocket('**/*', route => route.close())
    const page = await context.newPage()
    page.setDefaultTimeout(12000)
    const publicPost = origin + '/' + publicPathID(post.id)
    const writes = []
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/application') writes.push(request.postDataJSON())
    })
    const dialog = page.getByRole('dialog', { name: 'Choose your public key' })
    const picker = page.getByRole('dialog', { name: 'Reactions' })
    const selected = page.getByRole('listitem', { name: 'Selected post' })
    async function startFromStatic() {
      await page.goto(publicPost)
      await page.locator('summary[aria-label="View post activity"]').click()
      await page.getByRole('link', { name: 'React — create a keypair' }).click()
    }
    await startFromStatic()
    await dialog.waitFor()
    console.log('Static react link opened key chooser', origin)
    assert.equal(new URL(page.url()).searchParams.get('interact'), 'react')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(new URL(page.url()).searchParams.has('interact'), false)
    await selected.getByText('React to this test post').waitFor()
    // Exercise both entry paths: static author-site signup and the normal
    // app's own guest button. Neither may lose the selected post.
    if (origin === site) await startFromStatic()
    else {
      await page.goto(origin + '/')
      const feedCard = page.locator('[data-slot="card"]').filter({ hasText: 'React to this test post' })
      await feedCard.getByRole('button', { name: 'React — create a keypair' }).click()
    }
    await dialog.waitFor()
    await dialog.getByRole('button', { name: 'Generate key' }).click()
    await dialog.getByRole('button', { name: 'Use this key' }).click()
    await dialog.waitFor({ state: 'hidden' })
    console.log('Key created; waiting for picker')
    await picker.getByRole('group', { name: 'Emoji results' }).waitFor()
    await selected.getByText('React to this test post').waitFor()
    assert.equal(decodeURIComponent(new URL(page.url()).hash.slice(1)), post.id)
    assert.equal(writes.length, 0, 'creating an identity must not publish a reaction')
    const delivered = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/application')
    await picker.getByRole('button', { name: '👍', exact: true }).click()
    const receipt = await (await delivered).json()
    assert.equal(receipt.saved, true)
    assert.notEqual(receipt.relayed, false)
    assert.equal(writes.length, 1)
    const verified = await protocol.verify(writes[0].signature, writes[0].content)
    const reaction = await yaml.parse(writes[0].content)
    assert.equal(verified.author, await page.evaluate(() => sessionStorage.getItem('fixture-keypair').slice(0,44)))
    assert.equal(reaction.type, 'reaction')
    assert.equal(reaction.target, post.id)
    assert.equal(reaction.emoji, '👍')
    assert.equal(reaction.active, true)
    const stored = await (await fetch(relay.origin + '/records/sync?' + new URLSearchParams({ id: writes[0].id }))).json()
    const storedReaction = stored.records.find(record => record.id === writes[0].id)
    assert.equal(storedReaction.signature, writes[0].signature)
    assert.equal(storedReaction.content, writes[0].content)
    await selected.getByRole('button', { name: 'Remove 👍 reaction' }).waitFor()
    // An existing identity resumes a static reaction link without prompting
    // for a new identity or publishing anything without choosing an emoji.
    await startFromStatic()
    await picker.getByRole('group', { name: 'Emoji results' }).waitFor()
    assert.equal(await dialog.count(), 0)
    assert.equal(writes.length, 1)
    console.log('Guest reaction signup, cancellation, resumption and exact signed reaction passed for', origin === site ? 'author homepage' : 'standard app')
    await context.close()
  }
} catch (error) {
  console.error(error)
  throw error
} finally {
  await browser?.close()
  for (const app of apps) if (app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit')
    app.kill('SIGTERM')
    const timeout = setTimeout(() => app.kill('SIGKILL'), 5000)
    await exited
    clearTimeout(timeout)
  }
  await relay?.stop()
  await rm(dir, { recursive: true, force: true })
}
