import { useState } from 'react'
import { FlaskConical } from 'lucide-react'
import { an } from '../../shared/vendor/anproto/an.js'
import recordSource from '../../shared/vendor/anproto/lib/record.js?raw'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'

export function TryAnproto() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline"><FlaskConical aria-hidden="true" /> Try ANProto</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-xl">
        <DialogHeader className="pr-8">
          <DialogTitle>Try ANProto</DialogTitle>
          <DialogDescription>
            See how ANProto signs and verifies a message. Your demo key and message stay in this dialog.
          </DialogDescription>
        </DialogHeader>
        <details className="min-w-0 rounded-lg border p-3">
          <summary className="cursor-pointer font-medium">Show source code</summary>
          <p className="my-2 text-muted-foreground">The demo uses these functions from <code>lib/record.js</code>.</p>
          <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-muted p-3 text-xs"><code>{recordSource}</code></pre>
        </details>
        <Demo />
      </DialogContent>
    </Dialog>
  )
}

function Demo() {
  const [message, setMessage] = useState('')
  const [results, setResults] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [blobs, setBlobs] = useState(() => new Map())
  const [keypair, hash, signed, opened] = results

  const steps = [
    ['Generate an Ed25519 keypair', 'await an.gen()', 'Generate keypair', () => an.gen()],
    ['Hash your message with SHA-256', 'await an.hash(message)', 'Generate hash', async () => {
      const id = await an.hash(message)
      setBlobs(new Map([[id, message]]))
      return id
    }],
    ['Sign the message hash', 'await an.sign(hash, keypair)', 'Sign message', () => an.sign(hash, keypair)],
    ['Open and verify the signed record', 'await an.open(signed)', 'Open signed record', () => an.open(signed)],
    ['Retrieve the original message', 'blobs.get(opened.slice(13))', 'Retrieve message', () => {
      // The signed payload contains a 13-digit timestamp followed by the hash.
      const recovered = blobs.get(opened.slice(13))
      if (recovered === undefined) throw new Error('Message hash does not match')
      return recovered
    }],
  ]

  async function advance(action) {
    setBusy(true)
    setError('')
    try {
      const result = await action()
      setResults([...results, result])
    } catch {
      setError('This step failed. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <ol className="space-y-3">
      {steps.map(([title, code, label, action], index) => (
        <li key={title} className="space-y-2 rounded-lg border p-3">
          <h3 className="font-medium">{index + 1}. {title}</h3>
          <code className="block break-all text-xs text-muted-foreground">{code}</code>
          {index === 1 && (
            <Input aria-label="Demo message" placeholder="Write a message" value={message}
              onChange={event => setMessage(event.target.value)} readOnly={busy || results.length > 1}
              disabled={!keypair} />
          )}
          {index < results.length && (
            <output className="block whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-muted p-2 text-xs">
              {index === 0 ? 'Public key: ' + keypair.slice(0, 44) : results[index]}
            </output>
          )}
          <Button size="sm" variant="outline"
            disabled={busy || index !== results.length || (index === 1 && !message.trim())}
            onClick={() => advance(action)}>{label}</Button>
          {index === results.length && error && <p role="alert" className="text-destructive">{error}</p>}
        </li>
      ))}
    </ol>
  )
}
