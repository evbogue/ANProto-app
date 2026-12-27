// Only reuse verification for byte-for-byte identical envelopes in this session.
export function cacheRecordVerification(verify, { maxEntries = 1024, maxBytes = 8 * 1024 * 1024, now = Date.now } = {}) {
  const entries = new Map()
  const encoder = new TextEncoder()
  let retainedBytes = 0

  return async (signature, content, options = {}) => {
    if (typeof signature !== 'string' || signature.length !== 208 || typeof content !== 'string') {
      return verify(signature, content, options)
    }
    const existing = entries.get(signature)
    const match = existing?.content === content
    const size = match ? existing.size : encoder.encode(content).length
    if (size > (options.maxBytes ?? 65536)) throw Error('Post exceeds size limit')

    if (!match) {
      // A conflicting body must verify independently and cannot evict a valid
      // cached envelope. The cache budget counts signed input bytes.
      if (existing || size + signature.length > maxBytes) return verify(signature, content, options)
      const entry = { content, size, result: verify(signature, content, options) }
      entries.set(signature, entry)
      retainedBytes += size + signature.length
      while (entries.size > maxEntries || retainedBytes > maxBytes) {
        const [oldest, removed] = entries.entries().next().value
        entries.delete(oldest)
        retainedBytes -= removed.size + oldest.length
      }
      try {
        return structuredClone(await entry.result)
      } catch (error) {
        if (entries.get(signature) === entry) {
          entries.delete(signature)
          retainedBytes -= size + signature.length
        }
        throw error
      }
    }

    entries.delete(signature)
    entries.set(signature, existing)
    const post = await existing.result
    if (post.timestamp > now() + 300000) throw Error('Post timestamp is in the future')
    return structuredClone(post)
  }
}
