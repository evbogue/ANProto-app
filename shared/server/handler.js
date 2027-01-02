import * as fs from 'node:fs/promises'
import { env as processEnv, cwd } from 'node:process'
import { resolve } from 'node:path'
import { createNotificationsService } from '../notifications_server.js'
import { createAndFsMediaService } from '../andfs_media_server.js'
import { createApdsRecordStore } from './apds-record-store.js'
import { createPublicShare } from './public-share.js'
import { createVideoStills } from './video-still.js'
import { gitObjectsQuery, gitTransportMethod } from './git-read.js'
import { createStaticHandler } from './static.js'

const workspaceGitRead = /^\/api\/git\/[A-Za-z0-9_-]+\/(overview|tree|blob|refs|commits|commit|diff|compare|bundle|objects)$/
const workspaceGitRaw = /^\/git\/[A-Za-z0-9_-]+\/raw\/.+/

function workspaceGitPage(url) {
  if (url.pathname === '/git' || url.pathname === '/git/') return 'workspace/'
  const scope = /^\/git\/([A-Za-z0-9_-]+)(\/.*)?$/.exec(url.pathname)
  if (!scope) return null
  const [, repo, rest = ''] = scope
  const query = new URLSearchParams()
  let view = ''
  const revision = url.searchParams.get('rev')
  const offset = url.searchParams.get('offset')
  if (revision !== null) query.set('rev', revision)
  const commit = /^\/commit\/([0-9a-f]{40})(?:\/(blob|diff)\/(.+))?$/.exec(rest)
  const compare = /^\/compare\/(.+?)\.\.\.(.+)$/.exec(rest)
  if (commit) {
    view = '/' + (commit[2] || 'commit') + (commit[3] ? '/' + commit[3] : '')
    query.set('rev', commit[1])
  } else if (compare) {
    view = '/compare'
    query.delete('rev')
    query.set('base', decodeURIComponent(compare[1]))
    query.set('head', decodeURIComponent(compare[2]))
    const path = url.searchParams.get('diff')
    if (path) view += '/' + path.split('/').map(encodeURIComponent).join('/')
  } else if (/^\/(refs|commits|tree(?:\/.+)?|blob\/.+)$/.test(rest)) {
    view = rest
  } else if (rest !== '' && rest !== '/') return null
  if (offset !== null && (!view || view === '/commits' || /^\/tree(?:\/|$)/.test(view))) query.set('offset', offset)
  return 'workspace/git/' + repo + view + (query.size ? '?' + query : '')
}

export function createWorkspaceGitGateway(value) {
  if (!value) return null
  const upstream = new URL(value)
  if (!['http:', 'https:'].includes(upstream.protocol) || upstream.href !== upstream.origin + '/') {
    throw new Error('WORKSPACE_GIT_UPSTREAM must be an HTTP(S) origin')
  }
  return async request => {
    const url = new URL(request.url)
    const objects = gitObjectsQuery(url)
    if (objects !== null) {
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
      if (!objects) return new Response(null, { status: 400 })
    }
    if (['GET', 'HEAD'].includes(request.method)) {
      const legacy = /^\/(?:refs$|commits$|tree(?:\/|$)|blob\/|commit\/|raw\/|compare\/)/
      if (legacy.test(url.pathname)) {
        try {
          const result = await fetch(new URL('/sync/status', upstream.origin), {
            redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
          })
          if (!result.ok) return new Response(null, { status: 503 })
          const id = (await result.json()).selection?.repoId
          if (!/^[A-Za-z0-9+/_-]{43}=?$/.test(id)) return new Response(null, { status: 404 })
          const repo = id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
          url.pathname = '/git/' + repo + url.pathname
        } catch { return new Response(null, { status: 503 }) }
      }
      const page = workspaceGitPage(url)
      if (page) {
        const target = new URL('/', url.origin)
        target.hash = page
        return new Response(null, { status: 307, headers: { location: '/' + target.hash, 'cache-control': 'no-store' } })
      }
    }
    const transport = gitTransportMethod(url)
    if (transport === false) return new Response(null, { status: 404 })
    const peerRead = /^\/(?:gossip\/heads|posts\/[A-Za-z0-9_-]{43}|blocks\/[A-Za-z0-9_-]+|media\/[A-Za-z0-9_-]{43}\/[A-Za-z0-9_-]{43})$/.test(url.pathname)
    const peerWrite = url.pathname === '/gossip' ? 'POST'
      : /^\/uploads\/[A-Za-z0-9_-]{43}\/[A-Za-z0-9_-]{43}$/.test(url.pathname) ? 'PUT' : null
    const peerProfile = url.pathname === '/profiles' && request.method === 'GET'
    if (transport || peerRead || peerWrite || peerProfile) {
      const methods = transport || peerWrite ? [transport || peerWrite] : ['GET', 'HEAD']
      if (!methods.includes(request.method)) return new Response(null, { status: 405, headers: { allow: methods.join(', ') } })
      const headers = new Headers()
      for (const key of ['authorization', 'content-encoding', 'content-length', 'content-type', 'git-protocol', 'range']) {
        if (request.headers.has(key)) headers.set(key, request.headers.get(key))
      }
      try {
        const response = await fetch(new URL(url.pathname + url.search, upstream.origin), {
          redirect: 'error', signal: request.signal, method: request.method, headers,
          ...(request.body ? { body: request.body, duplex: 'half' } : {}),
        })
        const responseHeaders = new Headers({
          'content-type': response.headers.get('content-type') || 'application/octet-stream',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-security-policy': 'sandbox',
        })
        for (const key of ['accept-ranges', 'content-range', 'content-disposition']) {
          if (response.headers.has(key)) responseHeaders.set(key, response.headers.get(key))
        }
        return new Response(response.body, { status: response.status, headers: responseHeaders })
      } catch {
        return new Response('APDS Git transport unavailable\n', { status: 503 })
      }
    }
    const raw = workspaceGitRaw.test(url.pathname) || /^\/git\/[A-Za-z0-9_-]+\/commit\/[0-9a-f]{40}\/raw\/.+/.test(url.pathname)
    const bundle = /^\/api\/git\/[A-Za-z0-9_-]+\/bundle$/.test(url.pathname)
    const binary = raw || bundle
    const socialWrite = url.pathname === '/posts' || url.pathname === '/profiles'
    const socialRecord = url.pathname === '/raw' && url.searchParams.has('post')
    const socialBlock = /^\/blobs\/[A-Za-z0-9_-]{43}$/.test(url.pathname) && ['GET', 'HEAD'].includes(request.method)
    if (!raw && !socialWrite && !socialRecord && !socialBlock && url.pathname !== '/sync/status' && !workspaceGitRead.test(url.pathname)) return null
    if (!(socialWrite ? ['POST'] : ['GET', 'HEAD']).includes(request.method)) {
      return new Response(null, { status: 405, headers: { allow: socialWrite ? 'POST' : 'GET, HEAD' } })
    }
    const headers = new Headers({
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    })
    try {
      const response = await fetch(new URL(url.pathname + url.search, upstream.origin), {
        redirect: 'error', signal: AbortSignal.any([request.signal, AbortSignal.timeout(bundle ? 120000 : 15000)]),
        headers: { accept: binary || socialBlock ? '*/*' : 'application/json', ...(socialWrite ? { 'content-type': 'application/json' } : {}) },
        ...(socialWrite ? { method: 'POST', body: request.body, duplex: 'half' } : {}),
      })
      const type = response.headers.get('content-type')
      if (binary || socialBlock) {
        headers.set('content-security-policy', 'sandbox')
        headers.set('content-type', response.ok && type ? type : 'application/octet-stream')
        if (bundle && response.ok) {
          for (const key of ['content-disposition', 'content-length']) {
            if (response.headers.has(key)) headers.set(key, response.headers.get(key))
          }
        }
      } else {
        headers.set('content-type', 'application/json')
        if (response.ok && !type?.startsWith('application/json')) {
          await response.body?.cancel()
          return new Response(null, { status: 502, headers })
        }
      }
      if (request.method === 'HEAD') await response.body?.cancel()
      return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers })
    } catch {
      return new Response(null, { status: 503, headers })
    }
  }
}

function createGitLogReader(upstream) {
  const gateway = createWorkspaceGitGateway(upstream)
  return gateway && (async (repo, commit) => {
    const response = await gateway(new Request('http://localhost/api/git/' + repo + '/commits?rev=' + commit))
    if (!response.ok) throw Error('Commit log unavailable')
    return (await response.json()).commits
  })
}

// Both listeners use this exact route graph and on-disk formats.
export async function createAnprotoAppHandler({ env = processEnv, root = cwd(), notificationsOptions = {}, siteFeedAuthor, createPrivateThreads } = {}) {
  const application = createApdsRecordStore({ origin: env.APDS_ORIGIN, onSaved })
  const workspaceGit = createWorkspaceGitGateway(env.WORKSPACE_GIT_UPSTREAM)
  root = await fs.realpath(root)
  const dataDir = resolve(root, env.DATA_DIR || './data')
  const applicationDir = resolve(root, env.APPLICATION_DATA_DIR || `${dataDir}/application`)
  const blobDir = resolve(root, env.BLOB_DIR || `${dataDir}/blobs`)
  const mediaDir = resolve(root, env.MEDIA_DATA_DIR || dataDir)
  const configFile = resolve(root, env.VAPID_CONFIG_PATH || './config.json')
  const media = await createAndFsMediaService({ dataDir: mediaDir, apdsOrigin: env.APDS_ORIGIN,
    ...(env.MEDIA_MAX_BYTES ? { maxMediaBytes: Number(env.MEDIA_MAX_BYTES) } : {}),
    ...(env.MEDIA_QUOTA_BYTES ? { quotaBytes: Number(env.MEDIA_QUOTA_BYTES) } : {}),
    ...(env.MEDIA_MIN_FREE_BYTES ? { minFreeBytes: Number(env.MEDIA_MIN_FREE_BYTES) } : {}),
    legacyUpstream: env.LEGACY_BLOB_UPSTREAM })
  const notifications = await createNotificationsService({
    dataDir, subsFile: `${dataDir}/subscriptions.json`, stateFile: `${dataDir}/state.json`, configFile,
    vapidSubject: env.VAPID_SUBJECT, pushIconUrl: env.PUSH_ICON_URL,
    relayUrl: env.NOTIFICATIONS_RELAY_URL, relayPollIntervalMs: env.NOTIFICATIONS_RELAY_POLL_MS,
    authorProfileOrigin: env.APDS_ORIGIN,
    authorProfileFallbackOrigin: env.NOTIFICATIONS_PROFILE_FALLBACK_URL ?? 'https://apds.anproto.com',
    readAvatar: (path, signal) => media.handleRequest(new Request('http://localhost' + path, { signal })),
    privatePush: env.ANPROTO_PRIVATE_PUSH === '1' && Boolean(createPrivateThreads),
    ...notificationsOptions,
  })
  const privateThreads = createPrivateThreads?.(
    env.ANPROTO_PRIVATE_PUSH === '1' ? notifications.confirmPrivateMessage : undefined)
  notifications.startRelayPolling()
  function onSaved(record) {
    notifications.confirmPost(record).catch(error => console.warn('Post notification failed', error.message))
  }
  async function notifyHostedPost(response) {
    const receipt = await response.json()
    if (receipt.status !== 'published' || receipt.relayed === false || !/^[A-Za-z0-9+/]{43}=$/.test(receipt.id)) return
    const url = new URL('/raw', env.WORKSPACE_GIT_UPSTREAM)
    url.searchParams.set('post', receipt.id)
    const raw = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) })
    if (!raw.ok) throw Error('Confirmed post could not be retrieved')
    const record = await raw.json()
    if (record.id === receipt.id) await notifications.confirmPost(record)
  }
  const host = !env.HOST || env.HOST === '0.0.0.0' ? '127.0.0.1' : env.HOST
  const stills = await createVideoStills({ dataDir: resolve(dataDir, 'video-stills'), readMedia: media.handleRequest,
    mediaOrigin: env.PORT && 'http://' + host + ':' + env.PORT, command: env.FFMPEG_PATH || 'ffmpeg' })
  const publicShare = await createPublicShare({ origin: env.PUBLIC_SHARE_ORIGIN ?? env.WIREDOVE_PUBLIC_SHARE_ORIGIN,
    appOrigin: env.PUBLIC_SHARE_APP_ORIGIN ?? env.WIREDOVE_PUBLIC_SHARE_APP_ORIGIN, siteFeedAuthor, browserDatabase: env.APDS_BROWSER_DATABASE,
    dataDir: resolve(dataDir, 'public-share'),
    readRecords: application.readRecords, readMedia: media.handleRequest, videoStill: stills?.path,
    readGitLog: createGitLogReader(env.WORKSPACE_GIT_UPSTREAM || env.ANPROTO_GIT_UPSTREAM) })
  await fs.mkdir(blobDir, { recursive: true })
  const privatePaths = [dataDir, applicationDir, blobDir, mediaDir, configFile]
  // A configured data directory may itself be a symlink within the checkout.
  privatePaths.push(...await Promise.all(privatePaths.map(path => fs.realpath(path).catch(() => path))))
  const staticFiles = createStaticHandler({ root, privatePaths })
  const legacyBlob = async request => {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/blobs/')) return null
    let id
    try { id = decodeURIComponent(url.pathname.slice('/blobs/'.length)) }
    catch { return new Response('bad blob id', { status: 400 }) }
    if (!/^anblob:v1:(raw|chunked):sha256:[A-Za-z0-9_-]+$/.test(id)) return new Response('bad blob id', { status: 400 })
    const file = `${blobDir}/${encodeURIComponent(id)}`
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
    }
    try {
      const stat = await fs.stat(file)
      return new Response(request.method === 'HEAD' ? null : await fs.readFile(file), { headers: {
        'access-control-allow-origin': '*', 'content-type': 'application/octet-stream', 'content-length': String(stat.size), 'cache-control': 'public, max-age=31536000, immutable' } })
    } catch (error) { if (error.code === 'ENOENT') return new Response(null, { status: 404 }); throw error }
  }
  return async request => {
    let pathname
    try { pathname = decodeURIComponent(new URL(request.url).pathname) }
    catch { return new Response(null, { status: 400 }) }
    if (privateThreads && pathname.startsWith('/api/private-threads/')) return privateThreads(request)
    if (pathname === '/vendor/qrcode-generator/qrcode.mjs') {
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
      const source = request.method === 'HEAD' ? null : await fs.readFile(new URL(import.meta.resolve('qrcode-generator')))
      return new Response(source, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } })
    }
    if (/^\/(?:data(?:\/|$)|config\.json$|\.git(?:\/|$))/.test(pathname)) return new Response(null, { status: 404 })
    const blockRoute = /^\/blobs\/[A-Za-z0-9_-]{43}$/.test(pathname) && ['GET', 'HEAD'].includes(request.method)
    const git = !blockRoute && await workspaceGit?.(request)
    if (git) {
      if (git.ok && pathname === '/posts' && request.method === 'POST') {
        notifyHostedPost(git.clone()).catch(error => console.warn('Hosted post notification failed', error.message))
      }
      return git
    }
    const still = await stills?.handleRequest(request)
    if (still) return still
    for (const service of [application.handleRequest, media.handleRequest, legacyBlob, notifications.handleRequest]) {
      const response = await service(request)
      if (response) {
        if (blockRoute && service === media.handleRequest && response.status === 404 && workspaceGit) {
          return await workspaceGit(request) || response
        }
        return response
      }
    }
    const share = await publicShare?.(request)
    if (share) return share
    const response = await staticFiles(request)
    if (pathname.startsWith('/client/') || pathname.startsWith('/vendor/')) response.headers.set('access-control-allow-origin', '*')
    return response
  }
}
