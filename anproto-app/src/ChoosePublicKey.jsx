import { useEffect, useRef, useState } from 'react'
import { an } from '../../shared/vendor/anproto/an.js'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { createPreviewIdentity, importPreviewIdentity, readPublicIdentity } from './social'

export function ChoosePublicKey({ open, setOpen, unavailable, onReady, onChoose, onRestore }) {
  const [candidate, setCandidate] = useState('')
  const [prefix, setPrefix] = useState('')
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [restoring, setRestoring] = useState(false)
  const [backup, setBackup] = useState(null)
  const worker = useRef(null)
  const validPrefix = /^[A-Za-z0-9+/]{2}$/.test(prefix)

  const invalidPrefix = prefix.length === 2 && !validPrefix

  function stopSearch() {
    worker.current?.terminate()
    worker.current = null
    setSearching(false)
  }

  useEffect(() => () => worker.current?.terminate(), [])

  function changeOpen(value) {
    if (busy) return
    if (!value) {
      stopSearch()
      setCandidate('')
      setPrefix('')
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

  function search(event) {
    event.preventDefault()
    if (!validPrefix || searching || busy) return
    setError('')
    try {
      const vanity = new Worker(new URL('./vanity-key-worker.js', import.meta.url), { type: 'module' })
      worker.current = vanity
      setSearching(true)
      vanity.onmessage = ({ data }) => {
        stopSearch()
        if (data.error) setError(data.error)
        else setCandidate(data.keypair)
      }
      vanity.onerror = () => {
        stopSearch()
        setError('Could not start the search. Try again.')
      }
      vanity.postMessage(prefix)
    } catch {
      stopSearch()
      setError('Could not start the search. Try again.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" className="h-11 shrink-0 px-3">Sign in</Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} showCloseButton={!busy} className="gap-5 p-5 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-lg">{restoring ? 'Restore backup' : 'Sign in'}</DialogTitle>
          <p className="text-sm text-muted-foreground">{restoring
            ? 'Choose the backup file for your account.'
            : unavailable
              ? 'Your account is stored in this browser.'
              : 'No password, and no account on a server. Creating an account stores it in this browser, so keep a backup if you want to sign in elsewhere.'}</p>
        </DialogHeader>
        {unavailable ? (
          <div className="space-y-3">
            <Alert variant="destructive"><AlertDescription>We couldn’t load your account from this browser.</AlertDescription></Alert>
            <Button disabled={busy} onClick={() => run(async () => onReady(await readPublicIdentity() || null))}>Try again</Button>
          </div>
        ) : restoring ? (
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault()
            if (backup && !busy) void run(async () => onRestore(await importPreviewIdentity(backup, null)))
          }}>
            <Field>
              <FieldLabel htmlFor="restore-key-backup">Backup file</FieldLabel>
              <Input id="restore-key-backup" type="file" accept=".txt,.json,text/plain,application/json" disabled={busy}
                onChange={event => { setBackup(event.target.files[0] || null); setError('') }} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" disabled={!backup || busy}>{busy ? 'Restoring…' : 'Restore account'}</Button>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => {
                setRestoring(false)
                setBackup(null)
                setError('')
              }}>Back</Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || searching}
                onClick={() => {
                  setCreating(true)
                  void run(async () => onChoose(await createPreviewIdentity(candidate || await an.gen())))
                    .finally(() => setCreating(false))
                }}>
                {creating ? 'Creating…' : candidate ? 'Create account with this ID' : 'Create account'}
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => {
                stopSearch()
                setError('')
                setRestoring(true)
              }}>Restore backup</Button>
            </div>
            <details className="border-t pt-4">
              <summary className="cursor-pointer text-sm text-muted-foreground">Advanced: customize your account ID</summary>
              <div className="space-y-3 pt-3">
                <p className="text-sm text-muted-foreground">Your account ID is public. If you like, pick one that starts with two characters you choose.</p>
                {candidate && <code className="block select-all break-all rounded-md bg-muted px-3 py-2" aria-live="polite">{candidate.slice(0, 44)}</code>}
                <Button variant="outline" disabled={busy || searching}
                  onClick={() => run(async () => setCandidate(await an.gen()))}>{candidate ? 'Generate a different ID' : 'Generate an ID'}</Button>
                <form className="space-y-2" onSubmit={search}>
                  <Field>
                    <FieldLabel htmlFor="vanity-prefix">Starts with</FieldLabel>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input id="vanity-prefix" className="w-20 font-mono" value={prefix} maxLength={2} autoCapitalize="none"
                        spellCheck={false} autoComplete="off" placeholder="Ab" aria-invalid={invalidPrefix} aria-describedby={invalidPrefix ? 'vanity-error' : undefined} disabled={searching || busy}
                        onChange={event => setPrefix(event.target.value)} />
                      {searching
                        ? <Button type="button" variant="outline" onClick={stopSearch}>Cancel search</Button>
                        : <Button type="submit" variant="outline" disabled={!validPrefix || busy}>Find a matching ID</Button>}
                    </div>
                    {invalidPrefix && <FieldError id="vanity-error">Use letters, digits, + or /.</FieldError>}
                  </Field>
                  {searching && <p role="status" className="text-sm text-muted-foreground">Searching…</p>}
                </form>
              </div>
            </details>
          </>
        )}
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      </DialogContent>
    </Dialog>
  )
}
