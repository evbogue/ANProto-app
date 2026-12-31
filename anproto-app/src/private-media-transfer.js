import { createAndFSMediaClient, describeAndFSFile, OPAQUE_MEDIA_MIME, readAndFSBlob } from '../../shared/client/andfs.js'
import { SIZE } from '../../shared/vendor/andfs/core.js'
import { decode, encode } from '../../shared/vendor/anproto/lib/base64.js'
import { hostedPreview, openIdentity, protocol } from './social'
import { encryptedSize, privateChunkBytes, privateChunkIV, privateMediaBytes, privateMediaCount, privateMediaFile, validPrivateMedia, validPrivateMediaSource } from './private-media'

const stagedFiles = new WeakMap()

async function stage(file, signal) {
  const previous = stagedFiles.get(file)
  if (previous) return previous
  const keyBytes = crypto.getRandomValues(new Uint8Array(32))
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt'])
  const parts = []
  for (let offset = 0, index = 0; offset < file.size; offset += privateChunkBytes, index++) {
    signal?.throwIfAborted()
    const bytes = await file.slice(offset, offset + privateChunkBytes).arrayBuffer()
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: privateChunkIV(index) }, key, bytes)
    parts.push(new Blob([ciphertext]))
  }
  const ciphertext = new Blob(parts, { type: OPAQUE_MEDIA_MIME })
  const { manifestHash, manifest } = await describeAndFSFile(ciphertext)
  const staged = { key: encode(keyBytes), file: ciphertext, manifest, andfs: manifestHash, uploaded: false }
  stagedFiles.set(file, staged)
  return staged
}

export async function uploadPrivateMedia(author, attachments, { signal, onProgress } = {}) {
  const source = location.origin
  const total = attachments.reduce((sum, { file }) => sum + file.size, 0)
  if (!validPrivateMediaSource(source) || attachments.length > privateMediaCount || total > privateMediaBytes ||
      attachments.some(({ file }) => !file.size)) throw Error('Private attachments exceed the message limits.')
  const keypair = await (await openIdentity(hostedPreview)).keypair()
  if (keypair?.slice(0, 44) !== author) throw Error('Choose your ANProto identity to send private attachments.')
  // The staged ciphertext supplies all chunks. The adapter never reads plaintext.
  const uploader = createAndFSMediaClient({ files: { add: describeAndFSFile },
    signPayload: payload => protocol.signPayload(payload, keypair) })
  const media = []
  let uploaded = 0
  for (const { file, alt } of attachments) {
    signal?.throwIfAborted()
    onProgress?.(uploaded / total)
    const staged = await stage(file, signal)
    if (!staged.uploaded) {
      await uploader.uploadStaged({ andfs: staged.andfs, mime: OPAQUE_MEDIA_MIME, media_size: staged.file.size }, {
        file: staged.file, manifest: staged.manifest, signal,
        onProgress: fraction => onProgress?.((uploaded + fraction * file.size) / total),
      })
      staged.uploaded = true
    }
    uploaded += file.size
    media.push({ version: 1, andfs: staged.andfs, source, key: staged.key,
      size: file.size, name: file.name.slice(0, 255), mime: file.type, alt })
  }
  if (!validPrivateMedia(media)) throw Error('Invalid encrypted attachment descriptor.')
  signal?.throwIfAborted()
  onProgress?.(1)
  return media
}

export async function downloadPrivateMedia(item, signal) {
  if (!validPrivateMedia([item])) throw Error('Invalid private attachment.')
  if (item.version === undefined) return privateMediaFile(item)
  const ciphertext = await readAndFSBlob({
    andfs: item.andfs, mime: OPAQUE_MEDIA_MIME, media_size: encryptedSize(item.size),
  }, {
    baseURL: item.source,
    store: { get: async () => undefined, put: async () => {} },
    signal,
    fetchImpl: (url, init) => fetch(url, {
      ...init, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      signal: AbortSignal.any([init.signal, AbortSignal.timeout(60000)]),
    }),
  })
  const key = await crypto.subtle.importKey('raw', decode(item.key), 'AES-GCM', false, ['decrypt'])
  const parts = []
  for (let offset = 0, index = 0; offset < ciphertext.size; offset += SIZE, index++) {
    signal?.throwIfAborted()
    const bytes = await ciphertext.slice(offset, offset + SIZE).arrayBuffer()
    const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: privateChunkIV(index) }, key, bytes)
    parts.push(new Blob([plaintext]))
  }
  return new File(parts, item.name, { type: item.mime })
}
