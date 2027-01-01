// Recover exact signed dependencies of a visible public record through the
// existing public-record projection of APDS. No Git objects/diffs, no new
// signed data, and no trust in a server-provided display title.
import { useEffect, useState } from 'react'
import { gitStore, gitCardType, acceptGitFeedRecord, withGitActivity } from './git-records'
import { protocol } from './social'
import { createGitSubjects, missingGitSubject, withGitSubject } from '../../shared/client/git-subjects.js'
import { readWorkspaceGit } from '../../shared/client/runtime/workspace-git.js'

const subjectOf = createGitSubjects(async (repo, rev) =>
  (await readWorkspaceGit({ repo, kind: 'commits', rev }, { signal: AbortSignal.timeout(12000) })).commits)

const maxBatch = 8
const maxRecordBytes = 2 * 1024 * 1024
const queue = new Map()
const pending = new Map()
const memory = new Map()
let timer
let flushing = false

const envelope = ({ id, signature, content }) => ({ id, signature, content })

async function project(records, wanted) {
  const index = new Map()
  if (!Array.isArray(records) || records.length > maxBatch * 5) return new Map()
  for (const record of records) {
    const verified = await protocol.verify(record?.signature, record?.content, { maxBytes: maxRecordBytes }).catch(() => null)
    if (!verified || verified.id !== record.id) continue
    await acceptGitFeedRecord(index, verified, protocol.verify)
  }
  return new Map(withGitActivity(index)
    .filter(post => wanted.has(post.id) && post.gitSummary && post.gitEvidence)
    .map(post => [post.id, post]))
}

function save(post) {
  const repository = post.gitEvidence.find(record => record.id === post.parsed.repoId && gitCardType(record.parsed) === 'Repository')
  const result = { id: post.id, gitSummary: post.gitSummary, gitBase: post.gitBase, gitRepoName: repository?.parsed.name }
  memory.delete(post.id)
  memory.set(post.id, result)
  if (memory.size > 256) memory.delete(memory.keys().next().value)
  // Cache exact proof, and re-verify it on a later session.
  void gitStore.set('feed-evidence:' + post.id, [post, ...post.gitEvidence].map(envelope)).catch(() => {})
  return result
}

function schedule() {
  if (!timer && !flushing) timer = setTimeout(() => { timer = undefined; void flush() }, 30)
}

async function flush() {
  if (flushing) return
  flushing = true
  try {
    while (queue.size) {
      const batch = [...queue.entries()].slice(0, maxBatch)
      for (const [id] of batch) queue.delete(id)
      const url = new URL('/api/public-record', location.origin)
      url.searchParams.set('compact', '1')
      for (const [id] of batch) url.searchParams.append('id', id.replace(/\+/g, '-').replace(/\//g, '_').slice(0, -1))
      let result = new Map()
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(12000), cache: 'no-store', credentials: 'omit' })
        if (response.ok) {
          const { records } = await response.json()
          result = await project(records, new Set(batch.map(([id]) => id)))
        }
      } catch { /* ordinary sync and timed retry remain available */ }
      for (const [id, resolve] of batch) resolve(result.has(id) ? save(result.get(id)) : null)
    }
  } finally {
    flushing = false
    if (queue.size) schedule()
  }
}

function load(id) {
  if (memory.has(id)) return Promise.resolve(memory.get(id))
  if (pending.has(id)) return pending.get(id)
  const request = (async () => {
    const cached = await gitStore.get('feed-evidence:' + id).catch(() => null)
    if (cached) {
      const verified = await project(cached, new Set([id]))
      if (verified.has(id)) return save(verified.get(id))
    }
    return new Promise(resolve => {
      queue.set(id, resolve)
      schedule()
    })
  })().finally(() => pending.delete(id))
  pending.set(id, request)
  return request
}

// Only mounted visible/overscan cards missing a signed summary request
// dependencies. Batch them together, and stop retrying when unmounted or
// ordinary local sync supplies the summary.
export function useGitFeedSummary(post, enabled) {
  const [recovered, setRecovered] = useState(null)
  useEffect(() => {
    if (!enabled || post.gitSummary || gitCardType(post.parsed) !== 'Git push') return
    let canceled = false, retry, attempt = 0
    async function recover() {
      const result = await load(post.id).catch(() => null)
      if (canceled) return
      if (result) setRecovered(result)
      else if (attempt < 2) retry = setTimeout(recover, [5000, 20000][attempt++])
    }
    void recover()
    return () => { canceled = true; clearTimeout(retry) }
  }, [enabled, post.id, post.gitSummary, post.parsed.type])
  const missing = enabled ? missingGitSubject(post) : null
  const { repo, commit } = missing || {}
  const [found, setFound] = useState(null)
  useEffect(() => {
    if (!commit) return
    let canceled = false, retry, attempt = 0
    async function lookup() {
      const subject = await subjectOf(repo, commit)
      if (canceled) return
      if (subject) setFound({ commit, subject })
      else if (attempt < 2) retry = setTimeout(lookup, [20000, 60000][attempt++])
    }
    void lookup()
    return () => { canceled = true; clearTimeout(retry) }
  }, [repo, commit])
  if (commit && found?.commit === commit) return withGitSubject(post, commit, found.subject)
  return post.gitSummary || recovered?.id !== post.id ? post : { ...post, gitSummary: recovered.gitSummary, gitBase: recovered.gitBase ?? post.gitBase, gitRepoName: recovered.gitRepoName }
}
