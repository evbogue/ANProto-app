import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'

const stillPath = /^\/media\/([A-Za-z0-9_-]{43})\/still\.jpg$/
const demuxers = { 'video/mp4': 'mov', 'video/quicktime': 'mov', 'video/webm': 'matroska' }
const maxStillBytes = 4 * 1024 * 1024
const maxWaiting = 8

// A flat JPEG repeats the same few bytes, while a real picture barely
// compresses any further.
export const isFlatImage = bytes => deflateSync(bytes).length * 4 < bytes.length

function run(command, args, timeoutMs = 20000) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const output = []
    let size = 0, log = ''
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', bytes => {
      size += bytes.length
      if (size > maxStillBytes) child.kill('SIGKILL')
      else output.push(bytes)
    })
    child.stderr.on('data', text => { log = (log + text).slice(-65536) })
    child.on('error', () => { clearTimeout(timer); resolve(null) })
    child.on('close', code => { clearTimeout(timer); resolve(code === 0 ? { bytes: Buffer.concat(output), log } : null) })
  })
}

// Crop black bars only when a sizeable picture remains.
export function pictureCrop(log) {
  const size = /Video:.*?\b(\d{2,5})x(\d{2,5})\b/.exec(log)
  const crop = [...log.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)].at(-1)
  if (!size || !crop) return null
  const [long, short] = [Number(size[1]), Number(size[2])].sort((a, b) => b - a)
  const [width, height] = [Number(crop[1]), Number(crop[2])]
  return Math.min(width, height) * 3 >= short && Math.max(width, height) * 3 >= long ? crop[0] : null
}

// Link previews need a picture even when a post has no usable poster. Stills
// are optional: without ffmpeg the preview keeps the author's photo.
export async function createVideoStills({ dataDir, mediaOrigin, readMedia, command = 'ffmpeg' }) {
  if (!mediaOrigin || !await run(command, ['-version'], 5000)) return null
  await fs.mkdir(dataDir, { recursive: true })
  const jobs = new Map()
  const failed = new Set()
  let queue = Promise.resolve()

  async function create(id, format) {
    // Only this server's own media may be opened, with a fixed file format.
    const input = ['-nostdin', '-hide_banner', '-threads', '1', '-protocol_whitelist', 'http,tcp', '-f', format]
    for (const seconds of ['0.5', '3', '10']) {
      const source = [...input, '-ss', seconds, '-i', mediaOrigin + '/media/' + id, '-an', '-sn', '-dn']
      const detected = await run(command, [...source, '-frames:v', '3', '-vf', 'cropdetect=limit=24:round=2:skip=0', '-f', 'null', '-'])
      const crop = detected && pictureCrop(detected.log)
      const still = await run(command, [...source, '-frames:v', '1',
        '-vf', (crop ? crop + ',' : '') + "scale='min(1200,iw)':-2", '-q:v', '4', '-f', 'mjpeg', 'pipe:1'])
      if (!still?.bytes.length || isFlatImage(still.bytes)) continue
      const temp = join(dataDir, id + '.' + crypto.randomUUID() + '.tmp')
      try {
        await fs.writeFile(temp, still.bytes)
        await fs.rename(temp, join(dataDir, id + '.jpg'))
      } finally { await fs.unlink(temp).catch(() => {}) }
      return still.bytes
    }
    return null
  }

  async function read(id) {
    try { return await fs.readFile(join(dataDir, id + '.jpg')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (failed.has(id)) return null
    if (jobs.has(id)) return jobs.get(id)
    if (jobs.size >= maxWaiting) return undefined
    // One frame at a time keeps small servers responsive.
    const job = queue.then(async () => {
      const media = await readMedia(new Request(mediaOrigin + '/media/' + id, { method: 'HEAD' }))
      const format = media?.ok && demuxers[media.headers.get('content-type')]
      const bytes = format ? await create(id, format) : null
      if (!bytes && format) failed.add(id)
      return bytes
    }).catch(() => null).finally(() => jobs.delete(id))
    jobs.set(id, job)
    queue = job
    return job
  }

  return {
    // Start at once so the picture is ready when a crawler asks for it.
    path(id) {
      if (failed.has(id)) return null
      void read(id).catch(() => {})
      return '/media/' + id + '/still.jpg'
    },
    async handleRequest(request) {
      const id = stillPath.exec(new URL(request.url).pathname)?.[1]
      if (!id) return null
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } })
      const bytes = await read(id)
      if (!bytes) return new Response(null, { status: bytes === undefined ? 503 : 404, headers: { 'cache-control': 'no-store' } })
      return new Response(request.method === 'HEAD' ? null : bytes, { headers: {
        'content-type': 'image/jpeg', 'content-length': String(bytes.length), 'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
      } })
    },
  }
}
