// Run from the repository root: node anproto-app/scripts/test-media-library-browser.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { chromium } from './isolated-browser.mjs'

const shared = new URL('../../shared/', import.meta.url)
const server = createServer(async (request, response) => {
  if (!request.url.endsWith('.js')) return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')
  try {
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(new URL('.' + request.url, shared)))
  } catch { response.writeHead(404).end() }
}).listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  const result = await page.evaluate(async () => {
    const { createMediaLibrary } = await import('/client/media-library.js')
    const { syncAndFSMedia, readAndFSBlob } = await import('/client/andfs.js')
    const { createAndFS, SIZE } = await import('/vendor/andfs/andfs.js')
    const { memoryStore } = await import('/vendor/andfs/stores.js')
    const origin = memoryStore(), files = createAndFS({ store: origin })
    const fetched = []
    let corrupt, failAfter = Infinity
    const fetchImpl = async url => {
      const id = url.split('/').at(-1)
      if (fetched.push(id) > failAfter) return new Response(null, { status: 503 })
      const bytes = await origin.get(id)
      if (id === corrupt) bytes[0] ^= 1
      return new Response(bytes)
    }
    // The second chunk is the same in every file.
    const make = async seed => {
      const data = new Uint8Array(SIZE * 6 + 9)
      for (let index = 0; index < 7; index++) data.fill(index === 1 ? 99 : seed * 10 + index, index * SIZE, (index + 1) * SIZE)
      const { manifestHash } = await files.add(data)
      return { type: 'video', mime: 'video/mp4', andfs: manifestHash, media_size: data.length }
    }
    const [one, two, three] = [await make(1), await make(2), await make(3)]
    let room = one.media_size * 2.5
    const library = createMediaLibrary({ name: 'library-test', maxBytes: room, estimate: () => ({}) })
    const options = { library, fetchImpl, baseURL: location.origin }
    const refused = async meta => { try { await syncAndFSMedia(meta, options); return false } catch { return true } }
    const out = {}
    corrupt = JSON.parse(new TextDecoder().decode(await origin.get(one.andfs))).chunks[4]
    out.corruptRefused = await refused(one) && !await library.has(one.andfs) && !await library.get(corrupt)
    corrupt = null; fetched.length = 0
    out.synced = await syncAndFSMedia(one, options)
    out.resumed = fetched.length < 8
    fetched.length = 0
    out.again = await syncAndFSMedia(one, options) && fetched.length === 0
    await new Promise(done => setTimeout(done, 5))
    await syncAndFSMedia(two, options)
    await new Promise(done => setTimeout(done, 5))
    await syncAndFSMedia(three, options)
    out.kept = [await library.has(one.andfs), await library.has(two.andfs), await library.has(three.andfs)]
    const blob = await readAndFSBlob(two, { ...options, store: library, fetchImpl: async () => new Response(null, { status: 404 }) })
    out.sharedChunkKept = blob.size === two.media_size
    out.tooLarge = await syncAndFSMedia({ ...one, media_size: room * 2 }, options)
    const tight = createMediaLibrary({ name: 'library-tight', estimate: () => ({ quota: one.media_size, usage: 0 }) })
    out.tightQuota = await syncAndFSMedia(one, { ...options, library: tight })
    return out
  })
  assert.deepEqual(result, { corruptRefused: true, synced: true, resumed: true, again: true, kept: [false, true, true],
    sharedChunkKept: true, tooLarge: false, tightQuota: false })
  console.log('Media library syncs verified blocks, resumes, and removes the oldest file when full.')
} finally {
  await browser?.close()
  await new Promise(done => server.close(done))
}
