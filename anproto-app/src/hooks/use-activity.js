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
    return { read: new Set(Array.isArray(state?.ids) ? state.ids : []), visited: state?.visited }
  } catch { return { read: new Set() } }
}

function save(key, ids, visiting = false) {
  if (!key) return
  const { read, visited } = parse(snapshot(key))
  for (const id of ids) read.add(id)
  try {
    localStorage.setItem(key, JSON.stringify({ ids: [...read], visited: visiting ? Date.now() : visited }))
    window.dispatchEvent(new Event('anproto-activity'))
  } catch { toast.error('Could not save activity status on this device.') }
}

export function useActivity(messages, identity, moderation, showing) {
  const key = identity ? 'anproto:activity:' + identity : null
  const value = useSyncExternalStore(subscribe, () => snapshot(key))
  const { read, visited } = useMemo(() => parse(value), [value])
  const items = useMemo(() => postActivity(messages, identity, moderation), [messages, identity, moderation])
  const groups = useMemo(() => groupActivity(items, 'All', read), [items, read])
  const unread = groups.filter(group => group.unread).length
  useEffect(() => {
    if (showing && key) save(key, [], true)
  }, [key, showing])
  return { items, groups, read, visited, unread, mark: ids => save(key, ids),
    markAll: () => save(key, items.flatMap(item => item.ids)) }
}
