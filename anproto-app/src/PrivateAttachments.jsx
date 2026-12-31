import { useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { downloadPrivateMedia } from './private-media-transfer'

function PrivateAttachment({ item }) {
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  async function download() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setDownloading(true)
    setError('')
    try {
      const file = await downloadPrivateMedia(item, controller.signal)
      controller.signal.throwIfAborted()
      const link = document.createElement('a')
      const url = URL.createObjectURL(file)
      link.href = url
      link.download = file.name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
    } catch {
      if (!controller.signal.aborted) setError('Could not download and verify this attachment. Try again.')
    } finally {
      request.current = null
      setDownloading(false)
    }
  }

  return <li className="min-w-0 break-words">
    <button type="button" onClick={download} disabled={downloading} aria-busy={downloading}
      className="inline-flex items-center gap-2 text-left underline underline-offset-4">
      <Download aria-hidden="true" className="size-4 shrink-0" />{item.name}
    </button>
    {downloading && <p role="status" className="text-sm text-muted-foreground">Downloading attachment…</p>}
    {item.alt && <p className="text-sm text-muted-foreground">{item.alt}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </li>
}

export function PrivateAttachments({ media }) {
  return <ul aria-label="Private attachments" className="space-y-2">
    {media.map((item, index) => <PrivateAttachment key={index} item={item} />)}
  </ul>
}
