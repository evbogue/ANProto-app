import { fitPlayer, measureBars } from './video-frame.js'

// Signed-out pages use the same picture shape as the app, including when
// the server has already cropped the still and video canvas drawing fails.
for (const player of document.querySelectorAll('.playback video')) {
  const update = fitPlayer(player)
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
