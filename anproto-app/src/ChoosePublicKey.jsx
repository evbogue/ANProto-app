import { useEffect, useRef, useState } from 'react'
import { LogIn } from 'lucide-react'
import { an } from '../../shared/vendor/anproto/an.js'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { createPreviewIdentity, importPreviewIdentity, readPublicIdentity } from './social'

export function ChoosePublicKey({ open, setOpen, unavailable, onReady, onChoose, onRestore }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [restoring, setRestoring] = useState(false)
  const [backup, setBackup] = useState(null)
  const cancelSearch = useRef(null)
  const created = useRef(false)

  useEffect(() => () => cancelSearch.current?.(), [])

  function changeOpen(value) {
    if (busy) return
    if (!value) {
      setName('')
      setRestoring(false)
      setBackup(null)
      setError('')
    }
    setOpen(value)
  }

  async function run(action) {
    setError('')
    setBusy(true)
    try { await action() }
    catch (error) { setError(error.message) }
    finally { setBusy(false) }
  }

  async function createAccount(displayName) {
    const prefix = displayName.normalize('NFD').replace(/\p{M}/gu, '').slice(0, 2)
    const matchingKey = /^[A-Za-z0-9+/]{2}$/.test(prefix) && await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./vanity-key-worker.js', import.meta.url), { type: 'module' })
      const timer = setTimeout(() => finish(), 3000)

      function finish(keypair) {
        clearTimeout(timer)
        worker.terminate()
        cancelSearch.current = null
        resolve(keypair)
      }

      cancelSearch.current = () => {
        clearTimeout(timer)
        worker.terminate()
        reject(new Error('Account creation was interrupted.'))
      }
      worker.onmessage = ({ data }) => finish(data.keypair)
      worker.onerror = () => finish()
      worker.postMessage(prefix)
    })
    const key = await createPreviewIdentity(matchingKey || await an.gen())
    created.current = true
    await onChoose(key, displayName)
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button className="h-8 shrink-0 sm:h-10" aria-label="Sign in">
              <LogIn aria-hidden="true" /> Sign in
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent>Sign in</TooltipContent>
      </Tooltip>
      <DialogContent aria-describedby={restoring || unavailable ? undefined : "signup-description"} showCloseButton={!busy}
        onCloseAutoFocus={event => { if (created.current) event.preventDefault() }} className="gap-5 p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">{restoring ? 'Restore backup' : unavailable ? 'Sign in' : 'Create account'}</DialogTitle>
          {!restoring && !unavailable && <DialogDescription id="signup-description">Your display name is public. Your account is saved in this browser.</DialogDescription>}
        </DialogHeader>
        {unavailable ? (
          <div className="space-y-3">
            <Alert variant="destructive"><AlertDescription>ANProto App couldn’t load the identity stored in this browser.</AlertDescription></Alert>
            <Button disabled={busy} onClick={() => run(async () => onReady(await readPublicIdentity() || null))}>Retry loading identity</Button>
          </div>
        ) : restoring ? (
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault()
            if (backup && !busy) void run(async () => onRestore(await importPreviewIdentity(backup, null)))
          }}>
            <Field>
              <FieldLabel htmlFor="restore-key-backup">ANProto App backup file</FieldLabel>
              <Input id="restore-key-backup" type="file" accept=".txt,.json,text/plain,application/json" disabled={busy}
                onChange={event => { setBackup(event.target.files[0] || null); setError('') }} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" disabled={!backup || busy}>{busy ? 'Restoring…' : 'Restore identity'}</Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => {
                setRestoring(false)
                setBackup(null)
                setError('')
              }}>Back</Button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <form className="space-y-4" onSubmit={event => {
              event.preventDefault()
              if (name.trim() && !busy) void run(() => createAccount(name.trim()))
            }}>
              <Field>
                <FieldLabel htmlFor="signup-name">Display name</FieldLabel>
                <Input id="signup-name" autoComplete="nickname" maxLength={80} required disabled={busy}
                  value={name} onChange={event => setName(event.target.value)} />
              </Field>
              <Button type="submit" disabled={!name.trim() || busy}>{busy ? 'Creating account…' : 'Create account'}</Button>
            </form>
            <Button variant="link" size="sm" className="h-auto px-0" disabled={busy} onClick={() => {
              setError('')
              setRestoring(true)
            }}>Restore from backup</Button>
          </div>
        )}
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      </DialogContent>
    </Dialog>
  )
}
