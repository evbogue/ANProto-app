import { documentRevisions } from '../../shared/client/document-revisions.js'
import { filters } from './post-activity.js'
import { isOperation, indexInteraction, summarize } from '../../shared/client/interactions.js'
import { isMessageHash } from '../../shared/client/protocol.js'

export const shortPublicKey = key => key.slice(0, 8) + '…' + key.slice(-5)
export const socialHref = id => '#' + id
// Permalink anchors carry the public share path (/webID) so copying the
// link gives crawlers a server-rendered page with the post text in its
// Open Graph tags. A fragment (#id) is never sent to the server, so
// previews of fragment links only ever show the generic site card.
// Normal clicks are intercepted in useHash and stay in the app.
const shareOrigin = typeof document !== 'undefined'
  && document.querySelector('meta[name="public-share-origin"]')?.content
export const permalinkHref = id => shareOrigin
  ? new URL('/' + id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), shareOrigin).href
  : socialHref(id)
export const permalinkID = pathname => {
  const match = /^\/([\w-]{43})$/.exec(pathname)
  return match ? match[1].replace(/-/g, '+').replace(/_/g, '/') + '=' : null
}
export const authorHref = id => '#author/' + encodeURIComponent(id)
export const replyParentId = post => [post.parsed.replyHash, post.parsed.reply].find(isMessageHash)

export function socialTarget(hash) {
  // Recognize links from earlier preview builds as well as ANProto App's bare IDs.
  const [, legacy, value] = /^(author|message|post)\/(.*)$/.exec(hash) || []
  let id
  try { id = decodeURIComponent(legacy ? value : hash) }
  catch { return legacy ? { id: null } : null }
  if (!isMessageHash(id)) return legacy ? { id: null } : null
  return { id, legacy }
}

export function searchQuery(hash) {
  if (!hash.startsWith('?')) return null
  const query = hash.slice(1)
  try { return decodeURIComponent(query) } catch { return query }
}

export function socialRoute(hash, messages, authors, identity) {
  if (hash === 'activity' || hash.startsWith('activity/')) {
    const filter = filters.find(label => label.toLowerCase() === hash.slice(9)) || 'All'
    return { kind: 'activity', filter }
  }
  const query = searchQuery(hash)
  if (query !== null) return { kind: 'search', query }
  const target = socialTarget(hash)
  if (!target) return null
  const { id, legacy } = target
  if (!id) return { kind: 'unknown', id: null }
  if (legacy === 'author') return { kind: 'author', id }
  if (legacy || messages.byId.has(id)) return { kind: 'message', id }
  if (id === identity || authors.has(id)) return { kind: 'author', id }
  return { kind: 'unknown', id }
}

export function authorName(post) {
  const name = post.parsed.type !== 'git-repo' && typeof post.parsed.name === 'string' && post.parsed.name.trim()
  return name || post.author.slice(0, 12)
}

export function indexMessages(records, excluded) {
  const events = new Map()
  for (const row of records) {
    if (isOperation(row.parsed) || row.parsed.type === 'quote') indexInteraction(events, row)
  }
  const activity = new Map([...events].map(([id, group]) => [id, summarize(group, excluded)]))
  records = records.filter(row => !isOperation(row.parsed))
  const posts = records.filter(post => !post.parsed.edit)
  const byId = new Map(posts.map(post => [post.id, post]))
  const byAuthor = new Map()
  const replies = new Map()
  const edits = new Map()
  const documents = new Map()
  function add(index, id, record) {
    if (!index.has(id)) index.set(id, [])
    index.get(id).push(record)
  }

  for (const post of posts) {
    add(byAuthor, post.author, post)
    if (post.parsed.writers !== undefined) edits.set(post.id, [])
  }
  for (const post of records) {
    const original = byId.get(post.parsed.edit)
    if (original) {
      add(edits, original.id, post)
    }
    const parent = replyParentId(post)
    if (!post.parsed.edit && parent) add(replies, parent, post)
  }
  for (const [id, candidates] of edits) {
    const document = documentRevisions(byId.get(id), candidates)
    documents.set(id, document)
    edits.set(id, document.versions)
  }
  return { posts, byId, byAuthor, edits, documents, replies, activity }
}

export function collectThread(target, byId, expanded, repliesFor, concealed) {
  const path = new Set([target.id])
  const pathChild = new Map()
  let root = target
  let boundaryId
  while (!concealed(root)) {
    const id = replyParentId(root)
    if (!id || path.has(id)) break
    const parent = byId.get(id)
    if (!parent || concealed(parent)) {
      boundaryId = id
      break
    }
    pathChild.set(id, root.id)
    path.add(id)
    root = parent
  }

  const rows = []
  const seen = new Set([boundaryId])
  const stack = [{ post: root, depth: boundaryId ? 1 : 0 }]
  while (stack.length) {
    const row = stack.pop()
    if (seen.has(row.post.id)) continue
    seen.add(row.post.id)
    rows.push(row)
    if (concealed(row.post) || !(path.has(row.post.id) || expanded.has(row.post.id))) continue
    const replies = repliesFor(row.post)
    const next = pathChild.get(row.post.id)
    for (const post of replies) {
      if (post.id !== next) stack.push({ post, depth: row.depth + 1 })
    }
    if (next) stack.push({ post: byId.get(next), depth: row.depth + 1 })
  }
  return { rows, path, boundaryId }
}
