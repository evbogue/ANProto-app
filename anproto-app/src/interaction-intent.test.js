import assert from 'node:assert/strict'
import test from 'node:test'
import { interactionIntent } from './interaction-intent.js'

const id = 'A'.repeat(43) + '='
test('public entry links preserve a valid post or profile target on either app entry point', () => {
  for (const action of ['react', 'reply', 'quote', 'repost', 'follow', 'signin']) {
    assert.deepEqual(interactionIntent('?enter=shared&interact=' + action, id), { action, id })
    assert.deepEqual(interactionIntent('?interact=' + action, 'message/' + encodeURIComponent(id)), { action, id })
  }
})
test('only sign-in may lack a target; unknown actions do not start identity setup', () => {
  assert.equal(interactionIntent('?interact=react', ''), null)
  assert.equal(interactionIntent('?interact=react', 'bad-id'), null)
  assert.equal(interactionIntent('?interact=whatever', id), null)
  assert.deepEqual(interactionIntent('?interact=signin', ''), { action: 'signin', id: null })
})

test('message QR links require an explicit author target', () => {
  assert.deepEqual(interactionIntent('?interact=message', 'author/' + encodeURIComponent(id)), { action: 'message', id })
  assert.equal(interactionIntent('?interact=message', 'message/' + encodeURIComponent(id)), null)
  assert.equal(interactionIntent('?interact=message', id), null)
})
