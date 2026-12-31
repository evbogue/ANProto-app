import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { insertAttachmentReferences, removeAttachmentReference } from './draft-media-layout'
import { AudioLines, Film, Paperclip, X } from 'lucide-react'
import { createImageGallery } from '../../shared/client/ui/image-gallery.js'
import { DEFAULT_MEDIA_MIME, playableBlob, MAX_MEDIA_BYTES } from '../../shared/client/andfs.js'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatBytes } from '../../shared/client/ui/format.js'
import { useImageSlideshow } from './hooks/use-image-slideshow'

const ImageSlideshow = lazy(() => import('./ImageSlideshow'))

// Photos are decoded in memory for display, so readers bound their size.
const maxPhotoBytes = 32 * 1024 * 1024
const isPhoto = ({ type }) => type.startsWith('image/')
const formatIcon = { audio: AudioLines, video: Film }

function Thumbnail({ file }) {
  const image = useRef(null)
  useEffect(() => {
    const url = URL.createObjectURL(file)
    image.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img ref={image} alt="" className="size-14 shrink-0 rounded-md bg-muted object-cover" />
}

export function DraftAttachmentsPreview({ attachments }) {
  const photos = useRef(null)
  const slideshow = useImageSlideshow()
  const playable = useRef(null)
  const media = attachments.find(({ file }) => !isPhoto(file))
  useEffect(() => {
    const target = photos.current
    const images = attachments.filter(({ file }) => isPhoto(file))
      .map(({ file, alt }) => ({ src: URL.createObjectURL(file), alt: alt.trim() }))
    if (!images.length) return
    const sources = new Set(images.map(image => image.src))
    const gallery = createImageGallery({
      images, layout: 'card', document: target.ownerDocument, onOpen: slideshow.open,
      mediaOptions: { resolveLocalBlob: src => sources.has(src) ? src : null },
    })
    target.append(gallery)
    return () => {
      gallery.remove()
      for (const src of sources) URL.revokeObjectURL(src)
    }
  }, [attachments, slideshow.open])
  useEffect(() => {
    if (!media) return
    const url = URL.createObjectURL(playableBlob(media.file))
    playable.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [media])

  return <>
    <div ref={photos} className="empty:hidden" />
    {slideshow.request && <Suspense fallback={null}>
      <ImageSlideshow request={slideshow.request} onClose={slideshow.close} />
    </Suspense>}
    {media?.file.type.startsWith('audio/') && <audio ref={playable} controls preload="metadata" className="max-w-full" />}
    {media?.file.type.startsWith('video/') && <video ref={playable} controls playsInline preload="metadata" className="max-h-96 max-w-full rounded-md" />}
  </>
}

export function MediaPicker({ input, disabled }) {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label="Attach media" title="Attach media"
      disabled={disabled} onClick={() => input.current?.click()}><Paperclip /></Button>
  )
}

export function MediaAttachments({ attachments, onChange, input, editor, disabled, showList = true, totalLimit = Infinity, maxFiles = Infinity }) {
  const photos = attachments.filter(({ file }) => isPhoto(file))
  const [error, setError] = useState('')
  return (
    <>
      <input ref={input} type="file" multiple accept={[...DEFAULT_MEDIA_MIME].join(',')} hidden disabled={disabled}
        onChange={event => {
          const added = []
          const problems = []
          let total = attachments.reduce((size, { file }) => size + file.size, 0)
          let hasPlayable = attachments.some(({ file }) => !isPhoto(file))
          for (const file of event.target.files) {
            const playable = !isPhoto(file)
            const limit = Math.min(totalLimit, playable ? MAX_MEDIA_BYTES : maxPhotoBytes)
            if (!DEFAULT_MEDIA_MIME.has(file.type)) problems.push(`${file.name} is not a supported photo, audio, or video format.`)
            else if (!file.size) problems.push(`${file.name} is empty.`)
            else if (file.size > limit) problems.push(`${file.name} is ${formatBytes(file.size)}. The limit is ${formatBytes(limit)}.`)
            else if (attachments.length + added.length >= maxFiles) problems.push(`${file.name} was not added. You can attach up to ${maxFiles} files.`)
            else if (file.size + total > totalLimit) problems.push(`${file.name} was not added. Attachments can total up to ${formatBytes(totalLimit)}.`)
            else if (playable && hasPlayable) problems.push(`${file.name} was not added. A post can have one audio or video file.`)
            else {
              total += file.size
              hasPlayable ||= playable
              added.push({ id: crypto.randomUUID(), file, alt: '' })
            }
          }
          event.target.value = ''
          if (added.length) {
            const field = editor?.current
            if (field) {
              const { body, caret } = insertAttachmentReferences(field.value, field.selectionStart, added)
              if (field.maxLength >= 0 && body.length > field.maxLength) {
                problems.push('Shorten the draft to make room for the attachment references.')
              } else {
                const next = added.map(item => ({ ...item, positioned: true }))
                flushSync(() => onChange([...attachments, ...next], body))
                if (!field.hidden) field.focus({ preventScroll: true })
                field.setSelectionRange(caret, caret)
              }
            } else onChange([...attachments, ...added])
          }
          setError(problems.join(' '))
        }} />
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {showList && attachments.length > 0 && (
        <ul className="space-y-2">
          {attachments.map(attachment => {
            const Icon = formatIcon[attachment.file.type.split('/')[0]]
            return (
              <li key={attachment.id} className="flex min-w-0 items-center gap-2">
                {Icon ? <Icon aria-hidden="true" className="mx-4 size-6 shrink-0" /> : <Thumbnail file={attachment.file} />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{attachment.file.name}</p>
                  {!isPhoto(attachment.file) && <p className="text-xs text-muted-foreground">{formatBytes(attachment.file.size)}</p>}
                  {isPhoto(attachment.file) && <Input value={attachment.alt} placeholder="Describe this photo…" aria-label={`Alt text for photo ${photos.indexOf(attachment) + 1}`} maxLength={300}
                    disabled={disabled} onChange={event => onChange(attachments.map(item =>
                      item.id === attachment.id ? { ...item, alt: event.target.value } : item))} />}
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${attachment.file.name}`}
                  disabled={disabled} onClick={() => {
                    const field = editor?.current
                    const body = field ? removeAttachmentReference(field.value, attachment.id) : undefined
                    onChange(attachments.filter(item => item.id !== attachment.id), body)
                  }}><X /></Button>
              </li>
            )
          })}
        </ul>
      )}
    </>
  )
}
