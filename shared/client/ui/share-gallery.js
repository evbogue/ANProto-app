import { createImageGallery } from './image-gallery.js'

// Public pages follow the system unless the visitor chose an app override.
try {
  const theme = localStorage.getItem('wiredove-shadcn:theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme
} catch { /* Keep the system preference when storage is unavailable. */ }

// Keep the server-rendered images as a no-JavaScript fallback. Only enhance
// verified same-origin image paths that the share renderer already exposed.
export function enhanceShareGalleries(root) {
  for (const group of root.querySelectorAll('[data-share-gallery]')) {
    const nodes = [...group.querySelectorAll('img')]
    if (!nodes.length) continue
    const originals = nodes.map(image => image.closest('[data-share-original]'))
    const sources = new Map()
    nodes.forEach((image, index) => {
      sources.set('share-image-' + index, originals[index]?.href || image.src)
      if (originals[index]) sources.set('share-thumbnail-' + index, image.src)
    })
    const images = nodes.map((image, index) => ({
      src: 'share-image-' + index,
      thumbnail: originals[index] ? 'share-thumbnail-' + index : null,
      alt: image.alt,
      title: image.dataset.title || image.title || '',
      link: image.dataset.link || '',
    }))
    const gallery = createImageGallery({ images, layout: 'card', document,
      mediaOptions: { resolveLocalBlob: src => sources.get(src) } })
    const first = originals[0] || nodes[0]
    first.before(gallery)
    nodes.forEach((image, index) => (originals[index] || image).remove())
  }
}

enhanceShareGalleries(document)
