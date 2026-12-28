import { fitPlayer, measureBars } from './video-frame.js'

// Signed-out pages use the same picture shape as the app.
for (const player of document.querySelectorAll('.playback video')) {
  const poster = new Image()
  const ready = player.poster ? (poster.src = player.poster, poster.decode()) : Promise.reject()
  ready.then(() => {
    const dimensions = { width: poster.naturalWidth, height: poster.naturalHeight }
    fitPlayer(player, measureBars(poster, dimensions.width, dimensions.height), dimensions)
  }).catch(() => fitPlayer(player))
}
