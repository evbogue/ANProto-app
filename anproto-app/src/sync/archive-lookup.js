import { isMessageHash } from '../../../shared/client/protocol.js'
import { replyParentId } from '../messages.js'

const lookupSize = 32

// Index keys contain only routing hints. The signed archive still supplies
// every record, and the archive reader verifies it before publishing.
export function createArchiveLookup(store) {
  function entries(post) {
    const { author, id, timestamp, parsed } = post
    const keys = [['author', author, -timestamp, id]]
    const parent = replyParentId(post)
    if (parent) keys.push(['reply', parent, -timestamp, id])
    if (isMessageHash(parsed.edit)) keys.push(['edit', parsed.edit, -timestamp, id])
    return [[id, { id, signature: post.signature, content: post.content, lookupVersion: 1 }],
      ...keys.map(key => [key, true])]
  }

  return {
    entries,
    write: proof => store.setMany(entries(proof)),
    async ids(kind, id, limit = lookupSize) {
      const range = IDBKeyRange.bound([kind, id], [kind, id, []])
      const keys = await store.keys(range, Number.isFinite(limit) ? limit : undefined).catch(() => [])
      return keys.map(key => key[3]).filter(isMessageHash)
    },
    async save(entries) {
      if (entries.length) await store.setMany(entries)
    },
  }
}
