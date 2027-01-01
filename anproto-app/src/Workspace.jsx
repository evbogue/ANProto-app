import { lazy, Suspense, useEffect, useState } from 'react'
import './repository-diff.css'
import './repository-layout.css'
import { CircleHelp, File, Folder, GitCommitHorizontal, HardDrive, Network, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { copyText } from './copy-text'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { readWorkspaceSelection } from '../../shared/client/runtime/workspace-git.js'
import { localWorkspaceSelection, readBrowserGit } from './local-git'
import { RepositoryDownload } from './RepositoryDownload'
import { gitHref, parseGitRoute } from './git-route.js'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { hash as blockHash, parseManifest, validHash } from '../../shared/vendor/andfs/core.js'
import { fetchSiteRecord } from './social'

const RepositoryPreview = lazy(() => import('./RepositoryPreview').then(module => ({ default: module.RepositoryPreview })))

export function Repository({ hash, onDiscuss }) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState(null)
  const [header, setHeader] = useState(null)
  const [download, setDownload] = useState(null)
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
        const data = await readBrowserGit(request, {
          signal,
          onHeader(metadata) {
            if (!controller.signal.aborted) setHeader({ hash, attempt, ...metadata })
          },
          onVersion(data) {
            if (controller.signal.aborted) return
            cached = { hash, attempt, request, data, cached: true }
            setResult(cached)
          },
          onPreview(data) {
            if (controller.signal.aborted || request.kind !== 'commit' || !data.details || !Array.isArray(data.files)) return
            cached = { hash, attempt, request, data, cached: true, partial: true }
            setResult(cached)
          },
          onProgress(progress) {
            if (!controller.signal.aborted) setDownload({ hash, progress })
          },
        })
        if (!controller.signal.aborted) {
          setResult({ hash, attempt, data, request })
          setDownload(null)
        }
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
  const preview = loading && header?.hash === hash && header.attempt === attempt ? header : null
  const revision = data?.revision.commit
  const href = (kind, options = {}) => gitHref({ repo: request.repo, kind, ...options })
  const pinned = (kind, path = '') => href(kind, { rev: data?.pinnedUpdate ? request.rev : revision, path })
  const directoryPage = offset => href(request.kind, {
    rev: data.pinnedUpdate ? request.rev : revision, path: data.path, offset,
  })
  const pinnedView = () => request.kind === 'compare'
    ? href('compare', { base: data.base.commit, head: revision, path: data.path })
    : href(request.kind, { rev: data.pinnedUpdate ? request.rev : revision, path: data.path, offset: data.offset })
  const filesActive = ['overview', 'tree', 'blob'].includes(request?.kind)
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
          <p className="flex flex-wrap gap-x-3 break-words text-sm text-muted-foreground">
            <span>Git author: {data.details.author}</span>
            <GitDate date={data.details.date} />
            {data.publisher && <span className="break-all">Signed push by{' '}
              {typeof data.publisher.name === 'string' && data.publisher.name && <bdi>{data.publisher.name} </bdi>}
              <code title={data.publisher.author}>{data.publisher.author.slice(0, 12)}…</code>
            </span>}
          </p>
        </> : <>
          <CardTitle className="min-w-0 break-words text-2xl font-semibold tracking-tight">{data?.repository.name || preview?.name || 'Repository'}</CardTitle>
          {data?.repository.description && <p className="text-sm text-muted-foreground">{data.repository.description}</p>}
        </>}
        {!data && repositoryControls}
      </CardHeader>
      <CardContent className="min-w-0 space-y-3">
        {loading && !pending && <p className="text-muted-foreground">
          <span role="status">{current?.partial ? 'Commit verified. Counting changed lines…'
            : data?.behind ? `Showing a verified version, ${data.behind} ${data.behind === 1 ? 'push' : 'pushes'} behind. Getting newer commits…`
            : data ? 'Checking for newer commits…' : preview?.commit ? 'Loading commit ' + preview.commit.slice(0, 12) + '…' : 'Loading repository…'}</span>
          {!data && download?.hash === hash && download.progress.records && <span> {download.progress.records} signed records read</span>}
        </p>}
        {download?.hash === hash && download.progress.pushes && <RepositoryDownload progress={download.progress} />}
        {pending && <div role="status" className="space-y-1 rounded-lg border p-3 text-sm">
          <p className="font-medium">{request?.rev
            ? 'We couldn’t find the Git data for this revision.'
            : data ? 'Showing the last verified version while the latest Git data loads.'
              : 'We couldn’t find the Git data for this repository.'}</p>
          {request?.rev && <p className="break-all font-mono text-xs text-muted-foreground">{request.rev}</p>}
        </div>}
        {current?.error && <Alert variant="destructive"><AlertDescription>{current.error}</AlertDescription></Alert>}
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
              <div className="ms-auto flex min-w-0 items-start gap-1">
                <CloneCommands repo={request.repo} httpsUrl={cloneUrl} />
                <GitHelp />
              </div>
              <details className="repo-actions">
                <summary className="w-fit cursor-pointer rounded-md border px-3 py-1 text-sm font-medium">Repository actions</summary>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {repositoryControls}
                  <CopyValue label="Copy clone URL" value={cloneUrl} />
                  <CopyValue label="Copy repository hash" value={data.repository.recordId || request.repo} />
                  {data.repository.updateId && <DownloadBundle repository={data.repository} updateId={data.pinnedUpdate || data.repository.updateId} />}
                  <WritersList repository={data.repository} />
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

                {(data.previousOffset != null || data.nextOffset != null) &&
                  <nav aria-label="Directory pages" className="flex flex-wrap items-center justify-between gap-2">
                    {data.previousOffset != null && <RepoLink href={directoryPage(data.previousOffset)}>Previous</RepoLink>}
                    <span className="text-sm text-muted-foreground">{data.offset + 1}–{data.offset + entries.length}</span>
                    {data.nextOffset != null && <RepoLink href={directoryPage(data.nextOffset)}>Next</RepoLink>}
                  </nav>}
              </div>
              {data.readme && <section className="repo-readme space-y-2"><h2 className="font-semibold">{data.readme.path}</h2><FilePreview repo={request.repo} commit={revision} entries={data.readmeEntries || entries} pinned={pinned} file={data.readme} path={data.readme.path} /></section>}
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

function WritersList({ repository }) {
  if (!repository.writers?.length) return null
  return <section aria-label="Writers" className="space-y-1">
    <h2 className="font-semibold">Writers</h2>
    <ul className="space-y-1">
      {repository.writers.map(key => <li key={key} className="text-sm">
        <code className="break-all">{key}</code>
      </li>)}
    </ul>
  </section>
}

function RepoLink({ href, current, children }) {
  return <Button asChild variant={current ? 'secondary' : 'ghost'} size="sm">
    <a href={href} aria-current={current ? 'true' : undefined}>{children}</a>
  </Button>
}

function CopyValue({ label, value }) {
  const [fallback, setFallback] = useState(false)
  async function copy() {
    setFallback(!await copyText(value, 'Copied'))
  }
  return <>
    <Button variant="outline" size="sm" onClick={copy}>{label}</Button>
    {fallback && <Input aria-label={label.replace(/^Copy /, '')} readOnly value={value}
      onFocus={event => event.target.select()} />}
  </>
}

function GitHelp() {
  return <Dialog>
    <DialogTrigger asChild>
      <Button variant="ghost" size="icon" className="rounded-full text-muted-foreground"
        aria-label="How ANProto Git works" title="How ANProto Git works"><CircleHelp /></Button>
    </DialogTrigger>
    <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
      <DialogHeader>
        <DialogTitle>Git over ANProto</DialogTitle>
        <DialogDescription>One push publishes your code and shares the update in the feed.</DialogDescription>
      </DialogHeader>
      <ul className="space-y-4 text-sm">
        {[
          [ShieldCheck, 'See who pushed', 'Your browser checks the signature and the repository’s writer permissions. The person who pushed can be different from the Git author.'],
          [Network, 'Follow the same repo across peers', 'Peers share signed updates and Git data. The repository hash stays the same wherever you find it.'],
          [HardDrive, 'Keep a copy', 'Clone with HTTPS using ordinary Git, or use anproto:// with git-remote-anproto to fetch from peers. A local clone lets you keep working offline.'],
        ].map(([Icon, title, text]) => <li key={title} className="flex gap-3">
          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div><h3 className="font-medium">{title}</h3><p className="mt-1 leading-relaxed text-muted-foreground">{text}</p></div>
        </li>)}
      </ul>
    </DialogContent>
  </Dialog>
}

function CloneCommands({ repo, httpsUrl }) {
  const commands = [
    ['ANProto', 'git clone anproto://' + repo],
    [new URL(httpsUrl).protocol === 'https:' ? 'HTTPS' : 'HTTP', 'git clone ' + httpsUrl],
  ]
  return <details className="min-w-0">
    <summary className="w-fit cursor-pointer rounded-md border px-3 py-1 text-sm font-medium">Clone</summary>
    <div className="mt-2 space-y-3 rounded-lg border p-3">
      {commands.map(([label, command]) => <div key={label} className="space-y-1">
        <p className="font-medium">{label}</p>
        <code className="block break-all rounded bg-muted p-2 text-xs">{command}</code>
        <CopyValue label={'Copy ' + label + ' clone command'} value={command} />
      </div>)}
    </div>
  </details>
}

function GitDate({ date }) {
  if (!date) return null
  const value = new Date(date)
  if (Number.isNaN(value.getTime())) return null
  const short = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(value)
  const full = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'long' }).format(value)
  return <time dateTime={value.toISOString()} title={full} aria-label={full}>{short}</time>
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
        <span className="break-words">Git author: {commit.author}</span>
        <GitDate date={commit.date} />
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

function UnifiedDiff({ path, text, inline }) {
  // The surrounding file summary already identifies both sides of an inline patch.
  const start = inline ? text.search(/^@@ -[0-9]/m) : -1
  if (inline && start === -1 && !text.includes('@@')) return <p>No text changes.</p>
  return <div className="git-diff" role="region" tabIndex={0} aria-label={'Diff for ' + path}>
    {diffRows(start > 0 ? text.slice(start) : text).map(({ line, style, before, after, marker }, index) => style
      ? <div key={index} className={style}>{line}</div>
      : <div key={index} className="git-diff-line" data-change={marker}>
        <span className="git-line-number" aria-hidden="true">{before}</span>
        <span className="git-line-number" aria-hidden="true">{after}</span>
        <span className="git-diff-marker">{marker}</span><code>{line}</code>
      </div>)}
  </div>
}

function ChangeCounts({ file }) {
  if (file.pendingCounts) return <span>Counting lines…</span>
  if (file.diffLimited) return <span>Diff limited</span>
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
    {data.patch?.text ? <UnifiedDiff inline={!showHeading} path={data.path} text={data.patch.text} />
      : <p>{data.file.diffLimited ? 'Diff exceeds the browser preview limit.' : data.file.binary ? 'Binary file changed.' : 'No text changes.'}</p>}
  </section>
}

function InlineCommitDiff({ repo, commit, file, href }) {
  const [patch, setPatch] = useState(null)
  useEffect(() => {
    if (file.binary || file.diffLimited || file.patch) return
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
  }, [repo, commit, file.path, file.binary, file.diffLimited, file.patch])

  return <div className="space-y-2 border-t p-3">
    {file.diffLimited ? <p>Diff exceeds the browser preview limit.</p>
      : file.binary ? <p>Binary file changed.</p>
      : file.patch ? <Patch data={{ file, path: file.path, patch: file.patch }} showHeading={false} />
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
    {open && (file.pendingCounts
      ? <p role="status" className="border-t p-3 text-sm text-muted-foreground">Preparing diff…</p>
      : <InlineCommitDiff repo={repo} commit={commit} file={file} href={href} />)}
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
