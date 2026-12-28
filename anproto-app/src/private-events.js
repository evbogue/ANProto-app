import { validEmoji } from '../../shared/client/interactions.js'

// `at` is the sender's own clock. Order always comes from the relay position.
export function newThread(owner) {
  return { owner, roles: {}, messages: [], draft: null, suggestions: [], conflicts: [], reactions: [] }
}

export function applyEvent(thread, author, event, id) {
  const owner = thread.owner === author
  const role = owner ? 'owner' : thread.roles[author]
  if (!role || !event || typeof event !== 'object') return false
  const edit = owner || role === 'editor'
  const at = Number.isSafeInteger(event.at) && event.at > 0 ? event.at : null
  const validText = typeof event.text === 'string' && event.text.length <= 16000
  if (
    event.type === 'role' &&
    owner &&
    /^[A-Za-z0-9+/]{43}=$/.test(event.author) &&
    event.author !== author
  ) {
    if (['member', 'editor'].includes(event.role)) thread.roles[event.author] = event.role
    else if (event.role === null) delete thread.roles[event.author]
    else return false
  } else if (event.type === 'message' && validText && event.text.trim()) {
    thread.messages.push({ id, author, text: event.text, reply: event.reply || null, at })
  } else if (
    event.type === 'reaction' && validEmoji(event.emoji) && typeof event.active === 'boolean' &&
    thread.messages.some((message) => message.id === event.target)
  ) {
    const { target, emoji } = event
    thread.reactions = (thread.reactions || []).filter(
      (item) => item.target !== target || item.author !== author || item.emoji !== emoji,
    )
    if (event.active) thread.reactions.push({ id, target, author, emoji, at })
  } else if (event.type === 'suggest' && validText && thread.draft) {
    thread.suggestions.push({ id, author, text: event.text, base: event.base })
  } else if (event.type === 'dismiss' && edit) {
    thread.suggestions = thread.suggestions.filter((item) => item.id !== event.suggestion)
  } else if (event.type === 'discard' && edit) {
    thread.conflicts = thread.conflicts.filter((item) => item.id !== event.conflict)
  } else if (event.type === 'save' && edit && validText) {
    if (event.base !== (thread.draft?.id ?? thread.base ?? null)) {
      thread.conflicts.push({ id, author, text: event.text })
    } else {
      thread.draft = { id, author, text: event.text, at }
      thread.suggestions = thread.suggestions.filter((item) => item.id !== event.suggestion)
      thread.conflicts = thread.conflicts.filter((item) => item.id !== event.conflict)
    }
  } else if (event.type === 'snapshot' && owner && validText && typeof event.revision === 'string') {
    if (!thread.draft) thread.draft = { id: event.revision, author, text: event.text, at }
  } else return false
  return true
}
