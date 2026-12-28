import { isMessageHash } from '../../shared/client/protocol.js'

// Posts this reader agreed to delete. Every reader and store checks this list,
// so another peer cannot bring a deleted post back.
export const deletedPostsKey = 'wiredove-shadcn:deleted-posts'
const keptPostsKey = 'wiredove-shadcn:kept-posts'

function read(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) || '[]').filter(isMessageHash)) }
  catch { return new Set() }
}

let deleted
export const deletedPosts = () => deleted ??= read(deletedPostsKey)
export const isDeletedPost = id => deletedPosts().has(id)
export const forgetCachedList = () => { deleted = undefined }

export function rememberDeleted(ids) {
  const next = new Set([...read(deletedPostsKey), ...ids])
  localStorage.setItem(deletedPostsKey, JSON.stringify([...next]))
  deleted = next
}

export const keptPosts = () => read(keptPostsKey)
export const rememberKept = ids =>
  localStorage.setItem(keptPostsKey, JSON.stringify([...new Set([...keptPosts(), ...ids])]))
