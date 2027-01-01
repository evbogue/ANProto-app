import { syncResponse } from './fixtures/record-sync.mjs'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const temporaryDirectory = () => fs.mkdtemp(join(tmpdir(), 'wiredove-test-'))
import { an } from '../vendor/anproto/an.js'
import { createApplicationBackend } from './fixtures/application-backend.js'
import { createArtifactSession } from '../client/runtime/artifact-session.js'
const assert = (condition, message = 'Assertion failed') => { if (!condition) throw Error(message) }
const rejects = async operation => { let rejected = false; try { await operation() } catch { rejected = true } assert(rejected, 'Expected rejection') }
const signed = async content => { const signature = await an.sign(await an.hash(content), await an.gen()); return { id: await an.hash(signature), signature, content } }
test('application archive verifies, deduplicates concurrent retries and survives restart', async () => {
  const dataDir = await temporaryDirectory()
  try {
    let backend = await createApplicationBackend({ dataDir })
    const record = await signed('signed archive fixture')
    const post = value => backend.handleRequest(new Request('http://local/api/application', { method: 'POST', body: JSON.stringify(value) }))
    assert((await post({ ...record, content: 'tampered' })).status === 400)
    assert((await post({ ...record, signature: 'invalid' })).status === 400)
    const responses = await Promise.all([post(record), post(record)])
    assert(responses.every(response => response.status === 200))
    backend = await createApplicationBackend({ dataDir })
    const page = await (await backend.handleRequest(new Request('http://local/api/application'))).json()
    assert(page.records.length === 1 && page.records[0].signature === record.signature)
    assert(page.scope === 'backend-archive' && page.cursor === 1 && !page.more)
  } finally { await fs.rm(dataDir, { recursive: true }) }
})
test('artifact retry preserves exact bytes across restart, blocks another signature and rejects corrupt reads', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map(), received = []
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, structuredClone(value)) }
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44), get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), commitRecord: async record => {
    blobs.set(await an.hash(record.content), record.content)
    blobs.set(record.id, record.signature)
  }, getHashLog: () => [], getOpenedLog: () => [], parseYaml: JSON.parse, createYaml: (metadata,body) => JSON.stringify({ ...metadata, body }) }
  let available = false, failStorage = false
  const writes = [], attempts = []
  const fetchImpl = async (url, options) => {
    if (options.method === 'POST') {
      assert(new URL(url).pathname === '/api/application')
      assert(available, 'Archive must wait for the attachment transfer')
      const record = JSON.parse(options.body); writes.push(record)
      return Response.json({ id: record.id, saved: true })
    }
    return syncResponse(url, received)
  }
  const create = () => createArtifactSession({ protocol, store: { ...store, set: (...args) => { if (failStorage) throw Error('disk full'); return store.set(...args) } }, endpoint: 'http://local/api/application', apdsSocial: true, fetchImpl, beforeDeliver: record => {
    assert(state.get('outbox')?.[0].id === record.id && blobs.has(record.id))
    attempts.push(record.id)
    if (!available) throw Error('Attachment transfer unavailable')
  } })
  let session = create()
  failStorage = true
  await rejects(() => session.publish('must remain a draft'))
  assert(!state.has('outbox') && !blobs.has('previous'))
  failStorage = false
  const result = await session.publish('exact pending bytes')
  assert(result.saved && !result.relayed && !writes.length && (await session.pending()).length === 1)
  await rejects(() => session.publish('must not sign twice'))
  await session.stop(); session = create(); available = true
  await session.retry()
  assert(writes.length === 1 && writes[0].signature === result.signature && writes[0].content === result.content)
  assert(attempts.length === 2 && attempts.every(id => id === result.id))
  assert(!(await session.pending()).length)
  let changes = 0
  const unsubscribe = session.subscribe(() => { changes++ })
  const untrusted = await signed(JSON.stringify({ body: 'untrusted content' }))
  received.push({ ...untrusted, content: 'tampered' })
  await rejects(() => session.pull())
  assert(!blobs.has(untrusted.id) && session.error && changes === 0)
  received[0] = untrusted
  await session.pull()
  assert(changes === 1 && blobs.has(untrusted.id))
  await session.pull()
  assert(changes === 1, 'Duplicate retrieval must not notify again')
  unsubscribe()
  received.push(await signed(JSON.stringify({ body: 'after disposal' })))
  await session.pull()
  assert(changes === 1, 'Unsubscribed listener was retained')
})

test('a staged artifact can render before delivery and remains retryable', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, structuredClone(value)) }
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44), get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), getHashLog: () => [], getOpenedLog: () => [], parseYaml: JSON.parse, createYaml: (meta,body) => JSON.stringify({ ...meta, body }) }
  let release, started
  const barrier = new Promise(resolve => { release = resolve })
  const delivering = new Promise(resolve => { started = resolve })
  const written = []
  const session = createArtifactSession({ protocol, store, endpoint: 'http://local/api/application', fetchImpl: async (_url, options) => {
    const record = JSON.parse(options.body)
    written.push(record)
    started()
    if (written.length === 1) await barrier
    return Response.json({ id: record.id, saved: true, relayed: written.length > 1 })
  } })
  const parent = await an.hash('thread parent'), recipient = keypair.slice(0,44)
  const staged = []
  const publishing = session.publish('Show me in the thread', { reply: parent, replyto: recipient }, async record => {
    assert((await session.pending())[0]?.id === record.id, 'Staging must follow durable outbox write')
    assert(written.length === 0, 'Staging must precede delivery')
    assert(JSON.parse(record.content).reply === parent)
    staged.push(record)
    throw Error('A renderer failure does not block delivery')
  })
  await delivering
  assert(staged.length === 1 && staged[0].id === written[0].id)
  assert((await session.pending())[0]?.id === staged[0].id)
  release()
  const offline = await publishing
  assert(!offline.relayed)
  await session.retry()
  assert(written.length === 2
    && written[1].signature === staged[0].signature
    && written[1].content === staged[0].content
    && !(await session.pending()).length)
})

test('publication sends while local full-log persistence is delayed and keeps durable outbox until both finish', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, value) }
  let releaseFlush, markNetwork
  const flushBarrier = new Promise(resolve => { releaseFlush = resolve })
  const networkStarted = new Promise(resolve => { markNetwork = resolve })
  const protocol = {
    keypair: () => keypair, pubkey: () => keypair.slice(0, 44), get: key => blobs.get(key),
    async put(key, value) { if (key === 'hashlog') await flushBarrier; blobs.set(key, value) },
    async commitRecord(record) { blobs.set(record.id, record.signature); blobs.set(await an.hash(record.content), record.content) },
    getHashLog: () => [], getOpenedLog: () => [], parseYaml: JSON.parse, createYaml: (meta, body) => JSON.stringify({ ...meta, body }),
  }
  const session = createArtifactSession({ protocol, store, endpoint: 'http://local/api/application',
    fetchImpl: async (_url, options) => {
      const record = JSON.parse(options.body)
      assert(blobs.has(record.id) && state.get('outbox')[0].id === record.id)
      markNetwork(record)
      return Response.json({ saved: true, id: record.id })
    },
  })
  const publishing = session.publish('Signed before delayed persistence')
  try {
    const record = await Promise.race([networkStarted, new Promise((_, reject) => setTimeout(() => reject(Error('Network blocked by local flush')), 1000))])
    assert((await session.pending())[0].id === record.id, 'Outbox must remain until persistence completes')
    releaseFlush()
    assert((await publishing).relayed && !(await session.pending()).length)
  } finally { releaseFlush(); await publishing.catch(() => {}) }
})

test('backend local save without relay confirmation retains exact outbox bytes', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const store = { get: key => state.get(key), set: (key, value) => state.set(key, value) }
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44), get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), getHashLog: () => [], getOpenedLog: () => [], parseYaml: JSON.parse, createYaml: (meta,body) => JSON.stringify({ ...meta, body }) }
  let relayed = false
  const delivered = []
  const session = createArtifactSession({ protocol, store, endpoint: 'http://local/api/application', fetchImpl: async (_url, options) => {
    const record = JSON.parse(options.body); delivered.push(record)
    return Response.json({ id: record.id, saved: true, relayed })
  } })
  const result = await session.publish('Retain this exact signature')
  assert(!result.relayed && (await session.pending()).length === 1)
  relayed = true
  await session.retry()
  assert(delivered[0].signature === delivered[1].signature && delivered[0].content === delivered[1].content)
  assert((await session.pending()).length === 0)
})

test('historical image failures retry after archive cursor advances and notify mounted readers only with verified bytes', async () => {
  const source = 'data:image/png;base64,AAAA', hash = await an.hash(source)
  const record = await signed(JSON.stringify({ image: hash, body: `![](${hash})` }))
  const blobs = new Map(), received = [], cursors = []
  const protocol = { get: key => blobs.get(key), put: (key,value) => blobs.set(key,value), make: async value => blobs.set(await an.hash(value),value), add: async signature => blobs.set(await an.hash(signature),signature), parseYaml: JSON.parse, getHashLog: () => [], getOpenedLog: () => [] }
  let attempts = 0
  const session = createArtifactSession({ protocol, store: {}, endpoint: 'http://local/api/application', legacyImageURL: 'http://local/api/image', receive: value => received.push(value), fetchImpl: async value => {
    const url = new URL(value)
    if (url.pathname === '/api/image') {
      attempts++
      if (attempts === 1) return new Response(null, { status: 503 })
      return Response.json({ source: attempts === 2 ? source + 'tampered' : source })
    }
    return syncResponse(url, [record], { onCursor: after => cursors.push(after) })
  } })
  await session.pull()
  assert(attempts === 1 && !blobs.has(hash))
  await session.pull()
  assert(attempts === 2 && !blobs.has(hash), 'Tampered image was accepted')
  await session.pull()
  assert(blobs.get(hash) === source && received.includes(source), 'Mounted reader was not notified')
  await session.pull()
  assert(attempts === 3, 'Cached image fetched again')
  assert(JSON.stringify(cursors) === '[0,1,1,1]', 'Image retry rewound the archive')
})


test('hosted app delivers social records but refuses to sign Git changes', async () => {
  const keypair = await an.gen(), state = new Map(), blobs = new Map()
  const protocol = { keypair: () => keypair, pubkey: () => keypair.slice(0,44),
    get: key => blobs.get(key), put: (key, value) => blobs.set(key, value),
    make: async value => blobs.set(await an.hash(value), value),
    add: async signature => blobs.set(await an.hash(signature), signature),
    parseYaml: JSON.parse, createYaml: (meta, body) => JSON.stringify({ ...meta, body }),
    getHashLog: () => [], getOpenedLog: () => [] }
  const existing = await signed(JSON.stringify({ body: 'Published before the UI move' }))
  let available = false
  const writes = [], cursors = []
  const session = createArtifactSession({ protocol,
    store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    endpoint: 'http://local/api/application', apdsSocial: true,
    fetchImpl: async (request, options) => {
      const url = new URL(request)
      if (url.pathname === '/records/sync' && !options.method) {
        return syncResponse(url, [existing], { onCursor: after => cursors.push(after) })
      }
      const record = JSON.parse(options.body)
      writes.push({ path: url.pathname, ...record })
      if (!available) return new Response(null, { status: 503 })
      return Response.json({ id: record.id, saved: true })
    },
  })
  await session.pull()
  assert(blobs.has(existing.id) && cursors.join(',') === '0')
  const message = await session.publish('Continue the discussion')
  assert(!message.relayed && writes[0].path === '/api/application')
  available = true
  await session.retry()
  assert(writes[1].signature === message.signature && writes[1].content === message.content)
  assert((await session.pending()).length === 0)
  assert((await session.publish('', { name: 'Updated profile' })).relayed && writes[2].path === '/api/application')
  const head = blobs.get('previous')
  for (const type of ['git-repo', 'git-writers', 'git-merge-proposal', 'git-update']) {
    await rejects(() => session.publish('', { type }))
  }
  assert(writes.length === 3 && blobs.get('previous') === head && !(await session.pending()).length)
})

test('composer repeats signed author attribution on posts, replies and edits', async () => {
  const { yaml } = await import('../vendor/apds/yaml.js')
  const keypair = await an.gen()
  const author = keypair.slice(0, 44)
  const image = '/#' + 'a'.repeat(43)
  const state = new Map()
  const blobs = new Map()
  const history = []
  const protocol = {
    keypair: () => keypair, query: () => history, get: key => blobs.get(key),
    put: (key, value) => blobs.set(key, value), make: async content => blobs.set(await an.hash(content), content),
    add: async signature => {
      const hash = await an.hash(signature)
      const opened = await an.open(signature)
      blobs.set(hash, signature)
      history.unshift({ author, hash, ts: history.length + 2, text: blobs.get(opened.slice(13)) })
    },
    getHashLog: () => [], getOpenedLog: () => history, createYaml: yaml.create, parseYaml: yaml.parse,
  }
  const session = createArtifactSession({
    protocol, store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    endpoint: 'http://local/api/application', fetchImpl: async (_url, options) =>
      Response.json({ saved: true, id: JSON.parse(options.body).id }),
  })
  const background = '/#' + 'b'.repeat(43), backgroundOriginal = '/#' + 'c'.repeat(43)
  const profile = await session.publish('', { name: 'Current name', image, bio: 'Current bio', background, background_original: backgroundOriginal, background_crop: { version: 1 } })
  history[0].ts = 1
  history.unshift({ author, hash: 'git', ts: Date.now() + 1000, text: await yaml.create({ type: 'git-repo', name: 'Repository name' }, '') })
  const original = await session.publish('Original post', {}, undefined, { name: 'Stale name' })
  const reply = await session.publish('Reply', { reply: original.id, replyto: author })
  const edit = await session.publish('Edited post', { edit: original.id })
  for (const record of [original, reply, edit]) {
    const parsed = await yaml.parse(record.content)
    assert(parsed.name === 'Current name' && parsed.image === image && parsed.bio === 'Current bio')
    assert(parsed.background === background)
    assert(parsed.background_original === backgroundOriginal)
  }
  assert((await yaml.parse(original.content)).previous === profile.id)
  const cleared = await session.publish('', { name: 'Current name', image: '' })
  const afterClear = await session.publish('Post after clearing avatar')
  assert((await yaml.parse(cleared.content)).image === '')
  assert((await yaml.parse(afterClear.content)).image === '')
  // A newer independently signed cover with no saved crop must not inherit
  // another image's original. Ordinary posts retain the latest cover.
  const replacement = '/#' + 'd'.repeat(43)
  history.unshift({ author, hash: 'replacement', ts: Date.now() + 2000, text: await yaml.create({ background: replacement }, '') })
  const afterReplacement = await session.publish('Post after changing cover')
  assert((await yaml.parse(afterReplacement.content)).background === replacement)
  assert((await yaml.parse(afterReplacement.content)).background_original === '')
  history.unshift({ author, hash: 'clear-cover', ts: Date.now() + 3000, text: await yaml.create({ background: '' }, '') })
  const afterCoverClear = await session.publish('Post after clearing cover')
  assert((await yaml.parse(afterCoverClear.content)).background === '')
  assert((await yaml.parse(afterCoverClear.content)).background_original === '')
})

test('social composer follows the authenticated Git author link across a backdated update', async () => {
  const { yaml } = await import('../vendor/apds/yaml.js')
  const keypair = await an.gen()
  const author = keypair.slice(0, 44)
  const state = new Map(), blobs = new Map(), history = []
  const protocol = {
    keypair: () => keypair, query: () => history, get: key => blobs.get(key),
    put: (key, value) => blobs.set(key, value), createYaml: yaml.create, parseYaml: yaml.parse,
    getHashLog: () => [], getOpenedLog: () => history,
    commitRecord: async record => {
      blobs.set(record.id, record.signature)
      history.push({ author, hash: record.id, text: record.content,
        ts: Number((await an.open(record.signature)).slice(0, 13)) })
    },
  }
  const session = createArtifactSession({
    protocol, store: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    endpoint: 'http://local/api/application', fetchImpl: async (_url, options) =>
      Response.json({ saved: true, id: JSON.parse(options.body).id }),
  })
  const sign = async (fields, timestamp) => {
    const content = await yaml.create(fields, '')
    const signature = await an.sign(await an.hash(content), keypair, timestamp)
    return { id: await an.hash(signature), signature, content }
  }
  const now = Date.now()
  const repo = await sign({ type: 'git-repo', name: 'Repository' }, now - 2000)
  const post = await sign({ name: 'Current name', image: '' }, now - 100)
  const update = await sign({
    type: 'git-update', anbot: 1, repo: { format: 'anproto', id: repo.id },
    ref: 'refs/heads/master', commit: 'a'.repeat(40), previous: repo.id,
    authorPrevious: post.id, objectFormat: 'sha1',
    bundle: { format: 'andfs-v1', id: 'A'.repeat(43) },
  }, now - 1000)
  for (const record of [update, post, repo]) await session.ingest(record)
  await protocol.put('previous', post.id)
  // A corrupted local cache row must not override the verified tip.
  history.push({ author, hash: update.id, ts: now + 100, text: update.content.replace(post.id, repo.id) })
  const reply = await session.publish('Continue after the Git announcement')
  const parsed = await yaml.parse(reply.content)
  assert(parsed.previous === update.id && parsed.name === 'Current name' && parsed.image === '')
})
