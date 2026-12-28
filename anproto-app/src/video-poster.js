import { playableBlob } from '../../shared/client/andfs.js'
import { captureVideoFrame } from '../../shared/client/ui/video-frame.js'

// Browsers can only draw formats they can play, so a missing poster never
// blocks a post. Readers then take a still from the video itself.
export async function createVideoPoster(file) {
  const url = URL.createObjectURL(playableBlob(file))
  try {
    const frame = await captureVideoFrame(url)
    return frame && new File([frame], 'video-poster.jpg', { type: 'image/jpeg' })
  } finally {
    URL.revokeObjectURL(url)
  }
}
