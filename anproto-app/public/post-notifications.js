// It keeps no state between versions, so a new worker can take over open pages
// at once.
self.addEventListener('install', () => { void self.skipWaiting() })
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()) })

const fallbackNotificationIcon = '/anproto-app-192.png?v=2'
const recordStoreName = 'wiredove-shadcn-preview-archive:verified-site-records-v1'
const syncStateStoreName = 'wiredove-shadcn-background-sync-v1'
const syncStateKey = 'state'
const maxRecordBytes = 2 * 1024 * 1024
const pushSyncLimit = 25
const periodicSyncLimit = 50
const recordBatchSize = 8
const maxPendingIds = 256
const hashPattern = /^[A-Za-z0-9+/]{43}=$/

const maxAvatarBytes = 2 * 1024 * 1024
const avatarIconSize = 192

async function loadAvatarBlob(path, signal) {
  const response = await fetch(path, {
    method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
  })
  const mime = response.headers.get('content-type')?.split(';')[0] || ''
  const declared = Number(response.headers.get('content-length'))
  if (!response.body) return null
  if (!response.ok || !/^image\/(?:png|jpeg|webp|gif)$/i.test(mime) || declared > maxAvatarBytes) {
    void response.body.cancel().catch(() => {})
    return null
  }
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    let size = 0
    const chunks = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxAvatarBytes) return null
      chunks.push(value)
    }
    if (signal.aborted || !size || (declared > 0 && size !== declared)) return null
    return new Blob(chunks, { type: mime })
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

async function avatarDataURL(blob, signal) {
  // Installed Chromium supports both: decode before display, then hand the
  // notification a compact, self-contained image instead of a second URL load.
  if (typeof createImageBitmap !== 'function') return null
  const bitmap = await createImageBitmap(blob)
  try {
    if (signal.aborted || !bitmap.width || !bitmap.height || bitmap.width > 4096 || bitmap.height > 4096) {
      return null
    }
    if (typeof OffscreenCanvas === 'function') {
      const canvas = new OffscreenCanvas(avatarIconSize, avatarIconSize)
      const ctx = canvas.getContext('2d')
      if (ctx) {
        const side = Math.min(bitmap.width, bitmap.height)
        ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2,
          side, side, 0, 0, avatarIconSize, avatarIconSize)
        blob = await canvas.convertToBlob({ type: 'image/png' })
      }
    }
    if (signal.aborted) return null
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return 'data:' + blob.type + ';base64,' + bytesBase64(bytes)
  } finally {
    bitmap.close()
  }
}

async function notificationIcon(paths) {
  if (!Array.isArray(paths) || !paths.length) return fallbackNotificationIcon
  const signal = AbortSignal.timeout(4000)
  const load = async () => {
    for (const path of paths.slice(0, 2)) {
      if (signal.aborted) break
      if (typeof path !== 'string' || !/^\/(?:media\/[A-Za-z0-9_-]{43}|blobs\/(?:[A-Za-z0-9]|%2B|%2F){43}%3D)$/.test(path)) continue
      try {
        const blob = await loadAvatarBlob(path, signal)
        if (!blob) continue
        // A browser without worker-side decoding can still load the checked
        // same-origin image as a native notification icon.
        if (typeof createImageBitmap !== 'function') return path
        const icon = await avatarDataURL(blob, signal)
        if (icon) return icon
      } catch {
        // A corrupt or unavailable avatar must not suppress the notification.
      }
    }
    return fallbackNotificationIcon
  }
  let abort
  try {
    return await Promise.race([
      load(),
      new Promise(resolve => {
        abort = () => resolve(fallbackNotificationIcon)
        signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

function openStore(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('state')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function storeRequest(name, mode, action) {
  const db = await openStore(name)
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('state', mode)
      const request = action(transaction.objectStore('state'))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = transaction.onerror = () => reject(transaction.error || request.error)
    })
  } finally {
    db.close?.()
  }
}

const getStored = (name, key) => storeRequest(name, 'readonly', store => store.get(key))
const putStored = (name, key, value) => storeRequest(name, 'readwrite', store => store.put(value, key))

function base64Bytes(value) {
  const binary = atob(value)
  return Uint8Array.from(binary, char => char.charCodeAt(0))
}

function bytesBase64(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

async function hashText(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return bytesBase64(new Uint8Array(digest))
}

// The foreground reader re-verifies every stored envelope before display.
// Verify here too so background sync never writes untrusted records into the
// verified-record store. Browsers without WebCrypto Ed25519 skip storage and
// let foreground sync catch up instead.
async function verifiedRecord(record) {
  const { id, signature, content } = record ?? {}
  if (!hashPattern.test(id) || typeof signature !== 'string' || signature.length !== 208 ||
      typeof content !== 'string' || new TextEncoder().encode(content).length > maxRecordBytes) return false
  const author = signature.slice(0, 44)
  if (!hashPattern.test(author) || await hashText(signature) !== id) return false
  const contentHash = await hashText(content)
  const signed = base64Bytes(signature.slice(44))
  if (signed.length < 65) return false
  const message = signed.slice(64)
  const opened = new TextDecoder().decode(message)
  if (!/^\d{13}[A-Za-z0-9+/]{43}=$/.test(opened) || opened.slice(13) !== contentHash) return false
  try {
    const key = await crypto.subtle.importKey('raw', base64Bytes(author), { name: 'Ed25519' }, false, ['verify'])
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, signed.slice(0, 64), message)
  } catch {
    return false
  }
}

async function fetchJson(path) {
  const response = await fetch(path, {
    cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw Error('Record sync unavailable (' + response.status + ')')
  return response.json()
}

async function readSyncState() {
  const state = await getStored(syncStateStoreName, syncStateKey).catch(() => null)
  return {
    cursor: typeof state?.cursor === 'string' ? state.cursor : undefined,
    pendingIds: Array.isArray(state?.pendingIds) ? state.pendingIds.filter(id => hashPattern.test(id)) : [],
    lastSyncAt: Number.isSafeInteger(state?.lastSyncAt) ? state.lastSyncAt : undefined,
  }
}

async function writeSyncState(state) {
  await putStored(syncStateStoreName, syncStateKey, {
    cursor: state.cursor,
    pendingIds: [...new Set(state.pendingIds)].slice(-maxPendingIds),
    lastSyncAt: Date.now(),
  }).catch(() => {})
}

async function syncRecordIds(ids, state) {
  const wanted = [...new Set(ids.filter(id => hashPattern.test(id)))]
  const missing = []
  for (const id of wanted) {
    if (!await getStored(recordStoreName, id).catch(() => null)) missing.push(id)
  }
  const unresolved = []
  for (let offset = 0; offset < missing.length; offset += recordBatchSize) {
    const batch = missing.slice(offset, offset + recordBatchSize)
    const params = new URLSearchParams()
    for (const id of batch) params.append('id', id)
    let records
    try {
      records = (await fetchJson('/records/sync?' + params)).records
    } catch {
      unresolved.push(...batch)
      continue
    }
    if (!Array.isArray(records)) {
      unresolved.push(...batch)
      continue
    }
    const byId = new Map(records.map(record => [record?.id, record]))
    for (const id of batch) {
      const record = byId.get(id)
      if (record && await verifiedRecord(record)) {
        await putStored(recordStoreName, id, { id, signature: record.signature, content: record.content })
      } else {
        unresolved.push(id)
      }
    }
  }
  const resolved = new Set(wanted.filter(id => !unresolved.includes(id)))
  state.pendingIds = [...new Set([...state.pendingIds.filter(id => !resolved.has(id)), ...unresolved])]
  return unresolved
}

async function syncRecent(limit, firstId) {
  const state = await readSyncState()
  const ids = []
  if (hashPattern.test(firstId)) ids.push(firstId)
  ids.push(...state.pendingIds)
  try {
    const recent = await fetchJson('/records/sync?recent=1')
    if (Array.isArray(recent?.ids)) ids.push(...recent.ids.slice(0, limit))
  } catch {
    // A push for one post can still sync that post when recent discovery fails.
    if (!ids.length) throw Error('Record sync unavailable')
  }
  const unresolved = await syncRecordIds(ids.slice(0, limit + maxPendingIds), state)
  await writeSyncState(state)
  if (unresolved.length) throw Error('Some records could not be synced yet')
  return state
}

async function registerRetrySync() {
  try {
    await self.registration.sync?.register('anproto-posts-retry')
  } catch {
    // One-off Background Sync is Chromium-only; foreground sync is the fallback.
  }
}

async function backgroundSync(limit, firstId) {
  try {
    await syncRecent(limit, firstId)
  } catch {
    await registerRetrySync()
  }
}

self.addEventListener('push', event => {
  let post
  try { post = event.data?.json() } catch { return }
  if (post?.kind === 'private-message' && post.expiresAt > Date.now()) {
    event.waitUntil(self.registration.showNotification('New private message', {
      icon: fallbackNotificationIcon, tag: 'private-message', data: { privateMessage: true },
    }))
    return
  }
  if (!hashPattern.test(post?.hash) || !(post.expiresAt > Date.now())) return
  event.waitUntil((async () => {
    const icon = await notificationIcon(post.avatarPaths)
    if (post.expiresAt <= Date.now()) return
    const title = post.authorName || post.title || (hashPattern.test(post.author) ? post.author.slice(0, 10) : 'ANProto')
    const options = {
      vibrate: [200], icon, body: post.body, tag: post.hash, data: { hash: post.hash },
    }
    try {
      await self.registration.showNotification(title, options)
    } catch (error) {
      if (icon === fallbackNotificationIcon) throw error
      await self.registration.showNotification(title, { ...options, icon: fallbackNotificationIcon })
    }
    await backgroundSync(pushSyncLimit, post.hash)
  })())
})

self.addEventListener('periodicsync', event => {
  if (event.tag === 'anproto-posts') event.waitUntil(backgroundSync(periodicSyncLimit))
})

self.addEventListener('sync', event => {
  if (event.tag === 'anproto-posts-retry') event.waitUntil(syncRecent(periodicSyncLimit))
})

self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => {
    const applicationServerKey = event.oldSubscription?.options?.applicationServerKey
    const subscription = event.newSubscription || await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      ...(applicationServerKey ? { applicationServerKey } : {}),
    })
    await fetch('/api/notifications/subscribe', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...subscription.toJSON(),
        previousEndpoint: event.oldSubscription?.endpoint,
        previousAuth: event.oldSubscription?.toJSON().keys?.auth,
      }),
    })
  })().catch(() => {}))
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const url = new URL(self.registration.scope)
  url.hash = event.notification.data.privateMessage ? 'private-messages' : event.notification.data.hash
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const tab = windows.find(client => client.url === url.href) || windows[0]
    if (tab) {
      try {
        if (tab.url === url.href || await tab.navigate(url.href)) return await tab.focus()
      } catch {
        // An uncontrolled tab cannot be navigated; open a fresh window instead.
      }
    }
    return self.clients.openWindow(url.href)
  })())
})

// Test hook only; browsers ignore this property.
self.__anprotoBackgroundSync = { syncRecent, verifiedRecord }

const appShellCache = 'wiredove-shadcn-offline-shell-v1'

self.addEventListener('message', event => {
  if (event.data?.type !== 'cache-app-shell' || !event.source?.url) return
  const page = new URL(event.source.url)
  if (page.origin !== self.location.origin || !['/', '/app', '/index.html'].includes(page.pathname)) return
  event.waitUntil((async () => {
    const cache = await caches.open(appShellCache)
    const assets = [...new Set(event.data.assets || [])].filter(path =>
      typeof path === 'string' && /^\/assets\/[A-Za-z0-9_.-]+$/.test(path))
    await cache.addAll(assets)
    // Cache only the app shell. Signed-out homepages may share the root URL.
    const response = await fetch(page, { cache: 'reload' })
    if (response.ok && (await response.clone().text()).includes('<div id="root"></div>')) {
      await cache.put(page.pathname, response)
    }
    event.ports[0]?.postMessage('ready')
  })())
})

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return
  const navigation = event.request.mode === 'navigate' && ['/', '/app', '/index.html'].includes(url.pathname)
  const asset = /^\/assets\/[A-Za-z0-9_.-]+$/.test(url.pathname)
  if (!navigation && !asset) return
  event.respondWith((async () => {
    const cache = await caches.open(appShellCache)
    if (asset) {
      const cached = await cache.match(event.request)
      if (cached) return cached
    }
    try {
      const response = await fetch(event.request)
      if (asset && response.ok) await cache.put(event.request, response.clone()).catch(() => {})
      return response
    } catch {
      return (navigation && await cache.match(url.pathname, { ignoreVary: true })) || Response.error()
    }
  })())
})
