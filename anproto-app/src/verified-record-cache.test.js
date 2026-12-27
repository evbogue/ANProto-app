import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cacheRecordVerification } from './sync/verified-record-cache.js'

const signature = 's'.repeat(208)
const body = 'éé'
const timestamp = 1_800_000_000_000

test('shares exact in-flight verification without sharing mutable results', async () => {
  let calls = 0
  const verify = cacheRecordVerification(async (_, content) => {
    calls++
    assert.equal(content, body)
    return { timestamp, parsed: { body } }
  }, { now: () => timestamp })

  const [first, second] = await Promise.all([verify(signature, body), verify(signature, body)])
  assert.equal(calls, 1)
  first.parsed.body = 'edited'
  assert.equal(second.parsed.body, body)
  assert.equal((await verify(signature, body)).parsed.body, body)
  await assert.rejects(verify(signature, body, { maxBytes: 3 }), /size limit/)
  await assert.rejects(verify(signature, 'different'))
  assert.equal((await verify(signature, body)).parsed.body, body)
  assert.equal(calls, 2)
})

test('retries failures and respects eviction and the current clock', async () => {
  let calls = 0
  let now = timestamp
  const verify = cacheRecordVerification(async () => {
    if (++calls === 1) throw Error('unverified')
    return { timestamp }
  }, { maxEntries: 1, now: () => now })

  await assert.rejects(verify(signature, body), /unverified/)
  await verify(signature, body)
  now -= 300001
  await assert.rejects(verify(signature, body), /future/)
  now = timestamp
  await verify('t'.repeat(208), body)
  await verify(signature, body)
  assert.equal(calls, 4)
})
