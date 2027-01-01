import { useEffect, useState } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { NativeSelect } from '@/components/ui/native-select'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { HelpPopover } from './HelpPopover'
import { permalinkHref } from './messages'
import { PostBody } from './PostBody'
import { publicationReview } from './private-publication'
import { privateReleaseReceipt, publishPrivateMessage, sendMessage } from './private-browser'

export function PrivatePublicationDialog({ thread, message, document, author, nameFor, fallbackProfile, onThread, onClose }) {
  const owner = message.author === author
  const review = publicationReview(thread.model, message, document)
  const head = document.current?.id || message.id
  const [preparing, setPreparing] = useState(owner && !review.proposal)
  const [revision, setRevision] = useState(head)
  const [credited, setCredited] = useState(review.proposal?.credits.map(credit => credit.author) || review.writers)
  const [receipt, setReceipt] = useState(null)
  const [loading, setLoading] = useState(owner)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [completed, setCompleted] = useState(null)
  const versions = [{ id: message.id, author: message.author, timestamp: message.at, parsed: { body: message.text } }, ...document.versions]
  const selectedRevision = thread.model.draftBaselineAt ? head : revision
  const draft = versions.find(row => row.id === selectedRevision)
  const creditable = review.creditable(selectedRevision)
  const names = creditable.filter(key => credited.includes(key)).map(key => ({
    author: key,
    name: nameFor(key).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80).trim() || key.slice(0, 12),
  }))
  const published = review.published?.post || completed

  useEffect(() => {
    if (!owner) return
    let active = true
    privateReleaseReceipt(author, thread.id, message.id).then(result => {
      if (active) setReceipt(result)
    }).catch(error => {
      if (active) setError(error.message)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [owner, author, thread.id, message.id])

  async function run(task) {
    setBusy(true)
    setError('')
    try { await task() }
    catch (error) { setError(error.message) }
    finally { setBusy(false) }
  }

  async function publish(proposal) {
    const result = await publishPrivateMessage(author, thread.id, message.id, proposal, fallbackProfile)
    onThread(result.thread)
    if (!result.relayed) {
      setReceipt({ proposal, post: result.id })
      setError(result.error || 'Publication is waiting to sync.')
      return
    }
    if (result.receiptPending) {
      setReceipt({ proposal, post: result.id })
      setError('The post is public. Retry to save the link in this conversation.')
      return
    }
    setCompleted(result.id)
  }

  function prepare() {
    setPreparing(true)
    setRevision(head)
    setCredited(review.writers)
  }

  async function requestReview() {
    const updated = await sendMessage(author, thread.id, {
      type: 'publication-proposal', target: message.id, version: selectedRevision, head,
      grant: document.policy?.id, writers: review.writers, credits: names,
    })
    onThread(updated)
    const proposed = publicationReview(updated.model, message)
    if (!proposed.current || proposed.proposal.key !== updated.clientKey ||
        proposed.proposal.version !== selectedRevision) throw Error('The draft changed. Review the current version and try again.')
    setPreparing(false)
    if (!review.writers.length) await publish(proposed.proposal.id)
  }

  const newPreview = preparing && !receipt && !published
  const displayed = receipt ? publicationReview(thread.model, message, document, receipt.proposal) : review
  const draftText = newPreview ? draft?.parsed.body : displayed.text
  const credits = newPreview ? names : displayed.proposal?.credits.filter(credit => receipt || displayed.creditable(displayed.proposal.version).includes(credit.author))
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[85svh] overflow-y-auto">
      <DialogHeader>
        <div className="flex items-center gap-1">
          <DialogTitle>{published ? 'Published' : newPreview ? 'Prepare to publish' : 'Publication review'}</DialogTitle>
          <HelpPopover label="About publishing a private draft">
            Publishing creates a public post with the selected text and credits. Current writers can also edit the public post. The conversation and its edit history stay private.
          </HelpPopover>
        </div>
        <DialogDescription className="sr-only">Review the final text and credits before it appears in the public feed.</DialogDescription>
      </DialogHeader>
      {published ? <Button asChild><a href={permalinkHref(published)}>View public post</a></Button> : <>
        {newPreview && !thread.model.draftBaselineAt && versions.length > 1 && <label className="space-y-1 text-sm">
          <span>Version</span>
          <NativeSelect wrapperClassName="w-full" value={revision}
            onChange={event => setRevision(event.target.value)} disabled={busy}>
            {[...versions].reverse().map(row => <option key={row.id} value={row.id}>
              {row.id === head ? 'Current' : row.id === message.id ? 'Original' : new Date(row.timestamp).toLocaleString()} · {nameFor(row.author)}
            </option>)}
          </NativeSelect>
        </label>}
        {draftText && <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm font-medium">{nameFor(message.author)}{credits?.length ? ' with ' + credits.map(credit => credit.name).join(', ') : ''}</p>
          <PostBody body={draftText.trim()} quiet />
        </div>}
        {!receipt && (newPreview ? review.writers : review.proposal?.writers)?.length > 0 &&
          <p className="text-sm">Can edit the public post: {(newPreview ? review.writers : review.proposal.writers).map(nameFor).join(', ')}</p>}
        {newPreview && creditable.length > 0 && <fieldset className="space-y-1 text-sm" disabled={busy}>
          <legend className="font-medium">Public credits</legend>
          {creditable.map(key => <label className="flex items-center gap-2" key={key}>
            <Checkbox checked={credited.includes(key)} disabled={busy} onCheckedChange={checked =>
              setCredited(checked === true ? [...credited, key] : credited.filter(value => value !== key))} />
            {nameFor(key)}
          </label>)}
        </fieldset>}
        {!newPreview && !receipt && review.proposal?.writers.length > 0 && (
          <ul aria-label="Writer sign-off" className="space-y-1 text-sm">
            {review.proposal.writers.map(key => <li key={key}>
              {nameFor(key)} · {review.approved.has(key) ? 'Approved' : 'Awaiting sign-off'}
            </li>)}
          </ul>
        )}
        {!newPreview && !receipt && review.proposal && !review.current &&
          <p role="status" className="text-sm">The draft changed. This review needs a new sign-off.</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {receipt ? <Button disabled={busy} onClick={() => run(() => publish(receipt.proposal))}>Retry publication</Button>
            : newPreview ? <Button disabled={busy || loading || !draft} onClick={() => run(requestReview)}>
              {review.writers.length ? 'Request sign-off' : 'Publish to feed'}
            </Button>
              : owner ? <>
                <Button variant="ghost" disabled={busy || loading} onClick={prepare}>Prepare another version</Button>
                {review.ready && (review.proposal.key === thread.clientKey
                  ? <Button disabled={busy || loading} onClick={() => run(() => publish(review.proposal.id))}>Publish to feed</Button>
                  : <p className="text-sm text-muted-foreground">Publish from the device that requested sign-off.</p>)}
              </> : review.current && review.writers.includes(author) && <Button disabled={busy} onClick={() => run(async () => {
                onThread(await sendMessage(author, thread.id, { type: 'publication-signoff', target: message.id,
                  proposal: review.proposal.id, approved: !review.approved.has(author) }))
              })}>{review.approved.has(author) ? 'Withdraw sign-off' : 'Approve for publication'}</Button>}
        </div>
      </>}
    </DialogContent>
  </Dialog>
}
