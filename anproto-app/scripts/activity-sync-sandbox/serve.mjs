// Run with: node anproto-app/scripts/activity-sync-sandbox/serve.mjs
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { privateOrder } from '../../../shared/server/private-order.js'

const root = import.meta.dirname
const directory = await mkdtemp(join(tmpdir(), 'anproto-activity-sync-'))
const output = join(directory, 'dist')
const port = Number(process.env.PORT || 4180)
const origin = 'http://127.0.0.1:' + port
const session = randomUUID()
const order = privateOrder(join(directory, 'relay'))
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

try {
  await build({
    configFile: false, root, plugins: [react(), tailwind()],
    resolve: { alias: { '@': resolve(root, '../../src'), apds: resolve(root, '../../src/peer-apds.js') } },
    build: { outDir: output },
  })
  const server = createServer(async (incoming, outgoing) => {
    outgoing.setHeader('Content-Security-Policy', policy)
    outgoing.setHeader('Cache-Control', 'no-store')
    outgoing.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      const url = new URL(incoming.url, origin)
      if (url.origin !== origin || !['127.0.0.1:' + port, 'localhost:' + port].includes(incoming.headers.host)) {
        outgoing.writeHead(403).end()
        return
      }
      if (url.pathname === '/sandbox-session' && incoming.method === 'GET') {
        outgoing.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ session }))
        return
      }
      if (url.pathname.startsWith('/api/private-threads/')) {
        if (incoming.headers.origin && incoming.headers.origin !== 'http://' + incoming.headers.host) {
          outgoing.writeHead(403).end()
          return
        }
        const hasBody = incoming.method === 'POST'
        const request = new Request(url, {
          method: incoming.method, headers: incoming.headers,
          ...(hasBody && { body: Readable.toWeb(incoming), duplex: 'half' }),
        })
        const response = await order(request)
        const headers = { ...Object.fromEntries(response.headers) }
        for (const name of Object.keys(headers)) if (name.startsWith('access-control-')) delete headers[name]
        outgoing.writeHead(response.status, headers)
        outgoing.end(Buffer.from(await response.arrayBuffer()))
        return
      }
      const path = url.pathname === '/' ? '/index.html' : url.pathname
      if (incoming.method !== 'GET' || !/^\/(?:index\.html|assets\/[\w.-]+)$/.test(path)) {
        outgoing.writeHead(404).end()
        return
      }
      const bytes = await readFile(join(output, path))
      outgoing.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' }).end(bytes)
    } catch (error) {
      outgoing.writeHead(error.code === 'ENOENT' ? 404 : 500).end()
    }
  })
  server.listen(port, '127.0.0.1', () => console.log('Activity sync sandbox: ' + origin))
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => server.close(async () => {
    await rm(directory, { recursive: true, force: true })
  }))
} catch (error) {
  await rm(directory, { recursive: true, force: true })
  throw error
}
