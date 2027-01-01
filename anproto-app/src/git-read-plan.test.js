import test from 'node:test'
import assert from 'node:assert/strict'
import { commitCandidates, countChanges } from './git-read-plan.js'

test('historical commit skips later increments but keeps a tip fallback for missing data', () => {
  const entry = (id, previous) => ({ id, parsed: { previous, bundle: {
    format: previous ? 'andfs-git-increment-v1' : 'andfs-v1',
  } } })
  const first = entry('first')
  const target = entry('target', first.id)
  const newest = entry('newest', target.id)
  const checkpoint = entry('checkpoint')
  const verified = new Map([first, target, newest, checkpoint].map(row => [row.id, row]))
  assert.deepEqual(commitCandidates([newest], [target], verified), [target, newest])
  assert.deepEqual(commitCandidates([checkpoint], [first], verified), [checkpoint, first])
  assert.deepEqual(commitCandidates([newest], [], verified), [newest])
})

test('paths arrive before blobs and the first patch arrives before remaining counts', async () => {
  const events = []
  const jobs = ['a', 'b'].map(path => ({ path, readContent: () => events.push(path) }))
  const files = await countChanges(jobs, async (path, read, expanded) => {
    read()
    return { added: 1, patch: expanded ? { text: path } : undefined }
  }, rows => events.push(rows))
  assert.equal(events[0].length, 2)
  assert.ok(events[0].every(row => row.pendingCounts && !row.readContent))
  assert.equal(events[1], 'a')
  assert.equal(events[2][0].patch.text, 'a')
  assert.equal(events[2][1].pendingCounts, true)
  assert.equal(events[3], 'b')
  assert.equal(files[1].added, 1)
  assert.equal(files[1].patch, undefined)
})

test('navigation cancels outstanding line counts', async () => {
  const controller = new AbortController()
  let reads = 0
  await assert.rejects(countChanges([{ path: 'a' }, { path: 'b' }], async () => {
    reads++
    controller.abort()
  }, undefined, controller.signal), { name: 'AbortError' })
  assert.equal(reads, 1)
})
