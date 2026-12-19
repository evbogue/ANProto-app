import assert from 'node:assert/strict'
import test from 'node:test'
import { feedPostExcerpt, feedPostMedia } from './feed-post-excerpt.js'

test('collapsed excerpt keeps media extractable', () => {
  const body = 'word '.repeat(100) + '\n\n![team](abc123)\n\n![hats](def456)'
  assert.ok(feedPostExcerpt(body).endsWith('…'))
  assert.equal(feedPostMedia(body), '![team](<abc123>)\n\n![hats](<def456>)')
})
test('collapsed excerpt decodes marked entities like the detail renderer', () => {
  const excerpt = feedPostExcerpt("Codex's \"key\" & stuff " + 'word '.repeat(80))
  assert.ok(excerpt.startsWith('Codex\'s "key" & stuff'))
  assert.ok(!excerpt.includes('&#39;'))
})
test('no media, no media body', () => {
  assert.equal(feedPostMedia('hello'), '')
  assert.equal(feedPostMedia(''), '')
})
