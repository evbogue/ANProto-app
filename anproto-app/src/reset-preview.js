import { photoPreviewCache } from '../../shared/client/ui/image-thumbnail.js'
import { mediaLibraryDatabase } from './media-library.js'
import { currentPushSubscription, privatePushAuthor, savePrivatePush } from './private-push.js'
import { configuredIdentityDatabase } from './identity-database.js'

const resetKey = 'wiredove-shadcn:reset-requested'
const modes = ['archive', 'hosted']
const prefixes = modes.map(mode => 'wiredove-shadcn-preview-' + mode)
const databases = [
  mediaLibraryDatabase,
  'anproto-private-workspaces-v1',
  'anproto-private-workspaces-v2',
  'anproto-composer-drafts',
  ...modes.flatMap(mode => [
    'wiredove-shadcn-preview-' + mode,
    'wiredove-shadcn-preview-' + mode + '-private-v1',
    ...['application', 'feed', 'gateway-feed', 'verified-head-records-v1', 'verified-site-records-v1']
      .map(suffix => 'wiredove-shadcn-preview-' + mode + ':' + suffix),
    'wiredove-shadcn-peer-records-' + mode,
  ]),
  'wiredove-shadcn-legacy-media',
  'wiredove-shadcn-peer-records-git',
  'wiredove-shadcn-background-sync-v1',
]
const ownsStore = name => databases.includes(name) || prefixes.some(prefix => name.startsWith(prefix + ':'))
const blockedMessage = 'Close other ANProto App tabs and installed app windows, then retry.'

export function resetRequested() {
  try { return sessionStorage.getItem(resetKey) === 'yes' }
  catch { return false }
}

export function requestPreviewReset() {
  sessionStorage.setItem(resetKey, 'yes')
  location.reload()
}

// IndexedDB can wait indefinitely for another connection or a suspended tab.
// Bound every asynchronous phase, including browsers that never fire onblocked.
function bounded(operation, timeout, message) {
  let timer
  return Promise.race([
    Promise.resolve().then(operation),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeout) }),
  ]).finally(() => clearTimeout(timer))
}

function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error || new Error('Browser database could not be deleted.'))
    request.onblocked = () => reject(new Error(blockedMessage))
  })
}

let resetting
export function resetPreview({ timeout = 15000 } = {}) {
  // A double-click, or a re-mounted reset screen, must not start concurrent resets.
  resetting ||= clearPreview(timeout).finally(() => { resetting = undefined })
  return resetting
}

async function clearPreview(timeout) {
  const configuredDatabase = configuredIdentityDatabase()
  const knownStores = new Set(databases)
  if (configuredDatabase) {
    knownStores.add(configuredDatabase)
    knownStores.add(configuredDatabase + '-private-v1')
  }
  const names = new Set(knownStores)
  // Include future/versioned application stores while preserving other origin data.
  // Explicit names remain the fallback on browsers without database enumeration.
  if (typeof indexedDB.databases === 'function') {
    const existing = await bounded(() => indexedDB.databases(), timeout, blockedMessage)
    for (const { name } of existing) if (name && ownsStore(name)) names.add(name)
  }
  // Fail fast on a blocked request even if a different database never responds.
  // Never clear the reset marker or reload until every requested deletion succeeded.
  await bounded(() => Promise.all([...names].map(deleteDatabase)), timeout, blockedMessage)
  if ('caches' in globalThis) {
    await bounded(async () => {
      const names = new Set([...knownStores, photoPreviewCache, 'wiredove-shadcn-offline-shell-v1', ...(await caches.keys()).filter(ownsStore)])
      await Promise.all([...names].map(name => caches.delete(name)))
    }, timeout, 'Browser caches could not be cleared. Please retry.')
  }
  if (privatePushAuthor()) {
    await bounded(async () => {
      const subscription = await currentPushSubscription()
      if (subscription) await savePrivatePush(subscription, [])
    }, 3000, 'Private push cleanup timed out.').catch(() => {})
  }
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('wiredove-shadcn:') || key === 'wiredove.perf') localStorage.removeItem(key)
  }
  for (const key of Object.keys(sessionStorage)) {
    if (key !== resetKey && key.startsWith('wiredove-shadcn:')) sessionStorage.removeItem(key)
  }
  // The signed-out static homepage must not be redirected to an old app session.
  const secure = location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = 'anproto-app=; Max-Age=0; Path=/; SameSite=Lax' + secure
  document.cookie = 'sidebar_state=; Max-Age=0; Path=/; SameSite=Lax' + secure
  history.replaceState(history.state, '', '#')
  sessionStorage.removeItem(resetKey)
  location.reload()
}
