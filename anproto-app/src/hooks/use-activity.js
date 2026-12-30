import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { postActivity } from '../post-activity'
import { activityKey, mergeSyncedActivity, pendingActivity, queueActivityChange } from '../activity-sync-storage'
import { activityBatchSize } from '../activity-sync-state'

function subscribe(listener) {
  window.addEventListener('storage', listener)
  window.addEventListener('anproto-activity', listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener('anproto-activity', listener)
  }
}

function snapshot(key) {
  try { return key && localStorage.getItem(key) }
  catch { return null }
}

function parse(value) {
  try {
    const state = JSON.parse(value)
    const read = new Set(Array.isArray(state?.ids) ? state.ids : [])
    const archived = new Set((Array.isArray(state?.archived) ? state.archived : []))
    return { read, archived }
  } catch { return { read: new Set(), archived: new Set() } }
}

function save(key, ids, action = 'read') {
  if (!key) return
  const { read, archived } = parse(snapshot(key))
  for (const id of ids) {
    if (action === 'archive') archived.add(id)
    else if (action === 'restore') archived.delete(id)
    else if (action === 'unread') read.delete(id)
    else read.add(id)
  }
  try {
    localStorage.setItem(key, JSON.stringify({ ids: [...read], archived: [...archived] }))
    window.dispatchEvent(new Event('anproto-activity'))
  } catch { toast.error('Could not save activity status on this device.') }
}

export function useActivity(messages, identity, moderation, showing, allowSync = false) {
  const key = identity ? activityKey(identity) : null
  const syncEnabled = Boolean(identity && allowSync && navigator.locks)
  useEffect(() => {
    if (!syncEnabled) return
    let stopped = false
    let running = false
    let again = false
    async function sync() {
      if (stopped || !navigator.onLine) return
      if (running) {
        again = true
        return
      }
      running = true
      try {
        const pending = (await pendingActivity(identity)).slice(0, activityBatchSize * 3)
        const { syncActivityRoom } = await import('../private-browser')
        if (stopped) return
        const registers = await syncActivityRoom(identity, pending)
        if (!stopped && registers) await mergeSyncedActivity(identity, registers, pending)
      } catch {
        // Reads and archives remain available locally. Retry after reconnect or on the next poll.
      } finally {
        running = false
        if (again && !stopped) {
          again = false
          void sync()
        }
      }
    }
    const visible = () => { if (!document.hidden) void sync() }
    const onStorage = event => { if (event.key === key) visible() }
    visible()
    const timer = setInterval(visible, showing ? 4000 : 15000)
    window.addEventListener('anproto-activity-write', sync)
    window.addEventListener('storage', onStorage)
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', visible)
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('anproto-activity-write', sync)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [identity, key, showing, syncEnabled])

  function change(ids, action, field, value) {
    if (syncEnabled) {
      void queueActivityChange(identity, field, value, ids)
        .catch(() => toast.error('Could not save activity status on this device.'))
    } else save(key, ids, action)
  }
  const value = useSyncExternalStore(subscribe, () => snapshot(key))
  const { read, archived } = useMemo(() => parse(value), [value])
  const all = useMemo(() => postActivity(messages, identity, moderation), [messages, identity, moderation])
  const items = useMemo(() => all.filter(item => !archived.has(item.id)), [all, archived])
  const archivedItems = showing ? all.filter(item => archived.has(item.id)) : []
  const unread = items.filter(item => !read.has(item.id)).length
  const readIds = items.map(item => item.id).filter(id => read.has(id))
  return { items, read, unread, archivedItems, canArchive: readIds.length > 0, mark: ids => change(ids, 'read', 'read', true),
    markUnread: id => change([id], 'unread', 'read', false),
    archive: id => change([id], 'archive', 'archive', true),
    restore: id => change([id], 'restore', 'archive', false),
    markAll: () => change(items.map(item => item.id), 'read', 'read', true),
    archiveRead: () => change(readIds, 'archive', 'archive', true),
    restoreAll: () => change([...archived], 'restore', 'archive', false) }
}
