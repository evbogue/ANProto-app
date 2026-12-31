import { DEFAULT_MEDIA_MIME } from '../../shared/client/andfs.js'
import { SIZE, validHash } from '../../shared/vendor/andfs/core.js'
import { decode } from '../../shared/vendor/anproto/lib/base64.js'

// Cap the browser's staging and download memory independently of the MLS relay.
export const privateMediaBytes = 64 * 1024 * 1024
export const privateMediaCount = 8
const inlineBytes = 384 * 1024
const tagBytes = 16
export const privateChunkBytes = SIZE - tagBytes
export const encryptedSize = size => size + Math.ceil(size / privateChunkBytes) * tagBytes

function sizeOf(data) {
  if (typeof data !== 'string' || data.length > inlineBytes * 4 / 3 ||
      data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return 0
  return data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
}

export function validPrivateMediaSource(source) {
  if (typeof source !== 'string' || source.length > 255) return false
  try {
    const url = new URL(source)
    return source === url.origin && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  } catch {
    return false
  }
}

export function validPrivateMedia(media) {
  if (!Array.isArray(media) || !media.length || media.length > privateMediaCount) return false
  let size = 0
  let inline = 0
  return media.every(file => {
    if (typeof file?.name !== 'string' || !file.name || file.name.length > 255 ||
        !DEFAULT_MEDIA_MIME.has(file.mime) || typeof file.alt !== 'string' || file.alt.length > 300) return false
    if (file.version === undefined) {
      const bytes = sizeOf(file.data)
      inline += bytes
      size += bytes
      return bytes > 0 && inline <= inlineBytes && size <= privateMediaBytes
    }
    if (file.version !== 1 || file.data !== undefined || !validHash(file.andfs) ||
        !validPrivateMediaSource(file.source) || typeof file.key !== 'string' ||
        !/^[A-Za-z0-9+/]{43}=$/.test(file.key) || !Number.isSafeInteger(file.size) || file.size < 1) return false
    size += file.size
    return size <= privateMediaBytes
  })
}

// Version 1 fills each AndFS block with one AES-GCM ciphertext and its tag.
// A fresh key per file means the block index is unique among that key's IVs.
export function privateChunkIV(index) {
  const iv = new Uint8Array(12)
  new DataView(iv.buffer).setUint32(8, index)
  return iv
}

export function privateMediaFile({ name, mime, data }) {
  return new File([decode(data)], name, { type: mime })
}
