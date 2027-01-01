import { privateOrder } from './shared/server/private-order.js'
import { readFile } from 'node:fs/promises'
import { privateInbox } from './shared/server/private-inbox.js'
import { releaseFrontend } from './shared/server/release-frontend.js'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAnprotoAppHandler, createWorkspaceGitGateway } from './shared/server/handler.js'
import { createNodeServer } from './shared/server/node-http.js'
import { createStaticHandler } from './shared/server/static.js'

const project = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(project, 'anproto-app/dist')
const {
  DATA_DIR, HOST = '127.0.0.1', PORT = '8793', SITE_TITLE, APDS_RELAY_URL, APDS_ALTERNATE_RELAY_URL, APDS_BROWSER_DATABASE,
  VAPID_CONFIG_PATH, SITE_FEED_AUTHOR, TLS_CERT_PATH, TLS_KEY_PATH,
  PUBLIC_SHARE_ORIGIN = process.env.WIREDOVE_PUBLIC_SHARE_ORIGIN,
  PUBLIC_SHARE_APP_ORIGIN = process.env.WIREDOVE_PUBLIC_SHARE_APP_ORIGIN,
} = process.env

if (Boolean(TLS_CERT_PATH) !== Boolean(TLS_KEY_PATH)) throw Error('Set both TLS_CERT_PATH and TLS_KEY_PATH.')
const tls = TLS_CERT_PATH ? { cert: await readFile(TLS_CERT_PATH), key: await readFile(TLS_KEY_PATH) } : undefined
if (!DATA_DIR) throw new Error('Set DATA_DIR to a dedicated ANProto App state directory')
const escapeHtml = value => value.replace(/[&<>"]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
})[character])
const configuredTitle = SITE_TITLE?.trim()
const siteTitle = /^wiredove$/i.test(configuredTitle) ? 'ANProto App' : configuredTitle || 'ANProto App'
for (const [name, address] of Object.entries({ APDS_RELAY_URL, APDS_ALTERNATE_RELAY_URL })) {
  if (address && !['ws:', 'wss:'].includes(new URL(address).protocol)) {
    throw Error(name + ' must be a WebSocket URL')
  }
}
const bootstrapAuthor = process.env.ANPROTO_BOOTSTRAP_AUTHOR
if (bootstrapAuthor && !/^[A-Za-z0-9+/]{43}=$/.test(bootstrapAuthor)) {
  throw Error('Set ANPROTO_BOOTSTRAP_AUTHOR to an ANProto public key')
}
const siteMetadata = [
  ['anproto-bootstrap-author', bootstrapAuthor],
  ['anproto-private-push', process.env.ANPROTO_PRIVATE_PUSH === '1' ? '1' : ''],
  ['anproto-record-sync', ['1', 'heads'].includes(process.env.ANPROTO_RECORD_SYNC) ? process.env.ANPROTO_RECORD_SYNC : ''],
  ['apds-relay', APDS_RELAY_URL], ['apds-alternate-relay', APDS_ALTERNATE_RELAY_URL],
  ['apds-browser-database', APDS_BROWSER_DATABASE],
  ['public-share-origin', PUBLIC_SHARE_ORIGIN || PUBLIC_SHARE_APP_ORIGIN],
  ['author-homepage', SITE_FEED_AUTHOR ? '1' : ''],
].filter(([, value]) => value).map(([name, value]) =>
  '<meta name="' + name + '" content="' + escapeHtml(value) + '">').join('\n')
const siteOrigin = (PUBLIC_SHARE_ORIGIN || PUBLIC_SHARE_APP_ORIGIN || '').replace(/\/$/, '')
const siteDescription = 'ANProto is a decentralized social protocol: signed posts, on-proto Git, and social agents you can run yourself. Publish on your own domain with portable authorship.'
const previewMetadata = [
  '<meta name="description" content="' + escapeHtml(siteDescription) + '">',
  '<meta property="og:type" content="website">',
  '<meta property="og:site_name" content="' + escapeHtml(siteTitle) + '">',
  '<meta property="og:title" content="' + escapeHtml(siteTitle) + '">',
  '<meta property="og:description" content="' + escapeHtml(siteDescription) + '">',
  ...(siteOrigin ? [
    '<meta property="og:url" content="' + escapeHtml(siteOrigin + '/') + '">',
    '<meta property="og:image" content="' + escapeHtml(siteOrigin + '/anproto-app-512.png?v=2') + '">',
    '<meta name="twitter:image" content="' + escapeHtml(siteOrigin + '/anproto-app-512.png?v=2') + '">',
  ] : []),
  '<meta name="twitter:card" content="summary">',
  '<meta name="twitter:title" content="' + escapeHtml(siteTitle) + '">',
  '<meta name="twitter:description" content="' + escapeHtml(siteDescription) + '">',
].join('\n')
const frontend = await releaseFrontend(project, shell => {
  if (configuredTitle) shell = shell.replace(/<title>[^<]*<\/title>/, () => '<title>' + escapeHtml(siteTitle) + '</title>')
  return shell.replace('</head>', () => previewMetadata + (siteMetadata ? '\n' + siteMetadata : '') + '\n</head>')
})
const backend = await createAnprotoAppHandler({
  root,
  siteFeedAuthor: SITE_FEED_AUTHOR,
  createPrivateThreads: onMessage => privateOrder(resolve(DATA_DIR, 'private-workspaces'), onMessage),
  env: { ...process.env, DATA_DIR: resolve(DATA_DIR), VAPID_CONFIG_PATH: VAPID_CONFIG_PATH ? resolve(VAPID_CONFIG_PATH) : resolve(DATA_DIR, 'vapid.json') },
})
const shareAssets = createStaticHandler({ root: resolve(project, 'shared') })
const shareAssetPaths = new Set([
  '/public-share.css', '/wiredove-share-bird.png',
  '/client/ui/share-palette.css', '/client/ui/reply-context.css', '/client/ui/profile-layout.css', '/client/ui/git-feed.css', '/client/ui/repost-attribution.css', '/vendor/source-sans-3/source-sans-3-latin-wght-normal.woff2',
  '/client/ui/share-gallery.js', '/client/ui/share-video.js', '/client/ui/video-frame.js', '/client/ui/image-gallery.js', '/client/ui/image-popover.js',
  '/client/ui/share-qr-geometry.js', '/client/ui/share-home.js', '/client/ui/share-actions.js', '/client/ui/mention-popover.js', '/client/ui/share-mentions.js', '/client/ui/mention-popover.css', '/client/ui/youtube.js', '/client/ui/share-pagination.js',
  '/client/ui/image-source.js', '/client/ui/image-thumbnail.js', '/client/ui/styles.js', '/client/ui/image-gallery.css',
  '/client/andfs.js', '/vendor/andfs/andfs.js', '/vendor/andfs/core.js', '/vendor/andfs/stores.js',
  '/vendor/material-symbols/outlined-v382.ttf',
])
const apiPaths = new Set(['/api/application', '/records/sync', '/gossip/heads/v2', '/api/media', '/api/share'])
const notificationWrites = new Set(['/api/notifications/subscribe', '/api/notifications/unsubscribe', '/api/notifications/private'])
const previewFiles = new Set(['/post-notifications.js', '/manifest.webmanifest', '/dove512x512.png',
  '/anproto-icon.svg', '/anproto-icon-16.png', '/anproto-apple-touch.png', '/anproto-app-192.png', '/anproto-app-512.png',
])
const readPaths = /^(?:\/(?:blobs|blocks|media)\/.+|\/api\/(?:public-record|git\/.+)|\/sync\/status|\/[A-Za-z0-9_-]{8,43})$/

const sourceRepo = process.env.ANPROTO_GIT_REPO
const sourceGateway = createWorkspaceGitGateway(process.env.ANPROTO_GIT_UPSTREAM)
if ((sourceRepo || sourceGateway) && (!sourceGateway || !/^[A-Za-z0-9_-]{43}$/.test(sourceRepo || ''))) {
  throw Error('Set ANPROTO_GIT_REPO and ANPROTO_GIT_UPSTREAM for the source gateway')
}
const workspaceGateway = createWorkspaceGitGateway(process.env.WORKSPACE_GIT_UPSTREAM)
const repositoryGateways = new Map(sourceGateway ? [[sourceRepo, sourceGateway]] : [])
if (process.env.ANPROTO_GIT_REPOSITORIES) {
  const repositories = JSON.parse(process.env.ANPROTO_GIT_REPOSITORIES)
  if (!repositories || typeof repositories !== 'object' || Array.isArray(repositories)) {
    throw Error('ANPROTO_GIT_REPOSITORIES must map full repository IDs to upstream origins')
  }
  for (const [id, origin] of Object.entries(repositories)) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(id) || repositoryGateways.has(id) || typeof origin !== 'string' || !origin) {
      throw Error('Invalid or duplicate repository in ANPROTO_GIT_REPOSITORIES')
    }
    repositoryGateways.set(id, createWorkspaceGitGateway(origin))
  }
}

// The APDS reader resolves full IDs from signed records. Explicit mappings
// override that reader for repositories served by a dedicated upstream.
const defaultGitGateway = workspaceGateway || sourceGateway || repositoryGateways.values().next().value

const inboxPrivate = privateInbox(resolve(DATA_DIR, 'private-workspaces'))
const server = createNodeServer(async request => {
  const { pathname, search } = new URL(request.url)
  if (pathname.startsWith('/api/private-threads/')) return backend(request)
  if (pathname.startsWith('/api/private-inbox/')) return inboxPrivate(request)
  const read = request.method === 'GET' || request.method === 'HEAD'
  const returning = (request.headers.get('cookie') || '').split(';').some(part => part.trim() === 'anproto-app=1')
  if (read && pathname === '/about') {
    return new Response(null, { status: 302, headers: { Location: (SITE_FEED_AUTHOR ? '/app' : '/') + '#about' } })
  }
  if (read && SITE_FEED_AUTHOR && (pathname === '/' || pathname === '/index.html') && !returning) {
    const response = await backend(request)
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Vary', 'Cookie')
    return response
  }
  if (read && (pathname === '/' || pathname === '/index.html' || (SITE_FEED_AUTHOR && pathname === '/app'))) {
    return new Response(request.method === 'HEAD' ? null : (await frontend()).shell, { headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'vary': 'Cookie',
    } })
  }
  if (workspaceGateway && request.method === 'POST' && pathname === '/git/records' && !search) {
    return await workspaceGateway(request) || new Response(null, { status: 404 })
  }
  const transport = /^\/git\/([A-Za-z0-9_-]{43})\.git\/(.*)$/.exec(pathname)
  const browse = /^\/(?:api\/)?git\/([A-Za-z0-9_-]{43})\//.exec(pathname)
  if (defaultGitGateway && (transport || browse)) {
    const gateway = repositoryGateways.get((transport || browse)[1]) || defaultGitGateway
    const advertise = request.method === 'GET' && transport?.[2] === 'info/refs' && search === '?service=git-upload-pack'
    const fetchPack = request.method === 'POST' && transport?.[2] === 'git-upload-pack' && !search
    const acceptance = request.method === 'POST' && /^\/api\/git\/[A-Za-z0-9_-]{43}\/accept-proposal$/.test(pathname)
    if (acceptance && workspaceGateway) return await workspaceGateway(request) || new Response(null, { status: 404 })
    if (advertise || fetchPack || (read && browse)) {
      return await gateway(request) || new Response(null, { status: 404 })
    }
    return new Response(null, { status: 404 })
  }
  if (read && (pathname.startsWith('/assets/') || previewFiles.has(pathname))) {
    const selected = await frontend()
    return selected.dir === resolve(project) ? backend(request) : selected.assets(request)
  }
  if (pathname === '/vendor/qrcode-generator/qrcode.mjs') return backend(request)
  if (shareAssetPaths.has(pathname)) return shareAssets(request)
  if (/^\/api\/media\/(?:chunks|[A-Za-z0-9_-]{43}\/[A-Za-z0-9_-]{43})$/.test(pathname)) return backend(request)
  if ((request.method === 'POST' && notificationWrites.has(pathname)) || apiPaths.has(pathname) || (read && readPaths.test(pathname))
      || (read && (pathname === '/vapid-public-key' || /^\/andfs\/blocks\/[A-Za-z0-9_-]{43}$/.test(pathname)))) {
    return backend(request)
  }
  return new Response(null, { status: 404 })
}, tls)

server.listen(Number(PORT), HOST, () => {
  console.log(`ANProto App listening on ${HOST}:${server.address().port}`)
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  server.close(error => { process.exitCode = error ? 1 : 0 })
  setTimeout(() => server.closeAllConnections(), 5000).unref()
})
