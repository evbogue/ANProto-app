import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
import { isMessageHash } from '../../shared/client/protocol.js'
import { gitHref } from './git-route.js'

export const gitStore = createBrowserStore('wiredove-shadcn-peer-records-git')

// The original signed repository record remains valid under its existing ID.
export function gitRepositoryDisplayName(repo, signedName) {
  return repo === 'KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo' ? 'ANProto-App' : signedName
}

export function gitCardType(parsed) {
  if (parsed?.anbot !== 1) return null
  if (parsed.type === 'git-repo' && typeof parsed.name === 'string' && parsed.name.trim()) return 'Repository'
  const push = parsed.type === 'git-push'
  const update = parsed.type === 'git-update' && parsed.repo?.format === 'anproto'
  const repoId = push ? parsed.repoId : parsed.repo?.id
  if ((!push && !update) || !isMessageHash(repoId) || !/^[a-f0-9]{40}$/.test(parsed.commit)
    || typeof parsed.ref !== 'string' || !parsed.ref.startsWith('refs/heads/')) return null
  if (push) return 'Git push'
  return parsed.pushId ? null : 'Published revision'
}

function gitAnnouncement({ parsed }) {
  if (parsed.type || typeof parsed.body !== 'string') return null
  const [header, ...lines] = parsed.body.trim().split(/\r?\n/)
  const match = /^Pushed \[([a-f0-9]{7})\]\((?:https:\/\/anproto\.com\/)?#workspace\/git\/([A-Za-z0-9_-]{43})\/commit\?rev=([a-f0-9]{40})\) to `((?:\\`|[^`\\])+)`\.$/.exec(header)
  if (!match) return null
  const [, short, repo, commit, branch] = match
  if (!commit.startsWith(short) || (lines.length && (lines[0] !== '' || lines.length !== 2))) return null
  return {
    id: repo.replace(/-/g, '+').replace(/_/g, '/') + '=',
    commit,
    ref: 'refs/heads/' + branch.replace(/\\`/g, '`'),
    subject: lines[1]?.replace(/\\([\\`*_[\]<>])/g, '$1'),
  }
}

export function gitRepositoryId({ id, parsed }) {
  switch (parsed.type) {
    case 'git-repo': return id
    case 'git-push': return parsed.repoId
    case 'git-update': return parsed.repo?.id
    default: return gitAnnouncement({ parsed })?.id
  }
}

export function gitCardLinks(post) {
  const { parsed } = post
  const announcement = gitAnnouncement(post)
  const id = announcement?.id || (gitCardType(parsed) && gitRepositoryId(post))
  if (!id) return null
  const commit = announcement?.commit || post.gitCommit || (parsed.type === 'git-repo' ? null : parsed.commit)
  const repo = id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return {
    id,
    repo,
    commit,
    ref: announcement?.ref || (commit ? parsed.ref : post.gitRef),
    subject: announcement?.subject,
    repository: gitHref({ repo, kind: 'overview' }),
    revision: commit && gitHref({ repo, kind: 'commit', rev: commit }),
    comparison: post.gitBase && gitHref({ repo, kind: 'compare', base: post.gitBase, head: commit }),
  }
}

export function withGitActivity(records) {
  const posts = new Map([...records.values()].filter(post => gitCardType(post.parsed)).map(post => [post.id, post]))
  const updates = new Map([...records].filter(([, { parsed }]) =>
    parsed.type === 'git-update' && parsed.repo?.format === 'anproto'
    && gitCardType({ ...parsed, pushId: null }) === 'Published revision'
    && gitCardType(records.get(parsed.repo.id)?.parsed) === 'Repository'))
  const superseded = new Set()
  const availableSuperseded = new Set()
  for (const [id, update] of updates) {
    const { repo, previous, ref, commit, pushId } = update.parsed
    const base = updates.get(previous)?.parsed
    const sameBranch = base?.repo.id === repo.id && base.ref === ref
    if (sameBranch) superseded.add(previous)
    if (sameBranch && update.gitAvailable) availableSuperseded.add(previous)
    const receipt = records.get(pushId)
    const push = receipt?.push
    if (receipt?.author === update.author && push?.parsed.repoId === repo.id
      && push.parsed.ref === ref && push.parsed.commit === commit) {
      posts.set(push.id, { ...push, gitBase: sameBranch && previous !== id ? base.commit : undefined })
    }
  }
  const groups = new Map()
  for (const [id, update] of updates) {
    const key = update.parsed.repo.id + '\0' + update.parsed.ref
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ id, ...update })
  }
  for (const updatesForRef of groups.values()) {
    const tips = updatesForRef.filter(({ id }) => !superseded.has(id))
    const current = updatesForRef.filter(({ id, gitAvailable }) => gitAvailable && !availableSuperseded.has(id))
    if (!tips.length && !current.length) continue
    const representative = tips.at(-1) || current.at(-1)
    const { repo: { id: repoId }, ref } = representative.parsed
    const repo = posts.get(repoId)
    if (!repo) continue
    const served = current.at(-1)
    posts.set(repo.id, { ...repo, gitRef: ref,
      ...(served ? { gitCommit: served.parsed.commit } : {}),
      gitPending: tips.some(update => !update.gitAvailable) })
  }
  return [...posts.values()]
}
