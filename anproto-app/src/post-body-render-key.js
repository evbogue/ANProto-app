// A verified feed refresh may supply new objects for unchanged signed records.
// Only the fields used by the media renderer should determine its lifetime.
export function postBodyAttachmentKey(attachment) {
  if (!attachment) return 'null'
  const { type, andfs, blob, mime, media_name, media_size, media_url,
    media_source, media_inline, poster, url } = attachment
  return JSON.stringify({ type, andfs, blob, mime, media_name, media_size,
    media_url, media_source, media_inline, poster, url })
}
