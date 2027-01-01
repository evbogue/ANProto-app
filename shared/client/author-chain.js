import { isMessageHash } from './protocol.js'

// Called after envelope verification. Never use the repository predecessor
// as the writer's previous message. Older updates may lack an author link.
export function isGitAuthorUpdate(parsed) {
  if (parsed?.type !== 'git-update' || parsed.anbot !== 1 ||
      parsed.repo?.format !== 'anproto' || !isMessageHash(parsed.repo.id) ||
      parsed.objectFormat !== 'sha1' || !/^[a-f0-9]{40}$/.test(parsed.commit) ||
      typeof parsed.ref !== 'string' || !parsed.ref.startsWith('refs/heads/') ||
      !/^[A-Za-z0-9_-]{43}$/.test(parsed.bundle?.id) ||
      (parsed.authorPrevious !== undefined && !isMessageHash(parsed.authorPrevious))) return false
  if (parsed.bundle.format === 'andfs-v1') return parsed.bundle.baseCommit === undefined
  return parsed.bundle.format === 'andfs-git-increment-v1' && isMessageHash(parsed.previous) &&
    /^[a-f0-9]{40}$/.test(parsed.bundle.baseCommit) && parsed.bundle.baseCommit !== parsed.commit
}
