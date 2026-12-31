import { readRecordSyncPage } from './vendor/apds/record-sync.js'
// @ts-types="npm:@types/web-push@3.6.4"
import defaultWebpush from 'web-push'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { env } from 'node:process'
import { serverProtocol as apds } from './server/protocol.js'
import { andfsImageMetadata } from './client/andfs.js'
import { gitCardType } from './client/git-feed.js'
import { mergeAuthorProfile } from './client/author-profiles.js'

const roomValue = /^[a-f0-9]{64}$/
const validRoomValue = value => typeof value === 'string' && roomValue.test(value)
const notificationCategories = ['posts', 'replies', 'git']
const notificationLifetimeMs = 300000
const maxAvatarBytes = 2 * 1024 * 1024
const senderLookupTimeoutMs = 2500
const avatarPreparationTimeoutMs = 4000
const maxAuthorFeedBytes = 1024 * 1024
const avatarMime = /^image\/(png|jpeg|webp|gif)$/i

const DEFAULTS = {
  dataDir: './data',
  subsFile: './data/subscriptions.json',
  stateFile: './data/state.json',
  configFile: './config.json',
  vapidSubject: 'mailto:ops@wiredove.net',
  pushIconUrl: 'https://wiredove.net/anproto-app-192.png?v=2',
  relayUrl: 'https://pub.wiredove.net',
  // Relay-fed push is on by default so assistant posts notify subscribers
  // without a production env opt-in; NOTIFICATIONS_RELAY_POLL_MS=0 disables.
  relayPollIntervalMs: 5000,
}

async function readJsonFile(path, fallback) {
  try {
    const raw = await fs.readFile(path, 'utf8')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

async function writeJsonFile(path, value) {
  const raw = JSON.stringify(value, null, 2)
  const temporary = `${path}.${crypto.randomUUID()}.tmp`
  try { await fs.writeFile(temporary, raw, { mode: 0o600 }); await fs.rename(temporary, path) }
  finally { await fs.unlink(temporary).catch(() => {}) }
}

async function ensureVapidConfig(configPath, subject, webpush) {
  let config, missing = false
  try { config = JSON.parse(await fs.readFile(configPath, 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error; missing = true }
  if (missing) {
    const keys = webpush.generateVAPIDKeys()
    const nextConfig = {
      vapidPublicKey: keys.publicKey,
      vapidPrivateKey: keys.privateKey,
      vapidSubject: subject,
    }
    await writeJsonFile(configPath, nextConfig)
    return nextConfig
  }

  if (!config.vapidPublicKey || !config.vapidPrivateKey) throw Error('VAPID config is missing keys; restore the existing keypair instead of rotating it')

  if (!config.vapidSubject) {
    config.vapidSubject = subject
    await writeJsonFile(configPath, config)
  }

  return config
}

function subscriptionId(endpoint) {
  return btoa(endpoint).replaceAll('=', '')
}

async function parsePostText(text) {
  if (!text || typeof text !== 'string') return {}

  const raw = text.trim()
  let yamlBlock = ''
  let bodyText = ''

  if (raw.startsWith('---')) {
    const lines = raw.split('\n')
    const endIndex = lines.indexOf('---', 1)
    if (endIndex !== -1) {
      yamlBlock = lines.slice(1, endIndex).join('\n')
      bodyText = lines.slice(endIndex + 1).join('\n')
    }
  }

  let name
  let yamlBody
  try {
    const parsed = await apds.parseYaml(raw)
    if (parsed && typeof parsed === 'object') {
      name = typeof parsed.name === 'string' ? parsed.name.trim() : undefined
      yamlBody = typeof parsed.body === 'string' ? parsed.body.trim() : undefined
    }
  } catch {
    if (yamlBlock) {
      try {
        const parsed = await apds.parseYaml(yamlBlock)
        if (parsed && typeof parsed === 'object') {
          name = typeof parsed.name === 'string' ? parsed.name.trim() : undefined
          yamlBody = typeof parsed.body === 'string' ? parsed.body.trim() : undefined
        }
      } catch {
        // Fall back to raw body if YAML parsing fails.
      }
    }
  }

  const body = bodyText.trim() || (yamlBody || '').trim()

  return {
    name: name || undefined,
    body: body || undefined,
  }
}

// Allow only hash-addressed photos served by the notification's own site.
function pushAvatarPaths(image) {
  if (typeof image !== 'string' || !image.trim()) return []
  const value = image.trim()
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const hash = value.slice(0, 43).replaceAll('+', '-').replaceAll('/', '_')
    return ['/blobs/' + encodeURIComponent(value), '/media/' + hash]
  }
  if (/^[A-Za-z0-9_-]{43}$/.test(value)) return ['/media/' + value]
  const meta = andfsImageMetadata(value, 'https://wiredove.net')
  return meta ? ['/media/' + meta.andfs] : []
}

async function boundedBody(response, limit, signal) {
  const declared = Number(response.headers.get('content-length'))
  if (!response.body) return null
  if (!response.ok || declared > limit || signal.aborted) {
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
      if (size > limit) return null
      chunks.push(value)
    }
    if (!size || signal.aborted || (declared > 0 && size !== declared)) return null
    const bytes = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    return bytes
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

// Even injected storage readers may not observe the timeout immediately.
async function withSenderDeadline(operation, fallback, timeout = senderLookupTimeoutMs) {
  const signal = AbortSignal.timeout(timeout)
  let abort
  try {
    return await Promise.race([
      operation(signal),
      new Promise(resolve => {
        abort = () => resolve(fallback)
        signal.addEventListener('abort', abort, { once: true })
      }),
    ])
  } catch {
    return fallback
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

function formatPushTitle(name, author) {
  const authorLabel = name || (author ? author.substring(0, 10) : 'Someone')
  return authorLabel
}

function formatPushBody(body) {
  if (body && body.trim()) return body.trim()
  return 'Tap to view the latest update'
}

function summarizeText(text, maxLen = 140) {
  if (!text || typeof text !== 'string') return ''
  const single = text.replace(/\s+/g, ' ').trim()
  if (single.length <= maxLen) return single
  return single.substring(0, maxLen) + '...'
}

async function toPushPayload(latest, pushIconUrl) {
  const record = latest && typeof latest === 'object' ? latest : null
  const hash = record && typeof record.hash === 'string' ? record.hash : ''
  const explicitUrl = record && typeof record.url === 'string' ? record.url : ''
  const targetUrl = explicitUrl || (hash ? `https://wiredove.net/#${hash}` : 'https://wiredove.net/')
  const rawText = record && typeof record.text === 'string' ? record.text : ''
  const parsed = rawText ? await parsePostText(rawText) : {}
  const bodyText = parsed.body || ''
  if (!bodyText.trim()) return null
  const title = formatPushTitle(parsed.name, record?.author)
  const body = formatPushBody(bodyText)
  return JSON.stringify({
    title,
    body,
    url: targetUrl,
    hash,
    icon: pushIconUrl,
    latest,
  })
}

export async function createNotificationsService({ webpush = defaultWebpush, ...options } = {}) {
  const settings = {
    dataDir: DEFAULTS.dataDir,
    subsFile: DEFAULTS.subsFile,
    stateFile: DEFAULTS.stateFile,
    configFile: env.VAPID_CONFIG_PATH ?? DEFAULTS.configFile,
    vapidSubject: env.VAPID_SUBJECT ?? DEFAULTS.vapidSubject,
    pushIconUrl: env.PUSH_ICON_URL ?? DEFAULTS.pushIconUrl,
    relayUrl: env.NOTIFICATIONS_RELAY_URL ?? DEFAULTS.relayUrl,
    relayPollIntervalMs: env.NOTIFICATIONS_RELAY_POLL_MS ?? DEFAULTS.relayPollIntervalMs,
    fetchImpl: fetch,
    ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)),
  }
  settings.relayUrl = settings.relayUrl || DEFAULTS.relayUrl
  settings.relayPollIntervalMs = Math.max(0, Number(settings.relayPollIntervalMs) || 0)
  settings.relayStateFile = settings.relayStateFile || settings.dataDir + '/notification-relay-state.json'

  await fs.mkdir(settings.dataDir, { recursive: true })

  const config = await ensureVapidConfig(settings.configFile, settings.vapidSubject, webpush)
  webpush.setVapidDetails(
    config.vapidSubject,
    config.vapidPublicKey,
    config.vapidPrivateKey,
  )

  async function loadSubscriptions() {
    return await readJsonFile(settings.subsFile, [])
  }

  async function saveSubscriptions(subs) {
    await writeJsonFile(settings.subsFile, subs)
  }

  async function loadState() {
    return await readJsonFile(settings.stateFile, {})
  }

  async function saveState(state) {
    await writeJsonFile(settings.stateFile, state)
  }

  async function sendPayloadToSubscriptions(payload, preview = false, expiresAt = null, category, target = () => true) {
    const subs = await loadSubscriptions()
    if (subs.length === 0) {
      return { sent: false, reason: 'no subscriptions' }
    }

    const now = new Date().toISOString()
    const info = expiresAt ? JSON.parse(payload) : null
    const topic = info?.kind === 'private-message' ? 'private-message'
      : info?.hash?.replaceAll('+', '-').replaceAll('/', '_').slice(0, 32)
    const nextSubs = []

    for (const sub of subs) {
      if (!target(sub) || Boolean(sub.preview) !== preview || (expiresAt && expiresAt <= Date.now()) ||
          (category && !(sub.categories ?? notificationCategories).includes(category))) {
        nextSubs.push(sub)
        continue
      }
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: sub.keys,
          },
          payload,
          expiresAt ? {
            TTL: Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)),
            urgency: 'high',
            topic,
          } : undefined,
        )
        nextSubs.push({ ...sub, lastNotifiedAt: now })
      } catch (err) {
        const status = err && typeof err === 'object' ? err.statusCode : undefined
        if (status === 404 || status === 410) {
          console.warn(`Removing expired subscription: ${sub.id}`)
          continue
        }
        console.error(`Push failed for ${sub.id}`, err)
        nextSubs.push(sub)
      }
    }

    if (nextSubs.some((sub, index) => sub !== subs[index]) || nextSubs.length !== subs.length) await saveSubscriptions(nextSubs)
    return { sent: true }
  }

  async function handleRequest(req) {
    const url = new URL(req.url)

    if (req.method === 'GET' && url.pathname === '/vapid-public-key') {
      return Response.json({ key: config.vapidPublicKey })
    }

    if (req.method === 'POST' && ['/subscribe', '/api/notifications/subscribe'].includes(url.pathname)) {
      const body = await req.json().catch(() => null)
      if (!body || typeof body !== 'object') {
        return Response.json({ error: 'invalid subscription' }, { status: 400 })
      }

      const { endpoint, keys, categories, previousEndpoint } = body
      if (typeof endpoint !== 'string' || !endpoint || !keys?.p256dh || !keys?.auth) {
        return Response.json({ error: 'missing fields' }, { status: 400 })
      }

      const preview = url.pathname.startsWith('/api/')
      if (preview && categories !== undefined && (!Array.isArray(categories) ||
          categories.length > notificationCategories.length ||
          !categories.every(category => notificationCategories.includes(category)))) {
        return Response.json({ error: 'invalid categories' }, { status: 400 })
      }
      const subs = await loadSubscriptions()
      const id = subscriptionId(endpoint)
      const existing = subs.find(item => item.id === id)
      const previous = preview && previousEndpoint !== endpoint && subs.find(item =>
        item.preview && item.endpoint === previousEndpoint && item.keys.auth === body.previousAuth)
      if (preview && previousEndpoint !== undefined && !previous && !existing) {
        return Response.json({ error: 'previous subscription not found' }, { status: 404 })
      }

      const subscription = {
        ...(previous || existing || { createdAt: new Date().toISOString() }),
        id, endpoint, preview,
        keys: { p256dh: keys.p256dh, auth: keys.auth },
      }
      if (existing?.categories) subscription.categories = existing.categories
      if (preview && categories !== undefined) subscription.categories = [...new Set(categories)]
      await saveSubscriptions([...subs.filter(item => item !== existing && item !== previous), subscription])
      return preview ? Response.json({ categories: subscription.categories ?? notificationCategories }) : new Response('ok')
    }

    if (settings.privatePush && req.method === 'POST' && url.pathname === '/api/notifications/private') {
      const { endpoint, auth, rooms } = await req.json().catch(() => ({})) ?? {}
      if (typeof endpoint !== 'string' || typeof auth !== 'string' || !Array.isArray(rooms) || rooms.length > 256 ||
          !rooms.every(room => validRoomValue(room?.id) && validRoomValue(room.token) && validRoomValue(room.member) &&
            createHash('sha256').update(room.token).digest('hex') === room.id)) {
        return Response.json({ error: 'invalid private watch' }, { status: 400 })
      }
      const subs = await loadSubscriptions()
      const sub = subs.find(item => item.preview && item.endpoint === endpoint && item.keys.auth === auth)
      if (!sub) return Response.json({ error: 'subscription not found' }, { status: 404 })
      const privateRooms = Object.fromEntries(rooms.map(({ id, member }) => [id, member]))
      if (JSON.stringify(sub.privateRooms ?? {}) !== JSON.stringify(privateRooms)) {
        sub.privateRooms = privateRooms
        await saveSubscriptions(subs)
      }
      return new Response(null, { status: 204 })
    }

    if (req.method === 'POST' && ['/unsubscribe', '/api/notifications/unsubscribe'].includes(url.pathname)) {
      const body = await req.json().catch(() => null)
      const endpoint = body?.endpoint
      if (!endpoint) {
        return Response.json({ error: 'missing endpoint' }, { status: 400 })
      }

      const subs = await loadSubscriptions()
      const id = subscriptionId(endpoint)
      const nextSubs = subs.filter((item) => item.id !== id)
      if (nextSubs.length !== subs.length) await saveSubscriptions(nextSubs)

      return new Response('ok', { status: 200 })
    }

    if (req.method === 'POST' && url.pathname === '/push-now') {
      const body = await req.json().catch(() => null)
      if (!body || typeof body !== 'object') {
        return Response.json({ error: 'invalid payload' }, { status: 400 })
      }
      const record = {
        hash: typeof body.hash === 'string' ? body.hash : undefined,
        author: typeof body.author === 'string' ? body.author : undefined,
        text: typeof body.text === 'string' ? body.text : undefined,
        url: typeof body.url === 'string' ? body.url : undefined,
      }

      const payload = await toPushPayload(record, settings.pushIconUrl)
      if (!payload) {
        return Response.json({ sent: false, reason: 'no content' })
      }

      if (record.hash) {
        await saveState({ lastSeenId: record.hash })
      }

      const sendResult = await sendPayloadToSubscriptions(payload)
      return Response.json({
        sent: sendResult.sent,
        reason: sendResult.reason,
      })
    }

    return null
  }

  // Keep read/modify/write operations ordered within one server process. Run
  // only one runtime against these files at a time; this is not a process lock.
  let writes = Promise.resolve()
  function serialize(operation) {
    const result = writes.then(operation)
    writes = result.catch(() => {})
    return result
  }

  async function recentAuthorProfile(author, timestamp, repoId) {
    const origins = [...new Set([settings.authorProfileOrigin, settings.authorProfileFallbackOrigin].filter(Boolean))]
    const profiles = new Map()
    let repoName
    await Promise.all(origins.map(origin => withSenderDeadline(async signal => {
      const base = new URL(origin)
      if (!['http:', 'https:'].includes(base.protocol)) return
      const response = await settings.fetchImpl(new URL('/' + encodeURIComponent(author), base), {
        redirect: 'error', cache: 'no-store', signal,
      })
      const bytes = await boundedBody(response, maxAuthorFeedBytes, signal)
      if (!bytes) return
      const records = JSON.parse(new TextDecoder().decode(bytes))
      if (!Array.isArray(records)) return
      // Do not rely on the relay's order or its unsigned timestamp for
      // trust. Keep the scan bounded, then verify each selected envelope.
      const candidates = records.sort((a, b) => (Number(b?.ts) || 0) - (Number(a?.ts) || 0)).slice(0, 256)
      for (const row of candidates) {
        if (signal.aborted) return
        const { sig, text } = row ?? {}
        if (typeof sig !== 'string' || sig.length !== 208 || sig.slice(0, 44) !== author ||
            typeof text !== 'string' || text.length > 65536) continue
        try {
          const opened = await apds.open(sig)
          if (!/^\d{13}[A-Za-z0-9+/]{43}=$/.test(opened || '') || opened.slice(13) !== await apds.hash(text)) continue
          const ts = Number(opened.slice(0, 13))
          if (ts > timestamp || signal.aborted) continue
          const id = await apds.hash(sig)
          const parsed = await apds.parseYaml(text)
          if (signal.aborted) return
          mergeAuthorProfile(profiles, { author, timestamp: ts, id, parsed })
          if (id === repoId && parsed?.type === 'git-repo') repoName = summarizeText(parsed.name, 60) || undefined
        } catch {
          // One invalid record must not discard the sender's verified profile.
        }
      }
    }, null)))
    return { profile: profiles.get(author), repoName }
  }

  async function preparedAvatarPaths(image) {
    const paths = pushAvatarPaths(image)
    if (!settings.readAvatar) return paths
    if (!paths.length) return []
    return withSenderDeadline(async deadline => {
      const finished = new AbortController()
      const signal = AbortSignal.any([deadline, finished.signal])
      try {
        // Legacy and AndFS are alternate interpretations of a hash.
        // A slow miss on one must not hide a valid image on the other.
        const ready = await Promise.any(paths.map(async path => {
          const response = await settings.readAvatar(path, signal)
          const mime = response?.headers.get('content-type')?.split(';')[0] || ''
          if (!avatarMime.test(mime)) {
            void response?.body?.cancel().catch(() => {})
            throw Error('Avatar is not an image')
          }
          if (!await boundedBody(response, maxAvatarBytes, signal)) throw Error('Incomplete avatar')
          return path
        }))
        return [ready]
      } catch {
        return []
      } finally {
        finished.abort()
      }
    }, [], avatarPreparationTimeoutMs)
  }

  async function confirmPost({ id, signature, content }) {
    const opened = await apds.open(signature)
    if (!/^\d{13}/.test(opened) || opened.slice(13) !== await apds.hash(content) || id !== await apds.hash(signature)) return
    const timestamp = Number(opened.slice(0, 13))
    const expiresAt = timestamp + notificationLifetimeMs
    const post = await apds.parseYaml(content)
    const body = typeof post?.body === 'string' && post.body.trim() ? post.body
      : typeof post?.text === 'string' && post.text.trim() ? post.text : ''
    if (!post || post.edit) return
    const structuredPush = gitCardType(post) === 'Git push'
    const repoToken = /^Pushed \[`?[0-9a-f]{7,40}`?\]\(#workspace\/git\/([A-Za-z0-9_-]{43})\/commit\?rev=[0-9a-f]{40}\)/.exec(body)?.[1]
    if (!body && !post.media_url && !structuredPush) return
    const category = structuredPush || repoToken ? 'git'
      : post.reply || post.replyHash || post.replyto || post.replyTo ? 'replies' : 'posts'
    return serialize(async () => {
      const now = Date.now()
      if (timestamp > now || expiresAt <= now) return
      const file = settings.dataDir + '/preview-notified.json'
      let entries
      try { entries = JSON.parse(await fs.readFile(file, 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error; entries = {} }
      if (entries[id]) return
      entries = Object.fromEntries(Object.entries(entries).filter(([, expiry]) => expiry > now))
      entries[id] = expiresAt
      await writeJsonFile(file, entries)
      if (!(await loadSubscriptions()).some(sub => sub.preview && (sub.categories ?? notificationCategories).includes(category))) return
      const author = signature.slice(0, 44)
      const signedName = summarizeText(post.name, 60)
      // A verified repository label can describe a Git notification, but it
      // isn't the signer's display name. Never use another author's profile.
      const repoId = structuredPush ? post.repoId
        : repoToken && repoToken.replaceAll('-', '+').replaceAll('_', '/') + '='
      const { profile, repoName } = !signedName || typeof post.image !== 'string'
        ? await recentAuthorProfile(author, timestamp, repoId) : {}
      const authorName = signedName || summarizeText(profile?.name?.value, 60)
      const avatarPaths = await preparedAvatarPaths(typeof post.image === 'string' ? post.image : profile?.image?.value)
      const payload = JSON.stringify({
        hash: id, author, timestamp, expiresAt,
        ...(authorName ? { authorName } : {}),
        title: authorName || (repoName ? repoName + ' Git push' : author.slice(0, 10)),
        body: summarizeText(body, 120) || (structuredPush
          ? `Pushed ${post.commit.slice(0, 7)} to ${summarizeText(post.ref.slice('refs/heads/'.length), 80)}`
          : 'Shared media'),
        avatarPaths,
      })
      await sendPayloadToSubscriptions(payload, true, expiresAt, category)
    })
  }
  async function relayRequest(path, init = {}) {
    const url = new URL(path, settings.relayUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('Notification relay URL must be HTTP or HTTPS')
    const response = await settings.fetchImpl(url, {
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000), ...init,
    })
    if (!response.ok) throw Error('Notification relay returned HTTP ' + response.status)
    return response.json()
  }

  let relayPoll = null
  async function pollRelayOnce() {
    if (relayPoll) return relayPoll
    relayPoll = (async () => {
      const state = await readJsonFile(settings.relayStateFile, {})
      let cursor = typeof state.cursor === 'string' ? state.cursor : undefined
      let seen = 0
      for (let count = 0; count < 20; count++) {
        const page = await readRecordSyncPage(params => relayRequest('/records/sync?' + params), cursor)
        for (const record of page.records) await confirmPost(record)
        seen += page.records.length
        cursor = page.cursor
        await writeJsonFile(settings.relayStateFile, { cursor, updatedAt: new Date().toISOString() })
        if (!page.more) break
      }
      return { cursor, seen }
    })()
    try { return await relayPoll }
    finally { relayPoll = null }
  }
  let relayTimer = null
  function stopRelayPolling() {
    if (relayTimer) clearInterval(relayTimer)
    relayTimer = null
  }
  function startRelayPolling(intervalMs = settings.relayPollIntervalMs) {
    const interval = Math.max(0, Number(intervalMs) || 0)
    if (!interval || relayTimer) return stopRelayPolling
    const poll = () => pollRelayOnce().catch(error => console.warn('Relay notification poll failed', error.message))
    void poll()
    relayTimer = setInterval(poll, interval)
    relayTimer.unref?.()
    return stopRelayPolling
  }

  function confirmPrivateMessage(room, sender) {
    const expiresAt = Date.now() + notificationLifetimeMs
    return serialize(() => sendPayloadToSubscriptions(
      JSON.stringify({ kind: 'private-message', expiresAt }), true, expiresAt, undefined,
      sub => Boolean(sub.privateRooms?.[room] && sub.privateRooms[room] !== sender),
    ))
  }

  return {
    config, confirmPost, confirmPrivateMessage, pollRelayOnce, startRelayPolling, stopRelayPolling,
    handleRequest(request) {
      if (request.method !== 'POST') return handleRequest(request)
      return serialize(() => handleRequest(request))
    },
  }
}
