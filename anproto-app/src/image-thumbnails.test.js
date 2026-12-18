import test from 'node:test'
import assert from 'node:assert/strict'
import { maxThumbnailBytes, referencedThumbnails, resizeImageThumbnail, thumbnailSize } from './image-thumbnails.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'

const original = 'a'.repeat(43)
const preview = 'b'.repeat(43)
const second = 'c'.repeat(43)
const body = `![example](/#${original})`

test('sizes the preview within 640px without enlarging smaller images', () => {
  assert.deepEqual(thumbnailSize(2400, 1800), { width: 640, height: 480 })
  assert.deepEqual(thumbnailSize(2, 9000), { width: 1, height: 640 })
  assert.deepEqual(thumbnailSize(100, 70), { width: 100, height: 70 })
  assert.equal(thumbnailSize(9000, 9000), null)
})

test('encodes only a smaller bounded image and releases the decoder', async () => {
  let closed = 0
  const draws = []
  const fake = sizes => ({
    decode: async () => ({ width: 2000, height: 4000, close: () => closed++ }),
    createCanvas: () => ({
      getContext: () => ({ drawImage: (...args) => draws.push(args.slice(1)) }),
      toBlob: (callback, type) => callback(new Blob([new Uint8Array(sizes.shift())], { type })),
    }),
  })
  const file = new File([new Uint8Array(150_000)], 'photo.jpg', { type: 'image/jpeg' })
  const result = await resizeImageThumbnail(file, fake([maxThumbnailBytes + 1, 25000]))
  assert.equal(result.type, 'image/webp')
  assert.equal(result.size, 25000)
  assert.deepEqual(draws, [[0, 0, 320, 640]])
  const tiny = new File(['tiny'], 'tiny.png', { type: 'image/png' })
  assert.equal(await resizeImageThumbnail(tiny, fake([5000, 4000])), null)
  assert.equal(closed, 2)
  const gif = new File(['gif'], 'animated.gif', { type: 'image/gif' })
  assert.equal(await resizeImageThumbnail(gif, fake([1])), null)
  assert.equal(closed, 2)
})

test('maps only references still in the edited body, preferring new valid previews', async () => {
  assert.deepEqual(referencedThumbnails(body, { [original]: preview }, { [original]: second, [second]: preview }), { [original]: preview })
  assert.deepEqual(referencedThumbnails(body, { [original]: original, [second]: preview }), {})
  assert.deepEqual(referencedThumbnails(body, { [original]: '/#' + preview }), {})
  const source = await yaml.create({ media_thumbnails: { [original]: preview } }, body)
  assert.deepEqual((await yaml.parse(source)).media_thumbnails, { [original]: preview })
})

test('bounds associations per signed post', () => {
  const entries = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i).padEnd(43, 'x'), preview]))
  const body = Object.keys(entries).map(id => `![test](/#${id})`).join('\n')
  assert.equal(Object.keys(referencedThumbnails(body, entries)).length, 16)
})
