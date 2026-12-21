// Derived, browser-local previews. These keys are for Cache Storage only;
// neither the key nor the preview is requested from a relay or signed.
export const photoPreviewCache = 'wiredove-shadcn:photo-previews-v1'
const maxEntries = 192
const maxBytes = 96 * 1024
const edge = 640
// Post cards can span 640 CSS px; a 2x preview stays sharp on dense screens.
// A new key bypasses the old 640px previews without clearing avatar caches.
export const postPhotoPreview = Object.freeze({
  variant: 'post-hd', maxEdge: 1280, limit: 256 * 1024, quality: 0.84, fallbackQuality: 0.70, smoothingQuality: 'high',
})
const hashPattern = /^[A-Za-z0-9_-]{43}$/
const legacyPattern = /^[A-Za-z0-9+/]{43}=$/
const mimeTypes = ['image/webp', 'image/png']

export function photoPreviewKey(source, origin, variant = '') {
  if (typeof source !== 'string' || !origin || !/^[a-z-]*$/.test(variant)) return null
  const prefix = '/.photo-preview/' + (variant ? variant + '/' : '')
  if (legacyPattern.test(source)) return new URL(prefix + 'legacy/' + encodeURIComponent(source), origin).href
  try {
    const url = new URL(source, origin)
    if (url.origin !== origin || url.username || url.password || url.search) return null
    const hash = url.pathname === '/' ? url.hash.slice(1) : /^\/media\/([^/]+)$/.exec(url.pathname)?.[1]
    if (!hashPattern.test(hash || '') || (url.pathname !== '/' && url.hash)) return null
    return new URL(prefix + 'andfs/' + hash, origin).href
  } catch { return null }
}

export function photoPreviewSize(width, height, maxEdge = edge) {
  if (!width || !height || width * height > 48_000_000 || Math.max(width, height) <= maxEdge) return null
  const scale = maxEdge / Math.max(width, height)
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
}

export async function readPhotoPreview(key, storage = globalThis.caches, limit = maxBytes) {
  if (!key || !storage) return null
  try {
    const response = await (await storage.open(photoPreviewCache)).match(key)
    if (!response) return null
    const length = Number(response.headers.get('content-length'))
    if (length <= 0 || length > limit || !mimeTypes.includes(response.headers.get('content-type'))) return null
    const blob = await response.blob()
    return blob.size === length ? blob : null
  } catch { return null }
}

export async function forgetPhotoPreview(key, storage = globalThis.caches) {
  if (!key || !storage) return
  try { await (await storage.open(photoPreviewCache)).delete(key) } catch { /* Optional cache. */ }
}

let writes = Promise.resolve()
const pending = new Set()
export function rememberPhotoPreview(key, image, signal, storage = globalThis.caches, { maxEdge = edge, limit = maxBytes, quality = 0.65, fallbackQuality = 0.45, smoothingQuality } = {}) {
  if (!key || !storage || pending.has(key) || pending.size >= 16) return
  const source = image.currentSrc || image.src
  const size = photoPreviewSize(image.naturalWidth, image.naturalHeight, maxEdge)
  if (!size || !source) return
  pending.add(key)
  writes = writes.then(async () => {
    if (signal?.aborted || (image.currentSrc || image.src) !== source) return
    const cache = await storage.open(photoPreviewCache)
    if (await cache.match(key)) return
    if (signal?.aborted || (image.currentSrc || image.src) !== source) return
    const canvas = image.ownerDocument.createElement('canvas')
    ;[canvas.width, canvas.height] = size
    const context = canvas.getContext('2d')
    if (!context) return
    if (smoothingQuality) context.imageSmoothingQuality = smoothingQuality
    context.drawImage(image, 0, 0, ...size)
    let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality))
    if (blob?.size > limit && blob.type === 'image/webp')
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', fallbackQuality))
    if (signal?.aborted || !blob?.size || blob.size > limit || !mimeTypes.includes(blob.type)) return
    await cache.put(key, new Response(blob, { headers: { 'content-type': blob.type, 'content-length': String(blob.size) } }))
    const entries = await cache.keys()
    await Promise.all(entries.slice(0, Math.max(0, entries.length - maxEntries)).map(entry => cache.delete(entry)))
  }).catch(() => {}).finally(() => pending.delete(key))
  return writes
}
