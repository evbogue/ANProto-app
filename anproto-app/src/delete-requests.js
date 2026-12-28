import { isMessageHash } from '../../shared/client/protocol.js'
import { isDeletedPost, keptPosts, rememberDeleted } from './deleted-posts.js'
import { bundlePeerOrigins } from './peer-connections'
import { peerRecordCache } from './peer-sync'
import { feedStores, hostedPreview, openIdentity, protocol, readPublicIdentity } from './social'

const recordStores = [peerRecordCache, ...feedStores]

async function readRequests(origin) {
  const response = await fetch(new URL('/delete-requests', origin), {
    cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) return []
  const { version, requests } = await response.json()
  if (version !== 1 || !Array.isArray(requests)) return []
  return requests.slice(0, 32).filter(request => typeof request?.reason === 'string' && Array.isArray(request.ids))
    .map(({ reason, ids }) => ({ relay: new URL(origin).host, reason: reason.slice(0, 500),
      ids: [...new Set(ids.slice(0, 100).filter(isMessageHash))] }))
}

async function readHeldPost(id) {
  const apds = await openIdentity(hostedPreview)
  const signature = await apds.get(id)
  const proof = signature && await protocol.open(signature).catch(() => null)
  const copies = [proof && { signature, content: await apds.get(proof.contentHash) }]
  for (const store of recordStores) copies.push(await store.get(id).catch(() => null))
  for (const copy of copies) {
    const post = copy && await protocol.verify(copy.signature, copy.content, { maxBytes: 2 * 1024 * 1024 }).catch(() => null)
    if (post?.id === id) return post
  }
}

// The first request that names posts held here and not yet decided on.
// A relay can never ask readers to delete their own posts.
export async function findDeleteRequest() {
  const kept = keptPosts()
  const own = await readPublicIdentity()
  const answers = await Promise.all(bundlePeerOrigins().map(origin => readRequests(origin).catch(() => [])))
  for (const { relay, reason, ids } of answers.flat()) {
    const posts = []
    for (const id of ids) {
      if (kept.has(id) || isDeletedPost(id)) continue
      const post = await readHeldPost(id)
      if (post && post.author !== own) posts.push(post)
    }
    if (posts.length) return { relay, reason, posts }
  }
  return null
}

// Derived index keys end with the record ID; snapshots embed whole records.
async function removeFrom(store, ids) {
  const keep = records => records.filter(record => !ids.has(record?.id))
  for (const [key, value] of await store.entries()) {
    if (ids.has(Array.isArray(key) ? key.at(-1) : key)) await store.delete(key)
    else if (Array.isArray(value) && value.some(record => ids.has(record?.id))) await store.set(key, keep(value))
    else if (Array.isArray(value?.posts) && value.posts.some(record => ids.has(record?.id))) {
      await store.set(key, { ...value, posts: keep(value.posts) })
    }
  }
}

export async function deletePosts(list) {
  const ids = new Set(list)
  // Refuse new copies before removing the stored ones.
  rememberDeleted(ids)
  const apds = await openIdentity(hostedPreview)
  await apds.forget(ids)
  for (const store of recordStores) await removeFrom(store, ids)
}
