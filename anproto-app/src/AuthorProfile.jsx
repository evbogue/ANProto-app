import { useEffect, useState } from 'react'
import { isProfileBackground } from '../../shared/client/author-profiles.js'
import { resolveImageSource } from '../../shared/client/ui/image-source.js'
import { fetchConventionalImage, fetchPeerMedia } from './peer-media'
import { resolvePeerImage } from './peer-sync'
import { previewMediaStore } from './social'
import { toast } from 'sonner'
import { copyText } from './copy-text'
import { ArrowUpRight, CircleCheck, Copy, Mail, MessageSquare } from 'lucide-react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { AuthorAvatar } from './AuthorAvatar'
import { PostBody } from './PostBody'
import { shortPublicKey } from './messages'
import { ShareLink } from './ShareLink'

function ProfileBackground({ reference }) {
  const [src, setSrc] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    void resolveImageSource({ src: reference }, resolvePeerImage, controller.signal, false,
      { store: previewMediaStore, fetchImpl: fetchPeerMedia, fetchFile: fetchConventionalImage })
      .then(value => { if (!controller.signal.aborted) setSrc(value) }).catch(() => {})
    return () => controller.abort()
  }, [reference])
  return <div className="profile-cover-frame">{src && <img className="profile-cover-image" src={src} alt="" decoding="async" />}</div>
}

export function AuthorProfile({ id, name, profile, blocked, onUnblock, onMessage, onPrivate, followControl, profileEditControl, profileEditor, messageDisabled, saveStatus, headingRef }) {
  const [opening, setOpening] = useState(false)
  const accepts = profile?.private?.value.accepts
  const background = !blocked && isProfileBackground(profile?.background?.value) ? profile.background.value : null
  const links = profile?.links?.value || []
  async function copyKey() {
    if (!await copyText(id, 'Public key copied')) toast.error('Could not copy the public key')
  }
  if (profileEditor) return <Card className="profile-inline-card">{profileEditor}</Card>
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        {background && <ProfileBackground key={background} reference={background} />}
        <div className={"profile-layout" + (background ? " profile-layout--covered" : "")}>
          <AuthorAvatar name={name} image={blocked ? undefined : profile?.image?.value}
            className="size-16 sm:size-20" fallbackClassName="text-xl" />
          <div className="profile-identity space-y-1">
            <h1 ref={headingRef} tabIndex={-1} className="scroll-mt-16 break-words text-2xl font-semibold leading-tight">{name}</h1>
            <div className="profile-key-row text-xs text-muted-foreground">
              <code title={id}>{shortPublicKey(id)}</code>
              {onPrivate && accepts && <span>{accepts === 'none' ? ' · not accepting private messages' : ' · accepts private messages'}</span>}
              <Button variant="ghost" size="icon-xs" aria-label="Copy public key" title="Copy public key" onClick={copyKey}><Copy /></Button>
            </div>
          </div>
          {blocked
            ? <Button variant="outline" size="sm" onClick={onUnblock}>Unblock author</Button>
            : <div className="profile-controls">
                {followControl}
                {onPrivate && accepts !== 'none' &&
                  <Button variant="outline" size="sm"
                    title={`Private conversation with ${name}`}
                    disabled={opening} aria-busy={opening}
                    onClick={async () => {
                      setOpening(true)
                      try { await onPrivate() } finally { setOpening(false) }
                    }}><Mail /> {opening ? 'Opening…' : 'Message'}</Button>}
                {profileEditControl}
                {onMessage && <Button variant="outline" size="icon-sm" aria-label="Write public post mentioning them" title="Write public post mentioning them"
                  disabled={messageDisabled} onClick={onMessage}><MessageSquare /></Button>}
                <ShareLink key={id} id={id} kind="profile" variant="outline" />
              </div>}
        </div>
        <div role="status" aria-atomic="true" className={saveStatus ? undefined : 'sr-only'}>
          {saveStatus && <Alert role="presentation"><CircleCheck aria-hidden="true" /><AlertTitle>{saveStatus}</AlertTitle></Alert>}
        </div>
        {!blocked && profile?.bio?.value && <div className="text-sm profile-bio"><PostBody body={profile.bio.value} /></div>}
        {!blocked && links.length > 0 && (
          <ul aria-label="Profile links" className="flex flex-wrap gap-2">
            {links.map(({ label, url }, index) => (
              <li key={index} className="max-w-full">
                <Button asChild variant="outline" size="sm" className="max-w-full">
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    <span className="truncate">{label}</span><ArrowUpRight />
                  </a>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
