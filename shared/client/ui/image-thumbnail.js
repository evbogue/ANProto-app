// Only portable, content-addressed references from signed post metadata
// qualify. Legacy and third-party image URLs retain their existing behavior.
const portable = /^\/#([A-Za-z0-9_-]{43})$/
const hash = /^[A-Za-z0-9_-]{43}$/
export const THUMBNAIL_MAX_BYTES = 128 * 1024

export function thumbnailReference(source, thumbnails) {
  const original = typeof source === 'string' && portable.exec(source)?.[1]
  if (!original || !thumbnails || typeof thumbnails !== 'object' || Array.isArray(thumbnails)
      || !Object.hasOwn(thumbnails, original)) return null
  const preview = thumbnails[original]
  return typeof preview === 'string' && preview !== original && hash.test(preview) ? '/#' + preview : null
}
