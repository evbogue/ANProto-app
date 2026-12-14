import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isMessageHash } from '../../../shared/client/protocol.js'
import { replyParentId } from '../messages'
import { additionalTipSources, localRelay, isLocalRelayPreferred } from '../peer-connections'
import { loadVerifiedAuthor, loadVerifiedRecord } from '../peer-sync'
import { isFeedPost } from '../social'

export const bootstrapAuthor = document.querySelector('meta[name="anproto-bootstrap-author"]')?.content
const relatedPostLimit = 4
const maxRelatedJobs = 2
const maxHeadCandidates = 8

async function readHeads(source, author, signal) {
  const url = new URL(source, location.origin)
  url.searchParams.set('author', author)
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
    cache: 'no-store', credentials: 'omit', redirect: 'error',
  })
  if (!response.ok) return []
  const data = await response.json()
  if (data.version !== 2 || !Array.isArray(data.authors)) return []
  const heads = data.authors.find(row => row?.author === author)?.heads
  return Array.isArray(heads) ? heads.slice(0, 16)
    .filter(head => head?.author === author && isMessageHash(head.id)).map(head => head.id) : []
}

// Give concurrently retrieved forks a short chance to arrive without holding
// the first screen for a pub that advertises a record it cannot supply.
async function firstVerifiedHead(ids, author, options) {
  if (!ids.length) return null
  const candidates = ids.map(id => loadVerifiedRecord(id, { ...options, author }))
  const found = []
  let timer
  let release
  const early = new Promise(resolve => { release = resolve })
  const complete = Promise.all(candidates.map(async candidate => {
    const post = await candidate
    if (post?.author !== author) return
    found.push(post)
    timer ??= setTimeout(release, 200)
  }))
  await Promise.race([complete, early])
  clearTimeout(timer)
  return found.sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))[0] ?? null
}

async function readAuthorHead(author, signal, priority, retry) {
  const options = { signal, priority, retry }
  const primary = '/api/record-sync/tips'
  if (isLocalRelayPreferred()) {
    const localSignal = AbortSignal.any([signal, AbortSignal.timeout(3000)])
    const ids = await readHeads(primary, author, localSignal).catch(() => [])
    const post = await firstVerifiedHead([...new Set(ids)].slice(0, maxHeadCandidates), author, {
      ...options, signal: localSignal,
    })
    if (post || signal.aborted) return post
  }
  const sources = additionalTipSources().map(source => String(source.tipsURL))
  if (!localRelay) sources.unshift(primary)
  const lists = await Promise.all([...new Set(sources)].slice(0, 4).map(source =>
    readHeads(source, author, signal).catch(() => [])))
  if (signal.aborted) return null
  // Give each pub a candidate before looking at another branch from that pub.
  const ids = []
  for (let offset = 0; offset < maxHeadCandidates && ids.length < maxHeadCandidates; offset++) {
    for (const list of lists) {
      const id = list[offset]
      if (id && !ids.includes(id) && ids.length < maxHeadCandidates) ids.push(id)
    }
  }
  return await firstVerifiedHead(ids, author, options) ?? loadVerifiedAuthor(author, options)
}

function previousOf(post, seen) {
  const id = post.parsed.previous
  return isMessageHash(id) && !seen.has(id) ? id : null
}

export function useBootstrapTimeline({ active, blocked, muted, peerPosts }) {
  const [records, setRecords] = useState(() => new Map())
  const [initialHeadTime, setInitialHeadTime] = useState(null)
  const [cursor, setCursor] = useState(undefined)
  const [nearEnd, setNearEnd] = useState(false)
  const [failure, setFailure] = useState(false)
  const [retry, setRetry] = useState(0)
  const [visibleReply, setVisibleReply] = useState(null)
  const [relatedRevision, setRelatedRevision] = useState(0)
  const [sentinel, setSentinel] = useState(null)
  const seen = useRef(new Set())
  const started = useRef(false)
  const relatedJobs = useRef(new Map())
  const discovered = useRef(new Set())
  const candidates = useRef(new Map())
  const seenReplies = useRef(new Set())
  const currentPolicy = useRef({ blocked, muted })
  currentPolicy.current = { blocked, muted }

  const add = useCallback(post => {
    setRecords(previous => previous.has(post.id) ? previous : new Map(previous).set(post.id, post))
  }, [])

  const seed = useCallback(post => {
    if (started.current) return
    started.current = true
    seen.current.add(post.id)
    add(post)
    setInitialHeadTime(post.timestamp)
    setCursor(previousOf(post, seen.current))
    setFailure(false)
  }, [add])

  useEffect(() => {
    if (!active || started.current) return
    // The peer snapshot is sorted newest first and contains verified records.
    const next = peerPosts.find(post => post.author === bootstrapAuthor)
    if (next) seed(next)
  }, [active, peerPosts, seed])

  const timeline = useMemo(() => {
    if (!active || initialHeadTime === null) return records
    const merged = new Map(records)
    for (const post of peerPosts) {
      if (post.timestamp < initialHeadTime) break
      if (post.author === bootstrapAuthor) merged.set(post.id, post)
    }
    return merged
  }, [active, initialHeadTime, peerPosts, records])

  useEffect(() => {
    if (!active || !sentinel || failure) { setNearEnd(false); return }
    const observer = new IntersectionObserver(([entry]) => setNearEnd(entry.isIntersecting))
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [active, sentinel, failure])

  useEffect(() => {
    if (!active || failure || cursor === null || (cursor === undefined ? started.current : !nearEnd)) return
    const controller = new AbortController()
    const { signal } = controller
    async function advance() {
      const post = cursor === undefined
        ? await readAuthorHead(bootstrapAuthor, signal, 'high', retry > 0)
        : await loadVerifiedRecord(cursor, { signal, priority: 'high', author: bootstrapAuthor, retry: retry > 0 })
      if (signal.aborted || (cursor === undefined && started.current)) return
      if (post?.author !== bootstrapAuthor) {
        setFailure(true)
        return
      }
      if (cursor === undefined) {
        seed(post)
        return
      }
      seen.current.add(post.id)
      add(post)
      setCursor(previousOf(post, seen.current))
    }
    void advance().catch(() => { if (!signal.aborted) setFailure(true) })
    return () => controller.abort()
  }, [active, add, cursor, failure, nearEnd, retry, seed])

  const onVisible = useCallback(post => {
    if (post.author !== bootstrapAuthor || !replyParentId(post) || seenReplies.current.has(post.id)) return
    seenReplies.current.add(post.id)
    candidates.current.set(post.id, post)
    setVisibleReply(post.id)
  }, [])

  useEffect(() => {
    if (!active) return
    for (const [id, reply] of candidates.current) {
      if (relatedJobs.current.size >= maxRelatedJobs) break
      if (relatedJobs.current.has(id)) continue
      const controller = new AbortController()
      const { signal } = controller
      relatedJobs.current.set(id, controller)
      async function discover() {
        let author = reply.parsed.replyto
        if (!isMessageHash(author)) {
          const parent = await loadVerifiedRecord(replyParentId(reply), { signal, priority: 'normal' })
          author = parent?.author
          if (parent && !signal.aborted) add(parent)
        }
        if (signal.aborted || !isMessageHash(author) || author === bootstrapAuthor || discovered.current.has(author)
            || currentPolicy.current.blocked(author) || currentPolicy.current.muted?.includes(author)) return
        discovered.current.add(author)
        let post = await readAuthorHead(author, signal, 'low', false)
        if (!post || signal.aborted) {
          discovered.current.delete(author)
          return
        }
        const walked = new Set()
        let displayed = 0
        while (post?.author === author && !signal.aborted && walked.size < 12) {
          walked.add(post.id)
          add(post)
          if (isFeedPost(post.parsed) && !post.parsed.edit && ++displayed >= relatedPostLimit) break
          const previous = previousOf(post, walked)
          if (!previous) break
          post = await loadVerifiedRecord(previous, { signal, priority: 'low', author })
        }
      }
      void discover().catch(() => {}).finally(() => {
        if (relatedJobs.current.get(id) !== controller) return
        relatedJobs.current.delete(id)
        candidates.current.delete(id)
        setRelatedRevision(value => value + 1)
      })
    }
  }, [active, add, visibleReply, relatedRevision])

  useEffect(() => () => {
    for (const controller of relatedJobs.current.values()) controller.abort()
    relatedJobs.current.clear()
  }, [active])

  const retryLoad = () => { setRetry(value => value + 1); setFailure(false) }
  return { records: timeline, sentinel: setSentinel, onVisible, retryLoad, failure, more: cursor !== null }
}
