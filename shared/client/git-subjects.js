// Direct pushes sign only a commit hash. Its message lives in the repository,
// so read it from the commit log. One log page covers a repository's recent
// pushes, so cards of the same repository share a single request.
import { gitCardLinks, gitCardType } from './git-feed.js'

const maxSubjects = 2000
const retryAfter = 15000

// read(repo, commit) resolves to the log entries starting at that commit.
export function createGitSubjects(read, now = Date.now) {
  const subjects = new Map()
  const reading = new Map()
  const failed = new Map()

  async function readLog(repo, commit) {
    const commits = await read(repo, commit)
    if (!Array.isArray(commits)) throw Error('Invalid commit log')
    for (const { hash, subject } of commits) {
      if (!/^[a-f0-9]{40}$/.test(hash) || typeof subject !== 'string') continue
      subjects.delete(hash)
      subjects.set(hash, subject)
    }
    while (subjects.size > maxSubjects) subjects.delete(subjects.keys().next().value)
  }

  return async function subjectOf(repo, commit) {
    while (!subjects.has(commit)) {
      const shared = reading.get(repo)
      if (shared) {
        await shared
        continue
      }
      const key = repo + commit
      if (now() - failed.get(key) < retryAfter) return null
      failed.delete(key)
      const request = readLog(repo, commit).catch(() => {}).then(() => {
        if (!subjects.has(commit)) failed.set(key, now())
        if (failed.size > maxSubjects) failed.delete(failed.keys().next().value)
        reading.delete(repo)
      })
      reading.set(repo, request)
      await request
    }
    return subjects.get(commit)
  }
}

// The commit whose message a card still needs, if any. A "Git push" has a
// signed receipt with its own recovery path.
export function missingGitSubject(post) {
  if (post.gitSummary || !['Published revision', 'Repository'].includes(gitCardType(post.parsed))) return null
  const links = gitCardLinks(post)
  return links?.commit ? { repo: links.repo, commit: links.commit } : null
}

export function withGitSubject(post, commit, subject) {
  return subject ? { ...post, gitSummary: { recent: [{ hash: commit, subject }], count: 1 } } : post
}
