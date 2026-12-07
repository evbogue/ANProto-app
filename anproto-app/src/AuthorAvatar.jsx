import { useEffect, useRef, useState } from 'react'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { resolveImageSource, safeImageURL } from '../../legacy-wiredove/client/ui/image-source.js'
import { isMessageHash } from '../../legacy-wiredove/client/protocol.js'
import { fetchConventionalImage, fetchPeerMedia } from './peer-media'
import { resolvePeerImage } from './peer-sync'
import { previewMediaStore } from './social'

const mediaOptions = { store: previewMediaStore, fetchImpl: fetchPeerMedia, fetchFile: fetchConventionalImage }
const warmPhotos = new Map()
const maxPhotos = 64
const maxPhotoChars = 4 * 1024 * 1024
let photoChars = 0

function removeWarmPhoto(image) {
  const src = warmPhotos.get(image)
  if (!src) return
  photoChars -= src.length
  warmPhotos.delete(image)
}

function rememberWarmPhoto(image, src) {
  // APDS and AndFS already persist verified bytes. Keep only a bounded set of
  // decoded data sources here, for virtual rows that remount in this document.
  // Network URLs still use the browser's normal HTTP cache and expiry rules.
  if (!src.startsWith('data:image/') || src.length > maxPhotoChars) return
  removeWarmPhoto(image)
  while (warmPhotos.size >= maxPhotos || photoChars + src.length > maxPhotoChars) {
    removeWarmPhoto(warmPhotos.keys().next().value)
  }
  warmPhotos.set(image, src)
  photoChars += src.length
}

function AvatarPhoto({ image, initials, target }) {
  const [photo, setPhoto] = useState(() => ({ src: warmPhotos.get(image), loaded: warmPhotos.has(image) }))

  useEffect(() => {
    if (!image || photo.loaded) return
    const controller = new AbortController()
    let unsubscribe
    let observer
    async function load() {
      const src = warmPhotos.get(image) ?? (
        safeImageURL(image, { resolved: true }) && image.startsWith('data:image/')
          ? image
          : await resolveImageSource({ src: image }, resolvePeerImage, controller.signal, false, mediaOptions).catch(() => null)
      )
      if (src && !controller.signal.aborted) {
        setPhoto(current => current.src === src ? current : { src, loaded: warmPhotos.get(image) === src })
      }
    }
    function start() {
      if (controller.signal.aborted) return
      observer?.disconnect()
      if (isMessageHash(image)) {
        unsubscribe = resolvePeerImage.subscribe(image, ({ state }) => {
          if (state === 'received') void load()
        })
      }
      void load()
    }
    if (typeof IntersectionObserver === 'undefined') start()
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) start()
      })
      observer.observe(target.current)
    }
    return () => {
      observer?.disconnect()
      unsubscribe?.()
      controller.abort()
    }
  }, [image, photo.loaded, target])

  return (
    <>
      {!photo.loaded && initials}
      {photo.src && <img data-slot="avatar-image" src={photo.src} alt="" referrerPolicy="no-referrer"
        className={'absolute inset-0 aspect-square size-full rounded-full object-cover' + (photo.loaded ? '' : ' invisible')}
        onLoad={() => {
          rememberWarmPhoto(image, photo.src)
          setPhoto(current => current.src === photo.src && !current.loaded ? { ...current, loaded: true } : current)
        }}
        onError={() => {
          if (warmPhotos.get(image) === photo.src) removeWarmPhoto(image)
          setPhoto(current => current.src === photo.src ? { loaded: false } : current)
        }} />}
    </>
  )
}

export function AuthorAvatar({ name, image, className, fallbackClassName }) {
  const target = useRef(null)
  return (
    <Avatar ref={target} className={className} aria-hidden="true">
      <AvatarPhoto key={image} image={image} target={target}
        initials={<AvatarFallback className={fallbackClassName}>{Array.from(name.trim()).slice(0, 2).join('').toUpperCase()}</AvatarFallback>} />
    </Avatar>
  )
}
