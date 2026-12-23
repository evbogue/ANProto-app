import { useEffect, useState } from 'react'
import { qrGeometry } from '../../shared/client/ui/share-qr-geometry.js'

export function ShareQr({ link }) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let active = true
    async function encode() {
      try {
        const { default: qrcode } = await import('qrcode-generator')
        if (active) setResult({ link, ...qrGeometry(qrcode, link) })
      } catch {
        if (active) setResult({ link, error: true })
      }
    }
    void encode()
    return () => { active = false }
  }, [link])

  const code = result?.link === link ? result : null
  return (
    <div className="flex min-w-0 items-center justify-center text-center">
      {code?.path
        ? <svg role="img" aria-label="QR code for the share link" viewBox={`0 0 ${code.size} ${code.size}`}
            className="share-qr-code" shapeRendering="crispEdges">
            <rect width={code.size} height={code.size} className="share-qr-bg" />
            <path d={code.path} className="share-qr-fg" />
          </svg>
        : <p role="status" className="text-xs text-muted-foreground">
            {code?.error ? 'Couldn’t create a QR code. Use Share to copy the link.' : 'Preparing QR code…'}
          </p>}
    </div>
  )
}
