import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hash } from '../../shared/vendor/andfs/core.js'
import { createVerifiedBlockReader } from './git-bundle-blocks.js'

const bytes = new TextEncoder().encode('verified Git block')
const bad = new TextEncoder().encode('corrupt')
const id = await hash(bytes)

function fixtures() {
  const values = new Map()
  const legacy = new Map()
  const store = { get: async key => values.get(key), set: async (key, value) => values.set(key, value) }
  const cache = {
    match: async key => legacy.get(key)?.clone(),
    put: async (key, response) => legacy.set(key, response),
    delete: async key => legacy.delete(key),
  }
  const cacheStorage = { open: async () => cache }
  return { values, legacy, store, cacheStorage }
}

test('browse and download reuse verified blocks, including legacy downloads', async () => {
  const f = fixtures()
  f.legacy.set('/blocks/' + id, new Response(bytes))
  const read = createVerifiedBlockReader({ ...f, hash, getOrigins: async () => [],
    fetchBlock: () => { throw Error('unexpected network request') } })
  assert.deepEqual(await read(id, { localOnly: true }), bytes)
  assert.deepEqual(f.values.get('block:' + id), bytes)
  f.legacy.clear()
  assert.deepEqual(await read(id), bytes)
})

test('corrupt cached blocks are rejected and sources are tried until verified', async () => {
  const f = fixtures()
  f.values.set('block:' + id, bad)
  f.legacy.set('/blocks/' + id, new Response(bad))
  const urls = []
  const read = createVerifiedBlockReader({ ...f, hash, getOrigins: async () => ['https://peer.example'],
    fetchBlock: async url => {
      urls.push(url)
      return new Response(url.startsWith('https:') ? bytes : bad)
    } })
  await assert.rejects(read(id, { localOnly: true }))
  assert.equal(f.legacy.size, 0)
  assert.deepEqual(await read(id), bytes)
  assert.deepEqual(urls, ['/andfs/blocks/' + id, '/blocks/' + id, 'https://peer.example/andfs/blocks/' + id])
  assert.deepEqual(await read(id, { localOnly: true }), bytes)
})

test('concurrent readers share a fetch without one cancellation stopping the other', async () => {
  const f = fixtures()
  let finish, started
  const start = new Promise(resolve => { started = resolve })
  const response = new Promise(resolve => { finish = resolve })
  let calls = 0
  const read = createVerifiedBlockReader({ ...f, hash, getOrigins: async () => [],
    fetchBlock: async () => { calls++; started(); return response } })
  const controller = new AbortController()
  const first = read(id, { signal: controller.signal })
  const second = read(id)
  await start
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  finish(new Response(bytes))
  assert.deepEqual(await second, bytes)
  assert.equal(calls, 1)
})

test('invalid network data is never saved and a failed store can use the legacy cache', async () => {
  const f = fixtures()
  const options = { ...f, hash, getOrigins: async () => [] }
  const invalid = createVerifiedBlockReader({ ...options, fetchBlock: async () => new Response(bad) })
  await assert.rejects(invalid(id), { invalid: true })
  assert.equal(f.values.size, 0)
  const read = createVerifiedBlockReader({ ...options, store: { ...f.store, set: async () => { throw Error('full') } },
    fetchBlock: async () => new Response(bytes) })
  assert.deepEqual(await read(id), bytes)
  assert.deepEqual(await read(id, { localOnly: true }), bytes)
})

test('leaving the final reader cancels a transfer without starting another peer', async () => {
  const f = fixtures()
  let started
  const ready = new Promise(resolve => { started = resolve })
  const controller = new AbortController()
  const calls = []
  const read = createVerifiedBlockReader({ ...f, hash, getOrigins: async () => [],
    fetchBlock: (url, { signal }) => {
      calls.push(url)
      started(signal)
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    } })
  const result = read(id, { signal: controller.signal })
  const signal = await ready
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(signal.aborted, true)
  assert.equal(calls.length, 1)
})
