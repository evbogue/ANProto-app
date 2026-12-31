import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { ShareQr } from './ShareQr'
import { shortPublicKey } from './messages'
import { groupJoinLink, requestGroupJoin, reviewGroupJoin, revokeGroupJoinLink } from './private-browser'

export function GroupJoinRequest({ route, author, profiles, choose }) {
  const [state, setState] = useState('new')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { owner, token } = route
  const ownerName = profiles?.get(owner)?.name?.value || shortPublicKey(owner)

  async function request() {
    setBusy(true)
    setError('')
    try {
      setState((await requestGroupJoin(author, owner, token, true)).state)
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!author || busy || author === owner || state === 'declined') return
    let active = true
    let timer
    async function check() {
      try {
        const result = await requestGroupJoin(author, owner, token)
        if (!active) return
        if (result.state === 'joined') {
          location.hash = 'private/' + result.id
          return
        }
        if (result.state === 'pending' || result.state === 'declined') {
          setError('')
          setState(result.state)
        }
      } catch (error) {
        if (active) setError(error.message)
      }
      if (active) timer = setTimeout(check, 3000)
    }
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [author, busy, owner, token, state])

  return <section className="mx-auto w-full max-w-2xl space-y-3 p-6">
    <h1 className="text-xl font-semibold">Join a private group</h1>
    <p className="text-sm text-muted-foreground">Hosted by {ownerName}.</p>
    {!author ? <Button onClick={choose}>Choose identity</Button>
      : author === owner ? <p>You own this join link.</p>
        : state === 'pending' ? <p role="status">Waiting for the owner to approve.</p>
          : state === 'declined' ? <p role="status">The owner declined this request.</p>
            : <Button disabled={busy} onClick={request}>{busy ? 'Sending…' : 'Request to join'}</Button>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>
}

export function GroupJoinCode({ author, id, profiles }) {
  const [open, setOpen] = useState(false)
  const [link, setLink] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const url = link && new URL(
    (location.pathname === '/app' ? '/app' : '/') + '#private/join/' + link.token + '/' + encodeURIComponent(author),
    location.origin,
  ).href

  useEffect(() => {
    if (!open || busy) return
    let active = true
    let timer
    async function check() {
      try {
        const current = await groupJoinLink(author, id)
        if (active) setLink(current)
      } catch (error) {
        if (active) setError(error.message)
      }
      if (active) timer = setTimeout(check, 3000)
    }
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [author, id, open, busy])

  async function run(action) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  const load = () => run(async () => setLink(await groupJoinLink(author, id, true)))
  return <div className="border-t p-4">
    <Dialog open={open} onOpenChange={next => {
      setOpen(next)
      if (next) {
        setLink(null)
        void load()
      }
    }}>
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full justify-start">Invite with a code</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Invite with a code</DialogTitle>
          <DialogDescription>Scan to request to join. Approving a request shares the full saved group history.</DialogDescription>
        </DialogHeader>
        {!link ? (
          busy ? <p role="status" className="text-sm">Preparing QR code…</p>
            : <Button variant="outline" size="sm" onClick={load}>Retry</Button>
        ) : <>
          <ShareQr link={url} />
          <Button variant="ghost" size="sm" className="justify-self-end" disabled={busy} onClick={() => run(async () => {
            await revokeGroupJoinLink(author, id, link.token)
            setLink(null)
            setOpen(false)
          })}>Revoke code</Button>
          {!!link.requests.length && <ul aria-label="Join requests" className="space-y-3">
            {link.requests.map(request => <li key={request.author} className="space-y-1 border-t pt-2">
              <p className="break-words">{profiles?.get(request.author)?.name?.value || shortPublicKey(request.author)}</p>
              <p className="break-all text-xs text-muted-foreground">{request.author}</p>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy} onClick={() => run(async () => {
                  await reviewGroupJoin(author, id, link.token, request, true)
                  setLink(await groupJoinLink(author, id))
                })}>Approve</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => {
                  await reviewGroupJoin(author, id, link.token, request, false)
                  setLink(await groupJoinLink(author, id))
                })}>Decline</Button>
              </div>
            </li>)}
          </ul>}
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  </div>
}
