import { DEFAULT_MEDIA_MIME } from '../../shared/client/andfs.js'
import { decode, encode } from '../../shared/vendor/anproto/lib/base64.js'

// Leave room in the 1 MiB relay request for the message, MLS envelope and
// both base64 encodings. Attachments travel inside the encrypted event.
export const privateMediaBytes = 384 * 1024
export const privateMediaCount = 8

function sizeOf(data) {
  if (typeof data !== 'string' || data.length > privateMediaBytes * 4 / 3 ||
      data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return 0
  return data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
}

export function validPrivateMedia(media) {
  if (!Array.isArray(media) || !media.length || media.length > privateMediaCount) return false
  let size = 0
  return media.every(file => {
    if (typeof file?.name !== 'string' || !file.name || file.name.length > 255 ||
        !DEFAULT_MEDIA_MIME.has(file.mime) || typeof file.alt !== 'string' || file.alt.length > 300) return false
    const bytes = sizeOf(file.data)
    size += bytes
    return bytes > 0 && size <= privateMediaBytes
  })
}

export async function packPrivateMedia(attachments) {
  const media = await Promise.all(attachments.map(async ({ file, alt }) => ({
    name: file.name.slice(0, 255),
    mime: file.type,
    alt,
    data: encode(new Uint8Array(await file.arrayBuffer())),
  })))
  if (!validPrivateMedia(media)) throw Error('Private attachments exceed the message limits.')
  return media
}

export function privateMediaFile({ name, mime, data }) {
  return new File([decode(data)], name, { type: mime })
}
