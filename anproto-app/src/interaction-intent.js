import { socialTarget } from './messages.js'

const actions = new Set(['signin', 'message', 'follow', 'reply', 'react', 'repost', 'quote'])

// Public share links enter either the normal app at / or an author site's /app.
export function interactionIntent(search, hash) {
  const action = new URLSearchParams(search).get('interact')
  if (!actions.has(action)) return null
  const target = socialTarget(hash)
  if (action === 'message' && target?.legacy !== 'author') return null
  const id = target?.id || null
  return action === 'signin' || id ? { action, id } : null
}
