import { fitPlayer, measureBars } from './video-frame.js'

// Show the app's preview: a large play button and the title over the picture.
// The browser's own controls return once playback starts.
function showPreview(player) {
  const label = player.parentElement.querySelector('.playback-label')
  if (!label || !player.paused) return
  const start = document.createElement('button')
  start.type = 'button'
  start.className = 'playback-start'
  start.setAttribute('aria-label', 'Play ' + label.textContent)
  const icon = document.createElement('span')
  icon.className = 'playback-start-icon'
  icon.setAttribute('aria-hidden', 'true')
  start.append(icon, label)
  player.controls = false
  player.after(start)
  // Cover exactly the picture, whose shape can change as its still loads.
  const resize = () => { start.style.width = player.offsetWidth + 'px'; start.style.height = player.offsetHeight + 'px' }
  const observer = new ResizeObserver(resize)
  observer.observe(player)
  resize()
  const reveal = () => { observer.disconnect(); player.controls = true; start.remove() }
  player.addEventListener('play', reveal, { once: true })
  player.addEventListener('error', reveal, { once: true })
  start.addEventListener('click', () => {
    reveal()
    player.focus({ preventScroll: true })
    void player.play()?.catch(() => {})
  })
}

// Signed-out pages use the same picture shape as the app, including when
// the server has already cropped the still and video canvas drawing fails.
export function enhanceShareVideos(root) {
  for (const player of root.querySelectorAll('.playback video')) {
    const update = fitPlayer(player)
    showPreview(player)
    async function readPoster() {
      const poster = new Image()
      const path = new URL(player.getAttribute('src'), location.href).pathname
      const still = /^\/media\/[A-Za-z0-9_-]{43}$/.test(path) ? path + '/still.jpg' : null
      const src = player.poster || still
      if (!src) return
      poster.src = src
      await poster.decode()
      const { naturalWidth: width, naturalHeight: height } = poster
      let bars
      try { bars = measureBars(poster, width, height) } catch { /* the still dimensions are sufficient */ }
      const ratio = width * (1 - 2 * (bars?.x || 0)) / (height * (1 - 2 * (bars?.y || 0)))
      if (!player.poster && player.paused && player.currentTime === 0) player.poster = src
      update(ratio)
    }
    if (player.poster || typeof IntersectionObserver === 'undefined') void readPoster().catch(() => {})
    else {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect()
          void readPoster().catch(() => {})
        }
      }, { rootMargin: '300px' })
      observer.observe(player)
    }
  }
}

enhanceShareVideos(document)
