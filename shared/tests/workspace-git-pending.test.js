import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readWorkspaceGit } from '../client/runtime/workspace-git.js'

test('Git 409 pending is distinct from conflicts, missing and unknown failures', async t => {
  const repo = 'a'.repeat(43), rev = 'b'.repeat(40)
  const request = { repo, kind: 'blob', path: 'README.md', rev }
  const cases = [
    [409, { error: 'pending', message: 'Waiting for Git bundle verification' }, { pending: true, conflictingTips: null }],
    [409, { error: 'conflict', tips: ['c', 'd'] }, { pending: false, conflictingTips: ['c', 'd'] }],
    [404, { error: 'missing' }, { pending: false, conflictingTips: null }],
    [409, { error: 'unknown' }, { pending: false, conflictingTips: null }],
  ]
  for (const [status, body, expected] of cases) {
    t.mock.method(globalThis, 'fetch', async url => {
      assert.equal(url, '/api/git/' + repo + '/blob?path=README.md&rev=' + rev)
      return Response.json(body, { status })
    })
    await assert.rejects(readWorkspaceGit(request), error => {
      assert.equal(error.status, status)
      assert.equal(error.pending, expected.pending)
      assert.deepEqual(error.conflictingTips, expected.conflictingTips)
      return true
    })
    t.mock.restoreAll()
  }
  const available = { repository: { id: repo, name: 'Fixture' }, revision: { commit: rev, ref: null }, path: 'README.md', file: { state: 'text', text: 'Recovered' } }
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/api/git/' + repo + '/blob?path=README.md&rev=' + rev)
    return Response.json(available)
  })
  assert.deepEqual(await readWorkspaceGit(request), available)
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...available, revision: { commit: 'c'.repeat(40) } }))
  await assert.rejects(readWorkspaceGit(request), /did not match the pinned revision/)
})
