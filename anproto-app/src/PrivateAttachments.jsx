import { Download } from 'lucide-react'
import { privateMediaFile } from './private-media'

function downloadAttachment(item) {
  const file = privateMediaFile(item)
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  link.href = url
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function PrivateAttachments({ media }) {
  return <ul aria-label="Private attachments" className="space-y-2">
    {media.map((item, index) => <li key={index} className="min-w-0 break-words">
      <button type="button" onClick={() => downloadAttachment(item)}
        className="inline-flex items-center gap-2 text-left underline underline-offset-4">
        <Download aria-hidden="true" className="size-4 shrink-0" />{item.name}
      </button>
      {item.alt && <p className="text-sm text-muted-foreground">{item.alt}</p>}
    </li>)}
  </ul>
}
