import { openDB } from 'idb'
import { isMessageHash } from '../../shared/client/protocol.js'
import { activitySlot, mergeActivityEntries } from './activity-sync-state.js'

export const activityKey = identity => 'anproto:activity:' + identity

function initialize(identity) {
  let previous
  try { previous = JSON.parse(localStorage.getItem(activityKey(identity))) }
  catch { /* No readable previous state. */ }
  const seed = (field, ids) => (Array.isArray(ids) ? ids : []).filter(isMessageHash)
    .map(id => ({ id, field, value: true, at: 0, stamp: 'initial' }))
  const pending = [...seed('read', previous?.ids), ...seed('archive', previous?.archived)]
  return { pending, registers: mergeActivityEntries({}, pending), clock: 0 }
}

function project(identity, state) {
  const ids = []
  const archived = []
  for (const { id, field, value } of Object.values(state.registers)) if (value) {
    (field === 'read' ? ids : archived).push(id)
  }
  const key = activityKey(identity)
  const value = JSON.stringify({ ids, archived })
  if (localStorage.getItem(key) === value) return
  localStorage.setItem(key, value)
  window.dispatchEvent(new Event('anproto-activity'))
}

// Keep queued operations and conflict versions in IndexedDB. The existing
// activity cache stays a projection so older tabs cannot erase queued writes.
function withState(identity, action) {
  return navigator.locks.request('anproto-activity-state:' + identity, async () => {
    const db = await openDB('anproto-activity-sync-v1', 1, {
      upgrade: store => store.createObjectStore('state'),
    })
    try {
      const existing = await db.get('state', identity)
      const state = existing ?? initialize(identity)
      const save = async () => {
        await db.put('state', state, identity)
        project(identity, state)
      }
      if (!existing) await save()
      return await action(state, save)
    } finally {
      db.close()
    }
  })
}

export function queueActivityChange(identity, field, value, ids) {
  return withState(identity, async (state, save) => {
    const at = Math.max(Date.now(), state.clock + 1)
    const stamp = crypto.randomUUID()
    const entries = [...new Set(ids)].filter(isMessageHash).map(id => ({ id, field, at, stamp, value }))
    if (!entries.length) return
    state.clock = at
    const slots = new Set(entries.map(activitySlot))
    state.pending = state.pending.filter(entry => !slots.has(activitySlot(entry))).concat(entries)
    mergeActivityEntries(state.registers, entries)
    await save()
    window.dispatchEvent(new Event('anproto-activity-write'))
  })
}

export function pendingActivity(identity) {
  return withState(identity, state => {
    project(identity, state)
    return state.pending
  })
}

export function mergeSyncedActivity(identity, registers, sent) {
  return withState(identity, async (state, save) => {
    const acknowledged = new Map(sent.map(entry => [activitySlot(entry), entry.stamp]))
    const entries = Object.values(registers)
    const clock = entries.reduce((latest, entry) => Math.max(latest, entry.at), state.clock)
    const before = JSON.stringify(state.registers)
    mergeActivityEntries(state.registers, entries)
    if (!sent.length && before === JSON.stringify(state.registers) && clock === state.clock) return
    state.clock = clock
    state.pending = state.pending.filter(entry => acknowledged.get(activitySlot(entry)) !== entry.stamp)
    await save()
  })
}
