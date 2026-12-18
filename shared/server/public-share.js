import { createHash, createPublicKey, verify } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { andfsImageMetadata, isAndFSPlayableMedia } from '../client/andfs.js'
import { parseMessageBody } from '../client/ui/body.js'
import { THUMBNAIL_MAX_BYTES, thumbnailReference } from '../client/ui/image-thumbnail.js'
import { createProtocol, isMessageHash } from '../client/protocol.js'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import { replyExcerpt, parentChangedSinceReply } from '../client/ui/reply-preview.js'
import { mergeAuthorProfile } from '../client/author-profiles.js'
import { renderShareNotFound, renderSharePage } from './public-share-page.js'

const webID = value => value.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const signedID = value => value.replace(/-/g, '+').replace(/_/g, '/') + '='
const fullID = /^[\w-]{43}$/
const aliasPattern = /^[\w-]{8,42}$/

// Verify the existing ANProto signed-message format with Node's native Ed25519.
const serverAN = {
  ...an,
  hash: async text => createHash('sha256').update(text).digest('base64'),
  open: async record => {
    const publicKey = Buffer.from(record.slice(0, 44), 'base64')
    const signed = Buffer.from(record.slice(44), 'base64')
    if (publicKey.length !== 32 || signed.length !== 121) throw new Error('Invalid signed message')
    const key = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: publicKey.toString('base64url') },
      format: 'jwk',
    })
    const message = signed.subarray(64)
    if (!verify(null, message, key, signed.subarray(0, 64))) throw new Error('Invalid signature')
    return message.toString('utf8')
  },
}

function publicOrigin(value) {
  const url = new URL(value)
  if (url.href !== url.origin + '/' || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))) {
    throw new Error('Public sharing requires an HTTPS origin or loopback HTTP')
  }
  return url.origin
}

// Match the cursor's lexical comparison for posts with the same timestamp.
function compareWebIDs(a, b) {
  const left = webID(a)
  const right = webID(b)
  return left === right ? 0 : left < right ? -1 : 1
}

export async function createPublicShare({ origin, appOrigin, upstream, dataDir, readRecords, readMedia, siteFeedAuthor, browserDatabase }) {
  const homepageAuthor = siteFeedAuthor && webID(siteFeedAuthor)
  if (siteFeedAuthor && (!origin || !fullID.test(homepageAuthor))) {
    throw new Error('SITE_FEED_AUTHOR requires an ANProto public key and WIREDOVE_PUBLIC_SHARE_ORIGIN')
  }
  if (!origin) return null
  const canonicalOrigin = publicOrigin(origin)
  const appURL = appOrigin && publicOrigin(appOrigin)
  const appHref = id => homepageAuthor ? "/app#" + id : appURL ? appURL + "/#" + id : "/?enter=shared#" + id
  const upstreamOrigin = upstream && publicOrigin(upstream)
  await fs.mkdir(dataDir, { recursive: true })
  const aliasFile = join(dataDir, 'aliases.json')
  let aliases
  try { aliases = new Map(JSON.parse(await fs.readFile(aliasFile, 'utf8'))) }
  catch (error) { if (error.code !== 'ENOENT') throw error; aliases = new Map() }
  const reverse = new Map([...aliases].map(([alias, id]) => [id, alias]))
  let aliasQueue = Promise.resolve()
  const protocols = createProtocol({ an: serverAN, yaml })
  const posts = new Map()
  const profiles = new Map()
  const edits = new Map()
  const authors = new Map()
  const authorProfiles = new Map()
  let cursor = 0
  let loadedAt = -Infinity
  let refreshing

  function refresh() {
    if (refreshing) return refreshing
    if (upstreamOrigin && Date.now() - loadedAt < 5000) return Promise.resolve()
    refreshing = (async () => {
      while (true) {
        let page
        if (upstreamOrigin) {
          const url = new URL('/gossip/poll', upstreamOrigin)
          url.searchParams.set('since', cursor)
          const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) })
          if (!response.ok) throw Error('Public feed unavailable')
          const { messages, nextSince } = await response.json()
          if (!Array.isArray(messages) || messages.length % 2 || messages.length > 512) throw Error('Invalid public feed')
          const records = []
          for (let index = 0; index < messages.length; index += 2) {
            records.push({ signature: messages[index], content: messages[index + 1] })
          }
          page = { records, cursor: nextSince, more: Boolean(records.length) }
        } else {
          page = await readRecords(cursor)
        }
        if (!Number.isSafeInteger(page.cursor) || page.cursor < cursor || (page.more && page.cursor === cursor)) {
          throw Error('Invalid public feed cursor')
        }
        for (const record of page.records) {
          const post = await protocols.verify(record.signature, record.content, { maxBytes: 2 * 1024 * 1024 }).catch(() => null)
          if (!post || (record.id && post.id !== record.id) || String(post.parsed?.type || '').startsWith('git-')) continue
          const author = webID(post.author)
          mergeAuthorProfile(authorProfiles, post)
          const current = profiles.get(author)
          if (!current || post.timestamp > current.timestamp) profiles.set(author, post)
          if ((typeof post.parsed?.body !== 'string' || !post.parsed.body.trim()) && !isAndFSPlayableMedia(post.parsed)) continue
          if (typeof post.parsed.edit === 'string') {
            const key = post.parsed.edit + ':' + post.author
            const versions = edits.get(key) || []
            if (!versions.some(version => version.id === post.id)) versions.push(post)
            edits.set(key, versions)
            continue
          }
          const id = webID(post.id)
          posts.set(id, post)
          if (!authors.has(author)) authors.set(author, new Map())
          authors.get(author).set(id, post)
        }
        cursor = page.cursor
        if (!page.more) break
      }
      loadedAt = Date.now()
    })().finally(() => { refreshing = null })
    return refreshing
  }

  function reserve(id) {
    const result = aliasQueue.then(async () => {
      if (reverse.has(id)) return reverse.get(id)
      for (let length = 8; length < id.length; length += 1) {
        const alias = id.slice(0, length)
        if (aliases.has(alias)) continue
        const next = new Map(aliases).set(alias, id)
        const temp = aliasFile + '.' + crypto.randomUUID() + '.tmp'
        try {
          await fs.writeFile(temp, JSON.stringify([...next]), { mode: 0o600 })
          await fs.rename(temp, aliasFile)
        } finally {
          await fs.unlink(temp).catch(() => {})
        }
        aliases = next
        reverse.set(id, alias)
        return alias
      }
      return id
    })
    aliasQueue = result.catch(() => {})
    return result
  }

  function imageReferences(blocks) {
    return blocks.flatMap(block => block.images || imageReferences(block.children || []))
  }

  async function localMediaPath(id, accepts, maxBytes) {
    if (!readMedia) return null
    const path = '/media/' + id
    try {
      const media = await readMedia(new Request(canonicalOrigin + path, { method: 'HEAD' }))
      if (!media?.ok || !accepts(media.headers.get('Content-Type') || '')) return null
      const size = Number(media.headers.get('Content-Length'))
      return maxBytes && (!Number.isSafeInteger(size) || size <= 0 || size > maxBytes) ? null : path
    } catch {
      return null
    }
  }

  async function localLegacyPath(hash, accepts) {
    if (!readMedia) return null
    const path = '/blobs/' + encodeURIComponent(hash)
    try {
      const media = await readMedia(new Request(canonicalOrigin + path, { method: 'HEAD' }))
      return media?.ok && accepts(media.headers.get('Content-Type') || '') ? path : null
    } catch {
      return null
    }
  }

  async function resolveImages(blocks, paths, thumbnails, thumbnailPaths) {
    await Promise.all(imageReferences(blocks).map(async image => {
      const preview = thumbnailReference(image.src, thumbnails)
      if (preview && !thumbnailPaths.has(preview)) {
        thumbnailPaths.set(preview, localMediaPath(preview.slice(2),
          mime => /^image\/(jpeg|webp|png)$/.test(mime), THUMBNAIL_MAX_BYTES))
      }
      if (paths.has(image.src)) return
      const reference = andfsImageMetadata(image.src, canonicalOrigin)
      if (!reference) return
      const available = localMediaPath(reference.andfs, mime => /^image\/(png|jpeg|webp|gif)$/.test(mime))
      paths.set(image.src, available)
      await available
    }))
  }

  // A post carries the author's profile photo in its signed frontmatter
  // (`image`), a snapshot of the photo at post time. Resolve it to a
  // servable path the same way post images are resolved, or null when the
  // photo is missing or unavailable — the card then keeps its initials
  // fallback. Accepts AndFS references (/#hash, absolute #hash,
  // /media/hash), a bare 43-char base64url hash, and a bare 44-char
  // standard-base64 hash (the APDS-era profile format). A 44-char hash is
  // tried at /media/ first (an AndFS manifest in base64 form), then at the
  // legacy blob route, which fetches the photo from the relay when needed.
  async function resolveAvatarPath(image) {
    if (typeof image !== 'string' || !image.trim()) return null
    let hash = null
    let legacyHash = null
    const reference = andfsImageMetadata(image, canonicalOrigin)
    if (reference) hash = reference.andfs
    else if (/^[A-Za-z0-9_-]{43}$/.test(image)) hash = image
    else if (/^[A-Za-z0-9+/]{43}=$/.test(image)) {
      legacyHash = image
      hash = image.slice(0, 43).replace(/\+/g, '-').replace(/\//g, '_')
    }
    const isImage = mime => /^image\/(png|jpeg|webp|gif)$/.test(mime)
    if (hash) {
      const served = await localMediaPath(hash, isImage)
      if (served) return served
    }
    if (legacyHash) return localLegacyPath(legacyHash, isImage)
    return null
  }

  return async function handleShare(request) {
    const url = new URL(request.url)
    const token = url.pathname.slice(1)
    const homepage = Boolean(homepageAuthor && ['/', '/index.html'].includes(url.pathname))
    const issue = url.pathname === '/api/share'
    const bootstrap = url.pathname === '/api/public-record'
    if (!homepage && !issue && !bootstrap && !fullID.test(token) && !aliasPattern.test(token)) return null
    if (!(issue ? ['POST'] : ['GET', 'HEAD']).includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: issue ? 'POST' : 'GET, HEAD' } })
    }
    const id = homepage ? homepageAuthor : issue || bootstrap ? url.searchParams.get('id') : fullID.test(token) ? token : aliases.get(token)
    const notFound = () => issue || bootstrap
      ? new Response('Public item not found', { status: 404 })
      : new Response(renderShareNotFound({ canonicalOrigin, appHref, homepageAuthor }), {
        status: 404,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    if (!fullID.test(id || '')) return notFound()
    // Reserving an alias for a post already in the archive must not wait
    // for a full feed refresh (re-verifying every record). Refresh only
    // when the item is not yet known.
    const known = issue && (posts.has(id) || profiles.has(id))
    try {
      if (!known) await refresh()
    } catch {
      if (!posts.has(id) && !profiles.has(id)) return new Response('Public feed unavailable', { status: 503 })
    }
    const post = homepage ? null : posts.get(id)
    const profile = !post && profiles.has(id) ? {
      author: signedID(id),
      parsed: Object.fromEntries(Object.entries(authorProfiles.get(signedID(id)) || {})
        .filter(([field]) => field !== 'photoState').map(([field, entry]) => [field, entry.value])),
    } : null
    if (!post && !profile) return notFound()
    if (issue) {
      const alias = await reserve(id)
      return Response.json({ url: canonicalOrigin + '/' + alias }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const canonical = canonicalOrigin + '/' + (homepage ? '' : id)
    const sitePage = homepage || Boolean(homepageAuthor && post && webID(post.author) === homepageAuthor)
    const replyParentId = item => [item?.parsed.replyHash, item?.parsed.reply].find(isMessageHash)
    const ref = replyParentId(post)
    const parent = typeof ref === 'string' ? posts.get(webID(ref)) : null
    const missingParent = Boolean(post && typeof ref === 'string' && !parent)
    // Reply index for thread shape, reply counts, and reply context.
    const byParent = new Map()
    for (const candidate of posts.values()) {
      const target = replyParentId(candidate)
      if (typeof target !== 'string') continue
      const key = webID(target)
      if (!byParent.has(key)) byParent.set(key, [])
      byParent.get(key).push(candidate)
    }
    for (const children of byParent.values()) {
      children.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    }
    const replyCountOf = item => item ? (byParent.get(webID(item.id)) || []).length : 0
    // Ancestors root-first, then descendants depth-first like the app thread.
    const ancestors = []
    if (post) {
      const seen = new Set([id])
      let current = parent
      while (current && !seen.has(webID(current.id))) {
        seen.add(webID(current.id))
        ancestors.unshift(current)
        const target = replyParentId(current)
        current = typeof target === 'string' ? posts.get(webID(target)) : null
      }
    }
    const replies = []
    let repliesTotal = 0
    if (post) {
      const seen = new Set([id])
      const walk = (parentID, depth) => {
        for (const child of byParent.get(parentID) || []) {
          const childID = webID(child.id)
          if (seen.has(childID)) continue
          seen.add(childID)
          repliesTotal += 1
          if (replies.length < 100) replies.push({ ...child, depth })
          walk(childID, depth + 1)
        }
      }
      walk(id, 1)
    }
    const before = url.searchParams.get('before')
    const allItems = !post && profile ? [...(authors.get(id)?.values() || [])]
      .sort((a, b) => b.timestamp - a.timestamp || compareWebIDs(a.id, b.id)) : []
    const cursorMatch = /^(\d+):([\w-]{43})$/.exec(before || '')
    const pagedItems = cursorMatch
      ? allItems.filter(item => item.timestamp < Number(cursorMatch[1])
        || (item.timestamp === Number(cursorMatch[1]) && webID(item.id) > cursorMatch[2]))
      : allItems
    const items = !post && profile ? pagedItems.slice(0, 12) : false
    const nextBefore = items && pagedItems.length > items.length
      ? items.at(-1).timestamp + ':' + webID(items.at(-1).id) : null
    function versionsOf(item) {
      if (!item) return []
      return (edits.get(item.id + ':' + item.author) || [])
        .filter(version => version.timestamp >= item.timestamp)
        .sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id))
    }
    function editOf(item) {
      return versionsOf(item)[0] || null
    }
    if (bootstrap) {
      const records = [post || profile, ...ancestors, ...versionsOf(post), ...replies,
        ...replies.flatMap(reply => versionsOf(reply)), ...(items || [])].filter(Boolean)
      return Response.json({ records: records.map(({ id, signature, content }) => ({ id, signature, content })) },
        { headers: { 'Cache-Control': 'no-store' } })
    }
    const profileOf = item => authorProfiles.get(item?.author) || {}
    const displayName = item => profileOf(item).name?.value
      || (typeof item?.parsed?.name === 'string' && item.parsed.name.trim())
      || item?.author?.slice(0, 12) || ''
    function present(item) {
      if (!item) return item
      const versions = versionsOf(item)
      const edit = versions[0] || null
      const target = replyParentId(item)
      const contextParent = typeof target === 'string' ? posts.get(webID(target)) : null
      const recipientKey = typeof item.parsed.replyto === 'string' ? item.parsed.replyto
        : typeof item.parsed.replyTo === 'string' ? item.parsed.replyTo : null
      return {
        ...item,
        parsed: edit ? { ...item.parsed, body: edit.parsed.body, media_thumbnails: edit.parsed.media_thumbnails ?? item.parsed.media_thumbnails } : item.parsed,
        edited: Boolean(edit),
        versions,
        replyCount: replyCountOf(item),
        rawSignature: edit ? edit.signature : item.signature,
        rawContent: edit ? edit.content : item.content,
        replyContext: contextParent ? {
          id: contextParent.id,
          author: displayName(contextParent),
          excerpt: replyExcerpt(contextParent, editOf(contextParent) || contextParent),
          parentEdited: Boolean(editOf(contextParent)),
          parentChanged: parentChangedSinceReply(item.parsed.replyRevision, contextParent, versionsOf(contextParent)),
        } : typeof target === 'string' ? { id: target, author: '', excerpt: '', parentEdited: false } : null,
        recipient: !target && recipientKey ? {
          id: recipientKey,
          name: authorProfiles.get(recipientKey)?.name?.value || recipientKey.slice(0, 12),
        } : null,
      }
    }
    const displayed = present(post)
    const displayedAncestors = ancestors.map(present)
    const displayedReplies = replies.map(present)
    const displayedItems = items && items.map(present)
    const paths = new Map()
    const cards = [displayed, ...displayedAncestors, ...displayedReplies, ...(displayedItems || [])].filter(Boolean)
    const thumbnailRequests = new Map()
    const bodies = cards.map(item => item.parsed)
    const playbackPaths = new Map(await Promise.all(cards.filter(item => isAndFSPlayableMedia(item.parsed)).map(async item => {
      const { andfs, mime } = item.parsed
      return [item.id, await localMediaPath(andfs, contentType => contentType === mime)]
    })))
    if (!displayed) bodies.push({ body: profile.parsed.bio })
    await Promise.all(bodies.map(({ body, media_thumbnails }) =>
      resolveImages(parseMessageBody(body), paths, media_thumbnails, thumbnailRequests)))
    const thumbnailPaths = new Map(await Promise.all([...thumbnailRequests].map(async ([ref, path]) => [ref, await path])))
    const imagePaths = new Map(await Promise.all([...paths].map(async ([src, path]) => [src, await path])))
    const firstImage = displayed && imageReferences(parseMessageBody(displayed.parsed.body)).find(image => imagePaths.get(image.src))
    const previewImage = firstImage && { path: imagePaths.get(firstImage.src), alt: firstImage.alt }
    const avatarItems = new Map(cards.map(item => [item.id, item]))
    for (const item of cards) {
      const parentID = item.replyContext?.id
      const parent = parentID && posts.get(webID(parentID))
      if (parent) avatarItems.set(parent.id, parent)
    }
    const avatarPaths = new Map(await Promise.all([...avatarItems.values()].map(async item =>
      [item.id, await resolveAvatarPath(profileOf(item).image?.value) || await resolveAvatarPath(item.parsed.image)])))
    const profileAvatar = profile ? await resolveAvatarPath(profile.parsed.image) : null
    const authorProfilesPlain = Object.fromEntries([...authorProfiles].map(([author, profile]) => [author, {
      name: profile.name?.value, image: profile.image?.value,
    }]))
    const html = renderSharePage({ canonicalOrigin, canonical,
      id: signedID(id), post: displayed, profile, ancestors: displayedAncestors, replies: displayedReplies,
      repliesTotal, missingParent, items: displayedItems, nextBefore, authorProfiles: authorProfilesPlain,
      webID, appHref, homepage, sitePage, browserDatabase, previewImage, imagePaths, thumbnailPaths, playbackPaths, avatarPaths, profileAvatar })
    return new Response(request.method === 'HEAD' ? null : html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, max-age=60, stale-while-revalidate=300',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" + (nextBefore ? "; connect-src 'self'" : ''),
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
}
