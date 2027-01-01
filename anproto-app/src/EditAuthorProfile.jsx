import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { createProfileEditor } from '../../shared/client/ui/profile-editor.js'
import { resolveImageSource } from '../../shared/client/ui/image-source.js'
import { fetchConventionalImage, fetchPeerMedia } from './peer-media'
import { resolvePeerImage } from './peer-sync'
import { previewMediaStore } from './social'
import { shortPublicKey } from './messages'
import { isProfileBackground } from '../../shared/client/author-profiles.js'
import './profile-editor.css'

const mediaOptions = { store: previewMediaStore, fetchImpl: fetchPeerMedia, fetchFile: fetchConventionalImage }

export function EditAuthorProfile({ initial, onSave, onCancel, onDraft, disabled, children, firstPost = false }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const formId = useId()
  const mount = useRef(null)
  const editor = useRef(null)
  const photo = useRef(initial.draft?.photo || null)
  const backgroundPhoto = useRef(initial.draft?.backgroundPhoto || null)

  const captureDraft = useCallback(() => {
    const widget = editor.current
    if (!widget) return
    if (widget.placeholder) widget.placeholder.textContent = Array.from(widget.nameInput.value.trim()).slice(0, 2).join('').toUpperCase() || '?'
    if (!onDraft) return
    onDraft(initial.id, {
      name: widget.nameInput.value,
      bio: widget.bioInput.value,
      links: widget.linksEditor.getDraftLinks(),
      photo: photo.current,
      backgroundPhoto: backgroundPhoto.current,
    })
  }, [initial.id, onDraft])

  useLayoutEffect(() => {
    const controller = new AbortController()
    const widget = createProfileEditor({
      ...initial, ...initial.draft, draftPhoto: photo.current, mediaOptions, helpOnDemand: true,
      inline: !firstPost, imageRef: initial.image, backgroundRef: initial.background, hasBackground: isProfileBackground(initial.background), draftBackground: backgroundPhoto.current,
      onLinkRowsChange: captureDraft,
      onBackgroundDraft(original, crop) {
        backgroundPhoto.current = { original, crop, pending: true }
        captureDraft()
      },
      onBackgroundChange(data, file, { original, crop, removed }) {
        backgroundPhoto.current = removed ? { removed: true } : { data, file, original, crop }
        captureDraft()
      },
      onImageChange(data, file, { original, crop }) {
        photo.current = { data, file, original, crop }
        captureDraft()
      },
    })
    if (firstPost) {
      widget.bioInput.closest('label')?.remove()
      widget.linksEditor.element.remove()
    }
    if (initial.draft) widget.linksEditor.setDraftLinks(initial.draft.links)
    editor.current = widget
    if (!firstPost) {
      const heading = document.createElement('div')
      heading.className = 'profile-layout profile-layout--covered'
      const identity = document.createElement('div')
      identity.className = 'profile-identity'
      const nameLabel = widget.nameInput.closest('label')
      nameLabel.classList.add('profile-inline-name')
      const bioLabel = widget.bioInput.closest('label')
      bioLabel.classList.add('profile-inline-bio')
      const key = document.createElement('code')
      key.className = 'profile-inline-key'
      key.title = initial.id
      key.textContent = shortPublicKey(initial.id)
      identity.append(nameLabel, key)
      heading.append(widget.photo, identity)
      mount.current.replaceChildren(widget.cover.photo, heading, widget.cover.controls, bioLabel, widget.fields)
      widget.cover.resumeDraft()
      widget.placeholder.textContent = Array.from(widget.nameInput.value.trim()).slice(0, 2).join('').toUpperCase() || '?'
      if (isProfileBackground(initial.background) && !backgroundPhoto.current) {
        void resolveImageSource({ src: initial.background }, resolvePeerImage, controller.signal, false, mediaOptions)
          .then(src => { if (src && !controller.signal.aborted && !backgroundPhoto.current) widget.cover.image.src = src }).catch(() => {})
      }
    } else mount.current.replaceChildren(widget.photo, widget.fields)
    if (firstPost) widget.nameInput.focus({ preventScroll: true })
    function keepNameVisible() {
      if (document.activeElement === widget.nameInput) widget.nameInput.scrollIntoView({ block: 'nearest' })
    }
    window.visualViewport?.addEventListener('resize', keepNameVisible)
    if (initial.image && !photo.current) {
      void resolveImageSource({ src: initial.image }, resolvePeerImage, controller.signal, false, mediaOptions)
        .then(src => {
          if (src && !controller.signal.aborted && !photo.current) widget.image.src = src
        }).catch(() => {})
    }
    return () => {
      controller.abort()
      widget.destroy()
      window.visualViewport?.removeEventListener('resize', keepNameVisible)
    }
  }, [initial, captureDraft, firstPost])

  async function save(event) {
    event.preventDefault()
    if (busy || disabled) return
    const widget = editor.current
    const name = widget.nameInput.value.trim()
    setError('')
    let links
    try {
      if (!name) {
        widget.nameInput.focus()
        throw Error('Enter a display name.')
      }
      if (!firstPost) links = widget.linksEditor.getLinks()
    } catch (error) {
      if (!widget.linksEditor.showLinkError(error)) setError(error.message)
      return
    }
    try {
      setBusy(true)
      widget.disabled = true
      await widget.flushPhotoEdits()
      await onSave(firstPost ? { name } : { name, bio: widget.bioInput.value.trim(), links }, photo.current, firstPost ? undefined : backgroundPhoto.current)
    } catch (error) {
      setError(error.message)
    } finally {
      widget.disabled = false
      setBusy(false)
    }
  }

  return (
    <>
      <div className={firstPost ? "min-h-0 space-y-4 overflow-y-auto px-4 pb-4" : "min-w-0 space-y-4 px-4"}>
        <form id={formId} className={"preview-profile-editor space-y-4" + (firstPost ? "" : " profile-inline-editor")} noValidate onInput={captureDraft} onSubmit={save}>
          <div ref={mount} className="space-y-4" />
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        </form>
        {children}
      </div>
      <div className={"flex shrink-0 gap-2 border-t px-4 py-3" + (firstPost ? "" : " profile-inline-actions")}>
        <Button type="submit" form={formId} disabled={busy || disabled}>{busy ? 'Saving…' : firstPost ? 'Use profile' : 'Save profile'}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onCancel}>{firstPost ? 'Skip' : 'Cancel'}</Button>
      </div>
    </>
  )
}
