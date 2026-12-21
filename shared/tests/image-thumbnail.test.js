import { test } from 'node:test'
import assert from 'node:assert/strict'
import { photoPreviewKey, photoPreviewSize, postPhotoPreview, readPhotoPreview, rememberPhotoPreview, forgetPhotoPreview } from '../client/ui/image-thumbnail.js'

const origin = 'https://example.com'
const hash = 'A'.repeat(43)
const key = photoPreviewKey('/#' + hash, origin)
test('preview lookup is local and keyed only by an immutable image reference', () => {
  assert.equal(key, origin + '/.photo-preview/andfs/' + hash)
  assert.equal(photoPreviewKey(origin + '/media/' + hash, origin), key)
  assert.notEqual(photoPreviewKey(hash + '=', origin), key)
  for (const source of ['https://elsewhere.example/media/' + hash, '/foo#' + hash, '/media/' + hash + '?tracking=1', '/photo.jpg']) {
    assert.equal(photoPreviewKey(source, origin), null)
  }
  assert.deepEqual(photoPreviewSize(2400, 1800), [640, 480])
  assert.equal(photoPreviewSize(100, 70), null)
  assert.equal(photoPreviewSize(9000, 9000), null)
})

test('cache derives only a bounded local preview from the displayed original', async () => {
  const entries = new Map()
  const storage = { open: async () => ({
    match: async key => entries.get(key)?.clone(),
    put: async (key, value) => entries.set(key, value),
    keys: async () => [...entries.keys()],
    delete: async key => entries.delete(key),
  }) }
  let draws = 0
  const image = {
    src: 'original', naturalWidth: 2400, naturalHeight: 1800,
    ownerDocument: { createElement: () => ({
      getContext: () => ({ drawImage: (img, x, y, width, height) => {
        assert.equal(img.src, 'original')
        assert.deepEqual([x, y, width, height], [0, 0, 640, 480])
        draws++
      } }),
      toBlob: callback => callback(new Blob(['small-preview'], { type: 'image/webp' })),
    }) },
  }
  assert.equal(await readPhotoPreview(key, storage), null)
  await rememberPhotoPreview(key, image, undefined, storage)
  await rememberPhotoPreview(key, image, undefined, storage)
  assert.equal(draws, 1)
  assert.equal(await (await readPhotoPreview(key, storage)).text(), 'small-preview')
  await forgetPhotoPreview(key, storage)
  assert.equal(await readPhotoPreview(key, storage), null)
  await rememberPhotoPreview(key, image, AbortSignal.abort(), storage)
  assert.equal(entries.size, 0)
})

test('avatar variant is a separate smaller preview', async () => {
  const avatarKey = photoPreviewKey('/#' + hash, origin, 'avatar')
  assert.equal(avatarKey, origin + '/.photo-preview/avatar/andfs/' + hash)
  assert.notEqual(avatarKey, key)
  assert.equal(photoPreviewKey('/#' + hash, origin, '../etc'), null)
  assert.deepEqual(photoPreviewSize(1024, 1024, 192), [192, 192])
  const entries = new Map()
  const storage = { open: async () => ({
    match: async key => entries.get(key)?.clone(),
    put: async (key, value) => entries.set(key, value),
    keys: async () => [...entries.keys()],
    delete: async key => entries.delete(key),
  }) }
  const image = {
    src: 'avatar-original', naturalWidth: 1024, naturalHeight: 1024,
    ownerDocument: { createElement: () => ({
      getContext: () => ({ drawImage: (img, x, y, width, height) => assert.deepEqual([width, height], [192, 192]) }),
      toBlob: callback => callback(new Blob(['avatar-preview'], { type: 'image/webp' })),
    }) },
  }
  await rememberPhotoPreview(avatarKey, image, undefined, storage, { maxEdge: 192, limit: 32 * 1024 })
  assert.equal(await (await readPhotoPreview(avatarKey, storage, 32 * 1024)).text(), 'avatar-preview')
  assert.equal(await readPhotoPreview(avatarKey, storage, 4), null, 'oversized previews are rejected')
})


test('post preview is 2x, versioned separately, and never falls back to avatar quality', async () => {
  const postKey = photoPreviewKey('/#' + hash, origin, postPhotoPreview.variant)
  assert.notEqual(postKey, key)
  assert.notEqual(postKey, photoPreviewKey('/#' + hash, origin, 'avatar'))
  assert.deepEqual(photoPreviewSize(2400, 1800, postPhotoPreview.maxEdge), [1280, 960])
  assert.equal(photoPreviewSize(1200, 800, postPhotoPreview.maxEdge), null)
  const entries = new Map()
  const storage = { open: async () => ({
    match: async key => entries.get(key)?.clone(), put: async (key, value) => entries.set(key, value),
    keys: async () => [...entries.keys()], delete: async key => entries.delete(key),
  }) }
  const qualities = []
  const context = { drawImage: (_image, x, y, w, h) => assert.deepEqual([x, y, w, h], [0, 0, 1280, 960]) }
  const image = {
    src: 'original', naturalWidth: 2400, naturalHeight: 1800,
    ownerDocument: { createElement: () => ({
      getContext: () => context,
      toBlob: (callback, type, quality) => {
        qualities.push(quality)
        callback(new Blob([new Uint8Array(quality === 0.84 ? 300 * 1024 : 200 * 1024)], { type }))
      },
    }) },
  }
  await rememberPhotoPreview(postKey, image, undefined, storage, postPhotoPreview)
  assert.equal(context.imageSmoothingQuality, 'high')
  assert.deepEqual(qualities, [0.84, 0.70])
  assert.equal((await readPhotoPreview(postKey, storage, postPhotoPreview.limit)).size, 200 * 1024)
})
