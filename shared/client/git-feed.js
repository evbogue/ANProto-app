import { isMessageHash } from './protocol.js'
import { workspaceGitHref } from './runtime/workspace-git.js'

const gitHref = request => workspaceGitHref(request).replace('#workspace/', '#')
const validCommit = hash => typeof hash === 'string' && /^[a-f0-9]{40}$/.test(hash)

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
  if ((!push && !update) || !isMessageHash(repoId) || !validCommit(parsed.commit)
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
  // A summary is an attributed receipt, not a Git checkout or a grant.
  // Only attach one when the receipt signer is the repo owner or is named
  // in the owner-signed writer policy referenced by the matching update.
  function receiptAuthority(update) {
    const { repo, ref, policy } = update.parsed
    const repository = records.get(repo.id)
    if (update.author === repository.author) return { repository }
    const grant = records.get(policy)
    if (grant?.author === repository.author && grant.parsed.type === 'git-writers' &&
        grant.parsed.repo?.id === repo.id && grant.parsed.ref === ref &&
        Array.isArray(grant.parsed.writers) && grant.parsed.writers.includes(update.author)) return { repository, grant }
    return null
  }
  const superseded = new Set()
  const availableSuperseded = new Set()
  for (const [id, update] of updates) {
    const { repo, previous, ref, commit, pushId } = update.parsed
    const base = updates.get(previous)?.parsed
    const sameBranch = base?.repo?.id === repo.id && base.ref === ref
    if (sameBranch) superseded.add(previous)
    if (sameBranch && update.gitAvailable) availableSuperseded.add(previous)
    const receipt = records.get(pushId)
    const push = receipt?.push
    const authority = receiptAuthority(update)
    if (authority && receipt?.author === update.author && push?.parsed.repoId === repo.id
      && push.parsed.ref === ref && push.parsed.commit === commit) {
      posts.set(push.id, { ...push, gitEvidence: [receipt, update, authority.repository, authority.grant].filter(Boolean), gitBase: sameBranch && previous !== id ? base.commit : undefined })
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

// The outer receipt and update are already signature-verified by the
// transport. Verify the embedded announcement independently, including ID.
export async function acceptGitFeedRecord(records, post, verify) {
  if (post?.parsed?.anbot !== 1) return false
  const { parsed } = post
  if (gitCardType(parsed) || parsed.type === 'git-update' || parsed.type === 'git-writers') {
    records.set(post.id, post)
    return true
  }
  if (parsed.type !== 'git-push-receipt' || parsed.repo?.format !== 'anproto' ||
      !isMessageHash(parsed.repo.id)) return false
  const { announcement, count, commits } = parsed
  if (!announcement || !Number.isSafeInteger(count) || count < 1 ||
      !Array.isArray(commits) || commits.length !== Math.min(count, 20) ||
      commits.some(item => !validCommit(item?.hash) || typeof item.subject !== 'string') ||
      new Set(commits.map(item => item.hash)).size !== commits.length) return false
  const push = await verify(announcement.signature, announcement.content).catch(() => null)
  if (!push || push.id !== announcement.id || gitCardType(push.parsed) !== 'Git push' ||
      push.parsed.repoId !== parsed.repo.id ||
      !commits.some(item => item.hash === push.parsed.commit)) return false
  const recent = commits.map(({ hash, subject }) => ({ hash, subject }))
  records.set(post.id, { ...post, push: { ...push, gitSummary: { recent, count } } })
  return true
}

// A missing summary is a neutral link, not a duplicate synthetic commit
// message. Never open a repository merely to render a feed card.
export function gitFeedRows(post, links) {
  if (!links?.commit) return { commits: [], count: 0 }
  const { commit, subject } = links
  const summary = post.gitSummary
  const recent = summary?.recent || []
  const title = recent.find(item => item.hash === commit)?.subject || subject
  const line = text => typeof text === 'string' ? text.split(/\r?\n/, 1)[0].trim() : ''
  const commits = [{ hash: commit, subject: line(title) },
    ...recent.filter(item => item.hash !== commit).map(item => ({ hash: item.hash, subject: line(item.subject) }))]
  return { commits, count: Math.max(summary?.count || 0, commits.length) }
}

// Adjacent pushes by one author to the same repository and branch form
// one visual burst in feed lists. Each push keeps its own row, permalink,
// and reactions; grouping only joins the containers. Returns a map from
// post id to { first, last } for runs of two or more.
export function gitPushGroups(posts) {
  const keyOf = post => {
    if (!post || gitCardType(post.parsed) === 'Repository') return null
    const links = gitCardLinks(post)
    return links?.commit ? post.author + '\0' + links.id + '\0' + (links.ref || '') : null
  }
  const groups = new Map()
  let run = []
  const flush = () => {
    if (run.length > 1) run.forEach((post, index) =>
      groups.set(post.id, { first: index === 0, last: index === run.length - 1 }))
    run = []
  }
  for (const post of posts) {
    const key = keyOf(post)
    if (key && run.length && keyOf(run[0]) === key) run.push(post)
    else { flush(); if (key) run = [post] }
  }
  flush()
  return groups
}
