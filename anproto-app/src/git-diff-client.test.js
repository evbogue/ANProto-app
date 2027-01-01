import assert from 'node:assert/strict'
import test from 'node:test'
import { createGitDiffReader } from './git-diff-client.js'
import { fileDiff } from './git-file-diff.js'
import { diffInputLimit } from './git-view-data.js'

test('one diff worker receives bounded copies and loads the next blob after replying', async () => {
  const order = []
  const large = new Uint8Array(diffInputLimit + 100).fill(97)
  const reader = createGitDiffReader(() => {
    order.push('worker')
    return {
      postMessage(message, transfer) {
        const { path, before, after, includePatch } = structuredClone(message, { transfer })
        assert.equal(after.byteLength, path === 'large' ? diffInputLimit + 1 : 1)
        queueMicrotask(() => {
          order.push('reply ' + path)
          this.onmessage({ data: fileDiff(path, before, after, includePatch) })
        })
      },
    }
  })
  const first = reader('large', async () => {
    order.push('read large')
    return [null, large]
  }, false)
  const second = reader('small', async () => {
    order.push('read small')
    return [null, Uint8Array.of(97)]
  }, true)
  assert.deepEqual(await first, { diffLimited: true })
  assert.match((await second).patch.text, /\+a/)
  assert.equal(large.byteLength, diffInputLimit + 100)
  assert.deepEqual(order, ['read large', 'worker', 'reply large', 'read small', 'reply small'])
})

test('a failed worker uses the in-page computation and skips aborted queued reads', async () => {
  let starts = 0
  let stopped = 0
  const reader = createGitDiffReader(() => {
    starts++
    return {
      postMessage() { queueMicrotask(() => this.onerror(Error('worker blocked'))) },
      terminate() { stopped++ },
    }
  })
  const read = async () => [null, Uint8Array.of(97)]
  const first = reader('one', read, false)
  const controller = new AbortController()
  const skipped = reader('two', () => assert.fail('Read after navigation aborted'), false, controller.signal)
  controller.abort()
  await assert.rejects(skipped, { name: 'AbortError' })
  assert.deepEqual(await first, { added: 1, removed: 0 })
  assert.deepEqual(await reader('three', read, false), { added: 1, removed: 0 })
  assert.equal(starts, 1)
  assert.equal(stopped, 1)
})
