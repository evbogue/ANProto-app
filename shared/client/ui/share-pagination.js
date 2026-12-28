import { enhanceShareCopyButtons } from './share-actions.js'
import { enhanceShareGalleries } from './share-gallery.js'
import { enhanceShareVideos } from './share-video.js'

const posts = document.querySelector('[data-profile-posts]')
const pagination = document.querySelector('[data-profile-pagination]')
const link = pagination.querySelector('a')
const status = pagination.querySelector('[role="status"]')
let loading = false

const observer = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) loadOlderPosts()
  }, { rootMargin: '400px 0px' })
  : null

async function loadOlderPosts() {
  if (loading || !link.isConnected) return
  loading = true
  observer?.unobserve(pagination)
  status.textContent = 'Loading older posts…'
  try {
    const response = await fetch(link.href, { redirect: 'error' })
    if (!response.ok) throw new Error('Could not load profile page')
    const page = new DOMParser().parseFromString(await response.text(), 'text/html')
    const batch = page.querySelector('[data-profile-posts]')
    if (!batch) throw new Error('Profile posts missing')
    const next = page.querySelector('[data-profile-pagination] a')?.getAttribute('href')
    const nextURL = next ? new URL(next, response.url) : null
    if (nextURL && (nextURL.origin !== location.origin || nextURL.href === link.href || !batch.children.length)) {
      throw new Error('Invalid profile pagination link')
    }

    const firstPostLink = batch.querySelector('.date')
    const cards = document.createDocumentFragment()
    cards.append(...batch.children)
    enhanceShareCopyButtons(cards)
    enhanceShareGalleries(cards)
    enhanceShareVideos(cards)
    posts.append(cards)

    if (document.activeElement === link && firstPostLink) firstPostLink.focus({ preventScroll: true })

    if (nextURL) {
      link.href = nextURL.href
      status.textContent = ''
      observer?.observe(pagination)
    } else {
      if (document.activeElement === link) {
        status.tabIndex = -1
        status.focus({ preventScroll: true })
      }
      link.remove()
      status.textContent = 'No more posts.'
    }
  } catch {
    status.textContent = 'Couldn’t load older posts. Select Load older posts to retry.'
  } finally {
    loading = false
  }
}

link.addEventListener('click', event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  loadOlderPosts()
})
observer?.observe(pagination)
