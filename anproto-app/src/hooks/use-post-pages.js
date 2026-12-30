import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'

const pageSize = 20
const initialLimit = () => pageSize

function subscribeScroll(listener) {
  window.addEventListener('scroll', listener, { passive: true })
  return () => window.removeEventListener('scroll', listener)
}

const isAtTop = () => window.scrollY <= 10

export function usePostPages(posts, { view, active, localIds }) {
  const [limits, setLimits] = useState(() => new Map())
  const [acceptedThrough, setAcceptedThrough] = useState(null)
  // Tab panels can mount after this hook renders, or replace the observed node.
  // Track the actual DOM node so the observer reconnects on every remount.
  const [sentinel, setSentinel] = useState(null)
  const limit = limits.get(view) ?? initialLimit(view)
  const newest = useMemo(() => posts.reduce((time, post) => Math.max(time, post.timestamp), 0), [posts])
  const atTop = useSyncExternalStore(subscribeScroll, isAtTop)
  if (active && view === 'feed' && newest
      && (acceptedThrough === null || (newest > acceptedThrough && atTop))) {
    setAcceptedThrough(newest)
  }
  const { available, pendingCount } = useMemo(() => {
    const pendingIds = new Set()
    if (view === 'feed' && acceptedThrough !== null) {
      for (const post of posts) {
        if (post.timestamp > acceptedThrough && !localIds.has(post.id)) pendingIds.add(post.id)
      }
    }
    return {
      available: pendingIds.size ? posts.filter(post => !pendingIds.has(post.id)) : posts,
      pendingCount: pendingIds.size,
    }
  }, [view, acceptedThrough, localIds, posts])
  const page = useMemo(() => available.slice(0, limit), [available, limit])
  const hasMore = available.length > limit

  const loadMore = useCallback(() => {
    setLimits(previous => {
      if ((previous.get(view) ?? initialLimit(view)) !== limit) return previous
      return new Map(previous).set(view, limit + pageSize)
    })
  }, [limit, view])

  useEffect(() => {
    if (!active || !hasMore || !sentinel || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      loadMore()
    }, { rootMargin: '0px 0px 1200px' })
    const observe = () => {
      observer.observe(sentinel)
    }
    if (view?.startsWith('author:') || window.scrollY > 10) observe()
    else window.addEventListener('scroll', observe, { passive: true, once: true })
    return () => {
      window.removeEventListener('scroll', observe)
      observer.disconnect()
    }
  }, [active, hasMore, loadMore, view, sentinel])

  function showNewPosts() {
    setLimits(previous => new Map(previous).set(view, (previous.get(view) ?? initialLimit(view)) + pendingCount))
    setAcceptedThrough(newest)
    window.scrollTo({ top: 0 })
  }

  return { posts: page, pendingCount, hasMore, sentinel: setSentinel, loadMore, showNewPosts }
}
