import { imageMime } from '../../shared/client/ui/image-source.js'
import { createAndFSMediaClient, isAndFSPlayableMedia } from '../../shared/client/andfs.js'
import { apdsAndFS, MAX_MANIFEST } from '../../shared/vendor/andfs/andfs.js'
import { saveIdentityBackupFile, validateIdentityBackup } from '../../shared/client/core/identity-backup.js'
import { createArtifactSession } from '../../shared/client/runtime/artifact-session.js'
import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
import { createProtocol, isMessageHash } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import { gitCardType, withGitActivity } from './git-records'
import { createArchiveSync } from './sync/archive-sync.js'
import { mergeAuthorProfile } from '../../shared/client/author-profiles.js'

const databaseName = hosted => 'wiredove-shadcn-preview-' + (hosted ? 'hosted' : 'archive')
export const protocol = createProtocol({ an, yaml })
const endpoint = new URL('/api/application', location.origin)
const apdsURL = 'https://esm.sh/gh/evbogue/apds@4934fac/apds.js'

async function readJSON(url, signal) {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`Feed request failed (${response.status})`)
  return response.json()
}

export const remotePreviewFeed = import.meta.env.WIREDOVE_PREVIEW_REMOTE_FEED

// Replay verified history so earlier repository records can appear in Social.
const checkpointKey = 'checkpoint-with-git-cards'
export const hostedPreview = import.meta.env.VITE_WIREDOVE_HOSTED === '1'
const writableFeedCache = createBrowserStore(databaseName(hostedPreview)
  + (remotePreviewFeed && hostedPreview ? ':gateway-feed' : ':feed'))
const browseFeedCache = createBrowserStore(databaseName(true) + ':feed')

export async function readStoredFeed(browsing) {
  const feedCache = browsing ? browseFeedCache : writableFeedCache
  return await feedCache.get(checkpointKey) || await feedCache.get('checkpoint')
}

export function isFeedPost(parsed) {
  return Boolean(gitCardType(parsed)) || !String(parsed?.type || '').startsWith('git-')
    && ((typeof parsed?.body === 'string' && Boolean(parsed.body.trim())) || isAndFSPlayableMedia(parsed))
}

export function createSiteFeedSync(loadRecord, { headsOnly = false } = {}) {
  const store = createBrowserStore(databaseName(false) + (headsOnly ? ':verified-head-records-v1' : ':verified-site-records-v1'))
  const posts = new Map()
  const authors = new Set()
  const profiles = new Map()
  let changed = false
  const archive = createArchiveSync({
    endpoint: new URL('/api/record-sync', endpoint),
    verify: protocol.verify,
    loadRecord: headsOnly ? undefined : loadRecord,
    followReplies: headsOnly,
    store,
    onRecord(post) {
      authors.add(post.author)
      mergeAuthorProfile(profiles, post)
      if (isFeedPost(post.parsed)) posts.set(post.id, post)
      changed = true
    },
  })
  let hydrated = false
  let sourceOffset = 0
  return async (signal, onSnapshot, authors, sources) => {
    function publish() {
      if (!changed || signal.aborted) return
      changed = false
      onSnapshot({ posts: [...posts.values()].sort(newestFirst), authors: new Set(authors), profiles: new Map(profiles) })
    }
    if (!hydrated) {
      const legacy = headsOnly ? null : await readStoredFeed(false).catch(() => null)
      await archive.hydrate(legacy?.posts, signal)
      hydrated = true
      publish()
    }
    let rendered = false
    try {
      let tipError
      let tipSucceeded = false
      const selectedSources = [undefined]
      if (sources.length) selectedSources.push(sources[sourceOffset++ % sources.length])
      if (headsOnly || authors.length) for (const source of selectedSources) {
        try {
          await archive.refreshTips(authors, AbortSignal.any([signal, AbortSignal.timeout(2500)]), source)
          tipSucceeded = true
        } catch (error) {
          signal.throwIfAborted()
          tipError = error
        }
        publish()
      }
      if (headsOnly) {
        if (!tipSucceeded && tipError) throw tipError
        return
      }
      await archive.refresh(signal, () => {
        if (!rendered && changed && posts.size) {
          rendered = true
          publish()
        }
      })
    } finally {
      publish()
    }
  }
}

export async function fetchSiteRecord(id, signal, source = '/api/record-sync') {
  const url = new URL(source, endpoint)
  url.searchParams.set('id', id)
  const { records } = await readJSON(url, AbortSignal.any([signal, AbortSignal.timeout(2500)]))
  if (!Array.isArray(records) || records.length !== 1) return null
  const { signature, content } = records[0] || {}
  const post = await protocol.verify(signature, content, { maxBytes: 2 * 1024 * 1024 })
  return post?.id === id ? post : null
}

async function readPublishingHead(author) {
  const signal = AbortSignal.timeout(10000)
  const url = new URL('/api/record-sync/tips', endpoint)
  url.searchParams.set('author', author)
  const seen = new Set()
  let latest
  while (true) {
    const page = await readJSON(url, signal)
    const row = page.authors?.[0]
    if (page.version !== 2 || page.authors?.length !== 1 || row?.author !== author ||
        !Array.isArray(row.heads) || row.heads.length > 16 || typeof row.more !== 'boolean') {
      throw Error('Invalid author-head response.')
    }
    const ids = row.heads.map(head => {
      if (head?.author !== author || !isMessageHash(head.id) || seen.has(head.id)) {
        throw Error('Invalid author head.')
      }
      seen.add(head.id)
      return head.id
    })
    for (const post of await Promise.all(ids.map(id => fetchSiteRecord(id, signal)))) {
      if (post?.author !== author || !post.parsed || String(post.parsed.type || '').startsWith('git-')) {
        throw Error('Could not verify the author head.')
      }
      if (!latest || newestFirst(post, latest) < 0) latest = post
    }
    if (!row.more) return latest
    if (!ids.length) throw Error('Invalid author-head continuation.')
    url.searchParams.set('after', ids.at(-1))
  }
}

export async function readFeed(hosted, signal, previous, browsing) {
  const feedCache = browsing ? browseFeedCache : writableFeedCache
  if (previous?.version !== 2) previous = undefined
  const polls = hosted || browsing
  const source = polls ? 'gossip' : 'apds-records-v1'
  const posts = new Map(previous?.posts.map(post => [post.id, post]))
  const authors = new Set(previous?.authors)
  const profiles = new Map(previous?.profiles)
  const path = browsing ? '/api/preview-feed' : hosted ? '/gossip/poll' : '/api/application'
  let cursor = previous?.source === source || (polls && !previous?.source) ? previous?.cursor ?? 0 : 0
  while (true) {
    const url = new URL(path, endpoint)
    url.searchParams.set(polls ? 'since' : 'after', cursor)
    const page = await readJSON(url, signal)
    const pairs = polls ? page.messages : null
    if (polls && (!Array.isArray(pairs) || pairs.length % 2 || pairs.length > 512)) {
      throw new Error('Invalid hosted feed page')
    }
    const records = polls
      ? pairs.filter((_, index) => index % 2 === 0).map((signature, index) => ({ signature, content: pairs[index * 2 + 1] }))
      : page.records
    const next = polls ? page.nextSince : page.cursor
    const more = polls ? records.length > 0 : page.more
    if (!Array.isArray(records) || !Number.isSafeInteger(next) || next < cursor || (more && next === cursor)) {
      throw new Error('Invalid archive cursor')
    }
    for (const record of records) {
      if (!record || typeof record !== 'object') continue
      const { id, signature, content } = record
      if (!polls && typeof id !== 'string') continue
      signal.throwIfAborted()
      const post = await protocol.verify(signature, content, { maxBytes: 2 * 1024 * 1024 }).catch(() => null)
      if (!post || (!polls && post.id !== id)) continue
      if (posts.has(post.id)) continue
      authors.add(post.author)
      mergeAuthorProfile(profiles, post)
      if (!isFeedPost(post.parsed)) continue
      posts.set(post.id, post)
    }
    if (!more) {
      if (previous?.source === source && previous.cursor === next) return previous
      const snapshot = { posts: [...posts.values()].sort(newestFirst), authors, profiles, cursor: next, source, version: 2 }
      await feedCache.set(checkpointKey, snapshot).catch(() => {})
      return snapshot
    }
    cursor = next
  }
}

// ANBot's opaque cursor includes Git receipts and updates. Its numeric
// Wiredove-compatible Social poll includes the repository record only.
export async function readGitFeed(signal, previous = { cursor: null, records: new Map(), posts: [] }) {
  let cursor = previous.cursor
  const records = new Map(previous.records)
  while (true) {
    const url = new URL('/gossip/poll', endpoint)
    if (cursor) url.searchParams.set('since', cursor)
    const response = await fetch(url, { signal, cache: 'no-store' })
    if (response.status === 404) return previous
    if (!response.ok) throw new Error(`Git activity request failed (${response.status})`)
    const page = await response.json()
    if (!Array.isArray(page.records)) return previous
    if (!page.records.length) {
      await Promise.all([...records.values()].filter(post => post.parsed.type === 'git-update' && post.gitAvailable !== true).slice(-32)
        .map(post => refreshGitAvailability(post, signal)))
      return cursor === previous.cursor && records.size === previous.records.size
        ? { ...previous, records, posts: withGitActivity(records) }
        : { cursor, records, posts: withGitActivity(records) }
    }
    if (typeof page.nextSince !== 'string' || !page.nextSince || page.nextSince === cursor) {
      throw new Error('Invalid Git activity cursor')
    }
    for (const record of page.records) {
      signal.throwIfAborted()
      const post = await readLocalPost(record).catch(() => null)
      if (post?.parsed.anbot !== 1) continue
      if (post.parsed.type === 'git-update') await refreshGitAvailability(post, signal)
      if (gitCardType(post.parsed) || post.parsed.type === 'git-update') records.set(post.id, post)
      if (post.parsed.type !== 'git-push-receipt') continue
      const push = await readLocalPost(post.parsed.announcement).catch(() => null)
      if (gitCardType(push?.parsed) === 'Git push' && post.parsed.repo?.format === 'anproto'
        && push.parsed.repoId === post.parsed.repo.id) {
        const { commits, count } = post.parsed
        const recent = Array.isArray(commits) ? commits.slice(0, 20).filter(commit =>
          /^[a-f0-9]{40}$/.test(commit?.hash) && typeof commit?.subject === 'string') : []
        records.set(post.id, { ...post, push: { ...push, gitSummary: { recent, count: Number.isSafeInteger(count) ? Math.max(count, recent.length) : recent.length } } })
      }
    }
    cursor = page.nextSince
  }
}

async function refreshGitAvailability(post, signal) {
  if (post.parsed.repo?.format !== 'anproto' || !/^[a-f0-9]{40}$/.test(post.parsed.commit)) {
    post.gitAvailable = false
    return
  }
  const repo = post.parsed.repo.id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  try {
    const url = new URL('/api/git/' + repo + '/commit', location.origin)
    url.searchParams.set('rev', post.parsed.commit)
    const available = await fetch(url, { signal, cache: 'no-store' })
    post.gitAvailable = available.ok
    await available.body?.cancel()
  } catch { post.gitAvailable = false }
}

export async function readLocalPost(record) {
  const post = await protocol.verify(record.signature, record.content)
  if (post.id !== record.id) throw new Error('Publication ID does not match its signature.')
  return post
}

export async function readPendingPublication(hosted) {
  const [record] = await identityStore(hosted).get('outbox') || []
  return record ? readLocalPost(record) : null
}

const newestFirst = (a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id)

let storage
export function openIdentity(hosted) {
  storage ||= (async () => {
    const { apds } = await import(/* @vite-ignore */ apdsURL)
    const existingDatabase = document.querySelector('meta[name="apds-browser-database"]')?.content
    await apds.start(existingDatabase || databaseName(hosted))
    return apds
  })().catch(error => { storage = null; throw error })
  return storage
}

export async function readPublicIdentity() {
  const apds = await openIdentity(hostedPreview)
  return apds.pubkey()
}

function identityStore(hosted) {
  return createBrowserStore(databaseName(hosted) + ':application')
}

const composerDrafts = identityStore(hostedPreview)

export function readComposerDraft(key) {
  return navigator.locks.request(key, () => composerDrafts.get(key))
}

export function saveComposerDraft(key, draft) {
  return navigator.locks.request(key, () => composerDrafts.set(key, draft))
}

export function clearComposerDraft(key, revision) {
  return navigator.locks.request(key, async () => {
    if ((await composerDrafts.get(key))?.revision === revision) await composerDrafts.delete(key)
  })
}

export async function createPreviewIdentity(candidate) {
  return navigator.locks.request(databaseName(hostedPreview), async () => {
    const apds = await openIdentity(hostedPreview)
    if (await apds.pubkey()) throw new Error('An identity was saved in another tab. Reload to open its profile.')
    await apds.put('keypair', candidate)
    return apds.pubkey()
  })
}

export async function importPreviewIdentity(file, expectedKey) {
  if (file.size > 16 * 1024) throw new Error('Choose a Wiredove identity backup file.')
  let keypair
  try { keypair = await validateIdentityBackup(await file.text()) }
  catch { throw new Error('This file is not a valid Wiredove identity backup.') }
  return navigator.locks.request(databaseName(hostedPreview), async () => {
    const apds = await openIdentity(hostedPreview)
    const current = await apds.pubkey() || null
    if (current !== expectedKey) throw new Error('The identity changed. Reopen Profile and try again.')
    if (keypair === await apds.keypair()) return current
    const store = identityStore(hostedPreview)
    if ((await store.get('outbox'))?.length) throw new Error('Retry pending delivery before importing another identity.')
    await store.set('identity-needs-pull', keypair.slice(0, 44))
    await apds.put('keypair', keypair)
    return apds.pubkey()
  })
}

export async function downloadPreviewIdentity(expectedKey) {
  const apds = await openIdentity(hostedPreview)
  const keypair = await apds.keypair()
  if (!keypair) throw new Error('Create or import an identity first.')
  if (keypair.slice(0, 44) !== expectedKey) throw new Error('The identity changed. Reload to open its profile.')
  saveIdentityBackupFile(keypair)
}

let writer
async function openWriter(hosted) {
  writer ||= (async () => {
    const apds = await openIdentity(hosted)
    const store = identityStore(hosted)
    const session = createArtifactSession({
      protocol: apds, store, endpoint, anbotSocial: hosted, gitRecords: true,
      beforeDeliver: record => deliverMedia(record, store, apds),
    })
    await session.recover()
    return { apds, session, store }
  })().catch(error => { writer = null; throw error })
  return writer
}

export async function pendingPost(hosted) {
  const [record] = await identityStore(hosted).get('outbox') || []
  if (!record) return false
  const { edit } = await yaml.parse(record.content)
  return { postId: edit || record.id }
}

let localFiles
function openLocalFiles() {
  return localFiles ||= openIdentity(hostedPreview).then(apdsAndFS).catch(error => {
    localFiles = undefined
    throw error
  })
}

export const previewMediaStore = {
  async get(id) {
    return (await openLocalFiles()).getBlock(id, { maxBytes: MAX_MANIFEST })
  },
  async put(id, bytes) {
    const files = await openLocalFiles()
    if (await files.putBlock(bytes) !== id) throw Error('Unexpected AndFS block hash')
  },
}

const mediaKey = (author, id) => 'media-upload:' + author + ':' + id

async function deliverMedia(record, store, apds) {
  const author = record.signature.slice(0, 44)
  const { body, andfs, image, image_original: original } = await yaml.parse(record.content)
  const ids = new Set(Array.from((typeof body === 'string' ? body : '').matchAll(/\/#([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g), match => match[1]))
  if (andfs) ids.add(andfs)
  for (const reference of [image, original]) {
    if (typeof reference === 'string' && /^\/#[-_A-Za-z0-9]{43}$/.test(reference)) ids.add(reference.slice(2))
  }
  const jobs = []
  for (const id of ids) {
    const key = mediaKey(author, id)
    const media = await store.get(key)
    if (media) jobs.push({ key, media })
  }
  if (!jobs.length) return
  const files = await openLocalFiles()
  const keypair = await apds.keypair()
  const uploader = createAndFSMediaClient({
    files, signPayload: payload => protocol.signPayload(payload, keypair),
    fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60000) }),
  })
  for (const { key, media } of jobs) {
    const bytes = await files.get(media.andfs)
    await uploader.upload(new File([bytes], media.media_name, { type: media.mime }))
    await store.delete(key)
  }
}

async function stageMedia(file, files, store, author) {
  const { manifestHash } = await files.add(file)
  const media = {
    type: file.type.split('/')[0], andfs: manifestHash, mime: file.type,
    media_name: file.name, media_size: file.size, media_url: '/#' + manifestHash,
  }
  await store.set(mediaKey(author, manifestHash), media)
  return media
}

async function withProfilePhoto(metadata, photo, store, author) {
  if (!photo) return metadata
  const files = await openLocalFiles()
  const original = await stageMedia(photo.original, files, store, author)
  const crop = await stageMedia(photo.file, files, store, author)
  return { ...metadata, image: crop.media_url, image_original: original.media_url, image_crop: photo.crop }
}

const localProfileKey = author => 'local-profile:' + author

async function restorePublishingHead(hosted, author, { apds, session, store }) {
  if (await store.get('identity-needs-pull') !== author) return
  if (hosted) {
    await session.pull()
  } else {
    const head = await readPublishingHead(author)
    if (head) {
      await session.ingest(head)
      await apds.put('previous', head.id)
    }
  }
  await store.delete('identity-needs-pull')
}

export async function readLocalProfile(author) {
  const record = await identityStore(hostedPreview).get(localProfileKey(author))
  if (!record) return null
  const profile = await readLocalPost(record)
  return profile.author === author ? profile : null
}

export async function publishProfile(hosted, author, metadata, photo) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { apds, session, store } = await openWriter(hosted)
    if (!author || await apds.pubkey() !== author) throw Error('This identity cannot edit the profile.')
    if ((await store.get('outbox'))?.length) throw Error('Retry the pending publication before saving your profile.')
    await restorePublishingHead(hosted, author, { apds, session, store })
    if (!photo) {
      const local = await readLocalProfile(author)
      for (const field of ['image', 'image_original']) {
        const reference = metadata[field]
        if (!/^\/#[-_A-Za-z0-9]{43}$/.test(reference) || reference !== local?.parsed[field]) continue
        const files = await openLocalFiles()
        const bytes = await files.get(reference.slice(2))
        await stageMedia(new File([bytes], 'profile-photo', { type: imageMime(bytes) }), files, store, author)
      }
    }
    return session.publish('', await withProfilePhoto(metadata, photo, store, author))
  })
}

export async function publishGitRecord(hosted, expectedKey, fields) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { apds, session, store } = await openWriter(hosted)
    const author = await apds.pubkey()
    if (!author || author !== expectedKey) throw Error('The identity changed. Reload before publishing.')
    if (!['git-repo', 'git-writers', 'git-merge-proposal'].includes(fields?.type) || fields.anbot !== 1) {
      throw Error('Invalid Git record.')
    }
    if ((await store.get('outbox'))?.length) throw Error('Retry the pending publication before signing another record.')
    await restorePublishingHead(hosted, author, { apds, session, store })
    return session.publish('', fields)
  })
}

// Accept a pinned merge proposal as the repository owner. The gateway
// prepares the exact unsigned git-update after verifying both heads and
// the fork bundle; the browser signs those fields verbatim (no social
// name/previous is added, and nothing is gossiped before the POST) and
// submits the signed record for revalidation against fresh state.
export async function acceptMergeProposal(hosted, expectedKey, repository, proposalId) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { apds, session, store } = await openWriter(hosted)
    const author = await apds.pubkey()
    if (!author || author !== expectedKey) throw Error('The identity changed. Reload before publishing.')
    if ((await store.get('outbox'))?.length) throw Error('Retry the pending publication before signing another record.')
    const repo = repository.recordId.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const gateway = '/api/git/' + repo + '/accept-proposal'
    const preview = await fetch(gateway + '?proposal=' + encodeURIComponent(proposalId),
      { cache: 'no-store', signal: AbortSignal.timeout(30000) })
    const prepared = await preview.json().catch(() => null)
    if (!preview.ok) throw Error(prepared?.error || 'Could not prepare merge acceptance.')
    const fields = prepared?.fields
    if (prepared.owner !== expectedKey || fields?.anbot !== 1 || fields.type !== 'git-update' ||
      fields.repo?.format !== 'anproto' || fields.repo.id !== repository.recordId ||
      fields.ref !== repository.ref || fields.previous !== repository.updateId ||
      fields.proposal !== proposalId || !/^[0-9a-f]{40}$/.test(fields.commit || '') ||
      fields.bundle?.format !== 'andfs-v1' || !/^[A-Za-z0-9_-]{43}$/.test(fields.bundle.id || '')) {
      throw Error('Prepared acceptance does not match this repository. Refresh and retry.')
    }
    const content = await apds.createYaml(fields, '')
    const signature = await an.sign(await an.hash(content), await apds.keypair())
    const record = { id: await an.hash(signature), signature, content }
    const submitted = await fetch(gateway, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(record), signal: AbortSignal.timeout(30000),
    })
    const result = await submitted.json().catch(() => null)
    if (!submitted.ok || result?.id !== record.id) {
      throw Error(result?.error || 'Merge acceptance was not confirmed.')
    }
    await session.ingest(record)
    return { ...record, commit: fields.commit }
  })
}

async function saveAttachments(attachments, store, author) {
  const files = await openLocalFiles()
  const images = []
  let playable
  for (const { file, alt } of attachments) {
    let media
    try {
      media = await stageMedia(file, files, store, author)
    } catch (error) {
      throw new Error(`Could not save ${file.name}. ${error.message}`)
    }
    if (media.type !== 'image') {
      playable = media
      continue
    }
    const label = alt.trim().replace(/[&\\[\]]/g, char => '&#' + char.charCodeAt(0) + ';')
    images.push(`![${label}](${media.media_url})`)
  }
  return { images: images.join('\n'), playable }
}

export async function publishPost(hosted, expectedKey, body, metadata, { editAuthor, attachments = [], onStaged, profile, fallbackProfile } = {}) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { apds, session, store } = await openWriter(hosted)
    const author = await apds.pubkey()
    if (metadata.edit && (!author || author !== editAuthor)) throw new Error('Only the original author can edit this message.')
    if (!author) throw new Error('Choose a public key before publishing.')
    if (author !== expectedKey) throw new Error('The identity changed. Reload before publishing.')
    await restorePublishingHead(hosted, author, { apds, session, store })
    if ((profile?.photo || attachments.length) && (await store.get('outbox'))?.length) {
      throw Error('Retry the pending publication before uploading media.')
    }
    if (profile) metadata = await withProfilePhoto({ ...metadata, ...profile.metadata }, profile.photo, store, author)
    if (attachments.length) {
      const { images, playable } = await saveAttachments(attachments, store, author)
      body = [body, images, playable?.media_url].filter(Boolean).join('\n\n')
      if (playable) metadata = { ...metadata, ...playable }
    }
    return session.publish(body, metadata, onStaged, fallbackProfile)
  })
}

export async function retryPost(hosted) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { session } = await openWriter(hosted)
    const [record] = await session.retry()
    if (!record) return null
    const { edit } = await yaml.parse(record.content)
    return { ...record, target: edit || record.id }
  })
}
