import test from 'node:test'
import assert from 'node:assert/strict'
import { claimFirstPostOffer, isFirstConfirmedPost } from './first-post-notifications.js'

const first = { id: 'first', author: 'me', parsed: { body: 'hello' } }
const confirmed = { relayed: true }
const isProfile = parsed => parsed.profile === true

test('offers on confirmation, not staging, and not for edits or profile updates', () => {
  assert.equal(isFirstConfirmedPost({ relayed: false }, first, new Map(), isProfile), false)
  assert.equal(isFirstConfirmedPost(confirmed, first, new Map(), isProfile), true)
  assert.equal(isFirstConfirmedPost(confirmed, { ...first, parsed: { edit: 'old' } }, new Map(), isProfile), false)
  assert.equal(isFirstConfirmedPost(confirmed, { ...first, parsed: { profile: true } }, new Map(), isProfile), false)
})

test('known profile history does not count as posting, but a post or unknown history does', () => {
  const candidate = { ...first, id: 'candidate', parsed: { reply: 'someone', previous: 'profile' } }
  const profile = { id: 'profile', author: 'me', parsed: { profile: true } }
  assert.equal(isFirstConfirmedPost(confirmed, candidate, new Map([['profile', profile]]), isProfile), true)
  assert.equal(isFirstConfirmedPost(confirmed, candidate, new Map(), isProfile), false)
  profile.parsed.previous = 'first'
  assert.equal(isFirstConfirmedPost(confirmed, candidate, new Map([['profile', profile], ['first', first]]), isProfile), false)
})

test('the opt-in is consumed when displayed, including when skipped', () => {
  const map = new Map()
  const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value) }
  assert.equal(claimFirstPostOffer(storage), true)
  assert.equal(claimFirstPostOffer(storage), false)
})
