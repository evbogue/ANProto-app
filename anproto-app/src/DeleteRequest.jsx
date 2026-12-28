import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { deletePosts, findDeleteRequest } from './delete-requests'
import { rememberKept } from './deleted-posts'
import { authorName, socialHref, socialTarget } from './messages'

const checkInterval = 10 * 60 * 1000

function excerpt({ body }) {
  const text = typeof body === 'string' ? body.replace(/\s+/g, ' ').trim() : ''
  return text.length > 140 ? text.slice(0, 140) + '…' : text || 'No text'
}

export function DeleteRequest() {
  const [request, setRequest] = useState(null)
  const [checks, setChecks] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  useEffect(() => {
    let current = true
    findDeleteRequest().then(found => { if (current) setRequest(found) })
      .catch(error => console.warn('Delete requests could not be checked', error))
    const timer = setTimeout(() => setChecks(value => value + 1), checkInterval)
    return () => { current = false; clearTimeout(timer) }
  }, [checks])
  if (!request) return null

  const { relay, reason, posts } = request
  const ids = posts.map(post => post.id)
  const count = posts.length === 1 ? 'a post' : posts.length + ' posts'

  async function remove() {
    setBusy(true)
    setError(null)
    try {
      await deletePosts(ids)
      // Verified posts also live in memory; a reload drops every copy.
      if (ids.includes(socialTarget(location.hash.slice(1))?.id)) history.replaceState(history.state, '', '#')
      location.reload()
    } catch (error) {
      setError(error.message || 'The posts could not be deleted.')
      setBusy(false)
    }
  }

  function keep() {
    try {
      rememberKept(ids)
      setRequest(null)
      setChecks(value => value + 1)
    } catch (error) { setError(error.message) }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-4 sm:px-6 sm:pt-6">
      <Alert role="region" aria-label="Delete request">
        <Trash2 aria-hidden="true" />
        <AlertTitle className="break-words">{relay} asks you to delete {count}</AlertTitle>
        <AlertDescription className="min-w-0 space-y-3">
          <p className="break-words">{reason}</p>
          <details>
            <summary className="cursor-pointer">Review {count}</summary>
            <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto">
              {posts.map(post => (
                <li key={post.id} className="break-words">
                  <a href={socialHref(post.id)}>{authorName(post)} · {new Date(post.timestamp).toLocaleString()}</a>
                  <div>{excerpt(post.parsed)}</div>
                </li>
              ))}
            </ul>
          </details>
          <p>Deleting removes {posts.length === 1 ? 'it' : 'them'} from this browser and blocks new copies from peers. Other people keep theirs unless they agree too.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="destructive" disabled={busy} onClick={remove}>{busy ? 'Deleting…' : 'Delete from this browser'}</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={keep}>Keep</Button>
          </div>
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </AlertDescription>
      </Alert>
    </div>
  )
}
