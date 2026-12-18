import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resetPreview, resetRequested } from './reset-preview.js'

const prefix = 'wiredove-shadcn-preview-archive'
const identityDatabase = 'wiredovedbversion1'
const resetKey = 'wiredove-shadcn:reset-requested'
const state = initial => Object.assign(Object.create({
  getItem(key) { return this[key] ?? null },
  removeItem(key) { delete this[key] },
}), initial)

function fixture({ enumerate = true, outcomes = {}, cacheError = false } = {}) {
  const known = [prefix, prefix + ':application', prefix + ':feed', prefix + ':verified-site-records-v1',
    prefix + ':verified-head-records-v1', prefix + '-private-v1', 'wiredove-shadcn-preview-hosted:gateway-feed',
    'wiredove-shadcn-background-sync-v1', 'wiredove-shadcn-legacy-media', 'wiredove-shadcn-peer-records-hosted',
    identityDatabase, identityDatabase + '-private-v1']
  const extra = prefix + ':future-store-v2'
  const dbs = new Set([...known, extra, 'other-app'])
  const caches = new Set([...dbs, 'wiredove-shadcn:photo-previews-v1'])
  const attempts = []
  let reloads = 0
  globalThis.indexedDB = {
    ...(enumerate ? { databases: async () => [...dbs].map(name => ({ name })) } : {}),
    deleteDatabase(name) {
      attempts.push(name)
      const request = {}
      queueMicrotask(() => {
        if (outcomes[name] === 'blocked') request.onblocked()
        else if (outcomes[name] !== 'stalled') { dbs.delete(name); request.onsuccess() }
      })
      return request
    },
  }
  globalThis.caches = {
    keys: async () => [...caches],
    delete: async name => { if (cacheError) throw Error('cache error'); return caches.delete(name) },
  }
  globalThis.localStorage = state({ 'wiredove-shadcn:theme': 'dark', 'wiredove.perf': '1', other: 'keep' })
  globalThis.sessionStorage = state({ [resetKey]: 'yes', 'wiredove-shadcn:session': 'old', other: 'keep' })
  globalThis.location = { reload() { reloads++ }, protocol: 'https:' }
  globalThis.history = { replaceState() {} }
  const cookies = []
  globalThis.document = {
    querySelector(selector) {
      assert.equal(selector, 'meta[name="apds-browser-database"]')
      return { content: identityDatabase }
    },
    set cookie(value) { cookies.push(value) },
  }
  return { known, extra, dbs, caches, attempts, cookies, reloads: () => reloads }
}

test('reset removes known and versioned app stores, and leaves unrelated data alone', async () => {
  const f = fixture()
  const run = resetPreview()
  assert.equal(resetPreview(), run)
  await run
  assert.deepEqual([...f.dbs], ['other-app'])
  assert.deepEqual([...f.caches], ['other-app'])
  assert.deepEqual(Object.keys(localStorage), ['other'])
  assert.deepEqual(Object.keys(sessionStorage), ['other'])
  assert.ok(f.cookies.some(value => value.startsWith('anproto-app=; Max-Age=0')))
  assert.equal(f.reloads(), 1)
  assert.equal(resetRequested(), false)
})

test('known stores are still removed without indexedDB.databases()', async () => {
  const f = fixture({ enumerate: false })
  await resetPreview()
  assert.ok(f.known.every(name => !f.dbs.has(name)))
  assert.ok(!f.caches.has(f.extra))
  assert.ok(f.dbs.has('other-app'))
})

test('blocked deletion fails promptly even when a different request never settles', async () => {
  const outcomes = { [prefix]: 'blocked', [prefix + ':application']: 'stalled' }
  const f = fixture({ outcomes })
  await assert.rejects(resetPreview({ timeout: 1000 }), /Close other ANProto/)
  assert.equal(resetRequested(), true)
  assert.equal(f.reloads(), 0)
  delete outcomes[prefix]
  delete outcomes[prefix + ':application']
  await resetPreview()
  assert.deepEqual([...f.dbs], ['other-app'])
  assert.equal(f.reloads(), 1)
})

test('silent database stalls time out and keep the reset screen recoverable', async () => {
  const f = fixture({ outcomes: { [prefix]: 'stalled' } })
  await assert.rejects(resetPreview({ timeout: 20 }), /Close other ANProto/)
  assert.equal(resetRequested(), true)
  assert.equal(f.reloads(), 0)
  assert.ok(f.caches.has(prefix))
})

test('cache cleanup failure cannot falsely report a completed reset', async () => {
  const f = fixture({ cacheError: true })
  await assert.rejects(resetPreview(), /cache error/)
  assert.equal(resetRequested(), true)
  assert.equal(f.reloads(), 0)
})
