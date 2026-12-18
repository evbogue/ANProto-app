// Thumbnails are independent, content-addressed previews, never replacements.
export const maxThumbnailAssociations = 16
export const maxThumbnailEdge = 640
export const maxThumbnailBytes = 96 * 1024
const hashPattern = /^[A-Za-z0-9_-]{43}$/
const resizable = new Set(['image/jpeg', 'image/png', 'image/webp'])

export function thumbnailSize(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= 0 || height <= 0 || width * height > 48_000_000) return null
  const scale = Math.min(1, maxThumbnailEdge / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

export async function resizeImageThumbnail(file, { decode = globalThis.createImageBitmap,
  createCanvas = () => document.createElement('canvas') } = {}) {
  if (!resizable.has(file?.type) || !file.size || file.size > 32 * 1024 * 1024 || !decode) return null
  let bitmap
  try {
    bitmap = await decode(file)
    const size = thumbnailSize(bitmap.width, bitmap.height)
    if (!size) return null
    const canvas = createCanvas()
    canvas.width = size.width
    canvas.height = size.height
    const context = canvas.getContext('2d')
    if (!context || !canvas.toBlob) return null
    context.drawImage(bitmap, 0, 0, size.width, size.height)
    // Prefer WebP (including alpha). JPEG fallback is only for JPEG input.
    const mimeTypes = file.type === 'image/jpeg' ? ['image/webp', 'image/jpeg'] : ['image/webp']
    for (const mime of mimeTypes) {
      for (const quality of [0.72, 0.5]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, quality))
        if (blob?.type !== mime) break
        if (blob.size > 0 && blob.size <= maxThumbnailBytes && blob.size < file.size) {
          return new File([blob], 'preview.' + (mime === 'image/webp' ? 'webp' : 'jpg'), { type: mime })
        }
      }
    }
    return null
  } catch {
    return null
  } finally {
    bitmap?.close()
  }
}

export function referencedAndFS(body) {
  return new Set(Array.from((typeof body === 'string' ? body : '').matchAll(/\/#([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g), match => match[1]))
}

export function referencedThumbnails(body, ...maps) {
  const references = referencedAndFS(body)
  const thumbnails = {}
  let count = 0
  for (const map of maps) {
    if (!map || typeof map !== 'object' || Array.isArray(map) ||
        ![null, Object.prototype].includes(Object.getPrototypeOf(map))) continue
    for (const [original, preview] of Object.entries(map)) {
      if (count >= maxThumbnailAssociations) return thumbnails
      if (!references.has(original) || typeof preview !== 'string' || !hashPattern.test(preview) ||
          original === preview || Object.hasOwn(thumbnails, original)) continue
      thumbnails[original] = preview
      count += 1
    }
  }
  return thumbnails
}
