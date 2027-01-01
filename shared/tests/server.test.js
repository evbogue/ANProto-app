import { syncResponse, generation, readAllRecords } from './fixtures/record-sync.mjs'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { once } from 'node:events'
import { runInNewContext } from 'node:vm'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import { privateOrder } from '../server/private-order.js'
import { createNotificationsService } from '../notifications_server.js'
import { launchAPDS } from './fixtures/apds.mjs'
import { createAndFS } from '../vendor/andfs/andfs.js'
import { memoryStore } from '../vendor/andfs/stores.js'
import { createAndFSMediaClient, readAndFSMedia } from '../client/andfs.js'

const repository = resolve(import.meta.dirname, '..')
const fixture = async ({ withAPDS = true } = {}) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'wiredove-server-'))
  const data = join(root, 'private-state')
  await fs.mkdir(data)
  for (const name of ['index.html', 'client/test.js', 'vendor/test.js', 'assets/app-Abcd1234.js', 'assets/plain.js']) {
    await fs.mkdir(resolve(root, name, '..'), { recursive: true })
    await fs.writeFile(join(root, name), name.endsWith('.html') ? '<!doctype html><title>ANProto App</title>' : '/* fixture */')
  }
  const apds = withAPDS ? await launchAPDS(join(root, 'apds')) : null
  const env = { ...process.env, NOTIFICATIONS_PROFILE_FALLBACK_URL: '', NOTIFICATIONS_RELAY_POLL_MS: '0', APDS_ORIGIN: apds?.origin, HOST: '127.0.0.1', PORT: '0', DATA_DIR: data, VAPID_CONFIG_PATH: join(data, 'vapid.json') }
  return { root, data, env, async close() { await apds?.stop(); await fs.rm(root, { recursive: true, force: true }) } }
}

async function start(f, runtime = 'node') {
  const executable = runtime === 'node' ? process.execPath : process.env.DENO_EXECUTABLE || 'deno'
  const args = runtime === 'node' ? [join(repository, 'serve-node.js')] : ['run', ...(process.env.DENO_NODE_MODULES === 'manual' ? ['--node-modules-dir=manual'] : []), ...(process.env.DENO_CACHED_ONLY === '1' ? ['--cached-only'] : []), '--allow-net', '--allow-read', '--allow-write', '--allow-env', join(repository, 'serve.js')]
  const child = spawn(executable, args, { cwd: f.root, env: f.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  const origin = await new Promise((resolveOrigin, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(Error('Server startup timed out: ' + logs)) }, 30000)
    const read = bytes => {
      logs += bytes
      const match = /127\.0\.0\.1:(\d+)/.exec(logs)
      if (match) { clearTimeout(timer); resolveOrigin(`http://127.0.0.1:${match[1]}`) }
    }
    child.stdout.on('data', read); child.stderr.on('data', read)
    child.once('error', error => { clearTimeout(timer); reject(error) })
    child.once('exit', code => { clearTimeout(timer); reject(Error(`Server exited ${code}: ${logs}`)) })
  })
  return { origin, async stop() {
    const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited
  } }
}

test('Workspace Git gateway sends legacy page links to ANProto App and forwards status', async () => {
  const f = await fixture()
  const upstream = createServer((req, res) => {
    if (req.url !== '/sync/status') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ path: req.url, method: req.method, range: req.headers.range }))
      return
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ selection: { repoId: 'a'.repeat(43) + '=' } }))
  })
  const listening = once(upstream, 'listening')
  upstream.listen(0, '127.0.0.1')
  await listening
  let server
  try {
    f.env.WORKSPACE_GIT_UPSTREAM = 'http://127.0.0.1:' + upstream.address().port
    server = await start(f)
    const hash = 'a'.repeat(40)
    const cases = [
      ['/git', '#workspace/'],
      ['/tree/sub?rev=main', '#workspace/git/' + 'a'.repeat(43) + '/tree/sub?rev=main'],
      ['/git/demo/tree/sub?rev=main', '#workspace/git/demo/tree/sub?rev=main'],
      ['/git/demo/commit/' + hash + '/diff/file%20name', '#workspace/git/demo/diff/file%20name?rev=' + hash],
      ['/git/demo/compare/feature%2Fx...main?diff=file%20name', '#workspace/git/demo/compare/file%20name?base=feature%2Fx&head=main'],
    ]
    for (const [path, target] of cases) {
      const response = await fetch(server.origin + path, { redirect: 'manual' })
      assert.equal(response.status, 307)
      assert.equal(response.headers.get('location'), '/' + target)
    }
    assert.deepEqual(await (await fetch(server.origin + '/sync/status')).json(), { selection: { repoId: 'a'.repeat(43) + '=' } })
    assert.equal((await fetch(server.origin + '/sync/status', { method: 'POST' })).status, 405)
    const id = 'a'.repeat(43)
    const repo = '/git/' + id + '.git/'
    for (const [route, method] of [[repo + 'info/refs?service=git-upload-pack', 'GET'], [repo + 'git-upload-pack', 'POST']]) {
      assert.deepEqual(await (await fetch(server.origin + route, { method })).json(), { path: route, method })
    }
    for (const [route, method] of [[repo + 'info/refs?service=git-receive-pack', 'GET'], [repo + 'git-receive-pack', 'POST'],
      ['/git/records', 'POST'], ['/api/git/' + id + '/accept-proposal', 'GET'], ['/api/git/' + id + '/accept-proposal', 'POST']]) {
      assert.ok([404, 405].includes((await fetch(server.origin + route, { method })).status), route)
    }
    for (const route of ['/gossip/heads', '/posts/' + id, '/blocks/' + id, '/profiles?author=test']) {
      assert.deepEqual(await (await fetch(server.origin + route)).json(), { path: route, method: 'GET' })
    }
    for (const route of ['/api/legacy-post-image', '/wiredove/image', '/gossip/poll', '/gossip/poll?since=0']) {
      assert.equal((await fetch(server.origin + route)).status, 404)
    }
    const media = '/media/' + id + '/' + id
    assert.deepEqual(await (await fetch(server.origin + media, { headers: { range: 'bytes=0-5' } })).json(),
      { path: media, method: 'GET', range: 'bytes=0-5' })
    for (const [route, method] of [['/gossip', 'POST'], ['/uploads/' + id + '/' + id, 'PUT']]) {
      assert.deepEqual(await (await fetch(server.origin + route, { method, body: 'fixture' })).json(), { path: route, method })
      assert.equal((await fetch(server.origin + route)).status, 405)
    }
  } finally {
    await server?.stop()
    await new Promise(resolve => upstream.close(resolve))
    await f.close()
  }
})

test('Node HTTP routes, signatures, media, notifications and disk restart', async t => {
  const f = await fixture()
  let server
  const key = await an.gen()
  const content = await yaml.create({ name: 'Ev fixture', links: ['https://example.test'] }, 'Original body — unchanged')
  const signature = await an.sign(await an.hash(content), key)
  const record = { id: await an.hash(signature), signature, content }
  const upstream = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify([key.slice(0, 44)]))
  })
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening')
  f.env.FEED_ROWS_UPSTREAM = `http://127.0.0.1:${upstream.address().port}`
  try {
    server = await start(f)
    const get = (path, init) => fetch(server.origin + path, init)
    await t.test('static MIME, HEAD, conditional reads, ranges, CORS and private paths', async () => {
      const response = await get('/')
      assert.equal(response.status, 200); assert.match(response.headers.get('content-type'), /text\/html/)
      const text = await response.text()
      const head = await get('/', { method: 'HEAD' })
      assert.equal(head.headers.get('content-length'), String(Buffer.byteLength(text))); assert.equal(await head.text(), '')
      assert.equal((await get('/', { headers: { 'if-none-match': response.headers.get('etag') } })).status, 304)
      const partial = await get('/', { headers: { range: 'bytes=0-3' } }); assert.equal(partial.status, 206); assert.equal(await partial.text(), text.slice(0, 4))
      assert.equal((await get('/', { headers: { range: 'bytes=99999-' } })).status, 416)
      const immutable = 'public, max-age=31536000, immutable'
      const asset = '/assets/app-Abcd1234.js'
      const assetResponse = await get(asset)
      assert.equal(assetResponse.status, 200)
      assert.equal(assetResponse.headers.get('cache-control'), immutable)
      for (const init of [
        { method: 'HEAD' },
        { headers: { 'if-none-match': assetResponse.headers.get('etag') } },
        { headers: { range: 'bytes=0-3' } },
      ]) {
        const cached = await get(asset, init)
        assert.equal(cached.status, init.method === 'HEAD' ? 200 : init.headers.range ? 206 : 304)
        assert.equal(cached.headers.get('cache-control'), immutable)
      }
      for (const [path, init, status] of [
        ['/assets/missing-Abcd1234.js', {}, 404],
        [asset, { headers: { range: 'bytes=99999-' } }, 416],
        ['/assets/plain.js', {}, 200],
        ['/', {}, 200],
      ]) {
        const uncached = await get(path, init)
        assert.equal(uncached.status, status)
        assert.notEqual(uncached.headers.get('cache-control'), immutable)
      }
      for (const path of ['/client/test.js', '/vendor/test.js']) assert.equal((await get(path)).headers.get('access-control-allow-origin'), '*')
      await fs.symlink(f.env.VAPID_CONFIG_PATH, join(f.root, 'leaked.json'))
      for (const path of ['/config.json', '/private-state/vapid.json', '/leaked.json', '/.git/config', '/%2egit/config', '/data%2Fsubscriptions.json', '/node_modules/web-push/package.json', '/app-embed.js', '/embed.js', '/dist/app-v1/app-embed.js', '/missing']) assert.equal((await get(path)).status, 404, path)
      assert.equal((await get('/%ZZ')).status, 400)
      assert.equal((await get('/', { method: 'POST' })).status, 405)
    })
    await t.test('verified archive preserves exact bytes and rejects changed content', async () => {
      const post = value => get('/api/application', { method: 'POST', body: JSON.stringify(value) })
      assert.equal((await post({ ...record, content: 'changed' })).status, 400)
      assert.equal((await post(record)).status, 200); assert.equal((await post(record)).status, 200)
      assert.deepEqual(await readAllRecords(get), [record])
      const tooLarge = await get('/api/application', { method: 'POST', body: 'x'.repeat(2 * 1024 * 1024 + 1) })
      assert.equal(tooLarge.status, 413)
      const streamed = await get('/api/application', { method: 'POST', duplex: 'half', body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); c.close() } }) })
      assert.equal(streamed.status, 413)
      // An actual interrupted client must not persist partial JSON or poison
      // the next connection; no public transport is involved.
      const aborted = httpRequest(server.origin + '/api/application', { method: 'POST', headers: { 'content-length': '100' } })
      aborted.on('error', () => {})
      const closed = once(aborted, 'close').catch(() => {})
      aborted.write('{'); aborted.destroy(); await closed
      assert.deepEqual(await readAllRecords(get), [record])
    })
    let attachment, original
    await t.test('signed media upload, verified download, range, HEAD and invalid upload', async () => {
      original = Uint8Array.from({ length: 300000 }, (_, i) => i % 251)
      const client = createAndFSMediaClient({ files: createAndFS({ store: memoryStore() }), origin: () => server.origin, fetchImpl: (url, init) => fetch(new URL(url, server.origin), init), signPayload: async value => an.sign(await an.hash(value), key) })
      attachment = await client.upload(new File([original], 'fixture.png', { type: 'image/png' }))
      assert.deepEqual(await readAndFSMedia(attachment, { store: memoryStore(), baseURL: server.origin, fetchImpl: fetch }), original)
      const range = await get('/media/' + attachment.andfs, { headers: { range: 'bytes=262130-262170' } })
      assert.equal(range.status, 206); assert.deepEqual(new Uint8Array(await range.arrayBuffer()), original.slice(262130, 262171))
      assert.equal((await get('/media/' + attachment.andfs, { method: 'HEAD' })).headers.get('content-length'), String(original.length))
      assert.equal((await get('/api/media', { method: 'POST', body: original })).status, 400)
    })
    const blobID = 'anblob:v1:raw:sha256:legacy-fixture'
    await t.test('historical blobs remain readable and reject writes', async () => {
      const key = encodeURIComponent(blobID)
      const path = '/blobs/' + key
      await fs.writeFile(join(f.data, 'blobs', key), 'historical bytes')
      const put = await get(path, { method: 'PUT', body: 'changed bytes' })
      assert.equal(put.status, 405)
      assert.equal(put.headers.get('allow'), 'GET, HEAD')
      const response = await get(path); assert.equal(await response.text(), 'historical bytes'); assert.equal(response.headers.get('access-control-allow-origin'), '*')
      assert.equal((await get(path, { method: 'HEAD' })).headers.get('content-length'), '16')
      assert.equal((await get('/blobs/invalid')).status, 400)
      assert.equal((await get(path, { method: 'POST' })).status, 405)
    })
    const publicKey = (await (await get('/vapid-public-key')).json()).key
    const configBytes = await fs.readFile(f.env.VAPID_CONFIG_PATH)
    await t.test('subscription persistence, retired feed rows and no-recipient push', async () => {
      const subscription = { endpoint: 'https://example.invalid/disposable', keys: { p256dh: 'fixture', auth: 'fixture' } }
      for (let i = 0; i < 2; i++) assert.equal((await get('/subscribe', { method: 'POST', body: JSON.stringify(subscription) })).status, 200)
      assert.equal(JSON.parse(await fs.readFile(join(f.data, 'subscriptions.json'), 'utf8')).length, 1)
      assert.equal((await get('/unsubscribe', { method: 'POST', body: JSON.stringify(subscription) })).status, 200)
      assert.deepEqual(await (await get('/push-now', { method: 'POST', body: JSON.stringify({ hash: record.id, text: content }) })).json(), { sent: false, reason: 'no subscriptions' })
      for (const path of ['/feed-rows/home', '/feed-rows/author/' + encodeURIComponent(key.slice(0, 44)), '/feed-rows/alias/test']) {
        assert.equal((await get(path)).status, 404)
      }
    })
    await server.stop(); server = null
    // Deno is optional for Node-only installs; CI explicitly enables parity.
    const runtimes = process.env.TEST_DENO_PARITY === '1' ? ['deno', 'node'] : ['node']
    const expectedRecords = [record]
    for (const runtime of runtimes) {
      await t.test(`${runtime} restart reads identical keys, archive, media and legacy blobs`, async () => {
        server = await start(f, runtime)
        assert.equal((await (await get('/vapid-public-key')).json()).key, publicKey)
        assert.deepEqual(await fs.readFile(f.env.VAPID_CONFIG_PATH), configBytes)
        assert.deepEqual(await readAllRecords(get), expectedRecords)
        assert.deepEqual(new Uint8Array(await (await get('/media/' + attachment.andfs)).arrayBuffer()), original)
        assert.equal(await (await get('/blobs/' + encodeURIComponent(blobID))).text(), 'historical bytes')
        assert.deepEqual(JSON.parse(await fs.readFile(join(f.data, 'state.json'), 'utf8')), { lastSeenId: record.id })
        if (runtime === 'deno') {
          const content = await yaml.create({ name: 'Deno fixture' }, 'Written through the Deno listener')
          const signature = await an.sign(await an.hash(content), key)
          const next = { id: await an.hash(signature), signature, content }
          assert.equal((await get('/api/application', { method: 'POST', body: JSON.stringify(next) })).status, 200)
          expectedRecords.push(next)
          assert.equal((await get('/blobs/' + encodeURIComponent(blobID), { method: 'PUT', body: 'changed bytes' })).status, 405)
        }
        await server.stop(); server = null
      })
    }
  } finally {
    await server?.stop(); await new Promise(resolve => upstream.close(resolve)); await f.close()
  }
})

test('push payload and expired subscription pruning use injected delivery only', async () => {
  const f = await fixture({ withAPDS: false }), sent = []
  try {
    const webpush = {
      generateVAPIDKeys: () => ({ publicKey: 'fixture-public', privateKey: 'fixture-private' }), setVapidDetails() {},
      async sendNotification(subscription, payload) { sent.push(JSON.parse(payload)); const error = Error('expired'); error.statusCode = 410; throw error },
    }
    const service = await createNotificationsService({ dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), stateFile: join(f.data, 'state.json'), configFile: f.env.VAPID_CONFIG_PATH, webpush })
    const request = (path, body) => service.handleRequest(new Request('http://local' + path, { method: 'POST', body: JSON.stringify(body) }))
    await request('/subscribe', { endpoint: 'https://example.invalid/expired', keys: { p256dh: 'fixture', auth: 'fixture' } })
    await request('/push-now', { hash: 'fixture', text: await yaml.create({ name: 'Fixture' }, 'A message') })
    assert.equal(sent[0].title, 'Fixture'); assert.equal(sent[0].body, 'A message')
    assert.deepEqual(JSON.parse(await fs.readFile(join(f.data, 'subscriptions.json'), 'utf8')), [])
    await fs.writeFile(f.env.VAPID_CONFIG_PATH, '{invalid')
    await assert.rejects(createNotificationsService({ dataDir: f.data, configFile: f.env.VAPID_CONFIG_PATH, webpush }))
    assert.equal(await fs.readFile(f.env.VAPID_CONFIG_PATH, 'utf8'), '{invalid')
  } finally { await f.close() }
})

test('preview alerts include fresh replies and media, suppress old posts and replays across restarts', async () => {
  const f = await fixture({ withAPDS: false })
  const sent = []
  const options = {
    dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
    webpush: {
      generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
      async sendNotification(sub, bytes, options) { sent.push({ post: JSON.parse(bytes), ttl: options.TTL, endpoint: sub.endpoint }) },
    },
  }
  try {
    const service = await createNotificationsService(options)
    const register = (path, extra) => service.handleRequest(new Request('https://local' + path, {
      method: 'POST', body: JSON.stringify({
        endpoint: 'https://example.invalid' + path, keys: { auth: 'fixture', p256dh: 'fixture' }, ...extra,
      }),
    }))
    await register('/subscribe')
    await register('/api/notifications/subscribe')
    const api = '/api/notifications/subscribe'
    const filtered = 'https://example.invalid/filtered'
    const rotated = 'https://example.invalid/rotated'
    assert.equal((await register(api, { endpoint: filtered, categories: ['invalid'] })).status, 400)
    await register(api, { endpoint: filtered, categories: ['git'] })
    assert.deepEqual(await (await register(api, { endpoint: filtered })).json(), { categories: ['git'] })
    assert.deepEqual(await (await register(api, {
      endpoint: rotated, previousEndpoint: filtered, previousAuth: 'fixture',
    })).json(), { categories: ['git'] })
    const key = await an.gen()
    async function sign(metadata, body, age) {
      const content = await yaml.create(metadata, body)
      const message = String(Date.now() - age) + await an.hash(content)
      const signed = nacl.sign(new TextEncoder().encode(message), Buffer.from(key.slice(44), 'base64'))
      const signature = key.slice(0, 44) + Buffer.from(signed).toString('base64')
      return { id: await an.hash(signature), signature, content }
    }
    const avatar = 'a'.repeat(43)
    const reply = await sign({ reply: 'parent', name: 'Named author', image: '/#' + avatar }, 'A reply', 1000)
    const media = await sign({ media_url: '/#fixture', image: 'https://example.invalid/tracker.png' }, '', 1000)
    await service.confirmPost(await sign({}, 'Late arrival', 300001))
    await service.confirmPost(await sign({}, 'Future timestamp', -60000))
    await service.confirmPost({ ...reply, content: 'changed' })
    await Promise.all([service.confirmPost(reply), service.confirmPost(media), service.confirmPost(reply)])
    await (await createNotificationsService(options)).confirmPost(reply)
    assert.deepEqual(sent.map(item => item.post.hash).sort(), [reply.id, media.id].sort())
    assert.equal(sent.find(item => item.post.hash === reply.id).post.title, 'Named author')
    assert.deepEqual(sent.find(item => item.post.hash === reply.id).post.avatarPaths, ['/media/' + avatar])
    assert.equal(sent.find(item => item.post.hash === media.id).post.title, key.slice(0, 10))
    assert.deepEqual(sent.find(item => item.post.hash === media.id).post.avatarPaths, [])
    assert.ok(sent.every(item => item.ttl <= 300 && item.ttl > 0 && item.endpoint.endsWith('/api/notifications/subscribe')))
    const git = await sign({
      anbot: 1, type: 'git-push', repoId: media.id, ref: 'refs/heads/main', commit: 'a'.repeat(40),
    }, '', 1000)
    await service.confirmPost(git)
    assert.deepEqual(sent.filter(item => item.post.hash === git.id).map(item => item.endpoint).sort(),
      ['https://example.invalid' + api, rotated].sort())
  } finally { await f.close() }
})

test('relay-fed notifications deliver fresh relay posts once, including content lookup', async () => {
  const f = await fixture({ withAPDS: false })
  const sent = []
  try {
    const key = await an.gen()
    async function sign(body) {
      const content = await yaml.create({ name: 'Relay fixture' }, body)
      const signature = await an.sign(await an.hash(content), key)
      return { id: await an.hash(signature), signature, content }
    }
    const inline = await sign('Inline relay post')
    const lookup = await sign('Lookup relay post')
    const service = await createNotificationsService({
      dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
      relayUrl: 'https://relay.example', relayPollOverlapMs: 60000,
      webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, bytes) { sent.push(JSON.parse(bytes).hash) },
      },
      fetchImpl: async url => {
        assert.equal(new URL(url).pathname, '/records/sync')
        return syncResponse(url, [inline, lookup])
      },
    })
    await service.handleRequest(new Request('https://local/api/notifications/subscribe', {
      method: 'POST', body: JSON.stringify({ endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } }),
    }))
    assert.equal((await service.pollRelayOnce()).seen, 2)
    assert.deepEqual(sent.sort(), [inline.id, lookup.id].sort())
    await service.pollRelayOnce()
    assert.equal(sent.length, 2)
    const state = JSON.parse(await fs.readFile(join(f.data, 'notification-relay-state.json'), 'utf8'))
    assert.equal(state.cursor, generation + ':2')
  } finally { await f.close() }
})

test('relay polling retries a missing complete envelope without advancing the cursor', async () => {
  const f = await fixture({ withAPDS: false })
  const delivered = []
  try {
    const key = await an.gen()
    const content = await yaml.create({ name: 'Relay author' }, 'Content arrived late')
    const hash = await an.hash(content)
    const signature = await an.sign(hash, key)
    const id = await an.hash(signature)
    let ready = false
    let lookups = 0
    const options = {
      dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
      relayUrl: 'https://relay.example', relayPollOverlapMs: 0,
      webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, bytes) { delivered.push(JSON.parse(bytes).hash) },
      },
      fetchImpl: async url => {
        const { pathname, searchParams } = new URL(url)
        assert.equal(pathname, '/records/sync')
        if (searchParams.has('id')) {
          lookups++
          return Response.json({ records: ready ? [{ id, signature, content }] : [] })
        }
        return syncResponse(url, [{ id, signature, content }])
      },
    }
    const service = await createNotificationsService(options)
    await service.handleRequest(new Request('https://local/api/notifications/subscribe', {
      method: 'POST', body: JSON.stringify({ endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } }),
    }))
    await assert.rejects(service.pollRelayOnce(), /Incomplete APDS record sync batch/)
    assert.equal(lookups, 1)
    assert.deepEqual(delivered, [])
    await assert.rejects(fs.readFile(join(f.data, 'notification-relay-state.json')), { code: 'ENOENT' })
    ready = true
    const restarted = await createNotificationsService(options)
    assert.equal((await restarted.pollRelayOnce()).seen, 1)
    assert.deepEqual(delivered, [id])
    assert.equal((await restarted.pollRelayOnce()).seen, 0)
    assert.equal(lookups, 2)
    assert.deepEqual(delivered, [id])
  } finally { await f.close() }
})

test('private push follows a saved message, omits its details and ignores the sender and retries', async () => {
  const f = await fixture({ withAPDS: false })
  const sent = []
  try {
    const service = await createNotificationsService({
      dataDir: f.data, subsFile: join(f.data, 'subscriptions.json'), configFile: f.env.VAPID_CONFIG_PATH,
      privatePush: true, webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, payload) { sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) }) },
      },
    })
    const digest = secret => createHash('sha256').update(secret).digest('hex')
    const token = 'a'.repeat(64), id = digest(token), writer = 'b'.repeat(64), log = digest(writer)
    const sender = 'c'.repeat(64), recipient = 'd'.repeat(64)
    let delivered
    const order = privateOrder(f.data, (id, sender) => (delivered = service.confirmPrivateMessage(id, sender)))
    const registration = (path, value) => service.handleRequest(new Request('https://local/api/notifications/' + path, {
      method: 'POST', body: JSON.stringify(value),
    }))
    for (const [name, member] of [['sender', sender], ['recipient', recipient], ['disabled', null]]) {
      const endpoint = 'https://example.invalid/' + name
      await registration('subscribe', { endpoint, categories: [], keys: { auth: name, p256dh: 'fixture' } })
      const rooms = member ? [{ id, token, member }] : []
      assert.equal((await registration('private', { endpoint, auth: 'wrong', rooms })).status, 404)
      assert.equal((await registration('private', { endpoint, auth: name, rooms })).status, 204)
    }

    const endpoint = 'https://local/api/private-threads/' + id
    const headers = { Authorization: 'Bearer ' + token }
    assert.ok((await order(new Request(endpoint, { method: 'PUT', headers }))).ok)
    const bytes = Buffer.alloc(80)
    bytes.writeUInt32BE(0x00010002)
    bytes.writeUInt16BE(0x4040, 4)
    bytes.write(log, 6)
    bytes[78] = 1
    const append = (pos, notify) => order(new Request(endpoint + '/' + log, {
      method: 'POST', headers: { ...headers, 'X-Log-Writer': writer, 'If-Match': String(pos) },
      body: JSON.stringify({ envelope: bytes.toString('base64'), notify }),
    }))
    assert.equal((await append(1, sender)).status, 409)
    assert.equal(delivered, undefined)
    assert.ok((await append(0, sender)).ok)
    await delivered
    assert.equal(sent.length, 1)
    assert.equal(sent[0].endpoint, 'https://example.invalid/recipient')
    assert.deepEqual(Object.keys(sent[0].payload).sort(), ['expiresAt', 'kind'])
    assert.equal(sent[0].payload.kind, 'private-message')
    delivered = undefined
    assert.ok((await append(0, sender)).ok)
    assert.equal(delivered, undefined)
    assert.ok((await append(1)).ok)
    assert.equal(delivered, undefined)
    assert.equal(sent.length, 1)
  } finally { await f.close() }
})

test('app notification worker shows author avatar and background-syncs verified records', async () => {
  const listeners = new Map(), sent = [], requested = []
  const databases = new Map()
  const indexedDB = {
    open(name) {
      const request = {}
      queueMicrotask(() => {
        if (!databases.has(name)) {
          databases.set(name, new Map())
          request.result = { createObjectStore() {}, transaction: () => { throw Error('not ready') }, close() {} }
          request.onupgradeneeded?.()
        }
        const values = databases.get(name)
        request.result = {
          close() {},
          transaction() {
            const transaction = {}
            transaction.objectStore = () => ({
              get(key) {
                const getRequest = { result: values.get(key) }
                queueMicrotask(() => transaction.oncomplete?.())
                return getRequest
              },
              put(value, key) {
                values.set(key, value)
                const putRequest = { result: key }
                queueMicrotask(() => transaction.oncomplete?.())
                return putRequest
              },
            })
            return transaction
          },
        }
        request.onsuccess?.()
      })
      return request
    },
  }
  const key = await an.gen()
  const content = await yaml.create({ name: 'Named author' }, 'Background synced post')
  const signature = await an.sign(await an.hash(content), key)
  const hash = await an.hash(signature)
  const record = { id: hash, signature, content }
  const imagePath = '/media/' + 'b'.repeat(43)
  const badTypePath = '/media/' + 'c'.repeat(43)
  const legacyPath = '/blobs/' + 'd'.repeat(41) + '%2B%2F%3D'
  const goodPNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z1sAAAAASUVORK5CYII=', 'base64')
  const expectedIcon = 'data:image/png;base64,' + goodPNG.toString('base64')
  const corruptImagePath = '/media/' + 'f'.repeat(43)
  let decoded = 0
  let openedWindow
  const workerSelf = {
    skipWaiting: async () => {}, clients: {
      claim: async () => {}, matchAll: async () => [],
      openWindow: async url => { openedWindow = url },
    },
    addEventListener: (name, listener) => listeners.set(name, listener),
    registration: { scope: 'https://local/', showNotification: (title, options) => sent.push({ title, icon: options.icon }) },
  }
  let recordFetchFails = false
  const workerGlobal = {
    AbortSignal, Blob, URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, crypto, indexedDB,
    async createImageBitmap(blob) {
      assert.equal(blob.type, 'image/png')
      if (!Buffer.from(await blob.arrayBuffer()).equals(goodPNG)) throw new Error('Image failed to decode')
      decoded++
      return { width: 1, height: 1, close() {} }
    },
    async fetch(path, options = {}) {
      requested.push(path)
      if (path.startsWith('/records/sync?recent=1')) return Response.json({ ids: [hash] })
      if (path.startsWith('/records/sync?')) {
        return recordFetchFails ? new Response(null, { status: 503 }) : Response.json({ records: [record] })
      }
      assert.equal(options.method, 'GET')
      assert.equal(options.redirect, 'error')
      const ok = [imagePath, legacyPath, badTypePath, corruptImagePath].includes(path)
      return new Response(ok ? path === corruptImagePath ? 'not an image' : goodPNG : null, {
        status: ok ? 200 : 404,
        headers: { 'content-type': path === badTypePath ? 'text/html' : 'image/png' },
      })
    },
    self: workerSelf,
  }
  runInNewContext(await fs.readFile(new URL('../../anproto-app/public/post-notifications.js', import.meta.url), 'utf8'), workerGlobal)
  async function deliver(avatarPaths, expiresAt = Date.now() + 10000) {
    let work
    listeners.get('push')({ data: { json: () => ({ hash, title: 'Old fallback', authorName: 'Named author', expiresAt, avatarPaths }) }, waitUntil: promise => { work = promise } })
    await work
  }
  await deliver([imagePath])
  const stored = databases.get('wiredove-shadcn-preview-archive:verified-site-records-v1').get(hash)
  assert.equal(stored.id, record.id)
  assert.equal(stored.signature, record.signature)
  assert.equal(stored.content, record.content)
  await deliver([badTypePath, legacyPath])
  await deliver(['https://example.invalid/tracker.png', '//example.invalid/media/' + 'b'.repeat(43)])
  await deliver(['/media/' + 'e'.repeat(43)])
  await deliver([corruptImagePath])
  await deliver([imagePath], Date.now() - 1)
  assert.equal(decoded, 2)
  assert.deepEqual(requested.filter(path => !path.startsWith('/records/sync')),
    [imagePath, badTypePath, legacyPath, '/media/' + 'e'.repeat(43), corruptImagePath])
  assert.deepEqual(sent, [expectedIcon, expectedIcon, ...Array(3).fill('/anproto-app-192.png?v=2')]
    .map(icon => ({ title: 'Named author', icon })))
  delete workerGlobal.createImageBitmap
  await deliver([legacyPath])
  assert.deepEqual(sent.at(-1), { title: 'Named author', icon: legacyPath })
  const requestCount = requested.length
  let privateWork
  listeners.get('push')({
    data: { json: () => ({ kind: 'private-message', expiresAt: Date.now() + 10000 }) },
    waitUntil: promise => { privateWork = promise },
  })
  await privateWork
  assert.deepEqual(sent.at(-1), { title: 'New private message', icon: '/anproto-app-192.png?v=2' })
  assert.equal(requested.length, requestCount)
  listeners.get('notificationclick')({
    notification: { close() {}, data: { privateMessage: true } },
    waitUntil: promise => { privateWork = promise },
  })
  await privateWork
  assert.equal(openedWindow, 'https://local/#private-messages')
  let periodicWork
  listeners.get('periodicsync')({ tag: 'anproto-posts', waitUntil: promise => { periodicWork = promise } })
  await periodicWork

  const records = databases.get('wiredove-shadcn-preview-archive:verified-site-records-v1')
  records.delete(hash)
  const retry = () => {
    let work
    listeners.get('sync')({ tag: 'anproto-posts-retry', waitUntil: promise => { work = promise } })
    return work
  }
  recordFetchFails = true
  await assert.rejects(retry(), /Some records could not be synced yet/)
  assert.equal(records.has(hash), false)
  recordFetchFails = false
  await retry()
  assert.equal(records.get(hash).signature, signature)
})

test('archive and hosted gateway receipts trigger preview delivery for the exact post', async () => {
  const { createAnprotoAppHandler } = await import('../server/handler.js')
  const f = await fixture()
  const records = new Map()
  const upstream = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json')
    if (request.url === '/posts') {
      let text = ''
      for await (const chunk of request) text += chunk
      const record = JSON.parse(text)
      records.set(record.id, record)
      response.end(JSON.stringify({ id: record.id, status: 'published' }))
    } else {
      const id = new URL(request.url, 'http://fixture').searchParams.get('post')
      response.end(JSON.stringify(records.get(id)))
    }
  })
  try {
    upstream.listen(0, '127.0.0.1')
    await once(upstream, 'listening')
    const messages = []
    const handler = await createAnprotoAppHandler({
      root: f.root, env: { ...f.env, WORKSPACE_GIT_UPSTREAM: 'http://127.0.0.1:' + upstream.address().port },
      notificationsOptions: { webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, payload) { messages.push(JSON.parse(payload).hash) },
      } },
    })
    const post = (path, value) => handler(new Request('http://fixture' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
    }))
    await post('/api/notifications/subscribe', { endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } })
    const key = await an.gen()
    for (const path of ['/api/application', '/posts']) {
      const content = await yaml.create({}, 'Published via ' + path)
      const signature = await an.sign(await an.hash(content), key)
      const record = { id: await an.hash(signature), content, signature }
      assert.ok((await post(path, record)).ok)
      for (let attempt = 0; attempt < 100 && !messages.includes(record.id); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      assert.ok(messages.includes(record.id), path)
    }
    assert.equal(messages.length, 2)
  } finally { await new Promise(resolve => upstream.close(resolve)); await f.close() }
})


test('application push preloads verified profile attachment before notifying subscribers', async t => {
  const { createAnprotoAppHandler } = await import('../server/handler.js')
  const f = await fixture()
  try {
    const key = await an.gen()
    const sent = []
    const handler = await createAnprotoAppHandler({
      root: f.root, env: { ...f.env, NOTIFICATIONS_RELAY_POLL_MS: '0' },
      notificationsOptions: {
        webpush: {
          generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
          async sendNotification(sub, bytes) { sent.push(JSON.parse(bytes)) },
        },
      },
    })
    const dispatch = (path, init) => handler(new Request(new URL(path, 'http://fixture'), init))
    const post = (path, value) => dispatch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })
    // This fixture checks the profile as of the original post, before the
    // subsequent snapshot. Give each record an expressly ordered timestamp
    // instead of depending on how long signing takes.
    let timestamp = Date.now() - 1000
    const signed = async (metadata, body) => {
      const content = await yaml.create(metadata, body)
      const hash = await an.hash(content)
      const signedAt = ++timestamp
      const clock = t.mock.method(Date, 'now', () => signedAt)
      let signature
      try { signature = await an.sign(hash, key) }
      finally { clock.mock.restore() }
      return { id: await an.hash(signature), signature, content }
    }
    const avatar = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z1sAAAAASUVORK5CYII=', 'base64')
    const mediaClient = createAndFSMediaClient({
      files: createAndFS({ store: memoryStore() }), origin: () => 'http://fixture', fetchImpl: dispatch,
      signPayload: async value => an.sign(await an.hash(value), key),
    })
    const media = await mediaClient.upload(new File([avatar], 'avatar.png', { type: 'image/png' }))
    const profile = await signed({ name: 'Ev Fixture', image: '/#' + media.andfs }, '')
    assert.ok((await post('/api/application', profile)).ok)
    assert.ok((await post('/api/notifications/subscribe', { endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } })).ok)
    const withoutSnapshot = await signed({}, 'Notification with inherited sender')
    const withBrokenImage = await signed({ name: 'Direct snapshot', image: '/#' + 'x'.repeat(43) }, 'Notification with missing image')
    for (const record of [withoutSnapshot, withBrokenImage]) assert.ok((await post('/api/application', record)).ok)
    for (let attempt = 0; attempt < 100 && sent.length < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 20))
    const inherited = sent.find(payload => payload.hash === withoutSnapshot.id)
    assert.equal(inherited?.title, 'Ev Fixture')
    assert.equal(inherited.authorName, 'Ev Fixture')
    assert.deepEqual(inherited.avatarPaths, ['/media/' + media.andfs])
    const response = await dispatch(inherited.avatarPaths[0])
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), avatar)
    const fallback = sent.find(payload => payload.hash === withBrokenImage.id)
    assert.equal(fallback?.title, 'Direct snapshot')
    assert.deepEqual(fallback.avatarPaths, [])
  } finally { await f.close() }
})

test('notification uses a verified remote profile and keeps the Git label separate from sender name', async () => {
  const { createAnprotoAppHandler } = await import('../server/handler.js')
  const f = await fixture()
  const author = await an.gen(), repoAuthor = await an.gen(), other = await an.gen()
  const sign = async (key, metadata, body) => {
    const content = await yaml.create(metadata, body)
    const signature = await an.sign(await an.hash(content), key)
    return { id: await an.hash(signature), signature, content }
  }
  const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z1sAAAAASUVORK5CYII=', 'base64')
  const dataURL = 'data:image/png;base64,' + picture.toString('base64')
  const pictureHash = await an.hash(dataURL)
  const profile = await sign(author, { name: 'Ev Remote', image: pictureHash }, '')
  const forged = await sign(other, { name: 'Wrong sender', image: pictureHash }, '')
  const repo = await sign(repoAuthor, { anbot: 1, type: 'git-repo', name: 'APDS Fixture' }, '')
  const repoURL = repo.id.slice(0, 43).replaceAll('+', '-').replaceAll('/', '_')
  const gitBody = 'Pushed [abcdefa](#workspace/git/' + repoURL + '/commit?rev=' + 'a'.repeat(40) + ') to main.'
  const sent = []
  const row = rec => ({ sig: rec.signature, text: rec.content })
  const upstream = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://fixture').pathname)
    if (path === '/' + pictureHash) return response.end(dataURL)
    response.setHeader('content-type', 'application/json')
    const key = path.slice(1)
    if (key === author.slice(0, 44)) return response.end(JSON.stringify([
      row(profile), row(forged), { ...row(profile), text: profile.content + 'tampered' },
    ]))
    if (key === repoAuthor.slice(0, 44) || key === other.slice(0, 44)) return response.end(JSON.stringify([row(repo)]))
    response.writeHead(404).end()
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const origin = 'http://127.0.0.1:' + upstream.address().port
  try {
    let alternateAborted = false
    const handler = await createAnprotoAppHandler({
      root: f.root, env: { ...f.env, NOTIFICATIONS_PROFILE_FALLBACK_URL: origin,
        NOTIFICATIONS_RELAY_POLL_MS: '0', LEGACY_BLOB_UPSTREAM: origin },
      notificationsOptions: {
        readAvatar(path, signal) {
          // The wrong representation of the hash stalls in production.
          if (path.startsWith('/media/')) return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => { alternateAborted = true; reject(signal.reason) }, { once: true })
          })
          return handler(new Request('http://fixture' + path, { signal }))
        },
        webpush: {
        generateVAPIDKeys: () => ({ publicKey: 'fixture', privateKey: 'fixture' }), setVapidDetails() {},
        async sendNotification(sub, bytes) { sent.push(JSON.parse(bytes)) },
      } },
    })
    // Use the app save path, which calls the same notification service as
    // relay gossip. The photo must be readable from this app's own route.
    const dispatch = (path, options) => handler(new Request('http://fixture' + path, options))
    const submit = (path, value) => dispatch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) })
    assert.ok((await submit('/api/notifications/subscribe', { endpoint: 'https://example.invalid/device', keys: { auth: 'fixture', p256dh: 'fixture' } })).ok)
    const fresh = [await sign(author, { reply: profile.id }, 'Fresh reply'), await sign(repoAuthor, {}, gitBody), await sign(other, {}, gitBody + ' (different signer)')]
    for (const record of fresh) assert.ok((await submit('/api/application', record)).ok)
    for (let attempt = 0; attempt < 150 && !fresh.every(record => sent.some(x => x.hash === record.id)); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    const [named, git, notOwner] = fresh.map(record => sent.find(x => x.hash === record.id))
    assert.equal(named?.authorName, 'Ev Remote')
    assert.equal(named.title, 'Ev Remote')
    assert.deepEqual(named.avatarPaths, ['/blobs/' + encodeURIComponent(pictureHash)])
    assert.equal(alternateAborted, true, 'the slow alternate image request did not block delivery')
    const fetched = await dispatch(named.avatarPaths[0])
    assert.equal(fetched.status, 200)
    assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), picture)
    assert.equal(git?.title, 'APDS Fixture Git push')
    assert.equal(git.authorName, undefined)
    assert.deepEqual(git.avatarPaths, [])
    assert.equal(notOwner?.title, other.slice(0, 10))
  } finally {
    await new Promise(resolve => upstream.close(resolve))
    await f.close()
  }
})
