import React from 'react'
import { createRoot } from 'react-dom/client'
import { PostBody } from '../../src/PostBody.jsx'
import { revisionMedia } from '../../../shared/client/andfs.js'
import '../../src/index.css'

const root = createRoot(document.querySelector('#root'))
const original = { parsed: { name: 'Author', body: 'Original text' } }
const revision = (hash, size) => ({ id: 'revision', parsed: {
  type: 'video', andfs: hash, mime: 'video/webm', media_name: 'Fixture',
  media_size: size, media_inline: 'playable', media_url: '/#' + hash,
} })
let mediaSize = 99 * 1024 * 1024
window.renderRevision = (hash = 'A'.repeat(43), profile = 'Author', size = mediaSize) => {
  mediaSize = size
  const post = { parsed: { ...original.parsed, name: profile } }
  const media = revisionMedia(post, [revision(hash, size)])
  root.render(<PostBody body={'Edited text\n\n[Play video](/#' + hash + ')'} attachment={media} />)
}
window.renderRevision()
document.querySelector('#refresh').onclick = () => {
  const before = document.querySelector('.media-post')
  const box = before?.getBoundingClientRect()
  window.renderRevision(undefined, 'Updated profile')
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const after = document.querySelector('.media-post')
    document.querySelector('#result').textContent =
      before === after && Math.abs(box.height - after.getBoundingClientRect().height) < 1 ? 'Stable' : 'Recreated'
  }))
}
document.querySelector('#replace').onclick = () => window.renderRevision('B'.repeat(43))
