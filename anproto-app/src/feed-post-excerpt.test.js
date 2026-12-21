import assert from 'node:assert/strict'
import test from 'node:test'
import { feedPostExcerpt } from './feed-post-excerpt.js'

test('retains blockquotes, paragraph breaks and the source link across the cutoff', () => {
  const body = 'A practical bit of advice. '.repeat(7) +
    '\n\n> A short, useful quote.\n\n— [*The source with a longer title*](https://example.org/source) ' +
    'with some extra commentary '.repeat(10)
  const preview = feedPostExcerpt(body)
  assert.equal(preview[0].tag, 'p')
  assert.equal(preview[1].tag, 'blockquote')
  assert.equal(preview[1].children[0].units[0].text, 'A short, useful quote.')
  assert.equal(preview[2].tag, 'p')
  assert.deepEqual(preview[2].units[1].parents.map(p => p.tag), ['a', 'em'])
  assert.equal(preview[2].units[1].parents[0].href, 'https://example.org/source')
  assert.equal(preview.at(-1).units.at(-1).text, '…')
})

test('keeps images beyond the text cutoff, in their original order', () => {
  const preview = feedPostExcerpt('word '.repeat(100) + '\n\n![team](abc123)\n\n> ![hats](def456)')
  assert.equal(preview[0].units.at(-1).text, '…')
  assert.deepEqual(preview.slice(1).flatMap(block => block.images.map(image => image.src)), ['abc123', 'def456'])
})

test('does not split HTML entities or a grapheme when clipping inline code', () => {
  const preview = feedPostExcerpt('a'.repeat(276) + ' `&👩‍💻x👩‍💻z`')
  assert.equal(preview[0].units[1].code, true)
  assert.equal(preview[0].units[1].text, '&amp;👩‍💻x')
  assert.equal(preview[0].units[2].text, '…')
})

test('does not collapse short visible text because a Markdown URL is long', () => {
  assert.equal(feedPostExcerpt('A short [source](https://example.org/' + 'a'.repeat(400) + ')'), null)
})
