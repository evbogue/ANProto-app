import assert from 'node:assert/strict'
import test from 'node:test'
import { directoryPage, preview } from './git-view-data.js'
import { fileDiff } from './git-file-diff.js'
import { gitHref, parseGitRoute } from './git-route.js'

const encode = text => new TextEncoder().encode(text)

test('a text change beyond the blob preview is still a text diff', () => {
  const prefix = 'A line of text\n'.repeat(10000)
  const before = encode(prefix + 'before\n')
  const after = encode(prefix + 'after\n')
  assert.equal(preview(before).state, 'truncated')
  const summary = fileDiff('large.txt', before, after, false)
  assert.deepEqual(summary, { added: 1, removed: 1 })
  const { patch } = fileDiff('large.txt', before, after, true)
  assert.match(patch.text, /-before\n\+after/)
})

test('oversized text and binary content have distinct diff states', () => {
  const large = encode('x'.repeat(1048577))
  assert.deepEqual(fileDiff('large.txt', null, large, true), { diffLimited: true })
  assert.deepEqual(fileDiff('binary', null, Uint8Array.of(97, 0, 98), true), { binary: true })
})

test('large patches are truncated independently of line counts', () => {
  const text = 'x'.repeat(140000) + '\n'
  const result = fileDiff('long-line.txt', null, encode(text), true)
  assert.equal(result.added, 1)
  assert.equal(result.removed, 0)
  assert.equal(result.patch.truncated, true)
})

test('directory pagination keeps folder-first order and accepts a pinned nested route', () => {
  const tree = Array.from({ length: 205 }, (_, index) => ({
    path: 'entry ' + index,
    type: index % 2 ? 'tree' : 'blob',
  }))
  const first = directoryPage(tree)
  const rev = 'a'.repeat(40)
  const url = gitHref({ repo: 'demo', kind: 'tree', path: 'source code', rev, offset: first.nextOffset })
  const request = parseGitRoute(url.slice(1))
  assert.deepEqual(request, { repo: 'demo', kind: 'tree', path: 'source code', rev, offset: '100' })
  const second = directoryPage(tree, request.offset)
  const last = directoryPage(tree, '999999')
  assert.equal(first.entries.length, 100)
  assert.ok(first.entries.every(entry => entry.type === 'tree'))
  assert.equal(second.entries[0].name, 'entry 201')
  assert.equal(second.previousOffset, 0)
  assert.equal(second.nextOffset, 200)
  assert.equal(last.entries.length, 5)
  assert.equal(last.previousOffset, 100)
  assert.equal(last.nextOffset, null)
  assert.equal(new Set([...first.entries, ...second.entries, ...last.entries].map(entry => entry.name)).size, tree.length)
})
