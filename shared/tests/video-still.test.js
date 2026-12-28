import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createVideoStills, pictureCrop } from '../server/video-still.js'

const id = 'V'.repeat(43)
const mediaOrigin = 'http://127.0.0.1:1'

// Stands in for ffmpeg: the first position is black, the next is a picture.
async function fixture(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'anproto-still-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const command = join(dir, 'ffmpeg')
  await fs.writeFile(command, `#!${process.execPath}
const args = process.argv.slice(2)
if (args[0] === '-version') process.exit(0)
require('node:fs').appendFileSync(${JSON.stringify(join(dir, 'calls'))}, args.join(' ') + '\\n')
if (args.at(-1) === '-') console.error('Stream #0:0: Video: h264, yuv420p, 720x1280, 30 fps\\n crop=720:720:0:280')
else process.stdout.write(args.includes('0.5') ? Buffer.alloc(9000) : require('node:crypto').randomBytes(9000))
`, { mode: 0o755 })
  const readMedia = request => new Response(null, request.url.endsWith(id)
    ? { headers: { 'content-type': 'video/mp4' } } : { status: 404 })
  return { dir, options: { dataDir: join(dir, 'stills'), mediaOrigin, readMedia, command } }
}
const get = (stills, name, method = 'GET') => stills.handleRequest(new Request('https://share.example/media/' + name + '/still.jpg', { method }))

test('video stills skip black frames, trim bars and are made once', async t => {
  const { dir, options } = await fixture(t)
  const stills = await createVideoStills(options)
  assert.equal(stills.path(id), '/media/' + id + '/still.jpg')
  const [first, second] = await Promise.all([get(stills, id), get(stills, id)])
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/jpeg')
  const bytes = Buffer.from(await first.arrayBuffer())
  assert.equal(bytes.length, 9000)
  assert.deepEqual(Buffer.from(await second.arrayBuffer()), bytes)
  assert.equal((await get(stills, id, 'HEAD')).headers.get('content-length'), '9000')
  assert.equal((await get(stills, id, 'POST')).status, 405)
  assert.deepEqual(Buffer.from(await (await get(await createVideoStills(options), id)).arrayBuffer()), bytes)
  const calls = (await fs.readFile(join(dir, 'calls'), 'utf8')).trim().split('\n')
  assert.equal(calls.length, 4)
  assert.ok(calls.every(call => call.includes('-protocol_whitelist http,tcp -f mov') && call.includes(mediaOrigin + '/media/' + id)))
  assert.match(calls[3], /crop=720:720:0:280,scale/)
})

test('missing media and missing ffmpeg leave previews unchanged', async t => {
  const { options } = await fixture(t)
  const stills = await createVideoStills(options)
  assert.equal((await get(stills, 'X'.repeat(43))).status, 404)
  assert.equal(await stills.handleRequest(new Request('https://share.example/media/' + id)), null)
  assert.equal(await createVideoStills({ ...options, command: options.command + '-missing' }), null)
})

test('a dark scene is not cropped to a sliver', () => {
  const log = crop => 'Video: h264, yuv420p, 1280x720, 30 fps\n crop=' + crop
  assert.equal(pictureCrop(log('960:720:160:0')), 'crop=960:720:160:0')
  assert.equal(pictureCrop(log('40:30:600:300')), null)
  assert.equal(pictureCrop('no video'), null)
})
