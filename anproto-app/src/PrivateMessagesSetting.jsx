import { useEffect, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Field, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'

export function PrivateMessagesSetting({ author, name }) {
  const [on, setOn] = useState(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  useEffect(() => {
    let active = true
    import('./private-browser').then(({ privateAccepting }) => privateAccepting(author))
      .then(value => { if (active) setOn(value) }, error => { if (active) setStatus(error.message) })
    return () => { active = false }
  }, [author])
  async function toggle(next) {
    setBusy(true)
    setStatus('')
    try {
      const { setPrivateAccepting } = await import('./private-browser')
      const published = await setPrivateAccepting(author, next, name)
      setOn(next)
      if (!published) setStatus('Saved. Your profile will show this with your next post.')
    } catch (error) { setStatus('Could not change this. ' + error.message) }
    finally { setBusy(false) }
  }
  return <div className="space-y-2">
    <Field orientation="horizontal">
      <Switch id="private-messages" checked={on !== false} onCheckedChange={toggle} disabled={busy || on === null} aria-describedby="private-messages-help" />
      <FieldLabel htmlFor="private-messages">Let people message you</FieldLabel>
    </Field>
    <p id="private-messages-help" className="text-xs text-muted-foreground">{on === false
      ? 'Nobody can start a private conversation with you. The ones you have keep working.'
      : 'New conversations wait under Requests until you accept them.'}</p>
    {status && <Alert role="status"><AlertDescription>{status}</AlertDescription></Alert>}
  </div>
}
