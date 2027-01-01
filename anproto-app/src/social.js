import { validPublicationCredits } from '../../shared/client/publication-credits.js'
import { canEditDocument, validWriters } from '../../shared/client/document-revisions.js'
import { validInteraction, isOperation } from '../../shared/client/interactions.js'
import { sendAcceptance } from './merge-acceptance.js'
import { imageMime } from '../../shared/client/ui/image-source.js'
import { createAndFSMediaClient, describeAndFSFile, isAndFSPlayableMedia } from '../../shared/client/andfs.js'
import { createVideoPoster } from './video-poster.js'
import { draftMediaLayout } from './draft-media-layout.js'
import { apdsAndFS, MAX_MANIFEST } from '../../shared/vendor/andfs/andfs.js'
import { saveIdentityBackupFile, validateIdentityBackup } from '../../shared/client/core/identity-backup.js'
import { createArtifactSession } from '../../shared/client/runtime/artifact-session.js'
import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
import { createProtocol, isMessageHash } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import { gitCardType, gitStore, withGitActivity, acceptGitFeedRecord } from './git-records'
import { createArchiveSync } from './sync/archive-sync.js'
import { createArchiveLookup } from './sync/archive-lookup.js'
import { cacheRecordVerification } from './sync/verified-record-cache.js'
import { mergeAuthorProfile } from '../../shared/client/author-profiles.js'
import { configuredIdentityDatabase } from './identity-database.js'
import { deletedPosts, deletedPostsKey, forgetCachedList, isDeletedPost } from './deleted-posts.js'

const databaseName = hosted => 'wiredove-shadcn-preview-' + (hosted ? 'hosted' : 'archive')
const signedProtocol = createProtocol({ an, yaml })
const verifySigned = cacheRecordVerification(signedProtocol.verify)
export const protocol = { ...signedProtocol, async verify(...args) {
  const post = await verifySigned(...args)
  if (isDeletedPost(post.id)) throw Error('This post was deleted from this browser.')
  return post
} }
const endpoint = new URL('/api/application', location.origin)

async function readJSON(url, signal) {
  const response = await fetch(url, { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`Feed request failed (${response.status})`)
  return response.json()
}

export const remotePreviewFeed = import.meta.env.ANPROTO_PREVIEW_REMOTE_FEED

// Replay verified history so earlier repository records can appear in Social.
const checkpointKey = 'checkpoint-with-git-cards'
export const hostedPreview = import.meta.env.VITE_APDS_HOSTED === '1'
const writableFeedCache = createBrowserStore(databaseName(hostedPreview)
  + (remotePreviewFeed && hostedPreview ? ':gateway-feed' : ':feed'))
const browseFeedCache = createBrowserStore(databaseName(true) + ':feed')
const siteRecordStore = headsOnly => createBrowserStore(databaseName(false) +
  (headsOnly ? ':verified-head-records-v1' : ':verified-site-records-v1'))
export const feedStores = [siteRecordStore(false), siteRecordStore(true), writableFeedCache, browseFeedCache]

export async function readStoredFeed(browsing) {
  const feedCache = browsing ? browseFeedCache : writableFeedCache
  return await feedCache.get(checkpointKey) || await feedCache.get('checkpoint')
}

export function isFeedRecord(parsed) {
  return isOperation(parsed) ? validInteraction(parsed) : isFeedPost(parsed)
}

export function isFeedPost(parsed) {
  if (isOperation(parsed)) return false
  if (parsed?.type === 'quote') return validInteraction(parsed)
  return Boolean(gitCardType(parsed)) || !String(parsed?.type || '').startsWith('git-')
    && ((typeof parsed?.body === 'string' && Boolean(parsed.body.trim())) || isAndFSPlayableMedia(parsed))
}

export function createSiteFeedSync(loadRecord, { headsOnly = false } = {}) {
  const store = siteRecordStore(headsOnly)
  const posts = new Map()
  // Git cards are derived from the same verified records as social cards.
  const gitRecords = new Map()
  const authors = new Set()
  const profiles = new Map()
  let changed = false
  let gitChanged = false
  let materialized = new Set()
  const referencedRepositories = new Set()
  const archive = createArchiveSync({
    endpoint: new URL('/records/sync', endpoint),
    verify: protocol.verify,
    isDeleted: isDeletedPost,
    loadRecord: headsOnly ? undefined : loadRecord,
    followReplies: headsOnly,
    lookupIndex: createArchiveLookup(store),
    store,
    async onRecord(post) {
      authors.add(post.author)
      mergeAuthorProfile(profiles, post)
      if (post.parsed.anbot === 1 && String(post.parsed.type || '').startsWith('git-')) {
        if (post.parsed.type === 'git-update') post.gitAvailable = materialized.has('materialized:' + post.id)
        if ((post.parsed.type === 'git-update' || post.parsed.type === 'git-push-receipt') &&
            post.parsed.repo?.format === 'anproto' && isMessageHash(post.parsed.repo.id)) {
          referencedRepositories.add(post.parsed.repo.id)
        }
        if (await acceptGitFeedRecord(gitRecords, post, protocol.verify)) gitChanged = true
      }
      if (isFeedRecord(post.parsed)) posts.set(post.id, post)
      changed = true
    },
  })
  let hydrated = false
  let sourceOffset = 0
  return async (signal, onSnapshot, tipAuthors, sources, lookup) => {
    // Only read the small marker-key index, never Git bytes or one IDB
    // transaction per card.
    const keys = await gitStore.keys(IDBKeyRange.bound('materialized:', 'materialized:\uffff')).catch(() => null)
    if (keys) {
      materialized = new Set(keys)
      for (const update of gitRecords.values()) if (update.parsed.type === 'git-update') {
        const available = materialized.has('materialized:' + update.id)
        if (update.gitAvailable !== available) changed = true
        update.gitAvailable = available
      }
    }
    let lastRender = 0
    function publish({ partial = false } = {}) {
      if (!changed || signal.aborted) return
      changed = false
      gitChanged = false
      lastRender = performance.now()
      const combined = new Map(posts)
      for (const post of withGitActivity(gitRecords)) combined.set(post.id, post)
      onSnapshot({ posts: [...combined.values()].sort(newestFirst), authors: new Set(authors), profiles: new Map(profiles) }, { partial })
    }
    if (!hydrated) {
      const legacy = headsOnly ? null : async () => (await readStoredFeed(false).catch(() => null))?.posts
      await archive.hydrate(legacy, signal, { lookup, onPreview: () => publish({ partial: true }) })
      hydrated = true
      publish()
    }
    let rendered = false
    // A recent receipt may refer to a repository created years earlier.
    // Recover that single signed metadata record through the same archive
    // inventory instead of blocking on full history or Git objects. Bound
    // the requests per refresh; ordinary social rendering is not delayed.
    let requestedRepositories = 0
    const attempted = new Set()
    function resolveRecentRepositories() {
      if (signal.aborted || requestedRepositories >= 4) return
      const ids = [...referencedRepositories].filter(id => !gitRecords.has(id) && !attempted.has(id))
        .slice(0, 4 - requestedRepositories)
      if (!ids.length) return
      requestedRepositories += ids.length
      for (const id of ids) attempted.add(id)
      void archive.ensureRecords(ids, signal).then(() => publish()).catch(() => {})
    }
    resolveRecentRepositories()
    try {
      let tipError
      let tipSucceeded = false
      const selectedSources = [undefined]
      if (sources.length) selectedSources.push(sources[sourceOffset++ % sources.length])
      if (headsOnly || tipAuthors.length) for (const source of selectedSources) {
        try {
          await archive.refreshTips(tipAuthors, AbortSignal.any([signal, AbortSignal.timeout(2500)]), source)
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
        resolveRecentRepositories()
        if (changed && ((!rendered && posts.size) || (gitChanged && performance.now() - lastRender >= 150))) {
          rendered = true
          publish()
        }
      })
    } finally {
      publish()
    }
  }
}

export async function fetchSiteRecord(id, signal, source = '/records/sync') {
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
  const url = new URL('/gossip/heads/v2', endpoint)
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
    const { apds } = await import('./vendor/apds/apds.js')
    await apds.start(configuredIdentityDatabase() || databaseName(hosted))
    await apds.forget(deletedPosts())
    // Another tab keeps its own copy of the log and would write it back.
    window.addEventListener('storage', event => {
      if (event.key !== deletedPostsKey) return
      forgetCachedList()
      void apds.forget(deletedPosts()).catch(() => {})
    })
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

export async function createPreviewIdentity(candidate) {
  return navigator.locks.request(databaseName(hostedPreview), async () => {
    const apds = await openIdentity(hostedPreview)
    if (await apds.pubkey()) throw new Error('An identity was saved in another tab. Reload to open its profile.')
    await apds.put('keypair', candidate)
    return apds.pubkey()
  })
}

export async function importPreviewIdentity(file, expectedKey) {
  if (file.size > 16 * 1024) throw new Error('Choose an ANProto App identity backup file.')
  let keypair
  try { keypair = await validateIdentityBackup(await file.text()) }
  catch { throw new Error('This file is not a valid ANProto App identity backup.') }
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
      protocol: apds, store, endpoint, apdsSocial: hosted,
      beforeDeliver: record => deliverMedia(record, store, apds),
    })
    await session.recover()
    return { apds, session, store }
  })().catch(error => { writer = null; throw error })
  return writer
}

export function readLocalPublicationReceipt(hosted, localReceiptKey) {
  return identityStore(hosted).get(localReceiptKey)
}

export async function pendingPost(hosted) {
  const [record] = await identityStore(hosted).get('outbox') || []
  if (!record) return false
  const parsed = await yaml.parse(record.content)
  return { postId: isOperation(parsed) ? parsed.target : parsed.edit || record.id }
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

const referencedAndFS = body => new Set(Array.from(
  (typeof body === 'string' ? body : '').matchAll(/\/#([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g), match => match[1]))
const mediaKey = (author, id) => 'media-upload:' + author + ':' + id

async function deliverMedia(record, store, apds) {
  const author = record.signature.slice(0, 44)
  const { body, andfs, image, image_original: original, background, background_original: backgroundOriginal, poster } = await yaml.parse(record.content)
  const ids = referencedAndFS(body)
  if (andfs) ids.add(andfs)
  for (const reference of [image, original, background, backgroundOriginal, poster]) {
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
  })
  // Long uploads have no overall deadline. A retry sends only missing chunks.
  const total = jobs.reduce((sum, { media }) => sum + media.media_size, 0)
  let finished = 0
  try {
    for (const { key, media } of jobs) {
      await uploader.uploadStaged(media, { file: media.file, manifest: media.manifest,
        onProgress: done => reportUpload({ name: media.media_name, total, done: (finished + done * media.media_size) / total }) })
      await store.delete(key)
      finished += media.media_size
    }
  } finally { reportUpload(null) }
}

const uploadListeners = new Set()
function reportUpload(progress) {
  for (const listener of uploadListeners) listener(progress)
}
export function watchUploads(listener) {
  uploadListeners.add(listener)
  return () => { uploadListeners.delete(listener) }
}

// A new post plays from the file on this device until its upload finishes.
export async function readStagedMedia(id) {
  const store = identityStore(hostedPreview)
  const keys = await store.keys(IDBKeyRange.bound('media-upload:', 'media-upload:\uffff'))
  const key = keys.find(key => key.endsWith(':' + id))
  return key ? (await store.get(key))?.file ?? null : null
}

async function stageMedia(file, files, store, author) {
  // Audio and video keep their original File until delivery instead of being
  // copied chunk by chunk into the record database.
  const playable = !file.type.startsWith('image/')
  const { manifestHash, manifest } = playable ? await describeAndFSFile(file) : await files.add(file)
  const media = {
    type: file.type.split('/')[0], andfs: manifestHash, mime: file.type,
    media_name: file.name, media_size: file.size, media_url: '/#' + manifestHash,
  }
  await store.set(mediaKey(author, manifestHash), playable ? { ...media, file, manifest } : media)
  return media
}

async function withProfilePhoto(metadata, photo, store, author, field = 'image') {
  if (photo?.removed) return { ...metadata, [field]: '', [field + '_original']: '', [field + '_crop']: null }
  if (!photo) return metadata
  const files = await openLocalFiles()
  const original = await stageMedia(photo.original, files, store, author)
  const crop = await stageMedia(photo.file, files, store, author)
  return { ...metadata, [field]: crop.media_url, [field + '_original']: original.media_url, [field + '_crop']: photo.crop }
}

// What the profile says about private messages rides along with the next post or
// profile this person publishes, so turning them on never makes a post of its own.
const advertisementKey = author => 'private-advertisement:' + author
export async function queuePrivateAdvertisement(author, advertisement) {
  const store = identityStore(hostedPreview)
  if (advertisement) await store.set(advertisementKey(author), advertisement)
  else await store.delete(advertisementKey(author))
}
async function publishSocial(session, store, author, body, metadata, ...rest) {
  // Profiles are read only from posts that stand alone.
  const standalone = !metadata.edit && !metadata.reply && !metadata.replyHash && !isOperation(metadata)
  const advertisement = standalone && await store.get(advertisementKey(author))
  const result = await session.publish(body, advertisement ? { private: advertisement, ...metadata } : metadata, ...rest)
  if (advertisement) await store.delete(advertisementKey(author))
  return result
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

export async function publishProfile(hosted, author, metadata, photo, backgroundPhoto) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { apds, session, store } = await openWriter(hosted)
    if (!author || await apds.pubkey() !== author) throw Error('This identity cannot edit the profile.')
    if ((await store.get('outbox'))?.length) throw Error('Retry the pending publication before saving your profile.')
    await restorePublishingHead(hosted, author, { apds, session, store })
    {
      const local = await readLocalProfile(author)
      for (const field of [...(!photo ? ['image', 'image_original'] : []), ...(!backgroundPhoto ? ['background', 'background_original'] : [])]) {
        const reference = metadata[field]
        if (!/^\/#[-_A-Za-z0-9]{43}$/.test(reference) || reference !== local?.parsed[field]) continue
        const files = await openLocalFiles()
        const bytes = await files.get(reference.slice(2))
        await stageMedia(new File([bytes], 'profile-photo', { type: imageMime(bytes) }), files, store, author)
      }
    }
    const withAvatar = await withProfilePhoto(metadata, photo, store, author)
    return publishSocial(session, store, author, '', await withProfilePhoto(withAvatar, backgroundPhoto, store, author, 'background'))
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

export async function acceptGitProposal(hosted, expectedKey, repository, fields) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const apds = await openIdentity(hosted)
    const keypair = await apds.keypair()
    if (!keypair || keypair.slice(0, 44) !== expectedKey) throw Error('The identity changed. Reload before accepting.')
    return sendAcceptance({
      repository, identity: expectedKey, fields, store: identityStore(hosted),
      sign: async fields => {
        const { id, signature, content } = await protocol.compose(keypair, '', fields)
        return { id, signature, content }
      },
      verify: async record => {
        const result = await protocol.verify(record.signature, record.content)
        if (result.id !== record.id) throw Error('Invalid pending acceptance.')
        return result
      }
    })
  })
}

async function saveAttachments(attachments, store, author) {
  const files = await openLocalFiles()
  const references = new Map()
  let playable
  for (const { id, file, alt } of attachments) {
    let media
    try {
      media = await stageMedia(file, files, store, author)
    } catch (error) {
      throw new Error(`Could not save ${file.name}. ${error.message}`)
    }
    if (media.type !== 'image') {
      playable = { id, media }
      const poster = media.type === 'video' && await createVideoPoster(file)
      if (poster) playable.media = { ...media, poster: (await stageMedia(poster, files, store, author)).media_url }
      references.set(id, `[Play ${media.type}](${media.media_url})`)
      continue
    }
    const label = alt.trim().replace(/[&\\[\]]/g, char => '&#' + char.charCodeAt(0) + ';')
    references.set(id, `![${label}](${media.media_url})`)
  }
  return { references, playable }
}

export async function publishPost(hosted, expectedKey, body, metadata, { editPost, editPolicy, attachments = [], onStaged, profile, fallbackProfile, localReceiptKey } = {}) {
  return navigator.locks.request(databaseName(hosted), async () => {
    const { apds, session, store } = await openWriter(hosted)
    const author = await apds.pubkey()
    if (metadata.edit && (editPost?.id !== metadata.edit || metadata.writerGrant !== editPolicy?.id ||
        !canEditDocument(editPost, editPolicy, author))) throw Error('Writer access is required to edit this message.')
    if (metadata.writers !== undefined && ((metadata.edit && editPost?.author !== author) || !validWriters(metadata.writers, author))) {
      throw Error('Only the original author can change the writer list.')
    }
    if (metadata.credits !== undefined && !validPublicationCredits(metadata.credits, author)) throw Error('Invalid publication credits.')
    if (!author) throw new Error('Choose a public key before publishing.')
    if (author !== expectedKey) throw new Error('The identity changed. Reload before publishing.')
    await restorePublishingHead(hosted, author, { apds, session, store })
    const layout = draftMediaLayout(body, attachments)
    const activeAttachments = attachments.filter(item => layout.placed.has(item.id) || !item.positioned)
    if ((profile?.photo || activeAttachments.length) && (await store.get('outbox'))?.length) {
      throw Error('Retry the pending publication before uploading media.')
    }
    if (profile) metadata = await withProfilePhoto({ ...metadata, ...profile.metadata }, profile.photo, store, author)
    if (activeAttachments.length) {
      const { references, playable } = await saveAttachments(activeAttachments, store, author)
      const positioned = layout.parts.map(part => part.attachment
        ? '\n\n' + references.get(part.attachment.id) + '\n\n'
        : part.text).join('').trim()
      const trailing = layout.trailing.map(item => item.id === playable?.id
        ? playable.media.media_url : references.get(item.id))
      body = [positioned, trailing.join('\n\n')].filter(Boolean).join('\n\n')
      if (playable) metadata = { ...metadata, ...playable.media }
      if (layout.placed.size) metadata = { ...metadata,
        media_inline: layout.placed.has(playable?.id) ? 'playable' : 'images' }
    } else {
      body = layout.parts.map(part => part.text).join('')
    }
    if (localReceiptKey) return session.publish(body, metadata, onStaged, fallbackProfile, localReceiptKey)
    return publishSocial(session, store, author, body, metadata, onStaged, fallbackProfile)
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
