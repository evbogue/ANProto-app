const prefix = 'wiredove-shadcn:private-input:'
export const privateComposerChanged = 'private-composer-changed'
const keyFor = (author, id) => prefix + author + ':' + id

export function readPrivateComposer(author, id) {
  const key = keyFor(author, id)
  try {
    return JSON.parse(localStorage.getItem(key) ?? sessionStorage.getItem(key)) || {}
  } catch {
    return {}
  }
}

export function savePrivateComposer(author, id, draft) {
  const key = keyFor(author, id)
  const previous = readPrivateComposer(author, id)
  if (draft.message.trim()) {
    if (previous.active && previous.message === draft.message &&
        previous.reply?.id === draft.reply?.id &&
        JSON.stringify(previous.writers) === JSON.stringify(draft.writers)) return
    localStorage.setItem(key, JSON.stringify({ ...draft, active: Date.now() }))
  } else {
    localStorage.removeItem(key)
  }
  sessionStorage.removeItem(key)
  window.dispatchEvent(new Event(privateComposerChanged))
}
