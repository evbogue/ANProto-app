import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { groupActivity, postActivity } from '../post-activity'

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
    const archived = new Set((Array.isArray(state?.archived) ? state.archived : []).filter(id => read.has(id)))
    return { read, archived, visited: state?.visited }
  } catch { return { read: new Set(), archived: new Set() } }
}

function save(key, ids, action = 'read') {
  if (!key) return
  const { read, archived, visited } = parse(snapshot(key))
  for (const id of ids) {
    if (action === 'archive') { if (read.has(id)) archived.add(id) }
    else if (action === 'restore') archived.delete(id)
    else read.add(id)
  }
  try {
    localStorage.setItem(key, JSON.stringify({ ids: [...read], archived: [...archived], visited: action === 'visit' ? Date.now() : visited }))
    window.dispatchEvent(new Event('anproto-activity'))
  } catch { toast.error('Could not save activity status on this device.') }
}

export function useActivity(messages, identity, moderation, showing) {
  const key = identity ? 'anproto:activity:' + identity : null
  const value = useSyncExternalStore(subscribe, () => snapshot(key))
  const { read, archived, visited } = useMemo(() => parse(value), [value])
  const items = useMemo(() => postActivity(messages, identity, moderation, id => !archived.has(id)), [messages, identity, moderation, archived])
  const archivedItems = useMemo(() => showing && archived.size ? postActivity(messages, identity, moderation, id => archived.has(id)) : [], [messages, identity, moderation, archived, showing])
  const groups = useMemo(() => groupActivity(items, 'All', read), [items, read])
  const unread = groups.filter(group => group.unread).length
  useEffect(() => {
    if (showing && key) save(key, [], 'visit')
  }, [key, showing])
  const readIds = items.flatMap(item => item.ids).filter(id => read.has(id))
  return { items, groups, read, visited, unread, archivedItems, canArchive: readIds.length > 0, mark: ids => save(key, ids),
    markAll: () => save(key, items.flatMap(item => item.ids)),
    archiveRead: () => save(key, readIds, 'archive'),
    restoreAll: () => save(key, [...archived], 'restore') }
}
