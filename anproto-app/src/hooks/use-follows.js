import { useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { isMessageHash } from '../../../shared/client/protocol.js'

const guestKey = 'wiredove-shadcn:follows:guest'
const lock = 'wiredove-shadcn:follows'
const followsKey = identity => identity ? 'wiredove-shadcn:follows:' + identity : guestKey

function readFollows(serialized) {
  try {
    const values = JSON.parse(serialized || '[]')
    return new Set(Array.isArray(values) ? values.filter(isMessageHash) : [])
  } catch {
    return new Set()
  }
}

export async function adoptGuestFollows(identity) {
  try {
    await navigator.locks.request(lock, () => {
      const guests = readFollows(localStorage.getItem(guestKey))
      if (!guests.size) return
      const key = followsKey(identity)
      const own = readFollows(localStorage.getItem(key))
      for (const author of guests) if (author !== identity) own.add(author)
      localStorage.setItem(key, JSON.stringify([...own]))
      localStorage.removeItem(guestKey)
      window.dispatchEvent(new Event('wiredove-follows'))
    })
  } catch {
    toast.error('Could not move your guest follows to this identity.')
  }
}

function subscribe(listener) {
  window.addEventListener('storage', listener)
  window.addEventListener('wiredove-follows', listener)
  return () => {
    window.removeEventListener('storage', listener)
    window.removeEventListener('wiredove-follows', listener)
  }
}

export function useFollows(identity) {
  const key = followsKey(identity)
  const read = () => {
    try { return localStorage.getItem(key) }
    catch { return null }
  }
  const serialized = useSyncExternalStore(subscribe, read)
  const follows = useMemo(() => readFollows(serialized), [serialized])
  async function choose(author, selected) {
    if (!isMessageHash(author) || identity === author) return
    try {
      await navigator.locks.request(lock, () => {
        const updated = readFollows(localStorage.getItem(key))
        if (selected) updated.add(author)
        else updated.delete(author)
        localStorage.setItem(key, JSON.stringify([...updated]))
        window.dispatchEvent(new Event('wiredove-follows'))
      })
    } catch {
      toast.error('Could not save follows on this device.')
    }
  }
  return { follows, choose }
}
