import { lazy, Suspense, useEffect, useState } from 'react'
import './repository-diff.css'
import './repository-layout.css'
import { File, Folder, GitCommitHorizontal, Plus, RefreshCw, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { readWorkspaceSelection } from '../../shared/client/runtime/workspace-git.js'
import { localWorkspaceSelection, readBrowserGit } from './local-git'
import { gitHref, parseGitRoute } from './git-route.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { hash as blockHash, parseManifest, validHash } from '../../shared/vendor/andfs/core.js'
import { acceptGitProposal, fetchSiteRecord, publishGitRecord, hostedPreview } from './social'
import { canAccept, prepareAcceptance } from './merge-acceptance.js'

const RepositoryPreview = lazy(() => import('./RepositoryPreview').then(module => ({ default: module.RepositoryPreview })))

// A repository created in this browser may not be served by the Git gateway
// yet (fresh self-host, reader still syncing). Remember it locally so the
// owner can still grant a writer instead of hitting a bare 404 dead end.
const createdReposKey = 'anproto:created-repositories'
function readCreatedRepository(repo, identity) {
  try {
    const stored = JSON.parse(localStorage.getItem(createdReposKey) || '{}')[repo]
    return stored?.owner === identity ? stored : null
  } catch { return null }
}
function rememberCreatedRepository(repo, repository) {
  try {
    const all = JSON.parse(localStorage.getItem(createdReposKey) || '{}')
    all[repo] = repository
    localStorage.setItem(createdReposKey, JSON.stringify(all))
  } catch { /* storage unavailable; gateway view still works once served */ }
}

export function Repository({ hash, onDiscuss, identity, readOnly = false }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)])
    async function load() {
      let request = parseGitRoute(hash)
      let cached
      try {
        if (hash !== 'git' && !request) {
          setResult({ hash, attempt, error: 'This repository link is invalid.' })
          return
        }
        if (!request) {
          const selection = await localWorkspaceSelection(readWorkspaceSelection, signal)
          if (!selection) {
            if (!controller.signal.aborted) setResult({ hash, attempt, empty: true })
            return
          }
          request = { repo: selection.repo, kind: 'overview' }
        }
        if (!request.rev && request.kind !== 'compare') {
          const data = await readBrowserGit(request, { signal, localOnly: true }).catch(() => null)
          if (controller.signal.aborted) return
          if (data) {
            cached = { hash, attempt, request, data, cached: true }
            setResult(cached)
          }
        }
        const data = await readBrowserGit(request, { signal })
        if (!controller.signal.aborted) setResult({ hash, attempt, data, request })
      } catch (error) {
        if (controller.signal.aborted) return
        if (error.pending || error.name === 'TimeoutError') {
          // Never substitute the old served tip for an explicitly pinned revision.
          setResult({ ...cached, hash, attempt, request, pending: true })
          return
        }
        setResult(previous => ({
          ...(previous?.hash === hash && !previous.pending && !previous.cached && !error.conflictingTips ? previous : null), hash, attempt,
          error: error.conflictingTips ? 'This branch is unavailable because its signed Git history has conflicting updates. A link to a specific commit may still work.'
            : error.status === 404 ? 'Repository, revision, or path not found.'
            : error.status === 400 ? 'This repository link is invalid.'
            : 'The browser could not verify or read the Git data.',
        }))
      }
    }
    void load()
    return () => controller.abort()
  }, [hash, attempt])

  const current = result?.hash === hash ? result : null
  const loading = current?.attempt !== attempt || (current?.cached && !current.pending)
  const { data, request } = current || {}
  const pending = current?.pending === true
  useEffect(() => {
    if (!pending || loading) return
    const timer = setTimeout(() => setAttempt(n => n + 1), 3000)
    return () => clearTimeout(timer)
  }, [hash, attempt, pending, loading])
  const revision = data?.revision.commit
  const href = (kind, options = {}) => gitHref({ repo: request.repo, kind, ...options })
  const pinned = (kind, path = '') => href(kind, { rev: data?.pinnedUpdate ? request.rev : revision, path })
  const pinnedView = () => request.kind === 'compare'
    ? href('compare', { base: data.base.commit, head: revision, path: data.path })
    : href(request.kind, { rev: data.pinnedUpdate ? request.rev : revision, path: data.path, offset: data.offset })
  const filesActive = ['overview', 'tree', 'blob'].includes(request?.kind)
  const createdRepo = request?.repo || parseGitRoute(hash)?.repo
  const created = !data && createdRepo && identity
    ? readCreatedRepository(createdRepo, identity) : null
  const editableRepository = data?.repository ?? created
  const cloneUrl = data && new URL('/git/' + request.repo + '.git', location.href).href
  const commitUrl = revision && new URL(pinned('commit'), location.href).href
  const entries = [...(data?.entries || [])].sort((a, b) => Number(b.type === 'tree') - Number(a.type === 'tree'))
  const showSizes = entries.some(entry => entry.size != null)
  const isCommit = request?.kind === 'commit' && data?.details
  const message = data?.details?.message?.replace(/\r\n/g, '\n').trimStart() || ''
  const [firstLine, ...bodyLines] = message.split('\n')
  const subject = data?.details?.subject?.trim() || firstLine || '(No subject)'
  const repositoryControls = (
    <div className="flex flex-wrap gap-2">
      <OpenByHash />
      {!readOnly && identity && <RepositoryAction kind="create" identity={identity} />}
      {!current?.cached && !readOnly && identity && editableRepository?.owner === identity && editableRepository.recordId &&
        <RepositoryAction key={editableRepository.recordId} kind="writer" identity={identity} repository={editableRepository} />}
      <Button variant="outline" size="sm" onClick={() => { if (!loading) setAttempt(n => n + 1) }} aria-disabled={loading}>
        <RefreshCw /> Refresh
      </Button>
    </div>
  )
  return (
    <Card className="repo-page min-w-0">
      <CardHeader>
        {isCommit ? <>
          <a className="w-fit text-sm text-muted-foreground hover:underline" href={pinned('overview')}>{data.repository.name}</a>
          <h1 className="break-words text-2xl font-semibold leading-tight tracking-tight sm:text-3xl">{subject}</h1>
          <p className="break-words text-sm text-muted-foreground">{[data.details.author, data.details.date].filter(Boolean).join(' · ')}</p>
        </> : <>
          <CardTitle className="min-w-0 break-words text-2xl font-semibold tracking-tight">{data?.repository.name || created?.name || 'Repository'}</CardTitle>
          {data?.repository.description && <p className="text-sm text-muted-foreground">{data.repository.description}</p>}
        </>}
        {!data && repositoryControls}
      </CardHeader>
      <CardContent className="min-w-0 space-y-3">
        {loading && !pending && <p role="status" className="text-muted-foreground">{data ? 'Refreshing repository…' : 'Loading repository…'}</p>}
        {pending && <div role="status" className="space-y-1 rounded-lg border p-3 text-sm">
          <p className="font-medium">{request?.rev
            ? 'We couldn’t find the Git data for this revision.'
            : data ? 'Showing the last verified version while the latest Git data loads.'
              : 'We couldn’t find the Git data for this repository.'}</p>
          {request?.rev && <p className="break-all font-mono text-xs text-muted-foreground">{request.rev}</p>}
        </div>}
        {current?.error && !created && <Alert variant="destructive"><AlertDescription>{current.error}</AlertDescription></Alert>}
        {created && !pending && <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Created. This node is not serving the repository yet; add a writer, then push with APDS using the repository hash.</p>
          <CopyValue label="Copy repository hash" value={created.recordId} />
          {created.writers?.length > 0 && <p className="break-all text-sm">Writers: {created.writers.join(', ')}</p>}
        </div>}
        {current?.empty && <p className="text-muted-foreground">This node has no selected repository.</p>}
        {data && (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              {revision && <>
                <Badge variant="secondary">{data.revision.ref?.replace(/^refs\/(heads|tags)\//, '') || 'Commit'}</Badge>
                <a className="font-mono underline underline-offset-4" href={pinnedView()} title={revision}
                  aria-label={'Permalink at commit ' + revision}>{revision.slice(0, 12)}</a>
              </>}
              {(request.rev || !filesActive) && <RepoLink href={href('overview')}>Latest files</RepoLink>}
              <details className="repo-actions">
                <summary className="w-fit cursor-pointer rounded-md border px-3 py-1 text-sm font-medium">Repository actions</summary>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {repositoryControls}
                  <CopyValue label="Copy clone URL" value={cloneUrl} />
                  <CopyValue label="Copy repository hash" value={data.repository.recordId || request.repo} />
                  {data.repository.updateId && <DownloadBundle repository={data.repository} updateId={data.pinnedUpdate || data.repository.updateId} />}
                  {!current?.cached && !data.pinnedUpdate && !readOnly && identity && data.repository.updateId &&
                    <ForkRepository identity={identity} repository={data.repository} revision={revision} />}
                  {!current?.cached && !data.pinnedUpdate && !readOnly && identity && data.repository.updateId &&
                    <MergeProposal identity={identity} repository={data.repository} revision={revision} />}
                  {!current?.cached && !data.pinnedUpdate && !readOnly && identity && data.repository.updateId && canAccept(data.repository, identity) &&
                    <AcceptMerge identity={identity} repository={data.repository} revision={revision} />}
                  <WritersList identity={identity} repository={data.repository} />
                </div>
              </details>
            </div>
            <nav aria-label="Repository views" className="repo-tabs flex flex-wrap gap-1 border-b">
              <RepoLink current={filesActive} href={pinned('overview')}>Files</RepoLink>
              <RepoLink current={['commits', 'commit', 'diff'].includes(request.kind)}
                href={pinned('commits')}>History</RepoLink>
              <RepoLink current={['refs', 'compare'].includes(request.kind)}
                href={href('refs', { rev: revision })}>Branches and tags</RepoLink>
            </nav>
            {filesActive && data.path && <Breadcrumbs path={data.path} pinned={pinned} />}
            {request.kind === 'blob' && <>
              <CopyValue label="Copy path" value={data.path} />
              <FilePreview repo={request.repo} commit={revision} entries={entries} pinned={pinned} file={data.file} path={data.path} />
            </>}
            {!filesActive && <RevisionView messageBody={isCommit && (firstLine.trim() === subject ? bodyLines.join('\n').trim() : message)} key={hash} data={data} request={request} href={href} pinned={pinned}
              commitUrl={commitUrl} onDiscuss={onDiscuss} />}
            {filesActive && request.kind !== 'blob' && <div className={data.readme ? 'repo-overview with-readme' : 'repo-overview'}>
              <div className="repo-tree">
                {request.kind === 'overview' && revision && <a className="repo-tree-commit" href={pinned('commit')}><GitCommitHorizontal aria-hidden="true" />{data.commitSubject || 'View commit'}</a>}
                {entries.length > 0 && (
                  <Table className="table-fixed">
                    <TableHeader><TableRow><TableHead className="px-3">Path</TableHead>{showSizes && <TableHead className="w-20 text-right">Bytes</TableHead>}</TableRow></TableHeader>
                    <TableBody>
                      {entries.map(entry => {
                        const path = data.path ? data.path + '/' + entry.name : entry.name
                        const Icon = entry.type === 'tree' ? Folder : File
                        return (
                          <TableRow key={path}>
                            <TableCell className="p-0">
                              {['tree', 'blob'].includes(entry.type)
                                ? <a className="repo-tree-link" href={pinned(entry.type, path)}><Icon aria-hidden="true" /><span className="min-w-0 truncate" title={entry.name}>{entry.name}</span></a>
                                : entry.name}
                            </TableCell>
                            {showSizes && <TableCell className="text-right text-muted-foreground">{entry.size ?? '—'}</TableCell>}
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                )}

                {filesActive && data.truncated && <p className="text-sm text-muted-foreground">Only the first entries are shown.</p>}
              </div>
              {data.readme && <section className="repo-readme space-y-2"><h2 className="font-semibold">{data.readme.path}</h2><FilePreview repo={request.repo} commit={revision} entries={entries} pinned={pinned} file={data.readme} path={data.readme.path} /></section>}
            </div>}
            {data.entries?.length === 0 && <p className="text-muted-foreground">{revision ? 'This folder is empty.' : 'This repository has no commits yet.'}</p>}
          </>
        )}
      </CardContent>
    </Card>
  )
}

async function findGitRecord(id) {
  const local = await fetchSiteRecord(id, AbortSignal.timeout(5000)).catch(() => null)
  if (local) return local
  const { bundlePeerOrigins } = await import('./peer-connections')
  for (const origin of bundlePeerOrigins()) {
    const record = await fetchSiteRecord(id, AbortSignal.timeout(5000), origin + '/records/sync').catch(() => null)
    if (record) return record
  }
  return null
}

function OpenByHash() {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState('')
  const submit = async event => {
    event.preventDefault()
    const repo = value.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    if (!/^(?:[A-Za-z0-9+/]{43}=|[A-Za-z0-9_-]{43})$/.test(value.trim())) { setError('Paste a repository or update hash.'); return }
    try {
      const id = repo.replace(/-/g, '+').replace(/_/g, '/') + '='
      const post = await findGitRecord(id)
      if (post?.parsed.type === 'git-update' && post.parsed.repo?.format === 'anproto') {
        const parent = post.parsed.repo.id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        location.hash = gitHref({ repo: parent, kind: 'overview', rev: 'update:' + repo })
      } else if (!post || post.parsed.type === 'git-repo') {
        location.hash = gitHref({ repo, kind: 'overview' })
      } else throw Error('This hash identifies neither a repository nor a Git update.')
      setOpen(false)
    } catch (err) { setError(err.message) }
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="outline" size="sm">Open by hash</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Open repository or update by hash</DialogTitle></DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-2"><Label htmlFor="git-open-hash">Repository or update hash</Label>
          <Input id="git-open-hash" value={value} onChange={event => setValue(event.target.value)}
            autoComplete="off" spellCheck={false} autoFocus /></div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex justify-end"><Button type="submit">Open</Button></div>
      </form>
    </DialogContent>
  </Dialog>
}

// Download the signed update's AndFS bundle chunk by chunk. Verified chunks
// are kept in the Cache API, so an interrupted download resumes instead of
// restarting; every chunk is checked against its hash before use.
async function verifiedBundleBlock(id, unavailable, invalid) {
  const read = async url => {
    const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw Error(unavailable)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (await blockHash(bytes) !== id) throw Error(invalid)
    return bytes
  }
  try { return await read('/blocks/' + id) } catch (localError) {
    const { bundlePeerOrigins } = await import('./peer-connections')
    for (const origin of bundlePeerOrigins()) {
      try { return await read(origin + '/andfs/blocks/' + id) } catch { /* Try the next configured peer. */ }
    }
    throw localError
  }
}

async function incrementalExport(repository, updateId, update) {
  const revision = 'update:' + updateId.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const query = new URLSearchParams({ rev: revision })
  const response = await fetch('/api/git/' + encodeURIComponent(repository.id) + '/bundle?' + query, {
    headers: { Accept: 'application/octet-stream' },
  })
  if (!response.ok || response.headers.get('content-type') !== 'application/octet-stream') {
    await response.body?.cancel()
    throw Error('Standalone Git bundle unavailable.')
  }
  const blob = await response.blob()
  const header = await blob.slice(0, 64 * 1024).text()
  const end = header.indexOf('\n\n')
  const lines = header.slice(0, end).split('\n')
  if (end < 0 || lines.length !== 3 || lines[0] !== '# v2 git bundle' ||
      !lines.includes(update.commit + ' HEAD') || !lines.includes(update.commit + ' ' + update.ref)) {
    throw Error('Export did not match the signed Git revision.')
  }
  return blob
}

function saveBundle(blob, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = (name || 'repository') + '.bundle'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}

function DownloadBundle({ repository, updateId }) {
  const [progress, setProgress] = useState(null)
  const [error, setError] = useState('')
  async function download() {
    setError('')
    try {
      const update = (await findGitRecord(updateId))?.parsed
      if (update?.type !== 'git-update' || update.repo?.id !== repository.recordId ||
          update.ref !== repository.ref || !/^[a-f0-9]{40}$/.test(update.commit) ||
          !['andfs-v1', 'andfs-git-increment-v1'].includes(update.bundle?.format) || !validHash(update.bundle.id)) {
        throw Error('Could not verify the selected repository update.')
      }
      if (update.bundle.format === 'andfs-git-increment-v1') {
        setProgress({ assembling: true })
        saveBundle(await incrementalExport(repository, updateId, update), repository.name)
        toast.success('Bundle downloaded.')
        return
      }
      const manifestBytes = await verifiedBundleBlock(update.bundle.id, 'Bundle manifest unavailable.', 'Bundle manifest failed verification.')
      const manifest = parseManifest(manifestBytes)
      const cache = await globalThis.caches?.open('anproto-bundle-chunks').catch(() => null)
      const parts = []
      let done = 0
      setProgress({ done, total: manifest.chunks.length })
      for (const chunkId of manifest.chunks) {
        let bytes = null
        const cached = cache && await cache.match('/blocks/' + chunkId)
        if (cached) {
          const candidate = new Uint8Array(await cached.arrayBuffer())
          if (await blockHash(candidate) === chunkId) bytes = candidate
          else await cache.delete('/blocks/' + chunkId)
        }
        if (!bytes) {
          bytes = await verifiedBundleBlock(chunkId, `Chunk ${done + 1} of ${manifest.chunks.length} unavailable; retry to resume.`,
            'A bundle chunk failed verification.')
          if (cache) await cache.put('/blocks/' + chunkId, new Response(bytes)).catch(() => {})
        }
        if (bytes.length !== Math.min(manifest.chunkSize, manifest.size - done * manifest.chunkSize)) {
          throw Error('Bundle chunk size does not match its manifest.')
        }
        parts.push(bytes)
        setProgress({ done: ++done, total: manifest.chunks.length })
      }
      const blob = new Blob(parts, { type: 'application/octet-stream' })
      if (blob.size !== manifest.size) throw Error('Bundle size does not match its manifest.')
      saveBundle(blob, repository.name)
      toast.success('Bundle downloaded and verified.')
    } catch (err) {
      setError(err.message || 'Bundle download failed.')
    } finally {
      setProgress(null)
    }
  }
  return <span className="inline-flex items-center gap-2">
    <Button variant="outline" size="sm" onClick={download} disabled={Boolean(progress)}>
      {progress?.assembling ? 'Preparing bundle…' : progress ? `Downloading ${progress.done}/${progress.total}…` : 'Download bundle'}
    </Button>
    {progress && <progress aria-label="Bundle download progress" value={progress.done} max={progress.total} />}
    {error && <span role="alert" className="text-sm text-destructive">{error}</span>}
  </span>
}

// Fork: a new author-owned repository anchored to the exact source update.
// The fork record names the source repo, update, and commit it forked from.
function ForkRepository({ identity, repository, revision }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState((repository.name || 'repository') + ' fork')
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      if (!name.trim()) throw Error('Enter a repository name.')
      const fields = {
        anbot: 1, type: 'git-repo', name: name.trim(), defaultRef: repository.ref,
        forkOf: { format: 'anproto', id: repository.recordId, update: repository.updateId, commit: revision },
      }
      const result = await publishGitRecord(hostedPreview, identity, fields)
      if (!result.relayed) throw Error(result.error || 'Saved locally; delivery is pending. Retry before continuing.')
      const repo = result.id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
      rememberCreatedRepository(repo, {
        recordId: result.id, owner: identity, name: fields.name, ref: fields.defaultRef,
        updateId: null, policyId: null, policyEpoch: 0, writers: [],
      })
      toast.success('Fork created.')
      setOpen(false)
      location.hash = gitHref({ repo, kind: 'overview' })
    } catch (error) {
      toast.error(error.message || 'Could not fork repository.')
    } finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
    <DialogTrigger asChild><Button variant="outline" size="sm">Fork</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Fork repository</DialogTitle></DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-sm text-muted-foreground">
          Your fork is anchored to update {repository.updateId?.slice(0, 12)}… at commit {revision?.slice(0, 12)}.
          Only you can advance it; it cannot change the upstream branch.
        </p>
        <div className="space-y-2"><Label htmlFor="git-fork-name">Name</Label>
          <Input id="git-fork-name" value={name} onChange={event => setName(event.target.value)} maxLength={120} autoFocus /></div>
        <div className="flex justify-end"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Fork'}</Button></div>
      </form>
    </DialogContent>
  </Dialog>
}

// Merge proposal: pins both heads. It advances nothing by itself; only an
// repository owner can accept it by publishing a git-update referencing
// the proposal ID (apds publish --accept-proposal=<id>).
function MergeProposal({ identity, repository, revision }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [forkRepo, setForkRepo] = useState('')
  const [forkUpdate, setForkUpdate] = useState('')
  const [forkCommit, setForkCommit] = useState('')
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const hash = /^[A-Za-z0-9+/]{43}=$/
      const repoId = forkRepo.trim().replace(/-/g, '+').replace(/_/g, '/')
      const update = forkUpdate.trim()
      if (!hash.test(repoId.length === 43 ? repoId + '=' : repoId)) throw Error('Paste the fork repository hash.')
      if (!hash.test(update)) throw Error('Paste the fork signed update ID.')
      if (!/^[0-9a-f]{40}$/.test(forkCommit.trim())) throw Error('Paste the fork head commit.')
      const fields = {
        anbot: 1, type: 'git-merge-proposal',
        upstream: { format: 'anproto', id: repository.recordId, update: repository.updateId, commit: revision },
        fork: { format: 'anproto', id: repoId.length === 43 ? repoId + '=' : repoId, update, commit: forkCommit.trim() },
        ref: repository.ref,
      }
      const result = await publishGitRecord(hostedPreview, identity, fields)
      if (!result.relayed) throw Error(result.error || 'Saved locally; delivery is pending. Retry before continuing.')
      toast.success('Merge proposal published: ' + result.id)
      setOpen(false)
    } catch (error) {
      toast.error(error.message || 'Could not publish merge proposal.')
    } finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
    <DialogTrigger asChild><Button variant="outline" size="sm">Propose merge</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Propose merge</DialogTitle></DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        <p className="text-sm text-muted-foreground">
          Pins upstream {repository.updateId?.slice(0, 12)}… ({revision?.slice(0, 12)}) and your fork head.
          Only an upstream-authorized signer can accept it.
        </p>
        <div className="space-y-2"><Label htmlFor="git-merge-fork-repo">Fork repository hash</Label>
          <Input id="git-merge-fork-repo" value={forkRepo} onChange={e => setForkRepo(e.target.value)} autoComplete="off" spellCheck={false} /></div>
        <div className="space-y-2"><Label htmlFor="git-merge-fork-update">Fork signed update ID</Label>
          <Input id="git-merge-fork-update" value={forkUpdate} onChange={e => setForkUpdate(e.target.value)} autoComplete="off" spellCheck={false} /></div>
        <div className="space-y-2"><Label htmlFor="git-merge-fork-commit">Fork head commit</Label>
          <Input id="git-merge-fork-commit" value={forkCommit} onChange={e => setForkCommit(e.target.value)} autoComplete="off" spellCheck={false} /></div>
        <div className="flex justify-end"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Publish proposal'}</Button></div>
      </form>
    </DialogContent>
  </Dialog>
}

// Accept a merge as an authorized writer. Publishes the git-update referencing the
// proposal ID; the branch fast-forwards to the pinned fork commit.
// A proposal alone moves nothing.
function AcceptMerge({ identity, repository, revision }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [proposal, setProposal] = useState('')
  const [preview, setPreview] = useState(null)
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      if (!preview) {
        setPreview(await prepareAcceptance({ repository, identity, proposal }))
        return
      }
      const result = await acceptGitProposal(hostedPreview, identity, repository, preview)
      toast.success('Merge accepted: ' + result.id)
      setOpen(false)
      location.reload()
    } catch (error) {
      toast.error(error.message || 'Could not accept merge.')
    } finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
    <DialogTrigger asChild><Button variant="outline" size="sm">Accept merge</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Accept merge proposal</DialogTitle></DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        <div className="space-y-2"><Label htmlFor="git-accept-proposal">Merge proposal ID</Label>
          <Input id="git-accept-proposal" value={proposal} disabled={busy} onChange={e => { setProposal(e.target.value); setPreview(null) }} autoComplete="off" spellCheck={false} /></div>
        {preview && <div className="space-y-1 text-sm">
          <p>Fast-forward {repository.ref}</p>
          <p className="break-all font-mono text-muted-foreground">{revision} → {preview.commit}</p>
        </div>}
        <div className="flex justify-end"><Button type="submit" disabled={busy || !proposal.trim()}>
          {busy ? 'Checking…' : preview ? 'Accept merge' : 'Review proposal'}
        </Button></div>
      </form>
    </DialogContent>
  </Dialog>
}

function WritersList({ identity, repository }) {
  const [busy, setBusy] = useState('')
  if (!repository.writers?.length) return null
  const owner = repository.owner === identity
  async function revoke(key) {
    setBusy(key)
    try {
      const fields = {
        anbot: 1, type: 'git-writers', repo: { format: 'anproto', id: repository.recordId },
        ref: repository.ref, epoch: (repository.policyEpoch || 0) + 1,
        previousPolicy: repository.policyId || null,
        base: repository.updateId || repository.recordId,
        writers: repository.writers.filter(writer => writer !== key),
      }
      const result = await publishGitRecord(hostedPreview, identity, fields)
      if (!result.relayed) throw Error(result.error || 'Saved locally; delivery is pending. Retry before continuing.')
      toast.success('Writer revoked.')
      location.reload()
    } catch (error) {
      toast.error(error.message || 'Could not revoke writer.')
      setBusy('')
    }
  }
  return <section aria-label="Writers" className="space-y-1">
    <h2 className="font-semibold">Writers</h2>
    <ul className="space-y-1">
      {repository.writers.map(key => <li key={key} className="flex flex-wrap items-center gap-2 text-sm">
        <code className="break-all">{key}</code>
        {owner && <Button variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => revoke(key)}>
          {busy === key ? 'Revoking…' : 'Revoke'}</Button>}
      </li>)}
    </ul>
  </section>
}

function RepositoryAction({ kind, identity, repository }) {
  const create = kind === 'create'
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [branch, setBranch] = useState('master')
  const [writer, setWriter] = useState('')
  const submit = async event => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      let fields
      if (create) {
        const branchName = branch.trim()
        if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branchName) || branchName.includes('..') ||
          branchName.includes('//') || branchName.endsWith('/') || branchName.endsWith('.lock')) {
          throw Error('Enter a valid default branch name.')
        }
        if (!name.trim()) throw Error('Enter a repository name.')
        fields = { anbot: 1, type: 'git-repo', name: name.trim(), defaultRef: 'refs/heads/' + branchName }
      } else {
        const key = writer.trim()
        if (!/^[A-Za-z0-9+/]{43}=$/.test(key)) throw Error('Paste a valid ANProto public key.')
        const writers = [...new Set([...(repository.writers || []), key])]
        fields = {
          anbot: 1, type: 'git-writers', repo: { format: 'anproto', id: repository.recordId },
          ref: repository.ref, epoch: (repository.policyEpoch || 0) + 1,
          previousPolicy: repository.policyId || null,
          base: repository.updateId || repository.recordId, writers,
        }
      }
      const result = await publishGitRecord(hostedPreview, identity, fields)
      if (!result.relayed) throw Error(result.error || 'Saved locally; delivery is pending. Retry before continuing.')
      toast.success(create ? 'Repository created.' : 'Writer added.')
      setOpen(false)
      if (create) {
        const repo = result.id.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        rememberCreatedRepository(repo, {
          recordId: result.id, owner: identity, name: fields.name, ref: fields.defaultRef,
          updateId: null, policyId: null, policyEpoch: 0, writers: [],
        })
        location.hash = gitHref({ repo, kind: 'overview' })
      } else {
        const repo = repository.recordId.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        if (readCreatedRepository(repo, identity)) {
          rememberCreatedRepository(repo, {
            ...repository, policyId: result.id, policyEpoch: fields.epoch, writers: fields.writers,
          })
        }
        location.reload()
      }
    } catch (error) {
      toast.error(error.message || (create ? 'Could not create repository.' : 'Could not add writer.'))
    } finally {
      setBusy(false)
    }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value) }}>
    <DialogTrigger asChild>
      <Button variant="outline" size="sm">{create ? <><Plus /> New repository</> : <><UserPlus /> Add writer</>}</Button>
    </DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>{create ? 'New repository' : 'Add writer'}</DialogTitle></DialogHeader>
      <form className="space-y-4" onSubmit={submit}>
        {create ? <>
          <div className="space-y-2"><Label htmlFor="git-repo-name">Name</Label>
            <Input id="git-repo-name" value={name} onChange={event => setName(event.target.value)} maxLength={120} autoFocus /></div>
          <div className="space-y-2"><Label htmlFor="git-repo-branch">Default branch</Label>
            <Input id="git-repo-branch" value={branch} onChange={event => setBranch(event.target.value)} /></div>
        </> : <div className="space-y-2"><Label htmlFor="git-writer-key">Writer public key</Label>
          <Input id="git-writer-key" value={writer} onChange={event => setWriter(event.target.value)} autoComplete="off" spellCheck={false} /></div>}
        <div className="flex justify-end"><Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : create ? 'Create' : 'Grant access'}
        </Button></div>
      </form>
    </DialogContent>
  </Dialog>
}

function RepoLink({ href, current, children }) {
  return <Button asChild variant={current ? 'secondary' : 'ghost'} size="sm">
    <a href={href} aria-current={current ? 'true' : undefined}>{children}</a>
  </Button>
}

function CopyValue({ label, value }) {
  const [fallback, setFallback] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setFallback(false)
      toast.success('Copied')
    } catch {
      setFallback(true)
    }
  }
  return <>
    <Button variant="outline" size="sm" onClick={copy}>{label}</Button>
    {fallback && <Input aria-label={label.replace(/^Copy /, '')} readOnly value={value}
      onFocus={event => event.target.select()} />}
  </>
}

function Breadcrumbs({ path, pinned }) {
  const parts = path.split('/')
  return <nav aria-label="Repository path" className="flex flex-wrap gap-x-2 text-sm break-all">
    <a className="underline" href={pinned('overview')}>Repository root</a>
    {parts.map((part, index) => {
      const prefix = parts.slice(0, index + 1).join('/')
      return <span key={prefix}>
        <span aria-hidden="true" className="mr-2 text-muted-foreground">/</span>
        {index === parts.length - 1 ? <span aria-current="location">{part}</span>
          : <a className="underline" href={pinned('tree', prefix)}>{part}</a>}
      </span>
    })}
  </nav>
}

function Source({ label, children }) {
  return <pre tabIndex={0} aria-label={label}
    className="max-h-[65vh] overflow-auto rounded-md bg-muted p-4 text-sm focus-visible:ring-2">
    <code>{children}</code>
  </pre>
}

function FilePreview({ file, path, ...context }) {
  const stateMessage = {
    empty: 'This file is empty.',
    binary: 'Binary file. Download the raw file to view it.',
    oversized: 'This file exceeds the preview limit.',
    truncated: 'Showing the beginning of this file.',
  }[file.state]
  return <div className="space-y-2">
    {/^\/git\/[A-Za-z0-9_-]+\/raw\//.test(file.rawUrl || '') &&
      <Button asChild variant="outline" size="sm"><a href={file.rawUrl} download>Raw</a></Button>}
    {stateMessage && <p className="text-sm text-muted-foreground">{stateMessage}</p>}
    {['text', 'truncated'].includes(file.state) && typeof file.text === 'string' &&
      <Suspense fallback={<Source label={path}>{file.text}</Source>}><RepositoryPreview key={path} path={path} text={file.text} {...context} /></Suspense>}
  </div>
}

function CommitList({ commits, href }) {
  if (!commits.length) return <p className="text-sm text-muted-foreground">No commits.</p>
  return <ul className="divide-y">
    {commits.map(commit => <li key={commit.hash} className="py-2">
      <a className="block break-words font-medium hover:underline" href={href('commit', { rev: commit.hash })}>
        {commit.subject || '(No subject)'}</a>
      <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
        <code>{commit.hash.slice(0, 12)}</code>
        <span className="break-all">{commit.author}</span>
        {commit.date && <time dateTime={commit.date}>{commit.date.slice(0, 10)}</time>}
      </p>
    </li>)}
  </ul>
}

function ChangedFiles({ files, fileHref }) {
  if (!files.length) return <p className="text-sm text-muted-foreground">No changed files.</p>
  return <ul className="divide-y">
    {files.map(file => <li key={file.path} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 text-sm">
      <a className="break-all underline underline-offset-4" href={fileHref(file.path)}>
        {file.oldPath ? file.oldPath + ' → ' : ''}{file.path}
      </a>
      <span className="text-muted-foreground">{file.status} · <ChangeCounts file={file} /></span>
    </li>)}
  </ul>
}

function CompareForm({ base = '', head = '', href }) {
  function compare(event) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    const base = fields.get('base').trim()
    const head = fields.get('head').trim()
    if (base && head) location.hash = href('compare', { base, head })
  }
  return <form className="flex flex-wrap items-end gap-2" onSubmit={compare}>
    <label className="min-w-0 flex-1 basis-40 space-y-1 text-sm">Base revision
      <Input name="base" defaultValue={base} required />
    </label>
    <label className="min-w-0 flex-1 basis-40 space-y-1 text-sm">Head revision
      <Input name="head" defaultValue={head} required />
    </label>
    <Button type="submit" variant="outline">Compare</Button>
  </form>
}

function diffRows(text) {
  let oldLine
  let newLine
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines.map(line => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (hunk) {
      oldLine = Number(hunk[1])
      newLine = Number(hunk[2])
      return { line, style: 'git-diff-hunk' }
    }
    const marker = line[0]
    if (oldLine === undefined || !['+', '-', ' '].includes(marker)) return { line, style: 'git-diff-meta' }
    const before = marker === '+' ? '' : oldLine++
    const after = marker === '-' ? '' : newLine++
    return { line: line.slice(1), marker, before, after }
  })
}

function UnifiedDiff({ path, text }) {
  return <div className="git-diff" role="region" tabIndex={0} aria-label={'Diff for ' + path}>
    {diffRows(text).map(({ line, style, before, after, marker }, index) => style
      ? <div key={index} className={style}>{line}</div>
      : <div key={index} className="git-diff-line" data-change={marker}>
        <span className="git-line-number" aria-hidden="true">{before}</span>
        <span className="git-line-number" aria-hidden="true">{after}</span>
        <span className="git-diff-marker">{marker}</span><code>{line}</code>
      </div>)}
  </div>
}

function ChangeCounts({ file }) {
  if (file.binary) return <span>Binary</span>
  return <span className="inline-flex gap-2 font-mono tabular-nums">
    <span className="git-count-add" aria-label={file.added + ' added lines'}>+{file.added}</span>
    <span className="git-count-remove" aria-label={file.removed + ' removed lines'}>−{file.removed}</span>
  </span>
}

function Patch({ data, showHeading = true }) {
  return <section className="space-y-2">
    {showHeading && <h2 className="break-all font-semibold">{data.path}</h2>}
    {data.patch?.truncated && <p className="text-sm text-muted-foreground">Showing the beginning of this diff.</p>}
    {data.patch?.text ? <UnifiedDiff path={data.path} text={data.patch.text} />
      : <p>{data.file.binary ? 'Binary file changed.' : 'No text changes.'}</p>}
  </section>
}

function InlineCommitDiff({ repo, commit, file, href }) {
  const [patch, setPatch] = useState(null)
  useEffect(() => {
    if (file.binary) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    readBrowserGit({ repo, kind: 'diff', path: file.path, rev: commit }, { signal })
      .then(data => {
        if (signal.aborted) return
        setPatch(data.revision.commit === commit && data.path === file.path ? { data } : { error: true })
      })
      .catch(() => {
        if (!controller.signal.aborted) setPatch({ error: true })
      })
    return () => controller.abort()
  }, [repo, commit, file.path, file.binary])

  return <div className="space-y-2 border-t p-3">
    {file.binary ? <p>Binary file changed.</p>
      : patch?.data ? <Patch data={patch.data} showHeading={false} />
        : <p role="status" className="text-sm text-muted-foreground">{patch?.error ? 'Diff unavailable.' : 'Loading diff…'}</p>}
    <RepoLink href={href}>Open file diff</RepoLink>
  </div>
}

function CommitFile({ file, repo, commit, href, initiallyOpen }) {
  const [open, setOpen] = useState(initiallyOpen)
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}
    className="min-w-0 rounded-md border">
    <summary className="cursor-pointer break-all px-3 py-2 text-sm font-medium">
      {file.oldPath ? file.oldPath + ' → ' : ''}{file.path}
      <span className="ml-2 whitespace-nowrap font-normal text-muted-foreground">
        {file.status} · <ChangeCounts file={file} />
      </span>
    </summary>
    {open && <InlineCommitDiff repo={repo} commit={commit} file={file} href={href} />}
  </details>
}

function RevisionView({ messageBody, data, request, href, pinned, commitUrl, onDiscuss }) {
  const { revision, details, files } = data
  const commit = revision.commit
  switch (request.kind) {
    case 'refs':
      return <>
        <div className="grid gap-4 sm:grid-cols-2">
          {[['Branches', data.branches], ['Tags', data.tags]].map(([label, refs]) => <section key={label}>
            <h2 className="font-semibold">{label}</h2>
            {refs.length ? <ul className="divide-y">{refs.map(ref => <li key={ref.ref} className="py-2">
              <a className="break-all underline" href={href('overview', { rev: ref.ref })}>{ref.name}</a>
            </li>)}</ul> : <p className="text-sm text-muted-foreground">None published.</p>}
          </section>)}
        </div>
        <CompareForm head={commit || ''} href={href} />
      </>
    case 'commits':
      return <>
        <h2 className="font-semibold">Commit history</h2>
        <CommitList commits={data.commits} href={href} />
        <div className="flex flex-wrap gap-2">
          {data.offset > 0 && <RepoLink href={href('commits', { rev: commit, offset: Math.max(0, data.offset - 50) })}>Newer commits</RepoLink>}
          {data.hasMore && <RepoLink href={href('commits', { rev: commit, offset: data.offset + 50 })}>Older commits</RepoLink>}
        </div>
      </>
    case 'commit':
      return <>
        <section className="space-y-2">
          {messageBody && <p className="max-w-prose whitespace-pre-wrap break-words">{messageBody}</p>}
          <div className="flex flex-wrap gap-2">
            {onDiscuss && <Button onClick={event => onDiscuss(commitUrl, event.currentTarget)}>Discuss this commit</Button>}
            <CopyValue label="Copy commit link" value={commitUrl} />
            <RepoLink href={pinned('overview')}>Browse at this commit</RepoLink>
            {details.parents.map(parent => <RepoLink key={parent} href={href('commit', { rev: parent })}>Parent {parent.slice(0, 12)}</RepoLink>)}
          </div>
        </section>
        <section className="space-y-2">
          <h2 className="font-semibold">Changed files ({files.length})</h2>
          {files.length ? files.map((file, index) => <CommitFile key={commit + ':' + file.path}
            file={file} repo={request.repo} commit={commit} href={pinned('diff', file.path)} initiallyOpen={index === 0} />)
            : <p className="text-sm text-muted-foreground">No changed files.</p>}
        </section>
      </>
    case 'diff':
      return <>
        <div className="flex flex-wrap gap-1">
          <RepoLink href={pinned('commit')}>Back to commit</RepoLink>
          {!['000000', '160000'].includes(data.file.newMode) &&
            <RepoLink href={pinned('blob', data.path)}>Browse file at this commit</RepoLink>}
        </div>
        <Patch data={data} />
      </>
    case 'compare': {
      const base = data.base.commit
      const comparison = path => href('compare', { base, head: commit, path })
      return <>
        <h2 className="font-semibold">Compare revisions</h2>
        <CompareForm base={base} head={commit} href={href} />
        <div className="flex flex-wrap items-center gap-1 font-mono">
          <RepoLink href={href('commit', { rev: base })}>{base.slice(0, 12)}</RepoLink> →
          <RepoLink href={pinned('commit')}>{commit.slice(0, 12)}</RepoLink>
        </div>
        {data.path ? <>
          <RepoLink href={comparison('')}>Back to comparison</RepoLink>
          <Patch data={data} />
        </> : <>
          <section><h3 className="font-semibold">Commits ({data.totalCommits})</h3><CommitList commits={data.commits} href={href} /></section>
          <section><h3 className="font-semibold">Changed files ({data.totalFiles})</h3><ChangedFiles files={files} fileHref={comparison} /></section>
          {(data.truncated || data.commits.length < data.totalCommits) &&
            <p className="text-sm text-muted-foreground">Showing the first results.</p>}
        </>}
      </>
    }
  }
}
