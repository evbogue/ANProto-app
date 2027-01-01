import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeAuthorProfile, isProfileBackground } from '../../shared/client/author-profiles.js'

const cover = '/#' + 'A'.repeat(43)
const original = '/#' + 'B'.repeat(43)
const avatar = '/#' + 'C'.repeat(43)
test('a verified cover is independent of the avatar and survives ordinary posts', () => {
  const profiles = new Map(), author = 'alice'
  const update = (timestamp, parsed) => mergeAuthorProfile(profiles, { author, id: String(timestamp), timestamp, parsed })
  update(1, { name: 'Alice', image: avatar, background: cover, background_original: original, background_crop: { version: 1 } })
  update(2, { body: 'hello', name: 'Alice' })
  assert.equal(profiles.get(author).image.value, avatar)
  assert.equal(profiles.get(author).background.value, cover)
  assert.deepEqual(profiles.get(author).backgroundState, { original, crop: { version: 1 } })
  update(3, { reply: 'another post', background: '' })
  update(4, { type: 'git-update', background: '' })
  update(5, { background: 'https://example.com/track.gif' })
  assert.equal(profiles.get(author).background.value, cover)
  update(6, { background: '', background_original: '', background_crop: null })
  update(0, { background: cover })
  assert.equal(profiles.get(author).background.value, '')
  assert.equal(profiles.get(author).backgroundState, null)
  assert.equal(profiles.get(author).image.value, avatar)
  assert.equal(isProfileBackground('javascript:alert(1)'), false)
})
