// Prepare from the repository gateway, then send the exact writer-signed
// Git record only after explicit review. Do not use the social outbox,
// which would overwrite the Git predecessor with an author-chain head.
const hash = /^[A-Za-z0-9+/]{43}=$/
const repoHash = /^[A-Za-z0-9_-]{43}$/
const commit = /^[0-9a-f]{40}$/
export function normalizeProposal(value) {
  const id = value.trim().replace(/-/g, '+').replace(/_/g, '/') + (value.trim().length === 43 ? '=' : '')
  if (!hash.test(id)) throw Error('Paste the merge proposal ID.')
  return id
}

export function canAccept(repository, identity) {
  return Boolean(identity && (identity === repository.owner || repository.writers?.includes(identity)))
}

export function checkAcceptanceFields(fields, repository, identity, proposal) {
  if (!canAccept(repository, identity) || fields?.anbot !== 1 || fields.type !== 'git-update' ||
    fields.repo?.format !== 'anproto' || fields.repo.id !== repository.recordId ||
    fields.ref !== repository.ref || fields.previous !== repository.updateId ||
    (fields.policy ?? null) !== (repository.policyId ?? null) || fields.proposal !== proposal ||
    fields.objectFormat !== 'sha1' || !commit.test(fields.commit) ||
    fields.bundle?.format !== 'andfs-v1' || !repoHash.test(fields.bundle.id)) {
    throw Error('Proposal or repository head changed. Refresh before accepting.')
  }
  // Keep only the defined fields, never copy arbitrary gateway metadata.
  return {
    anbot: 1, type: 'git-update', repo: { format: 'anproto', id: fields.repo.id },
    ref: fields.ref, objectFormat: 'sha1', commit: fields.commit,
    bundle: { format: 'andfs-v1', id: fields.bundle.id },
    previous: fields.previous, proposal,
    ...(fields.policy ? { policy: fields.policy } : {})
  }
}
function endpoint(repository) {
  if (!repoHash.test(repository.id)) throw Error('Invalid repository hash.')
  return '/api/git/' + repository.id + '/accept-proposal'
}
async function readResult(response) {
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(Error(result.error || 'Merge gateway unavailable (' + response.status + ')'), { status: response.status })
  return result
}
export async function prepareAcceptance({ repository, identity, proposal, fetchImpl = fetch }) {
  const id = normalizeProposal(proposal)
  const url = endpoint(repository) + '?proposal=' + encodeURIComponent(id)
  const { owner, fields } = await readResult(await fetchImpl(url, { cache: 'no-store' }))
  if (owner !== repository.owner || !canAccept(repository, identity)) throw Error('Only the owner or a writer for this ref can accept.')
  return checkAcceptanceFields(fields, repository, identity, id)
}
export async function sendAcceptance({ repository, identity, fields, store, sign, verify, fetchImpl = fetch }) {
  fields = checkAcceptanceFields(fields, repository, identity, fields.proposal)
  const key = 'git-accept:' + repository.id + ':' + fields.proposal
  let record = await store.get(key)
  if (record) {
    const saved = await verify(record)
    const verifiedFields = checkAcceptanceFields(saved.parsed, repository, identity, fields.proposal)
    if (saved.author !== identity || JSON.stringify(verifiedFields) !== JSON.stringify(fields)) {
      throw Error('Pending acceptance differs from this proposal.')
    }
  } else {
    record = await sign(fields)
    await store.set(key, record)
  }
  const result = await readResult(await fetchImpl(endpoint(repository), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: record.id, signature: record.signature, content: record.content }),
  }))
  if (result.id !== record.id || result.status !== 'published') throw Error('Gateway did not confirm the exact acceptance.')
  await store.delete(key)
  return result
}
