import { useEffect, useState } from 'react'

export function ShareQr({ link }) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    let active = true
    async function encode() {
      try {
        const { default: qrcode } = await import('qrcode-generator')
        const code = qrcode(0, 'M')
        code.addData(link, 'Byte')
        code.make()
        const count = code.getModuleCount()
        // Keep a four-module quiet zone in the same color as the QR background.
        let path = ''
        for (let row = 0; row < count; row++) {
          for (let col = 0; col < count; col++) {
            if (code.isDark(row, col)) path += `M${col + 4} ${row + 4}h1v1h-1z`
          }
        }
        if (active) setResult({ link, size: count + 8, path })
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
            className="aspect-square w-full max-w-56" shapeRendering="crispEdges">
            <rect width={code.size} height={code.size} className="fill-popover" />
            <path d={code.path} className="fill-popover-foreground" />
          </svg>
        : <p role="status" className="text-xs text-muted-foreground">
            {code?.error ? 'Couldn’t create a QR code. Use Share to copy the link.' : 'Preparing QR code…'}
          </p>}
    </div>
  )
}
