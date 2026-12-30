import assert from 'node:assert/strict'
import test from 'node:test'
import { activityRoomKind } from './activity-sync-state.js'
import { draftKey } from './draft-sync-state.js'
import { applyEvent, newThread } from './private-events.js'

const author = 'A'.repeat(43) + '='
const other = 'B'.repeat(43) + '='
const now = Date.now()
const key = draftKey(author, 'post', '/draft')
const draft = { key, body: 'Private version', status: 'draft', revision: 'a', active: now - 1000 }
const signedDraft = entry => ({ type: 'draft', at: now, entry })
const ownDevice = { author, key: 'device', trusted: true }

function deviceRoom() {
  const room = newThread(author, activityRoomKind)
  room.devices.device = { author, on: true, at: now - 1 }
  return room
}

test('draft events require an enrolled device of the room owner', () => {
  const room = deviceRoom()
  assert.equal(applyEvent(room, { ...ownDevice, author: other }, signedDraft(draft), '1'), false)
  assert.equal(applyEvent(room, { ...ownDevice, key: 'unenrolled' }, signedDraft(draft), '1'), false)
  assert.equal(applyEvent(newThread(author), ownDevice, signedDraft(draft), '1'), false)
  assert.equal(applyEvent(room, ownDevice, signedDraft(draft), '1'), true)
  assert.deepEqual(room.drafts[key], draft)
})

test('closing a draft converges even when offline changes arrive later', () => {
  const closed = { ...draft, active: now - 500, revision: 'b', status: 'deleted' }
  const offline = { ...draft, active: now, revision: 'c', body: 'Offline edit' }
  for (const entries of [[draft, closed, offline], [offline, draft, closed]]) {
    const room = deviceRoom()
    for (const entry of entries) assert.equal(applyEvent(room, ownDevice, signedDraft(entry), entry.revision), true)
    assert.deepEqual(room.drafts[key], closed)
  }
})
