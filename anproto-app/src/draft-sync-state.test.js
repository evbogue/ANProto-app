import assert from 'node:assert/strict'
import test from 'node:test'
import { activityRoomKind } from './activity-sync-state.js'
import { draftKey } from './draft-sync-state.js'
import { applyEvent, canSendPrivateRevision, newThread, privateDocument } from './private-events.js'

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

test('a late writer starts at the grant and edits the original draft ID', () => {
  const root = 'a'.repeat(64), prior = 'b'.repeat(64), grant = 'c'.repeat(64), edit = 'd'.repeat(64)
  const owner = ownDevice
  const writer = { author: other, key: 'writer' }
  const devices = { [writer.key]: { author: other, on: true, at: now - 5 } }
  const people = { [other]: { on: true, at: now - 5 } }
  const initial = newThread(author), late = newThread(author)
  for (const room of [initial, late]) {
    Object.assign(room.devices, devices)
    applyEvent(room, owner, { type: 'state', draftWorkspace: true, people, at: now - 5 }, 'state')
  }
  applyEvent(initial, owner, { type: 'message', text: 'Earlier copy', at: now - 10 }, root)
  applyEvent(initial, owner, { type: 'message-revision', target: root, editBase: root,
    text: 'Current copy', at: now - 8 }, prior)
  const checkpoint = { type: 'message-revision', target: root, editBase: prior,
    text: 'Current copy', at: now - 3, draftBaseline: now - 10, draftContributors: [], writers: [other] }
  for (const room of [initial, late]) {
    assert.equal(applyEvent(room, owner, checkpoint, grant), true)
    assert.equal(privateDocument(room, room.messages[0]).policy.id, grant)
    const change = { type: 'message-revision', target: root, editBase: grant, writerGrant: grant,
      text: 'Writer edit', at: now - 1 }
    assert.equal(canSendPrivateRevision(room, other, change), true)
    assert.equal(applyEvent(room, writer, change, edit), true)
    assert.equal(privateDocument(room, room.messages[0]).current.parsed.body, 'Writer edit')
  }
  assert.equal(late.messages[0].text, 'Current copy')
  assert.equal(late.revisions[root].some(row => row.id === prior), false)
  assert.equal(initial.messages[0].text, 'Earlier copy')
})
