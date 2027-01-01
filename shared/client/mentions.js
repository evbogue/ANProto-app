import { marked } from '../vendor/marked/marked.esm.js'
import { isMessageHash } from './protocol.js'

// Portable mentions are ordinary Markdown profile links, signed with the post.
// Resolve the public key, never the display name.
export function mentionKey(href) {
  if (typeof href !== 'string' || !href.startsWith('#author/')) return null
  try {
    const key = decodeURIComponent(href.slice(8))
    return isMessageHash(key) ? key : null
  } catch { return null }
}

export function mentionKeys(body) {
  if (typeof body !== 'string' || !body.includes('#author/')) return []
  const keys = new Set()
  marked.walkTokens(marked.lexer(body, { gfm: true }), token => {
    if (token.type !== 'link' || !token.text?.startsWith('@')) return
    const key = mentionKey(token.href)
    if (key) keys.add(key)
  })
  return [...keys]
}
