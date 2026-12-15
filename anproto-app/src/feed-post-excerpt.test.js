import assert from 'node:assert/strict'
import test from 'node:test'
import { feedPostExcerpt, feedPostMedia } from './feed-post-excerpt.js'

test('collapsed excerpt keeps media extractable', () => {
  const body = 'word '.repeat(100) + '\n\n![team](abc123)\n\n![hats](def456)'
  assert.ok(feedPostExcerpt(body).endsWith('…'))
  assert.equal(feedPostMedia(body), '![team](<abc123>)\n\n![hats](<def456>)')
})
test('no media, no media body', () => {
  assert.equal(feedPostMedia('hello'), '')
  assert.equal(feedPostMedia(''), '')
})
