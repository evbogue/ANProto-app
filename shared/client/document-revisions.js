import { isMessageHash } from './protocol.js'

export const writerLimit = 32
export const validWriters = (writers, owner) => Array.isArray(writers) &&
  writers.length <= writerLimit && new Set(writers).size === writers.length &&
  writers.every(key => isMessageHash(key) && key !== owner)

export function canEditDocument(post, policy, author) {
  return Boolean(author && (author === post.author || policy?.parsed.writers.includes(author)))
}

const newestFirst = (a, b) => b.timestamp - a.timestamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function documentRevisions(post, candidates = [], isRevisionId = isMessageHash) {
  const initialPolicy = validWriters(post.parsed.writers, post.author) ? post : undefined
  const records = new Map(candidates.filter(row => row.parsed.edit === post.id &&
    row.timestamp >= post.timestamp && typeof row.parsed.body === 'string' && row.parsed.body.trim())
    .map(row => [row.id, row]))
  const parents = new Map()
  const policies = initialPolicy ? [initialPolicy] : []
  const supersededPolicies = new Set()
  const children = new Map()
  const ready = [post.id]
  for (const row of records.values()) {
    const { editBase, writerGrant, writers } = row.parsed
    if (writers !== undefined && (row.author !== post.author || !validWriters(writers, post.author))) continue
    if (editBase === undefined && (writers !== undefined || writerGrant !== undefined)) continue
    if (writerGrant !== undefined && !isRevisionId(writerGrant)) continue
    if (editBase !== undefined && !isRevisionId(editBase)) continue
    const base = editBase ?? post.id
    if (!children.has(base)) children.set(base, [])
    children.get(base).push(row)
  }
  const grants = new Map([[post.id, initialPolicy]])
  // Walk from the original so missing parents and cycles cannot authorize saves.
  for (const base of ready) {
    for (const row of children.get(base) || []) {
      const { editBase, writerGrant, writers } = row.parsed
      const grant = editBase === undefined ? undefined : grants.get(base)
      if (writerGrant !== (grant?.id) && editBase !== undefined) continue
      if (!canEditDocument(post, grant, row.author)) continue
      parents.set(row.id, base)
      grants.set(row.id, writers === undefined ? grant : row)
      if (writers !== undefined) {
        policies.push(row)
        if (grant) supersededPolicies.add(grant.id)
      }
      ready.push(row.id)
    }
  }
  const policy = policies.sort(newestFirst).find(row => !supersededPolicies.has(row.id))
  const versions = ready.slice(1).map(id => records.get(id)).sort(newestFirst)
  const superseded = new Set([...parents.values()])
  // A policy change carries its base forward. Saves on older branches stay
  // in history, while the current policy and its descendants supply the body.
  const eligible = policy ? versions.filter(row => grants.get(row.id) === policy) : versions
  const eligibleParents = new Set(eligible.map(row => parents.get(row.id)))
  const current = eligible.find(row => !eligibleParents.has(row.id))
  // A permission change can carry the current text without editing it.
  let textRevision = current
  while (textRevision?.parsed.writers !== undefined) {
    const base = records.get(parents.get(textRevision.id)) || post
    if (textRevision.parsed.body !== base.parsed.body) break
    textRevision = base === post ? undefined : base
  }
  const conflicts = new Set(versions.filter(row => row.id !== current?.id && !superseded.has(row.id) &&
    (policy || row.parsed.editBase !== undefined)).map(row => row.id))
  // Writer grants express permission, not authorship. Follow the accepted
  // revision's ancestry and credit only signed edits that changed its text.
  // Retain contributors after revocation; don't credit no-ops or other branches.
  function contributorsFor(version = current?.id || post.id) {
    const contributors = new Set()
    while (parents.has(version)) {
      const row = records.get(version)
      const parent = parents.get(version)
      const base = parent === post.id ? post : records.get(parent)
      if (row.author !== post.author && row.parsed.body !== base.parsed.body) contributors.add(row.author)
      version = parent
    }
    return [...contributors].reverse()
  }
  return { policy, current, textRevision, conflicts, contributors: contributorsFor(), contributorsFor,
    versions: current ? [current, ...versions.filter(row => row !== current)] : [] }
}
