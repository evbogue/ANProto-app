import { gitObjectsQuery, gitTransportMethod } from '../shared/server/git-read.js'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

function browseFeedProxy(origin, backend) {
  function install(server) {
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url, 'http://localhost')
      const media = /^\/(?:blobs|media)\/[A-Za-z0-9_-]{43}$/.test(url.pathname)
      if (!media) return next()
      const methods = ['GET', 'HEAD']
      if (!methods.includes(request.method)) {
        response.writeHead(405, { Allow: methods.join(', ') }).end()
        return
      }
      if (media) {
        const fetchMedia = source => fetch(new URL(url.pathname, source), {
          method: request.method, redirect: 'error', signal: AbortSignal.timeout(12000),
          headers: request.headers.range ? { Range: request.headers.range } : {},
        })
        try {
          let result = await fetchMedia(backend).catch(() => null)
          if (!result?.ok && result?.status !== 416) {
            await result?.body?.cancel()
            result = await fetchMedia(origin)
          }
          const headers = Object.fromEntries(['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']
            .filter(header => result.headers.has(header)).map(header => [header, result.headers.get(header)]))
          response.writeHead(result.status, headers)
          if (!result.body) {
            response.end()
            return
          }
          const stream = Readable.fromWeb(result.body)
          response.once('close', () => stream.destroy())
          stream.on('error', () => response.destroy())
          stream.pipe(response)
        } catch {
          response.writeHead(502).end()
        }
        return
      }

    })
  }

  return { name: 'preview-feed-proxy', enforce: 'pre', configureServer: install, configurePreviewServer: install }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), ['ANPROTO_PREVIEW_', 'WIREDOVE_PREVIEW_', 'ANPROTO_GIT_', 'VITE_APDS_HOSTED', 'VITE_ANBOT_HOSTED', 'VITE_WIREDOVE_HOSTED'])
  const backend = (env.ANPROTO_PREVIEW_BACKEND ?? env.WIREDOVE_PREVIEW_BACKEND) || 'http://127.0.0.1:8000'
  const feedBackend = env.ANPROTO_PREVIEW_FEED_BACKEND ?? env.WIREDOVE_PREVIEW_FEED_BACKEND
  const shareBackend = env.ANPROTO_PREVIEW_SHARE_BACKEND ?? env.WIREDOVE_PREVIEW_SHARE_BACKEND
  const gitBackend = (env.ANPROTO_PREVIEW_GIT_BACKEND ?? env.WIREDOVE_PREVIEW_GIT_BACKEND) || backend
  const sourceRepo = env.ANPROTO_GIT_REPO?.trim() || ''
  if (sourceRepo && !/^[A-Za-z0-9_-]{43}$/.test(sourceRepo)) {
    throw new Error('ANPROTO_GIT_REPO must be a full ANProto repository hash in URL-safe Base64.')
  }
  const proxy = Object.fromEntries(
    ['/api/private-threads/', '/api/private-inbox/', '/records/sync', '/gossip/heads/v2', '/andfs/blocks', '/api/notifications', '/vapid-public-key', '/api/application', '/sync/status', '/posts']
      .map(path => [path, { target: backend, changeOrigin: true }]),
  )
  const gitProxy = target => ({
    target, changeOrigin: true,
    bypass(request) {
      const url = new URL(request.url, 'http://localhost')
      const objects = gitObjectsQuery(url)
      if (objects !== null) {
        if (request.method !== 'GET') return false
        return objects ? undefined : false
      }
      const method = gitTransportMethod(url)
      if (method !== null) return request.method === method ? undefined : false
      if (!['GET', 'HEAD'].includes(request.method) || url.pathname.endsWith('/accept-proposal')) return false
    },
  })
  if (env.ANPROTO_GIT_REPOSITORIES) {
    const repositories = JSON.parse(env.ANPROTO_GIT_REPOSITORIES)
    if (!repositories || typeof repositories !== 'object' || Array.isArray(repositories)) {
      throw new Error('ANPROTO_GIT_REPOSITORIES must map full repository IDs to upstream origins')
    }
    for (const [id, origin] of Object.entries(repositories)) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(id) || id === sourceRepo || typeof origin !== 'string') {
        throw new Error('Invalid or duplicate repository in ANPROTO_GIT_REPOSITORIES')
      }
      const url = new URL(origin)
      if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/') {
        throw new Error('Git upstream must be an HTTP(S) origin')
      }
      proxy['^/(?:api/)?git/' + id + '(?:\\.git)?/'] = gitProxy(url.origin)
    }
  }
  proxy['^/(api/)?git/'] = gitProxy(gitBackend)
  proxy['^/media/[A-Za-z0-9_-]{43}$'] = { target: backend, changeOrigin: true }

  proxy['/api/media'] = { target: backend, changeOrigin: true }
  proxy['^/blobs/[A-Za-z0-9_-]{43}$'] = { target: backend, changeOrigin: true }
  proxy['^/blobs/anblob(?::|%3[Aa])v1(?::|%3[Aa])(?:raw|chunked)(?::|%3[Aa])sha256(?::|%3[Aa])[A-Za-z0-9_-]{43}$'] = {
    target: backend,
    changeOrigin: true,
    bypass: request => ['GET', 'HEAD'].includes(request.method) ? undefined : false,
  }
  if (shareBackend) proxy['/api/share'] = { target: shareBackend, changeOrigin: true }

  const transportFiles = [
    'websocket.js', 'gossip.js', 'network_queue.js', 'moderation.js',
    'adaptive_concurrency.js', 'perf.js', 'anproto_blob.js',
  ]

  return {
    plugins: [react(), tailwindcss(), feedBackend && browseFeedProxy(feedBackend, backend)],
    define: {
      'import.meta.env.VITE_APDS_HOSTED': JSON.stringify(env.VITE_APDS_HOSTED ?? env.VITE_ANBOT_HOSTED ?? env.VITE_WIREDOVE_HOSTED ?? ''),
      'import.meta.env.ANPROTO_GIT_REPO': JSON.stringify(sourceRepo),
      'import.meta.env.ANPROTO_PREVIEW_REMOTE_FEED': JSON.stringify(Boolean(feedBackend)),
      'import.meta.env.ANPROTO_PREVIEW_SHARE_ORIGIN': JSON.stringify(shareBackend ? new URL(shareBackend).origin : null),
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        apds: fileURLToPath(new URL('./src/peer-apds.js', import.meta.url)),
      },
    },
    server: {
      fs: { allow: ['.', '../shared/client', '../shared/vendor', ...transportFiles.map(file => '../shared/' + file)].map(path => fileURLToPath(new URL(path, import.meta.url))) },
      proxy,
    },
    preview: { proxy },
  }
})
