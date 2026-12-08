import { useEffect, useRef, useState } from 'react'

const retryAfter = 16000

export function useOlderProfilePosts(author, frontier, { online, loadBatch }) {
  const sentinel = useRef(null)
  const current = useRef(null)
  const [cycle, setCycle] = useState(0)
  useEffect(() => {
    return () => current.current?.controller.abort()
  }, [author])
  const attempted = useRef({ author: null, online: false, ids: new Map() })

  useEffect(() => {
    if (attempted.current.author !== author || (online && !attempted.current.online)) {
      attempted.current = { author, online, ids: new Map() }
    }
    attempted.current.online = online
    const node = sentinel.current
    if (!author || !frontier || !node) return

    const ids = frontier.split(',')
    const previous = attempted.current.ids
    for (const id of previous.keys()) if (!ids.includes(id)) previous.delete(id)

    function requestMissing() {
      if (current.current && !current.current.controller.signal.aborted) return
      const now = Date.now()
      const available = ids.filter(id => !previous.has(id) || now - previous.get(id) >= retryAfter)
      if (!available.length) return
      for (const id of available) previous.set(id, now)
      const run = { controller: new AbortController() }
      current.current = run
      void loadBatch(author, available, run.controller.signal).then(loaded => {
        if (loaded && !run.controller.signal.aborted) setCycle(value => value + 1)
      }).catch(() => {}).finally(() => {
        if (current.current === run) current.current = null
      })
    }

    if (typeof IntersectionObserver === 'undefined') {
      const check = () => {
        const { top, bottom } = node.getBoundingClientRect()
        if (top <= window.innerHeight + 400 && bottom >= 0) requestMissing()
      }
      check()
      window.addEventListener('scroll', check, { passive: true })
      window.addEventListener('resize', check)
      return () => {
        window.removeEventListener('scroll', check)
        window.removeEventListener('resize', check)
      }
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) requestMissing()
    }, { rootMargin: '0px 0px 400px 0px' })
    const observe = () => observer.observe(node)
    // Wait for scrolling on long profiles. A short profile can still fill
    // its viewport without a gesture, once the initial layout has settled.
    const settle = setTimeout(() => {
      if (document.documentElement.scrollHeight <= window.innerHeight + 10) observe()
    }, 350)
    if (window.scrollY > 10) observe()
    else window.addEventListener('scroll', observe, { passive: true, once: true })
    return () => {
      clearTimeout(settle)
      window.removeEventListener('scroll', observe)
      observer.disconnect()
    }
  }, [author, frontier, online, loadBatch, cycle])

  return sentinel
}
