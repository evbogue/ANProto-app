import { isMessageHash } from '../../shared/client/protocol.js'

export const activityRoomKind = 'activity'
export const activityBatchSize = 100
const maxFuture = 86_400_000
const stampId = /^[a-z0-9-]{1,36}$/

export function validActivityEntries(entries) {
  return Array.isArray(entries) && entries.length > 0 && entries.length <= activityBatchSize &&
    entries.every(entry => entry && isMessageHash(entry.id) && ['read', 'archive'].includes(entry.field) &&
      typeof entry.value === 'boolean' && Number.isSafeInteger(entry.at) && entry.at >= 0 &&
      entry.at < Date.now() + maxFuture && typeof entry.stamp === 'string' && stampId.test(entry.stamp))
}

export const activitySlot = entry => entry.field + ':' + entry.id

export function newerActivityEntry(entry, before) {
  return !before || entry.at > before.at || (entry.at === before.at && entry.stamp > before.stamp)
}

export function mergeActivityEntries(current, incoming) {
  for (const entry of incoming) {
    const key = activitySlot(entry)
    if (newerActivityEntry(entry, current[key])) {
      current[key] = entry
    }
  }
  return current
}

export function* activityBatches(entries) {
  for (let offset = 0; offset < entries.length; offset += activityBatchSize) {
    yield entries.slice(offset, offset + activityBatchSize)
  }
}
