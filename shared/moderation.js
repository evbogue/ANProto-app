import { apds } from 'apds'

const MOD_KEY = 'moderation'
const DEFAULT_STATE = {
  mutedAuthors: [],
  hiddenHashes: [],
  mutedWords: [],
  blockedAuthors: []
}

let cachedState = null
let cachedAt = 0
const CACHE_TTL_MS = 2000

const uniq = (list) => Array.from(new Set(list))

const cleanList = (list) => uniq(
  (Array.isArray(list) ? list : [])
    .map(item => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
)

const normalizeState = (state) => {
  const base = state && typeof state === 'object' ? state : {}
  return {
    mutedAuthors: cleanList(base.mutedAuthors),
    hiddenHashes: cleanList(base.hiddenHashes),
    mutedWords: cleanList(base.mutedWords).map(word => word.toLowerCase()),
    blockedAuthors: cleanList(base.blockedAuthors)
  }
}

const parseState = (raw) => {
  if (!raw) { return normalizeState(DEFAULT_STATE) }
  try {
    return normalizeState(JSON.parse(raw))
  } catch {
    return normalizeState(DEFAULT_STATE)
  }
}

export const getModerationState = async () => {
  const now = Date.now()
  if (cachedState && now - cachedAt < CACHE_TTL_MS) {
    return cachedState
  }
  const stored = await apds.get(MOD_KEY)
  cachedState = parseState(stored)
  cachedAt = now
  return cachedState
}

export const isBlockedAuthor = async (author) => {
  if (!author || author.length !== 44) { return false }
  const state = await getModerationState()
  return state.blockedAuthors.includes(author)
}
