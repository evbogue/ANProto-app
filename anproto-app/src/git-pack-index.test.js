import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { createPackIndexer } from './git-pack-client.js'
import { indexIsolatedPack } from './git-pack-index.js'

function packWithObject(type, object, reference = Buffer.alloc(0)) {
  const header = Buffer.from('5041434b0000000200000001', 'hex')
  const content = Buffer.concat([header, Buffer.of((type << 4) | object.length), reference, deflateSync(object)])
  return Buffer.concat([content, createHash('sha1').update(content).digest()])
}

test('indexes a complete Git pack and defers an external delta to the repository', async () => {
  const pack = packWithObject(3, Buffer.from('test'))
  const index = Buffer.from(await indexIsolatedPack(pack))
  assert.equal(index.subarray(0, 8).toString('hex'), 'ff744f6300000002')
  const oidOffset = 8 + 256 * 4
  const oid = createHash('sha1').update('blob 4\0test').digest('hex')
  assert.equal(index.subarray(oidOffset, oidOffset + 20).toString('hex'), oid)
  assert.deepEqual(index.subarray(-40, -20), pack.subarray(-20))

  const thin = packWithObject(7, Buffer.from([1, 1, 1, 97]), Buffer.alloc(20, 3))
  assert.equal(await indexIsolatedPack(thin), null)
})

test('reuses one worker and transfers copies without detaching the original pack', async () => {
  let starts = 0
  let active = false
  const indexPack = createPackIndexer(() => {
    starts++
    return {
      postMessage(bytes, transfer) {
        assert.equal(active, false)
        active = true
        const packet = structuredClone(bytes, { transfer })
        queueMicrotask(async () => {
          const index = await indexIsolatedPack(packet).catch(error => error)
          active = false
          if (index instanceof Error) this.onerror(index)
          else this.onmessage({ data: index })
        })
      },
      terminate() {},
    }
  })
  const pack = packWithObject(3, Buffer.from('test'))
  const before = Buffer.from(pack)
  const results = await Promise.all([indexPack(pack), indexPack(pack)])
  assert.deepEqual(results[0], results[1])
  assert.deepEqual(pack, before)
  assert.equal(starts, 1)
})

test('worker startup failure leaves the pack available for repository indexing', async () => {
  const indexPack = createPackIndexer(() => { throw Error('Worker blocked') })
  const pack = packWithObject(3, Buffer.from('test'))
  assert.equal(await indexPack(pack), null)
  assert.ok(await indexIsolatedPack(pack))
})
