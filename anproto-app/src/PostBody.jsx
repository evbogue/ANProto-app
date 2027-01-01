import { lazy, Suspense, useLayoutEffect, useRef } from 'react'
import { IndexedDBBlobStore } from '../../shared/anproto_blob.js'
import { renderLegacyMedia } from '../../shared/client/ui/legacy-media.js'
import { disposeMedia, renderAndFSMedia } from '../../shared/client/ui/media-render.js'
import { andfsImageMetadata, andfsSource, attachmentDisplayBody, DEFAULT_MEDIA_MIME, isAndFSPlayableMedia, isInlinePlayableBlock } from '../../shared/client/andfs.js'
import { isMessageHash } from '../../shared/client/protocol.js'
import { mediaLibrary } from './media-library.js'
import { fetchConventionalImage, fetchMediaBlock, fetchPeerMedia, serverMedia } from './peer-media'
import { resolvePeerImage } from './peer-sync'
import { previewMediaStore, readStagedMedia } from './social'
import { appendFormattedBlocks, parseMessageBody } from '../../shared/client/ui/body.js'
import { mediaMime } from '../../shared/client/ui/hash-media.js'
import { gitHref } from './git-route.js'
import { useImageSlideshow } from './hooks/use-image-slideshow'
import { postBodyAttachmentKey } from './post-body-render-key.js'

const ImageSlideshow = lazy(() => import('./ImageSlideshow'))

let legacyStore
const imageLoadMargin = '300px 0px'
const mediaOptions = {
  store: previewMediaStore,
  fetchImpl: fetchPeerMedia,
  fetchFile: fetchConventionalImage,
  resolveLocalMedia: readStagedMedia,
  library: mediaLibrary,
  fetchBlock: fetchMediaBlock,
  serverMedia,
  stillURL: ({ andfs }) => '/media/' + andfs + '/still.jpg',
  rootMargin: '0px',
  imageObserverOptions: { rootMargin: imageLoadMargin, scrollMargin: imageLoadMargin },
}

function resolvePostLink(href) {
  const commit = /^#workspace\/git\/([A-Za-z0-9_-]{43})\/commit\?rev=([a-f0-9]{40})$/.exec(href)
  if (commit) return gitHref({ repo: commit[1], kind: 'commit', rev: commit[2] })
  if (/^\/media\/[A-Za-z0-9_-]{43}$/.test(href)) return href
  if (href.startsWith('/#') && isMessageHash(href.slice(2))) return href.slice(1)
  return undefined
}

function localBlobURL(value) {
  if (!/^blob:https?:\/\/[^\s]+$/.test(value)) return null
  try {
    const url = new URL(value)
    return url.origin === location.origin ? url.href : null
  } catch {
    return null
  }
}

async function renderLocalBlob(target, url, signal) {
  const status = target.ownerDocument.createElement('span')
  status.setAttribute('role', 'status')
  status.textContent = 'Loading local media…'
  target.replaceChildren(status)
  try {
    const response = await fetch(url, { signal })
    let mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (response.ok && response.body && (!mime || mime === 'application/octet-stream')) {
      const reader = response.body.getReader()
      try {
        const { value } = await reader.read()
        if (value) mime = mediaMime(value)
      } finally {
        await reader.cancel()
      }
    } else await response.body?.cancel()
    if (!response.ok || !DEFAULT_MEDIA_MIME.has(mime)) throw new Error('Unsupported local media')
    if (signal.aborted) return
    const type = mime.split('/')[0]
    const player = target.ownerDocument.createElement(type === 'image' ? 'img' : type)
    player.className = 'max-w-full'
    if (type === 'image') player.alt = 'Local image'
    else { player.controls = true; player.playsInline = true }
    player.addEventListener('error', () => {
      status.textContent = 'Local media is unavailable.'
      player.replaceWith(status)
    }, { once: true, signal })
    player.src = url
    status.replaceWith(player)
  } catch {
    if (!signal.aborted) status.textContent = 'Local media is unavailable.'
  }
}

export function directVideoHref(attachment) {
  if (attachment?.type !== 'video' || !isAndFSPlayableMedia(attachment)) return null
  try { return `${andfsSource(attachment, location.origin)}/media/${attachment.andfs}` }
  catch { return null }
}

// Reading a private message must not contact anyone. Media references stay text.
const withoutEmbeds = blocks => blocks.filter(block => !block.youtube)
  .map(block => block.children ? { ...block, children: withoutEmbeds(block.children) } : block)

export function PostBody({ body, attachment, blocks, quiet = false }) {
  const container = useRef(null)
  const slideshow = useImageSlideshow()
  const attachmentKey = postBodyAttachmentKey(attachment)
  const blocksKey = blocks == null ? null : JSON.stringify(blocks)
  useLayoutEffect(() => {
    // A fresh object or excerpt array can represent exactly the same post.
    // Rebuilding this subtree would dispose the loaded poster and video.
    const attachment = JSON.parse(attachmentKey)
    const blocks = blocksKey === null ? undefined : JSON.parse(blocksKey)
    const target = container.current
    const fragment = target.ownerDocument.createDocumentFragment()
    const playable = isAndFSPlayableMedia(attachment) ? attachment : null
    const localBlob = !blocks && !quiet && localBlobURL((body || '').trim().replace(/^blob:http(s?)\\:/, 'blob:http$1:'))
    if (localBlob && !playable) {
      const controller = new AbortController()
      target.replaceChildren()
      const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer.disconnect()
        void renderLocalBlob(target, localBlob, controller.signal)
      })
      // Keep a measurable box for a post that consists solely of a blob URL.
      target.textContent = 'Local media'
      if (observer) observer.observe(target)
      else void renderLocalBlob(target, localBlob, controller.signal)
      return () => { observer?.disconnect(); controller.abort() }
    }
    const formatted = blocks ?? (quiet ? withoutEmbeds(parseMessageBody(body))
      : parseMessageBody(playable ? attachmentDisplayBody({ ...playable, body }) : body))
    const inlineIndex = playable ? formatted.findIndex(block => isInlinePlayableBlock(block, playable)) : -1
    const formatOptions = {
      resolveLink: resolvePostLink,
      mentionPreviews: !quiet,
      layout: 'card',
      acceptMarkdownImage: src => !quiet && Boolean(andfsImageMetadata(src) || localBlobURL(src) || isMessageHash(src)),
      resolveImage: resolvePeerImage,
      onOpen: slideshow.open,
      showUnavailableAlt: true,
      mediaOptions: { ...mediaOptions, resolveLocalBlob: localBlobURL },
    }
    appendFormattedBlocks(fragment, inlineIndex >= 0 ? formatted.slice(0, inlineIndex) : formatted, formatOptions)
    target.replaceChildren(fragment)
    if (inlineIndex >= 0) {
      renderAndFSMedia(playable, target, mediaOptions)
      appendFormattedBlocks(target, formatted.slice(inlineIndex + 1), formatOptions)
    }
    if (!playable && attachment?.blob && ['audio', 'video'].includes(attachment.type)) {
      legacyStore ||= new IndexedDBBlobStore('wiredove-shadcn-legacy-media')
      renderLegacyMedia(attachment, target, { store: legacyStore, rootMargin: '0px' })
    }
    if (playable && playable.media_inline !== 'playable') renderAndFSMedia(playable, target, mediaOptions)
    return () => disposeMedia(target)
  }, [body, attachmentKey, blocksKey, quiet, slideshow.open])

  return <>
    <div ref={container} className="preview-post-body overflow-x-auto [overflow-wrap:anywhere]" />
    {slideshow.request && <Suspense fallback={null}>
      <ImageSlideshow request={slideshow.request} onClose={slideshow.close} />
    </Suspense>}
  </>
}
