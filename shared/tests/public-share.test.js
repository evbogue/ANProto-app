import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import { createProtocol } from '../client/protocol.js'
import { createPublicShare } from '../server/public-share.js'
import { anprotoMark } from '../client/ui/anproto-mark.js'
import { createApplicationBackend } from './fixtures/application-backend.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const protocol = createProtocol({ an, yaml })
const origin = 'https://share.example'
const webID = value => value.replace(/\+/g, '-').replace(/\//g, '_').slice(0, -1)

test('public shares resolve signed content, reserve collision-safe aliases, and verify after restart', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'wiredove-shares-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const archive = await createApplicationBackend({ dataDir: join(dataDir, 'archive') })
  const key = await an.gen()
  // The fixture expects noPhoto to be the most recent profile photo. Native
  // Ed25519 can sign several posts in one millisecond; equal timestamps use
  // the deterministic record-ID tie-break, not composition order.
  let timestamp = Date.now() - 1000
  const clock = t.mock.method(Date, 'now', () => timestamp++)
  const parent = await protocol.compose(key, "Parent post: I'm here & safe <script>alert(1)</script>", { name: 'Author <name>', bio: "I'm here & well", private: { v: 1, accepts: 'request', inbox: 'https://share.example' }, links: [{ label: 'My site', url: 'https://example.org/' }, { label: 'bad', url: 'javascript:alert(1)' }] })
  const image = 'B'.repeat(43)
  const reply = await protocol.compose(key, '[Link](https://example.org) <script>alert(0)</script>\n\n![Verified &#91;photo&#93; &#38; caption](/#' + image + ')\n\n![Unavailable photo](/#' + 'C'.repeat(43) + ')\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ', { reply: parent.id })
  const audioID = 'D'.repeat(43)
  const audio = await protocol.compose(key, 'Audio caption\n\n/#' + audioID, {
    type: 'audio', mime: 'audio/mpeg', andfs: audioID, media_url: '/#' + audioID, media_name: 'Voice & notes.mp3',
  })
  const videoID = 'E'.repeat(43)
  const video = await protocol.compose(key, '/#' + videoID, {
    type: 'video', mime: 'video/mp4', andfs: videoID, media_url: '/#' + videoID, media_name: 'Phone clip.mp4',
  })
  const withPhoto = await protocol.compose(key, 'Photo post', { name: 'Author <name>', image: '/#' + image })
  const barePhoto = await protocol.compose(key, 'Bare hash photo post', { name: 'Author <name>', image: 'D'.repeat(43) + '=' })
  const noPhoto = await protocol.compose(key, 'No photo post', { name: 'Author <name>', image: '/#' + 'C'.repeat(43) })
  const reaction = await protocol.compose(key, '', { type: 'reaction', target: parent.id, emoji: '👍', active: true })
  const repost = await protocol.compose(await an.gen(), '', { type: 'repost', target: parent.id, active: true, name: 'Ev <reader>' })
  const replyReactions = await Promise.all([key, await an.gen()].map(actor => protocol.compose(actor, '', { type: 'reaction', target: reply.id, emoji: '❤️', active: true })))
  clock.mock.restore()
  assert(withPhoto.timestamp < barePhoto.timestamp && barePhoto.timestamp < noPhoto.timestamp)
  for (const record of [reaction, repost, parent, reply, ...replyReactions, audio, video, withPhoto, barePhoto, noPhoto]) {
    const response = await archive.handleRequest(new Request(origin + '/api/application', { method: 'POST', body: JSON.stringify(record) }))
    assert.equal(response.status, 200)
  }
  const pathID = webID(reply.id)
  const conflict = pathID.slice(0, 8) + 'A'.repeat(35)
  await fs.writeFile(join(dataDir, 'aliases.json'), JSON.stringify([[pathID.slice(0, 8), conflict]]))
  const options = { origin, dataDir, readRecords: archive.readRecords, readMedia: request => {
    assert.equal(request.method, 'HEAD')
    if (request.url === origin + '/media/' + audioID) {
      return new Response(null, { headers: { 'Content-Type': 'audio/mpeg' } })
    }
    if (request.url === origin + '/media/' + videoID) {
      return new Response(null, { headers: { 'Content-Type': 'video/mp4' } })
    }
    if (request.url === origin + '/blobs/' + encodeURIComponent('D'.repeat(43) + '=')) {
      return new Response(null, { headers: { 'Content-Type': 'image/png' } })
    }
    if (request.url !== origin + '/media/' + image) return new Response(null, { status: 404 })
    return new Response(null, { headers: { 'Content-Type': 'image/png' } })
  } }
  let share = await createPublicShare(options)
  const request = (path, method) => share(new Request(origin + path, { method }))
  assert.equal(await request('/'), null)
  const parentHTML = await (await request('/' + webID(parent.id))).text()
  assert(parentHTML.includes('<span class="repost-attribution-icon"><svg'))
  assert(parentHTML.includes('<a href="/' + webID(repost.author) + '">Ev &lt;reader&gt;</a> reposted'))
  assert(parentHTML.includes('aria-label="Repost or quote"'))
  assert(parentHTML.includes('class="card-menu more-menu"'))
  assert(parentHTML.includes('React — create a keypair'))
  assert(parentHTML.includes('interact=react#'))
  assert(parentHTML.includes('interact=repost#'))
  assert(parentHTML.includes('interact=quote#'))
  assert(parentHTML.includes('interact=reply#'))
  assert(parentHTML.includes('interact=signin#'))
  assert(!parentHTML.includes('aria-label="Quote in app"'))
  assert(parentHTML.includes('data-activity-emoji="👍"'))
  assert(parentHTML.includes('data-filter="Reactions">Reactions 1'))
  assert(parentHTML.includes('data-filter="Replies">Replies 1'))
  assert(parentHTML.includes('data-kind="Reactions" data-emoji="👍"'))
  assert(parentHTML.includes('class="activity-excerpt" href="/' + webID(reply.id) + '"'))
  assert(parentHTML.includes('aria-label="View who reacted with 👍, 1.'))
  assert(parentHTML.includes('class="reaction-face"'))
  assert(!parentHTML.includes('class="reaction-total">1</span>'))
  assert(parentHTML.includes('class="reaction-total">2</span>'))
  assert(parentHTML.includes('class="reaction-preview">👍 Author &lt;name&gt;</span>'))
  assert(parentHTML.includes('<div class="reaction-who"><strong>👍 · 1</strong>'))
  assert(parentHTML.includes('<summary aria-label="View post activity"><svg'))
  const home = await createPublicShare({ ...options, siteFeedAuthor: parent.author })
  const homepage = await home(new Request(origin))
  const homeHTML = await homepage.text()
  assert.equal(homepage.status, 200)
  assert.ok(homeHTML.includes('<link rel="canonical" href="' + origin + '/">'))
  assert.ok(homeHTML.includes('Parent post'))
  assert.ok(homeHTML.includes('I&#39;m here &amp; well'))
  assert.ok(homeHTML.includes('I&#39;m here &amp; safe &lt;script&gt;'))
  assert.ok(!homeHTML.includes('&amp;#39;'))
  assert.ok(!homeHTML.includes('<script>'))
  assert.ok(homeHTML.includes('Unavailable photo'))
  assert.ok(homeHTML.includes('/app?interact=reply#' + parent.id))
  assert.ok(homeHTML.includes('/app?interact=follow#' + parent.author))
  assert.ok(homeHTML.includes('Join the conversation'))
  assert.ok(homeHTML.includes('name="apds-browser-database" content="wiredove-shadcn-preview-archive"'))
  assert.ok(homeHTML.includes('src="/client/ui/share-home.js"'))
  assert.ok(homeHTML.includes('Open ANProto App'))
  const homeProfileAlias = (await home(new Request(origin + '/api/share?id=' + webID(parent.author), { method: 'POST' })))
  const { url: homeProfileURL } = await homeProfileAlias.json()
  assert.ok(homeHTML.includes('data-share-url="' + homeProfileURL + '"'))
  assert.equal(new URL(homeProfileURL).pathname.length, 9)
  assert.equal((await home(new Request(homeProfileURL))).status, 200)
  const homeMark = homeHTML.match(/<a class="bar-brand" href="\/" aria-label="[^"]+ home">(<svg[\s\S]*?<\/svg>)/)?.[1]
  assert.ok(homeMark?.includes('<path d="' + anprotoMark.path + '"'))
  assert.ok(homeMark.includes('stroke="currentColor"'))
  assert.ok(homeMark.includes('<circle cx="' + anprotoMark.eye.cx + '"'))
  assert.ok(!homeMark.includes('M16 7h.01'))
  assert.ok(homeHTML.includes('aria-label="About ANProto"'))
  assert.ok(homeHTML.includes('role="tooltip"'))
  assert.ok(homeHTML.includes('href="https://example.org/"'))
  assert.ok(!homeHTML.includes('href="javascript:alert'))
  assert.ok(homeHTML.includes('href="/' + webID(parent.id) + '"'))
  const head = await home(new Request(origin, { method: 'HEAD' }))
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  const detail = await home(new Request(origin + '/' + webID(parent.id)))
  const detailHTML = await detail.text()
  assert.ok(detailHTML.includes('/app?interact=reply#' + parent.id))
  assert.ok(detailHTML.includes('aria-label="Thread"'))
  assert.ok(!detailHTML.includes('>Replies ('))
  assert.ok(detailHTML.includes('href="https://example.org/"'))
  const issue = id => request('/api/share?id=' + id, 'POST').then(response => response.json())
  const [a, b] = await Promise.all([issue(pathID), issue(pathID)])
  assert.equal(a.url, origin + '/' + pathID.slice(0, 9))
  assert.deepEqual(a, b)

  share = await createPublicShare(options)
  assert.equal((await issue(pathID)).url, a.url)
  assert.equal((await request('/' + pathID.slice(0, 8))).status, 404)
  const response = await request('/' + pathID.slice(0, 9))
  const html = await response.text()
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/)
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/)
  assert.match(response.headers.get('content-security-policy'), /frame-src https:\/\/www\.youtube-nocookie\.com/)
  assert(html.includes('data-youtube-embed="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&amp;rel=0&amp;playsinline=1"'))
  assert.match(response.headers.get('content-security-policy'), /img-src 'self' blob: https:\/\/i\.ytimg\.com;/)
  assert(html.includes('class="youtube-embed-thumbnail" src="https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" alt="" aria-hidden="true" loading="lazy" decoding="async" referrerpolicy="no-referrer"'))
  assert(!html.includes('<iframe'))
  assert(!html.includes('/client/ui/share-home.js'))
  assert(html.includes('<script type="module" src="/client/ui/share-gallery.js"></script>'))
  assert(html.includes('<div data-share-gallery><template data-gallery-image><img src="/media/' + image))
  assert(html.includes('<meta property="og:url" content="' + origin + '/' + pathID + '">'))
  assert(html.includes('<meta property="og:image" content="' + origin + '/media/' + image + '">'))
  assert(html.includes('<img src="/media/' + image + '" alt="Verified [photo] &amp; caption" loading="lazy" decoding="async">'))
  assert(html.includes('Unavailable photo'))
  assert(!html.includes('/media/' + 'C'.repeat(43)))
  assert(html.includes('href="https://example.org/"'))
  assert(html.includes('Parent post'))
  assert(!html.includes('>Parent message<'))
  assert(html.includes('Author &lt;name&gt;'))
  assert(!html.includes('<script>'))
  assert(html.includes('aria-hidden="true">AU</a>'))
  assert(html.includes('class="thread-child depth-1"'))
  assert(html.includes('data-share-url="' + a.url + '"'))
  assert(html.includes('>1 reply</a>') || html.includes('>0 replies</a>'))
  const withPhotoHTML = await (await request('/' + webID(withPhoto.id))).text()
  // Text-only post preview: post text in OG description, author avatar
  // (not the generic site mark) as OG image.
  assert(withPhotoHTML.includes('<meta property="og:description" content="Photo post">'))
  assert(withPhotoHTML.includes('<meta property="og:image" content="' + origin + '/media/' + image + '">'))
  assert(withPhotoHTML.includes('class="avatar" href="/' + webID(reply.author) + '" tabindex="-1" aria-hidden="true"><img src="/media/' + image + '" alt=""'))
  const barePhotoHTML = await (await request('/' + webID(barePhoto.id))).text()
  assert(barePhotoHTML.includes('class="avatar" href="/' + webID(reply.author) + '" tabindex="-1" aria-hidden="true"><img src="/blobs/' + 'D'.repeat(43) + '%3D" alt=""'))
  const noPhotoHTML = await (await request('/' + webID(noPhoto.id))).text()
  assert(noPhotoHTML.includes('class="avatar" href="/' + webID(reply.author) + '" tabindex="-1" aria-hidden="true">'))
  assert(!noPhotoHTML.includes('<img src="/media/' + 'C'.repeat(43) + '"'))
  assert(html.includes(homeMark))
  assert(!html.includes('M16 7h.01'))
  assert(html.includes('class="bar-signin"'))
  assert(html.includes('<span>Sign in</span>'))
  assert(html.includes('aria-label="About" title="About"'))
  assert(!html.includes('/dove_sm.png'))
  assert(html.includes('href="/?enter=shared#' + reply.id + '"'))
  assert(html.includes('class="date" href="/' + pathID + '"'))
  assert(html.includes('class="date" href="/' + webID(parent.id) + '"'))
  assert.equal((await request('/' + pathID, 'HEAD')).body, null)
  assert.equal((await request('/api/share?id=' + pathID)).status, 405)
  assert.equal((await request('/' + pathID, 'POST')).status, 405)
  const profile = await issue(webID(reply.author))
  assert.equal(new URL(profile.url).pathname.length, 9)
  const profileHTML = await (await request(new URL(profile.url).pathname)).text()
  assert(profileHTML.includes('<h1>'))
  assert(profileHTML.includes('I&#39;m here &amp; well'))
  assert(profileHTML.includes('My site'))
  assert(profileHTML.includes('Join the conversation'))
  assert(profileHTML.includes('>Message</a>'))
  assert(!profileHTML.includes('>Draft</a>'))
  assert(profileHTML.includes('href="/?enter=shared&amp;interact=follow#' + reply.author + '"'))
  assert(profileHTML.includes('/anproto-app-512.png?v=2'))
  assert(!profileHTML.includes('/wiredove-share-bird.png'))
  assert(profileHTML.includes('<link rel="icon" type="image/svg+xml"'))
  assert(profileHTML.includes('data-copy-label="Copy public key"'))
  assert(profileHTML.includes('data-share-url="' + profile.url + '"'))
  assert(profileHTML.includes('data-copy="' + reply.author + '"'))
  assert(profileHTML.includes('aria-label="Profile QR code"'))
  assert(profileHTML.includes('data-share-show-qr'))
  assert(profileHTML.includes('<meta property="og:description" content="I&#39;m here &amp; well">'))
  assert(profileHTML.includes('<meta name="twitter:description" content="I&#39;m here &amp; well">'))
  const records = await (await request('/api/public-record?id=' + pathID)).json()
  assert.deepEqual(records.records.map(record => record.id), [reply.id, parent.id])

  const audioResponse = await request('/' + webID(audio.id))
  assert.match(audioResponse.headers.get('content-security-policy'), /media-src 'self'/)
  const audioHTML = await audioResponse.text()
  assert(audioHTML.includes('<audio controls preload="metadata" src="/media/' + audioID + '" aria-label="Voice &amp; notes.mp3">'))
  assert(audioHTML.includes('Audio caption'))
  const videoHTML = await (await request('/' + webID(video.id))).text()
  assert(videoHTML.includes('<video controls playsinline preload="metadata" src="/media/' + videoID + '#t=0.1" aria-label="Phone clip.mp4">'))
  share = await createPublicShare({ ...options, readMedia: undefined })
  const unavailableAudio = await (await request('/' + webID(audio.id))).text()
  assert(unavailableAudio.includes('Voice &amp; notes.mp3 (Audio unavailable)'))
  assert(!unavailableAudio.includes('<audio'))
  const unavailableVideo = await (await request('/' + webID(video.id))).text()
  assert(unavailableVideo.includes('Phone clip.mp4 (Video unavailable)'))
  assert(!unavailableVideo.includes('<video'))

  const appOrigin = 'http://127.0.0.1:5176'
  share = await createPublicShare({ ...options, appOrigin })
  const prototypeHTML = await (await request('/' + pathID)).text()
  assert(prototypeHTML.includes('class="bar-signin" href="' + appOrigin + '/?interact=signin#' + reply.id + '"'))
  assert(prototypeHTML.includes('class="date" href="/' + webID(parent.id) + '"'))
  const prototypeProfile = await (await request(new URL(profile.url).pathname)).text()
  assert(prototypeProfile.includes('class="bar-signin" href="' + appOrigin + '/?interact=signin#' + reply.author + '"'))
})

test('static profile cursors include every post with a shared timestamp', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'wiredove-profile-pagination-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const key = await an.gen()
  let records
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  try {
    records = await Promise.all(Array.from({ length: 27 }, (_, index) =>
      protocol.compose(key, 'Post ' + index, { name: 'Author' })))
  } finally {
    t.mock.timers.reset()
  }

  const share = await createPublicShare({
    origin, dataDir,
    readRecords: cursor => ({ records: cursor ? [] : records, cursor: records.length }),
  })
  let path = '/' + webID(records[0].author)
  const seen = []
  for (const size of [12, 12, 3]) {
    assert.ok(path)
    const response = await share(new Request(origin + path))
    assert.equal(response.status, 200)
    const html = await response.text()
    const posts = [...html.matchAll(/class="date" href="\/([\w-]{43})"/g)].map(match => match[1])
    assert.equal(posts.length, size)
    for (const post of posts) {
      const url = (await (await share(new Request(origin + '/api/share?id=' + post, { method: 'POST' }))).json()).url
      assert.ok(html.includes('data-share-url="' + url + '"'))
      assert.ok(new URL(url).pathname.length < 44)
      assert.equal((await share(new Request(url))).status, 200)
    }
    seen.push(...posts)
    path = html.match(/href="([^"]+\?before=[^"]+)">Load older posts/)?.[1]
    assert.equal(html.includes('/client/ui/share-pagination.js'), Boolean(path))
    assert.equal(response.headers.get('content-security-policy').includes("connect-src 'self'"), Boolean(path))
  }
  assert.equal(path, undefined)
  assert.deepEqual(seen, records.map(record => webID(record.id)).sort())
})

test('signed-out author homepage includes recent replies, but only by the site author', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'anproto-author-replies-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const ownKey = await an.gen()
  const otherKey = await an.gen()
  const parent = await protocol.compose(otherKey, '**Someone else’s post**', { name: 'Other', image: '/#' + 'A'.repeat(43) })
  const ownPost = await protocol.compose(ownKey, 'My existing post', { name: 'Owner' })
  const ownReply = await protocol.compose(ownKey, 'My latest public reply', {
    name: 'Owner', reply: parent.id, replyto: parent.author, replyRevision: parent.id,
  })
  const otherReply = await protocol.compose(otherKey, 'Another author’s reply', {
    name: 'Other', reply: ownPost.id, replyto: ownPost.author,
  })
  const unavailableID = 'B'.repeat(43) + '='
  const orphan = await protocol.compose(ownKey, 'Orphan reply', { name: 'Owner', replyHash: unavailableID })
  const records = [parent, ownPost]
  const share = await createPublicShare({
    origin, dataDir, siteFeedAuthor: ownPost.author,
    readMedia: req => new Response(null, { headers: { 'Content-Type': 'image/png' } }),
    readRecords: cursor => ({ records: records.slice(cursor), cursor: records.length, more: false }),
  })
  assert.doesNotMatch(await (await share(new Request(origin + '/'))).text(), /My latest public reply/)
  records.push(ownReply, otherReply)
  const html = await (await share(new Request(origin + '/'))).text()
  const links = [...html.matchAll(/class="date" href="\/([\w-]{43})"/g)].map(match => match[1])
  assert.deepEqual(new Set(links), new Set([webID(ownReply.id), webID(ownPost.id)]))
  assert.match(html, /data-theme-toggle[^>]*Soft Monokai/)
  assert.match(html, /My latest public reply/)
  assert.doesNotMatch(html, /Another author’s reply/)
  const context = html.match(/<a class="reply-context reply-context-header"[\s\S]*?<\/a>/)?.[0]
  // Responsive placement: header copy for wide cards, full-width below for narrow.
  assert.match(html, /class="reply-context reply-context-below"/)
  assert.ok(context)
  assert.ok(context.includes('href="/' + webID(parent.id) + '"'))
  assert.match(context, /Replying to Other/)
  assert.match(context, /Someone else’s post/)
  assert.match(context, /reply-context-avatar/)
  assert.match(context, /<img src="\/media\/A{43}"/)
  assert.doesNotMatch(context, /\*\*/)
  assert.doesNotMatch(html, /To Other/)
  const edit = await protocol.compose(otherKey, "Edited parent's text", { edit: parent.id, name: 'Other' })
  records.push(edit, orphan)
  const profile = await (await share(new Request(origin + '/' + webID(ownPost.author)))).text()
  assert.match(profile, /Parent edited/)
  assert.match(profile, /Changed since this reply/)
  assert.match(profile, /Edited parent&#39;s text/)
  assert.ok(profile.includes('class="reply-context reply-context-header" href="/' + webID(unavailableID) + '"'))
  assert.match(profile, /Replying to a message/)
  const orphanThread = await (await share(new Request(origin + '/' + webID(orphan.id)))).text()
  assert.match(orphanThread, /Parent message unavailable/)
  assert.ok(orphanThread.includes('href="/' + webID(unavailableID) + '"'))
  // A direct reply with its parent already in the thread doesn't repeat it.
  const thread = await (await share(new Request(origin + '/' + webID(ownReply.id)))).text()
  assert.doesNotMatch(thread, /reply-context/)
  const nested = await protocol.compose(otherKey, 'Nested reply', { replyHash: ownReply.id })
  records.push(nested)
  for (const target of [parent, ownReply]) {
    const page = await (await share(new Request(origin + '/' + webID(target.id)))).text()
    assert.match(page, /<h1 class="sr-only">Thread<\/h1>/)
    assert.doesNotMatch(page, /posts? in thread/)
    assert.match(page, />2 replies<\/a>/)
    assert.match(page, />1 reply<\/a>/)
  }
})

test('signed-out feed uses the original and ignores old signed preview links', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'wiredove-thumb-share-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const archive = await createApplicationBackend({ dataDir: join(dataDir, 'archive') })
  const key = await an.gen()
  const photo = 'M'.repeat(43), thumb = 'N'.repeat(43)
  const post = await protocol.compose(key, '![A photo](/#' + photo + ')', {
    media_thumbnails: { [photo]: thumb },
  })
  const saved = await archive.handleRequest(new Request(origin + '/api/application', { method: 'POST', body: JSON.stringify(post) }))
  assert.equal(saved.status, 200)
  const share = await createPublicShare({ origin, dataDir, readRecords: archive.readRecords, readMedia: request => {
    assert.equal(request.method, 'HEAD')
    assert(!request.url.endsWith(thumb))
    if (request.url.endsWith(photo)) return new Response(null, { headers: { 'Content-Type': 'image/jpeg' } })
    return new Response(null, { status: 404 })
  } })
  const response = await share(new Request(origin + '/' + webID(post.id)))
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-security-policy'), /img-src 'self' blob:/)
  const html = await response.text()
  assert(html.includes('<img src="/media/' + photo))
  assert(html.includes('<noscript><img src="/media/' + photo))
  assert(!html.includes('/media/' + thumb))
  assert(!html.includes('data-share-original'))
})


test('static share reservations are batched, reused, and safely fall back when storage is unavailable', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'anproto-share-alias-batch-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const key = await an.gen()
  const records = await Promise.all(Array.from({ length: 3 }, (_, n) => protocol.compose(key, 'Post ' + n, { name: 'Author' })))
  const file = join(dataDir, 'aliases.json')
  const options = { origin, dataDir, readRecords: cursor => ({ records: cursor ? [] : records, cursor: records.length }) }
  const share = await createPublicShare(options)
  const profile = origin + '/' + webID(records[0].author)
  const head = await share(new Request(profile, { method: 'HEAD' }))
  assert.equal(head.status, 200)
  await assert.rejects(fs.stat(file), { code: 'ENOENT' })
  // Simulate a write/rename failure without changing any actual site files.
  await fs.mkdir(file)
  const fallback = await (await share(new Request(profile))).text()
  assert.ok(fallback.includes('data-share-url="' + profile + '"'))
  for (const record of records) assert.ok(fallback.includes('data-share-url="' + origin + '/' + webID(record.id) + '"'))
  await fs.rmdir(file)
  // Concurrent page and API requests must observe the same durable reservation.
  const [html, response] = await Promise.all([
    share(new Request(profile)).then(response => response.text()),
    share(new Request(origin + '/api/share?id=' + webID(records[0].id), { method: 'POST' })).then(response => response.json()),
  ])
  assert.ok(html.includes('data-share-url="' + response.url + '"'))
  const aliases = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.equal(aliases.length, 4)
  const before = await fs.stat(file)
  const same = await (await share(new Request(profile))).text()
  assert.deepEqual([...same.matchAll(/data-share-url="[^"]+"/g)].map(match => match[0]), [...html.matchAll(/data-share-url="[^"]+"/g)].map(match => match[0]))
  assert.equal((await fs.stat(file)).mtimeMs, before.mtimeMs)
  const restarted = await createPublicShare(options)
  assert.equal((await restarted(new Request(response.url))).status, 200)
  assert.equal((await restarted(new Request(origin + '/api/share?id=' + webID(records[0].id), { method: 'POST' })).then(response => response.json())).url, response.url)
})

test('social embeds show author and prose once, keeping image alternatives separate', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'anproto-social-meta-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const key = await an.gen()
  const image = 'A'.repeat(43)
  const records = [
    await protocol.compose(key, 'On Sunday I caught the **opener**.\n\n![Syd and Landon](/#' + image + ')\n\n![Audience](/#' + image + ')', { name: 'Ev', bio: 'Writing about Chicago.' }),
    await protocol.compose(key, '![People at the event](/#' + image + ')', { name: 'Ev' }),
    await protocol.compose(key, '![](/#' + image + ')', { name: 'Ev' }),
  ]
  const share = await createPublicShare({ origin, dataDir,
    readRecords: cursor => ({ records: cursor ? [] : records, cursor: records.length }),
    readMedia: () => new Response(null, { headers: { 'Content-Type': 'image/jpeg' } }),
  })
  const embed = async id => (await (await share(new Request(origin + '/' + webID(id)))).text())
  const meta = (html, field) => html.match(new RegExp('<meta (?:property|name)="' + field + '" content="([^"]*)">'))?.[1]
  const html = await embed(records[0].id)
  assert.equal(meta(html, 'og:title'), 'Ev')
  assert.equal(meta(html, 'twitter:title'), 'Ev')
  assert.equal(meta(html, 'og:description'), 'On Sunday I caught the opener.')
  assert.equal(meta(html, 'twitter:description'), 'On Sunday I caught the opener.')
  assert.equal(meta(html, 'og:image:alt'), 'Syd and Landon')
  assert.equal(meta(html, 'og:image'), origin + '/media/' + image)
  assert.equal(meta(html, 'twitter:card'), 'summary_large_image')
  assert.ok(html.includes('<title>Ev: On Sunday I caught the opener. on share.example</title>'))
  assert.equal(meta(await embed(records[1].id), 'og:description'), 'People at the event')
  assert.equal(meta(await embed(records[2].id), 'og:description'), 'Photo post')
  const profile = await embed(records[0].author)
  assert.equal(meta(profile, 'og:title'), 'Ev')
  assert.equal(meta(profile, 'og:description'), 'Writing about Chicago.')
})

test('a video without a usable poster uses its server still in link previews', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'anproto-video-embed-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const video = 'V'.repeat(43)
  const post = await protocol.compose(await an.gen(), 'Yoga', { name: 'Ev', type: 'video', andfs: video,
    mime: 'video/mp4', media_name: 'yoga.mp4', media_size: 10, media_url: '/#' + video })
  const options = { origin, dataDir, readRecords: cursor => ({ records: cursor ? [] : [post], cursor: 1 }),
    readMedia: () => new Response(null, { headers: { 'Content-Type': 'video/mp4' } }) }
  const read = async extra => (await (await createPublicShare({ ...options, ...extra }))(new Request(origin + '/' + webID(post.id)))).text()
  const html = await read({ videoStill: id => '/media/' + id + '/still.jpg' })
  assert(html.includes('<meta property="og:image" content="' + origin + '/media/' + video + '/still.jpg">'))
  assert(html.includes('<meta name="twitter:card" content="summary_large_image">'))
  assert((await read()).includes('<meta name="twitter:card" content="summary">'))
})

test('shared public posts render authorized versions and preserve conflicting saves at the original URL', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'shared-post-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const owner = await an.gen()
  const writer = await an.gen()
  const stranger = await an.gen()
  let time = Date.now()
  const clock = t.mock.method(Date, 'now', () => time++)
  const post = await protocol.compose(owner, 'Original shared body')
  const earlier = await protocol.compose(owner, 'Previous owner edit', { edit: post.id })
  const grant = await protocol.compose(owner, 'Previous owner edit', {
    edit: post.id, editBase: earlier.id, writers: [writer.slice(0, 44)],
  })
  const base = { edit: post.id, editBase: grant.id, writerGrant: grant.id }
  const first = await protocol.compose(writer, 'First writer save', { ...base, name: 'Writer <one>' })
  const second = await protocol.compose(writer, 'Concurrent writer save', base)
  const forged = await protocol.compose(stranger, 'Unauthorized writer save', base)
  const revoked = await protocol.compose(owner, 'Accepted writer body', {
    ...base, editBase: first.id, writers: [],
  })
  const late = await protocol.compose(writer, 'Save under the old writer list', { ...base, editBase: second.id })
  const initial = await protocol.compose(owner, 'Initially shared', { writers: [writer.slice(0, 44)] })
  const untouched = await protocol.compose(owner, 'Granted, not edited', { writers: [writer.slice(0, 44)] })
  const noop = await protocol.compose(writer, 'Granted, not edited', { edit: untouched.id, editBase: untouched.id, writerGrant: untouched.id })
  const initialEdit = await protocol.compose(writer, 'Revision to an initially shared post', {
    edit: initial.id, editBase: initial.id, writerGrant: initial.id,
  })
  clock.mock.restore()
  const records = [late, forged, first, second, revoked, grant, earlier, post, initialEdit, initial, untouched, noop]
  const archive = await createApplicationBackend({ dataDir: join(dataDir, 'archive') })
  for (const record of records) {
    const response = await archive.handleRequest(new Request(origin + '/api/application', { method: 'POST', body: JSON.stringify(record) }))
    assert.equal(response.status, 200)
  }
  const share = await createPublicShare({ origin, dataDir, readRecords: archive.readRecords })
  const response = await share(new Request(origin + '/' + webID(post.id)))
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /og:description" content="Accepted writer body/)
  assert(html.includes('<span class="collaborators"> with <a href="/' + webID(writer.slice(0, 44)) + '">'))
  assert.match(html, /Writer &lt;one&gt;/)
  assert.match(html, /Conflicting save/)
  assert.match(html, /Concurrent writer save/)
  assert.match(html, /Save under the old writer list/)
  assert.match(html, /Original shared body/)
  assert.doesNotMatch(html, /Unauthorized writer save/)
  const initialHTML = await (await share(new Request(origin + '/' + webID(initial.id)))).text()
  assert.match(initialHTML, /og:description" content="Revision to an initially shared post/)
  assert.match(initialHTML, /Initially shared/)
  assert.match(initialHTML, /class="collaborators"> with /)
  assert.match(initialHTML, /class="edited">Edited/)
  const untouchedHTML = await (await share(new Request(origin + '/' + webID(untouched.id)))).text()
  assert.doesNotMatch(untouchedHTML, /class="collaborators"> with /)
})

test('a published draft has credits and a fresh permalink without private revision history', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'published-draft-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const archive = await createApplicationBackend({ dataDir: join(dataDir, 'archive') })
  const owner = await an.gen()
  const writer = await an.gen()
  const published = await protocol.compose(owner, 'The approved final article', {
    name: 'Publishing author', credits: [{ author: writer.slice(0, 44), name: 'Writer <one>' }],
  })
  const result = await archive.handleRequest(new Request(origin + '/api/application', {
    method: 'POST', body: JSON.stringify(published),
  }))
  assert.equal(result.status, 200)
  const share = await createPublicShare({ origin, dataDir, readRecords: archive.readRecords })
  const response = await share(new Request(origin + '/' + webID(published.id)))
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /Publishing author/)
  assert.match(html, /with <a[^>]+>Writer &lt;one&gt;/)
  assert.match(html, /The approved final article/)
  assert.doesNotMatch(html, /Edit history/)
})

test('a public @ mention links to the exact author profile on signed-out pages', async t => {
  const dataDir = await fs.mkdtemp(join(tmpdir(), 'anproto-mentions-'))
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }))
  const archive = await createApplicationBackend({ dataDir: join(dataDir, 'archive') })
  const ev = await an.gen()
  const sender = await an.gen()
  const profile = await protocol.compose(ev, 'Here I am', { name: 'Ev Bogue', bio: 'Minimal & signed' })
  const mention = await protocol.compose(sender, 'Hey [@Ev Bogue](#author/' + encodeURIComponent(profile.author) + ')', { name: 'Other' })
  for (const record of [profile, mention]) {
    const response = await archive.handleRequest(new Request(origin + '/api/application', { method: 'POST', body: JSON.stringify(record) }))
    assert.equal(response.status, 200)
  }
  const share = await createPublicShare({ origin, dataDir, readRecords: archive.readRecords })
  const response = await share(new Request(origin + '/' + webID(mention.id)))
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.ok(html.includes('<a href="/' + webID(profile.author) + '" rel="noreferrer" aria-haspopup="dialog"'))
  assert.ok(html.includes('data-mention-key="' + profile.author + '"'))
  assert.ok(html.includes('data-mention-name="Ev Bogue"'))
  assert.ok(html.includes('data-mention-bio="Minimal &amp; signed"'))
})
