import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createAndFS, SIZE } from '../vendor/andfs/andfs.js'
import { memoryStore } from '../vendor/andfs/stores.js'

async function worker(fetchImpl) {
  let listener
  runInNewContext(await readFile(new URL('../../anproto-app/public/media-stream.js', import.meta.url), 'utf8'), {
    self: { location: { origin: 'https://app.test' }, addEventListener: (_name, value) => { listener = value } },
    URL, Response, Uint8Array, TextDecoder, AbortSignal, crypto, btoa, fetch: fetchImpl,
  })
  return async (path, range) => {
    let result
    listener({ request: new Request('https://app.test' + path, { headers: range ? { range } : {} }), respondWith: value => { result = value } })
    return result
  }
}

test('the stream worker serves verified ranges and fetches only the chunks behind them', async () => {
  const store = memoryStore()
  const files = createAndFS({ store })
  const data = Uint8Array.from({ length: SIZE * 20 + 77 }, (_, index) => (index * 7 + (index >> 18)) % 251)
  const { manifestHash } = await files.add(data)
  const requested = []
  let tamper = false
  const request = await worker(async url => {
    const { origin, pathname } = new URL(url)
    requested.push(url)
    if (origin === 'https://offline.test') throw new TypeError('offline')
    const bytes = await store.get(pathname.slice('/blobs/'.length))
    if (tamper || origin === 'https://liar.test') bytes[0] ^= 1
    return new Response(bytes)
  })
  const sources = ['https://offline.test', 'https://liar.test', 'https://good.test'].map(origin => '&source=' + origin).join('')
  const path = `/media-stream/${manifestHash}?mime=video/quicktime&size=${data.length}`
  const check = async (range, start, end) => {
    const response = await request(path + sources, range)
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end - 1}/${data.length}`)
    assert.equal(response.headers.get('content-type'), 'video/mp4')
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), data.slice(start, end))
  }
  await check('bytes=0-1', 0, 2)
  assert.equal(new Set(requested.map(url => new URL(url).pathname)).size, 2, 'a probe reads the manifest and one chunk')
  await check('bytes=0-', 0, SIZE * 4)
  await check(`bytes=${SIZE - 3}-${SIZE + 3}`, SIZE - 3, SIZE + 4)
  await check('bytes=-80', data.length - 80, data.length)
  await check(`bytes=${SIZE * 18 + 9}-`, SIZE * 18 + 9, data.length)
  assert.equal((await request(path + sources, `bytes=${data.length}-`)).status, 416)
  assert.equal((await request(path.replace(/size=.*/, 'size=5') + sources, 'bytes=0-1')).status, 409)
  assert.equal((await request(path, 'bytes=0-1')).status, 400)
  assert.equal(await request('/assets/app.js'), undefined)
  tamper = true
  assert.equal((await request(path + sources, `bytes=${SIZE * 11}-${SIZE * 11 + 4}`)).status, 502, 'altered bytes are never played')
})
