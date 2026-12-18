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
    const templates = [...group.querySelectorAll('template[data-gallery-image]')]
    if (!templates.length) continue
    const nodes = templates.map(template => template.content.querySelector('img'))
    const sources = new Map(nodes.map((image, index) => ['share-image-' + index,
      new URL(image.getAttribute('src'), group.ownerDocument.baseURI).href]))
    const images = nodes.map((image, index) => ({
      src: 'share-image-' + index,
      cacheSource: sources.get('share-image-' + index),
      alt: image.alt,
      title: image.dataset.title || image.title || '',
      link: image.dataset.link || '',
    }))
    const gallery = createImageGallery({ images, layout: 'card', document: group.ownerDocument,
      mediaOptions: { resolveLocalBlob: src => sources.get(src),
        imageObserverOptions: { rootMargin: '300px 0px', scrollMargin: '300px 0px' } } })
    templates[0].before(gallery)
    templates.forEach(template => template.remove())
  }
}

enhanceShareGalleries(document)
