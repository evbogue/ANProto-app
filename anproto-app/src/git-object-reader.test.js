import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import git from 'isomorphic-git'
import { createObjectReader } from './git-object-reader.js'

const repo = 'a'.repeat(43)

function object(type, body) {
  const bytes = Buffer.from(body)
  const oid = createHash('sha1').update(type + ' ' + bytes.length + '\0').update(bytes).digest('hex')
  return { oid, type, content: bytes.toString('base64') }
}

function setup(options = {}) {
  const cache = new Map()
  const store = {
    get: async key => cache.get(key),
    set: async (key, value) => cache.set(key, value),
  }
  const reader = createObjectReader({ repo, store, ...options })
  const read = oid => git.readBlob({ ...reader, oid }).then(({ blob }) => Buffer.from(blob).toString())
  return { cache, store, reader, read }
}

test('verified loose objects feed isomorphic-git, batched and deduplicated by ID', async t => {
  const one = object('blob', 'one')
  const two = object('blob', 'two')
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const parsed = new URL(url, 'https://example.test')
    assert.equal(parsed.pathname, '/api/git/' + repo + '/objects')
    assert.equal(parsed.searchParams.has('history'), false)
    assert.deepEqual(parsed.searchParams.getAll('oid').sort(), [one.oid, two.oid].sort())
    return Response.json({ objects: [one, two] })
  })
  const { read, store, reader } = setup()
  assert.deepEqual(await Promise.all([read(one.oid), read(two.oid), read(one.oid)]), ['one', 'two', 'one'])
  assert.equal(reader.failed(), false)
  assert.equal(fetch.mock.callCount(), 1)
  const offline = setup({ store, localOnly: true })
  assert.equal(await offline.read(two.oid), 'two')
  assert.equal(fetch.mock.callCount(), 1)
})

test('corrupt cache and fetched bytes never reach the Git reader', async t => {
  const item = object('blob', 'valid')
  const tampered = { ...item, content: Buffer.from('invalid').toString('base64') }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ objects: [tampered] }))
  const { cache, read, reader } = setup()
  cache.set('workspace-object:' + repo + ':' + item.oid, { type: 'blob', bytes: Uint8Array.of(97) })
  await assert.rejects(read(item.oid), /Git object ID did not match/)
  await assert.rejects(read(item.oid), /Git object ID did not match/)
  assert.equal(reader.failed(), true)
  assert.equal(fetch.mock.callCount(), 1)
})

test('history mode caches verified ancestors and rejects unrelated objects', async t => {
  const identity = 'Name <mail@example.test> 0 +0000'
  const commit = (parent = '', message = 'root') => object('commit', 'tree ' + '0'.repeat(40) + '\n' +
    (parent ? 'parent ' + parent + '\n' : '') + 'author ' + identity + '\ncommitter ' + identity + '\n\n' + message)
  const root = commit()
  const tip = commit(root.oid)
  let supplied = [tip, root]
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    const query = new URL(url, 'https://example.test').searchParams
    assert.deepEqual(query.getAll('oid'), [tip.oid])
    assert.equal(query.get('history'), '64')
    return Response.json({ objects: supplied })
  })
  const { reader } = setup()
  reader.setHistoryMode(true)
  assert.equal((await git.readCommit({ ...reader, oid: tip.oid })).commit.parent[0], root.oid)
  assert.deepEqual((await git.readCommit({ ...reader, oid: root.oid })).commit.parent, [])
  assert.equal(fetch.mock.callCount(), 1)
  supplied = [tip, root, commit('', 'unrelated')]
  const bad = setup().reader
  bad.setHistoryMode(true)
  await assert.rejects(git.readCommit({ ...bad, oid: tip.oid }), /unrelated objects/)
  assert.equal(bad.failed(), true)
})

test('an aborted route cancels its loose-object request', async t => {
  const controller = new AbortController()
  const item = object('blob', 'cancelled')
  const fetch = t.mock.method(globalThis, 'fetch', (_url, options) => {
    assert.equal(options.signal.aborted, false)
    return new Promise((resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      controller.abort()
    })
  })
  const { read, reader } = setup({ signal: controller.signal })
  await assert.rejects(read(item.oid), { name: 'AbortError' })
  assert.equal(reader.failed(), true)
  assert.equal(fetch.mock.callCount(), 1)
})
