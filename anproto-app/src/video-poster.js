import { playableBlob } from '../../shared/client/andfs.js'

const maxEdge = 960

function once(target, event, signal) {
  return new Promise((resolve, reject) => {
    target.addEventListener(event, resolve, { once: true, signal })
    target.addEventListener('error', () => reject(Error('This browser cannot read the video')), { once: true, signal })
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

// Draw one early frame as a small still image. Browsers can only do this for
// formats they can play, so a missing poster never blocks a post.
export async function createVideoPoster(file, { timeoutMs = 15000 } = {}) {
  const finished = new AbortController()
  const signal = AbortSignal.any([finished.signal, AbortSignal.timeout(timeoutMs)])
  const url = URL.createObjectURL(playableBlob(file))
  const video = document.createElement('video')
  try {
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    const loaded = once(video, 'loadeddata', signal)
    video.src = url
    await loaded
    const target = Number.isFinite(video.duration) ? Math.min(1, video.duration / 10) : 0
    if (target > 0) {
      const seeked = once(video, 'seeked', signal)
      video.currentTime = target
      await seeked
    }
    const { videoWidth: width, videoHeight: height } = video
    if (!width || !height) return null
    const scale = Math.min(1, maxEdge / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8))
    return blob && new File([blob], 'video-poster.jpg', { type: 'image/jpeg' })
  } catch {
    return null
  } finally {
    finished.abort()
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}
