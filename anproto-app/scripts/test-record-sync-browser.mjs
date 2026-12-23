import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createProtocol } from '../../shared/client/protocol.js'
import { createArchiveSync } from '../src/sync/archive-sync.js'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { waitInPage } from './wait-in-page.mjs'

const apds = resolve(process.argv[2] ?? '../apds')
const app = fileURLToPath(new URL('../../', import.meta.url))
const temp = await mkdtemp(join(tmpdir(), 'anproto-record-sync-'))
const children = []
let browser

function launch(directory, entry, settings) {
  const child = spawn(process.execPath, [entry], {
    cwd: directory, env: { ...process.env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  let output = ''
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  return { child, output: () => output }
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
  try { await exited } finally { clearTimeout(timer) }
}

async function listening(process, pattern) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = process.output().match(pattern)?.[1]
    if (port) return `http://127.0.0.1:${port}`
    if (process.child.exitCode !== null) break
    await delay(50)
  }
  throw Error(process.output())
}

function startRelay(name) {
  return launch(apds, 'serve-node.mjs', {
    APDS_HOST: '127.0.0.1', APDS_PORT: '0', APDS_PEER: '', APDS_GIT_REPOS: '',
    APDS_DATA_DIR: join(temp, name),
  })
}

async function publish(origin, records) {
  for (const record of records) {
    const response = await fetch(origin + '/records', { method: 'POST', body: JSON.stringify(record) })
    assert.equal(response.status, 201, await response.text())
  }
}

try {
  const { an } = await import(pathToFileURL(join(apds, 'lib/an.js')))
  const { yaml } = await import(pathToFileURL(join(apds, 'lib/yaml.js')))
  const author = await an.gen()
  async function signed(body, previous) {
    const content = await yaml.create(previous ? { previous } : {}, body)
    const signature = await an.sign(await an.hash(content), author)
    return { id: await an.hash(signature), signature, content }
  }
  const shared = await signed('Shared sync fixture')
  const firstOnly = await signed('Fixture from relay one', shared.id)
  const secondOnly = await signed('Fixture from relay two', shared.id)
  const live = await signed('Fixture published after relay switch', secondOnly.id)
  const late = await signed('Late predecessor on relay one', shared.id)
  const fork = await signed('Fork on relay two', late.id)
  const first = startRelay('first')
  const second = startRelay('second')
  const [a, b] = await Promise.all([first, second].map(process =>
    listening(process, /APDS Node listening on 127\.0\.0\.1:(\d+)/)))
  await Promise.all([publish(a, [shared, firstOnly]), publish(b, [secondOnly, shared])])

  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  async function startApp(relay, syncMode = '1', settings = {}) {
    const process = launch(app, 'serve-app-node.js', {
      HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(temp, 'app'),
      APDS_ORIGIN: relay, ANPROTO_RECORD_SYNC: syncMode, NOTIFICATIONS_RELAY_POLL_MS: '0',
      APDS_RELAY_URL: relay.replace('http:', 'ws:'),
      ...settings,
    })
    const origin = await listening(process, /ANProto App listening on 127\.0\.0\.1:(\d+)/)
    return { ...process, origin }
  }

  // Use gossip alone for this reader. One branch has a predecessor
  // available only from the other peer, and only after it arrives late.
  await publish(b, [fork])
  const tipRecords = new Map()
  const tipRequests = []
  const tipPeer = createArchiveSync({
    endpoint: a + '/records/sync',
    verify: createProtocol({ an, yaml }).verify,
    store: { values: () => [], set: (id, record) => tipRecords.set(id, record) },
    onRecord: () => {},
    fetchImpl: (url, options) => {
      tipRequests.push(new URL(url))
      return fetch(url, options)
    },
  })
  async function relayIds(origin) {
    const response = await fetch(origin + '/records/sync')
    assert.ok(response.ok)
    return new Set((await response.json()).ids)
  }
  const tipSignal = AbortSignal.timeout(30000)
  const source = origin => ({ tipsURL: origin + '/gossip/heads/v2', recordsURL: origin + '/records/sync' })
  await tipPeer.hydrate([], tipSignal)
  const publicKey = author.slice(0, 44)
  const discover = origin => tipPeer.refreshTips([publicKey], tipSignal, source(origin))
  await discover(a)
  await discover(b)
  assert.deepEqual(new Set(tipRecords.keys()), new Set([shared.id, firstOnly.id, secondOnly.id, fork.id]))
  assert.equal(tipRecords.has(late.id), false)
  await publish(a, [late])
  await discover(a)
  assert.deepEqual(tipRecords.get(late.id), late)
  tipRequests.length = 0
  await discover(a)
  assert.equal(tipRequests.length, 1, 'settled chains should need only a tip request')
  const versionedHeads = await (await fetch(b + '/gossip/heads/v2?' + new URLSearchParams({ author: publicKey }))).json()
  assert.deepEqual(new Set(versionedHeads.authors[0].heads.map(head => head.id)), new Set([secondOnly.id, fork.id]))

  const firstApp = await startApp(a)
  const nodeRecords = new Map()
  const nodeStore = {
    values: () => [...nodeRecords.values()],
    set: (id, value) => nodeRecords.set(id, value),
  }
  const signal = AbortSignal.timeout(90000)
  const nodePeer = createArchiveSync({
    endpoint: firstApp.origin + '/records/sync',
    verify: createProtocol({ an, yaml }).verify,
    store: nodeStore,
    onRecord: () => {},
  })
  await nodePeer.hydrate([], signal)
  await nodePeer.refresh(signal)
  assert.deepEqual(nodeRecords, new Map([shared, firstOnly, late].map(record => [record.id, record])))

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--no-sandbox'],
  })
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === firstApp.origin
    ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', route => route.close())
  // Keep the site archive test independent of the third-party module CDN.
  await context.route('https://esm.sh/gh/evbogue/apds@895ffe1f07868fe9737cde316b684717ed7dedeb/apds.js', route => route.fulfill({
    contentType: 'application/javascript',
    headers: { 'access-control-allow-origin': '*' },
    body: `export const apds = {
      start: async () => {}, pubkey: async () => null, getOpenedLog: async () => [],
      getHashLog: async () => [], get: async () => null, getLatest: async () => null,
    }`,
  }))
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  let releaseArchive
  let dropped = 0
  let dropsRemaining = 0
  const archiveReady = new Promise(resolveReady => { releaseArchive = resolveReady })
  await page.route(url => url.pathname === '/records/sync' && !url.searchParams.has('id'), async route => {
    await archiveReady
    // Only fail the archive refresh under test, not a relay's recent sync.
    const requestURL = new URL(route.request().url())
    if (dropsRemaining > 0 && requestURL.origin === firstApp.origin && !requestURL.searchParams.has('recent')) {
      dropsRemaining--
      dropped++
      return route.abort('internetdisconnected')
    }
    await route.continue()
  })
  // The normal record inventory now includes Git activity too.
  const nextGitPoll = () => page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/records/sync' && !url.searchParams.has('id') &&
      !url.searchParams.has('recent') && response.ok()
  }, { timeout: 7000 })
  const initialPoll = nextGitPoll()
  const originalPage = page.waitForResponse(response => response.url().endsWith('/records/sync') && response.ok())
  await page.goto(firstApp.origin + '/#author/' + encodeURIComponent(publicKey))
  try {
    await page.getByText('Fixture from relay one', { exact: true }).waitFor()
  } finally {
    releaseArchive()
  }
  const original = await (await originalPage).json()
  const warm = await fetch(firstApp.origin + '/records/sync?' + new URLSearchParams({ cursor: original.cursor }))
  assert.deepEqual(await warm.json(), { ids: [], cursor: original.cursor, reset: false, more: false })
  await initialPoll

  async function returnToTab() {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'hidden', { configurable: true, value: false })
      document.dispatchEvent(new Event('visibilitychange'))
      delete document.hidden
    })
  }
  await page.evaluate(() => {
    window.feedErrorFlashed = false
    new MutationObserver(() => {
      if ([...document.querySelectorAll('button')].some(button => button.textContent === 'Retry feed')) {
        window.feedErrorFlashed = true
      }
    }).observe(document.body, { childList: true, subtree: true })
  })
  dropsRemaining = 2
  const reconnected = nextGitPoll()
  await returnToTab()
  await reconnected
  assert.equal(dropped, 2, 'both reconnect retries must be exercised')
  assert.equal(await page.evaluate(() => window.feedErrorFlashed), false)
  const retryFeed = page.getByRole('button', { name: 'Retry feed', exact: true })
  const cachedPost = page.getByText('Fixture from relay one', { exact: true })
  assert.ok(await cachedPost.isVisible())

  dropsRemaining = 3
  await returnToTab()
  await retryFeed.waitFor({ timeout: 7000 })
  assert.equal(dropped, 5, 'a sustained outage must exhaust the two quick retries')
  assert.ok(await cachedPost.isVisible(), 'showing the error must not clear the feed')
  const manuallyRetried = nextGitPoll()
  await retryFeed.click()
  await manuallyRetried
  await retryFeed.waitFor({ state: 'hidden' })

  await stop(firstApp.child)
  const secondApp = await startApp(b)
  const switched = await page.waitForResponse(response => response.url().includes('/records/sync?cursor=') &&
    response.ok(), { timeout: 25000 })
  const discovery = await switched.json()
  assert.equal(discovery.reset, true)
  assert.ok(discovery.ids.includes(secondOnly.id))
  await page.getByText('Fixture from relay two', { exact: true }).waitFor()
  await page.getByText('Fixture from relay one', { exact: true }).waitFor()

  await publish(b, [live])
  tipRequests.length = 0
  await discover(b)
  assert.deepEqual(tipRecords.get(live.id), live)
  assert.deepEqual(tipRequests.map(url => url.pathname), ['/gossip/heads/v2', '/records/sync'])
  assert.equal(tipRequests[1].searchParams.get('id'), live.id)
  await page.getByText('Fixture published after relay switch', { exact: true }).waitFor({ timeout: 20000 })
  // Browser sync has run, but this reader still owns its own checkpoint
  // and store. Pulling both relay histories must leave both relays unchanged.
  assert.equal(nodeRecords.has(secondOnly.id), false)
  await nodePeer.refresh(signal)
  assert.deepEqual(nodeRecords, new Map([shared, firstOnly, late, secondOnly, fork, live].map(record => [record.id, record])))

  assert.deepEqual(await relayIds(a), new Set([shared.id, firstOnly.id, late.id]))
  assert.deepEqual(await relayIds(b), new Set([shared.id, secondOnly.id, fork.id, live.id]))

  await stop(second.child)
  await page.reload()
  await page.getByText('Fixture from relay one', { exact: true }).waitFor()
  await page.getByText('Fixture from relay two', { exact: true }).waitFor()
  await page.getByText('Fixture published after relay switch', { exact: true }).waitFor()
  await stop(secondApp.child)
  const contextAuthor = await an.gen()
  const contextKey = contextAuthor.slice(0, 44)
  async function graphRecord(key, metadata, body) {
    const content = await yaml.create(metadata, body)
    const signature = await an.sign(await an.hash(content), key)
    return { id: await an.hash(signature), signature, content }
  }
  const root = await graphRecord(contextAuthor, {}, 'Unfollowed thread root')
  const parent = await graphRecord(contextAuthor, { reply: root.id, replyto: contextKey }, 'Unfollowed parent')
  const revision = await graphRecord(contextAuthor, { edit: parent.id }, 'Unfollowed revised parent')
  const unrelated = await graphRecord(contextAuthor, { previous: parent.id }, 'Unrelated unfollowed post')
  const prior = await signed('Predecessor across the relay switch', shared.id)
  const reply = await graphRecord(author, {
    previous: prior.id, reply: parent.id, replyto: contextKey, replyRevision: revision.id,
  }, 'Reply from followed chain head')
  const other = startRelay('graph-second')
  const c = await listening(other, /APDS Node listening on 127\.0\.0\.1:(\d+)/)
  await publish(a, [reply])
  await publish(c, [parent, root, revision, unrelated, prior, shared])

  const verified = new Map()
  const graphStore = { values: () => [...verified.values()], set: (id, record) => verified.set(id, record) }
  const graphReader = () => createArchiveSync({
    endpoint: a + '/records/sync',
    verify: createProtocol({ an, yaml }).verify,
    followReplies: true,
    store: graphStore,
    fetchImpl: (url, options) => {
      assert.ok(url.searchParams.has('id') || url.searchParams.has('author'), 'inventory discovery is disabled')
      return fetch(url, options)
    },
  })
  const graphSignal = AbortSignal.timeout(30000)
  let graph = graphReader()
  await graph.hydrate([], graphSignal)
  await graph.refreshTips([publicKey], graphSignal, source(a))
  assert.ok(verified.has(reply.id))
  assert.ok(!verified.has(prior.id) && !verified.has(parent.id))
  graph = graphReader()
  await graph.hydrate([], graphSignal)
  await graph.refreshTips([publicKey], graphSignal, source(c))
  await graph.refreshTips([publicKey], graphSignal, source(c))
  assert.deepEqual(verified, new Map([reply, prior, shared, firstOnly, late, parent, revision, root]
    .map(record => [record.id, record])))

  const headsApp = await startApp(a, 'heads')
  let inventoryRequests = 0
  await page.route(url => url.origin === headsApp.origin && url.pathname === '/records/sync' &&
      !url.searchParams.has('id') && !url.searchParams.has('recent'), route => {
    inventoryRequests++
    return route.abort()
  })
  await page.goto('about:blank')
  const headReply = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/records/sync' && url.searchParams.get('id') === reply.id && response.ok()
  })
  await page.goto(headsApp.origin + '/#author/' + encodeURIComponent(publicKey))
  assert.deepEqual((await (await headReply).json()).records, [reply])
  await page.getByText('Reply from followed chain head', { exact: true }).waitFor()
  assert.equal(await page.locator('meta[name="anproto-record-sync"]').getAttribute('content'), 'heads')
  await waitInPage(page, async id => {
    const database = 'wiredove-shadcn-preview-archive:verified-head-records-v1'
    if (!(await indexedDB.databases()).some(entry => entry.name === database)) return false
    return new Promise(resolve => {
      const open = indexedDB.open(database)
      open.onsuccess = () => {
        const db = open.result
        const read = db.transaction('state').objectStore('state').get(id)
        read.onsuccess = () => { db.close(); resolve(Boolean(read.result)) }
      }
    })
  }, reply.id)
  await stop(headsApp.child)
  const nextHeadsApp = await startApp(c, 'heads')
  const fetchedRevision = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/records/sync' && url.searchParams.get('id') === revision.id && response.ok()
  })
  await page.reload()
  assert.deepEqual((await (await fetchedRevision).json()).records, [revision])
  await page.getByText('Predecessor across the relay switch', { exact: true }).waitFor()
  await page.goto(nextHeadsApp.origin + '/#' + encodeURIComponent(reply.id))
  const thread = page.getByRole('list', { name: 'Thread' })
  await thread.getByText('Unfollowed thread root', { exact: true }).waitFor()
  await thread.getByRole('paragraph').filter({ hasText: /^Unfollowed revised parent$/ }).waitFor()
  assert.equal(inventoryRequests, 0)
  assert.equal(await page.getByText('Unrelated unfollowed post', { exact: true }).count(), 0)
  await stop(other.child)
  await page.reload()
  await page.getByText('Unfollowed thread root', { exact: true }).waitFor()

  await stop(nextHeadsApp.child)
  const startupPeer = startRelay('startup-peer')
  const d = await listening(startupPeer, /APDS Node listening on 127\.0\.0\.1:(\d+)/)
  const startupPost = await signed('Newer head on startup peer', reply.id)
  await publish(d, [startupPost])
  const startupApp = await startApp(a, '', {
    ANPROTO_BOOTSTRAP_AUTHOR: publicKey,
    APDS_ALTERNATE_RELAY_URL: d.replace('http:', 'ws:'),
  })
  const cold = await browser.newContext({ serviceWorkers: 'block' })
  await cold.route('**/*', route => [startupApp.origin, a, d].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort())
  // Deliberately never finish replay. Both the newer head and live delivery
  // must reach the author-first timeline while this startup work is pending.
  await cold.route('https://esm.sh/gh/evbogue/apds@895ffe1f07868fe9737cde316b684717ed7dedeb/apds.js', route => route.fulfill({
    contentType: 'application/javascript',
    headers: { 'access-control-allow-origin': '*' },
    body: `const records = new Map()
    export const apds = {
      start: async () => {}, pubkey: async () => null,
      getOpenedLog: () => new Promise(() => {}),
      getLatest: async () => null, getPubkeys: async () => [],
      get: async id => records.get(id),
      make: async value => {
        const bytes = new TextEncoder().encode(value)
        const digest = await crypto.subtle.digest('SHA-256', bytes)
        records.set(btoa(String.fromCharCode(...new Uint8Array(digest))), value)
      },
      add: async value => apds.make(value),
    }`,
  }))
  const startupPage = await cold.newPage()
  let releaseHeads
  const primaryVisible = new Promise(resolve => { releaseHeads = resolve })
  await startupPage.route(d + '/gossip/heads/v2?*', async route => {
    await primaryVisible
    await route.continue()
  })
  await startupPage.goto(startupApp.origin)
  try {
    await startupPage.getByText('Reply from followed chain head', { exact: true }).waitFor({ timeout: 10000 })
  } finally {
    releaseHeads()
  }
  await startupPage.getByText('Newer head on startup peer', { exact: true }).waitFor({ timeout: 10000 })
  const startupLive = await signed('Live post during startup replay', startupPost.id)
  await publish(d, [startupLive])
  await startupPage.getByText('Live post during startup replay', { exact: true }).waitFor({ timeout: 10000 })
  await cold.close()

  console.log('Browser and Node sync passed: gossip-first rendering, separate forks, late predecessor, warm poll, reconnect retries, persistent outage, relay replacement, incremental publication, head-only reply traversal, offline reload, and newer head and live delivery during startup replay')
} finally {
  await browser?.close()
  await Promise.all(children.map(stop))
  await rm(temp, { recursive: true, force: true })
}
