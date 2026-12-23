import { publicPathID, reservePublicShare } from '../../shared/client/share-link.js'
import { useEffect, useId, useRef, useState } from 'react'
import { Link2, QrCode } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ShareQr } from './ShareQr'

const shareOrigin = document.querySelector('meta[name="public-share-origin"]')?.content ||
  import.meta.env.ANPROTO_PREVIEW_SHARE_ORIGIN

export function ShareLink({ id, kind = 'post', className, compact, variant = 'ghost' }) {
  const [dialog, setDialog] = useState(null)
  const [result, setResult] = useState(null)
  const [copyStatus, setCopyStatus] = useState('')
  const open = dialog !== null
  const fieldID = useId()
  const opener = useRef(null)
  const content = useRef(null)
  useEffect(() => {
    if (dialog === 'qr') content.current?.querySelector('[data-slot="dialog-close"]')?.focus()
  }, [dialog])
  const profile = kind === 'profile'
  const title = profile ? 'Share profile' : 'Share message'
  const qrTitle = profile ? 'Profile QR code' : 'Post QR code'
  // Start from a clean app route: never send another session's query or fragment.
  const appRoute = new URL(location.pathname, location.origin)
  appRoute.hash = (profile ? 'author/' : 'message/') + encodeURIComponent(id)
  const appLink = appRoute.href
  const fallback = shareOrigin ? new URL('/' + publicPathID(id), shareOrigin).href : appLink

  useEffect(() => {
    if (!open || !shareOrigin) return
    const controller = new AbortController()
    const fullLink = { id, url: fallback, notice: 'Using the full public link.' }
    const timeout = setTimeout(() => {
      controller.abort()
      setResult(fullLink)
    }, 10000)
    reservePublicShare(id, { signal: controller.signal }).then(url => {
      if (!controller.signal.aborted) setResult(url ? { id, url } : {
        id, url: appLink, app: true, notice: 'Not on the public share server. This link opens the app.',
      })
    }).catch(() => {
      if (!controller.signal.aborted) setResult(fullLink)
    }).finally(() => clearTimeout(timeout))
    return () => {
      clearTimeout(timeout)
      controller.abort()
    }
  }, [appLink, fallback, id, open])

  const resolved = result?.id === id ? result : null
  const selected = resolved || { url: fallback, app: !shareOrigin }
  const link = selected.url
  const status = copyStatus || selected.notice || (shareOrigin && !resolved ? 'Preparing short link…' : '')

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopyStatus('Link copied.')
    } catch {
      setCopyStatus('Select the link to copy it manually.')
    }
  }

  function showDialog(kind, event) {
    opener.current = event.currentTarget
    setResult(null)
    setCopyStatus('')
    setDialog(kind)
  }

  const linkStatus = (
    <div role="status" aria-atomic="true" className={status ? 'text-xs text-muted-foreground' : 'sr-only'}>
      {status}
    </div>
  )

  return (
    <div className={compact ? 'compact-share' : profile ? 'profile-share-controls' : 'inline-flex items-center gap-0.5'}>
      <Button variant={variant} size="sm" className={className} aria-label={profile || compact ? title : undefined} title={title}
        aria-haspopup="dialog" onClick={event => showDialog('share', event)}>
        <Link2 aria-hidden="true" />{!compact && " Share"}
      </Button>
      {!compact && <Button variant={variant} size="icon-sm" className={className} aria-label={qrTitle} title={qrTitle}
        aria-haspopup="dialog" onClick={event => showDialog('qr', event)}>
        <QrCode aria-hidden="true" />
      </Button>}
      <Dialog open={open} onOpenChange={value => { if (!value) setDialog(null) }}>
        <DialogContent ref={content} aria-describedby={undefined} className={`share-dialog ${dialog === 'qr' ? 'share-dialog-qr' : ''}`}
          onCloseAutoFocus={event => { event.preventDefault(); opener.current?.focus() }}>
          <DialogHeader className={dialog === 'qr' ? 'sr-only' : 'pr-8'}>
            <DialogTitle className={dialog === 'qr' ? 'sr-only' : undefined}>{dialog === 'qr' ? qrTitle : title}</DialogTitle>
          </DialogHeader>
          {dialog === 'qr' ? <>
            <ShareQr key={link} link={link} />
            <div role="status" aria-atomic="true" className="sr-only">{status}</div>
          </> : <Field className="min-w-0">
            <FieldLabel htmlFor={fieldID} className={selected.app ? 'sr-only' : undefined}>{selected.app ? 'App link' : 'Share link'}</FieldLabel>
            <Input id={fieldID} readOnly value={link} onFocus={event => event.target.select()} />
            <div className="share-dialog-actions">
              <Button onClick={copy}>Copy link</Button>
              <Button variant="outline" onClick={() => setDialog('qr')}><QrCode />QR code</Button>
            </div>
            {linkStatus}
          </Field>}
        </DialogContent>
      </Dialog>
    </div>
  )
}
