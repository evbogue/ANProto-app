import * as git from 'isomorphic-git'
import { Buffer } from 'buffer/'
import { gitRepositoryDisplayName, gitStore as store } from './git-records'
import { hash, parseManifest, validHash } from '../../shared/vendor/andfs/core.js'
import { protocol } from './social'
import { changedEntries } from './git-object-plan.js'
import { createObjectReader } from './git-object-reader.js'
import { createVerifiedBlockReader } from './git-bundle-blocks.js'
import { trackBundles } from './git-download-progress.js'
import { directoryPage, preview } from './git-view-data.js'
import { commitCandidates, countChanges } from './git-read-plan.js'
import { readFileDiff } from './git-diff-client.js'
import { indexPackInWorker } from './git-pack-client.js'
import { readRecordSyncPage } from '../../shared/vendor/apds/record-sync.js'

// isomorphic-git uses Buffer in its browser build.
globalThis.Buffer ??= Buffer

const commitPattern = /^[0-9a-f]{40}$/
const repoPattern = /^[A-Za-z0-9_-]{43}$/
const canonical = id => id.replace(/-/g, '+').replace(/_/g, '/') + '='
const decoder = new TextDecoder()
const pending = () => Object.assign(Error('Waiting for verified Git data'), { pending: true })
const missing = () => Object.assign(Error('Git path not found'), { status: 404 })
const conflict = tips => Object.assign(Error('Conflicting signed Git history'), { conflictingTips: tips.sort() })

const synchronizations = new Map()
async function syncRecords(repo, onRecords) {
  // This repo filter is just a selection of the ordinary record inventory.
  // Keep the verified index and its cursor together; on a reset replay the
  // scope before exposing the new snapshot.
  // An interrupted sync resumes from its last complete page, kept under a
  // separate key that readers never see.
  const partialKey = 'record-sync-partial:' + repo
  const saved = await store.get(partialKey) || await store.get('record-sync:' + repo)
  const records = new Map(saved?.records || await store.get('records:' + repo) || [])
  const readPage = cursor => {
    const page = readRecordSyncPage(async params => {
      const response = await fetch('/records/sync?' + params, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
      if (!response.ok) throw pending()
      return response.json()
    }, cursor, { repo, parallel: 6, gitBrowser: true, hasRecord: id => records.has(id) })
    // A prefetched page can fail before the loop awaits it.
    page.catch(() => {})
    return page
  }
  let next = readPage(saved?.cursor)
  let cursor
  for (;;) {
    const page = await next
    if (page.more) next = readPage(page.cursor)
    for (const envelope of page.records) {
      if (!/^type: git-(repo|update|writers)$/m.test(envelope.content)) continue
      const record = await protocol.verify(envelope.signature, envelope.content).catch(() => null)
      if (!record || record.id !== envelope.id || record.parsed?.anbot !== 1) continue
      const { parsed } = record
      const id = parsed.type === 'git-repo' ? record.id : parsed.repo?.id
      if (id === canonical(repo)) records.set(record.id, record)
    }
    cursor = page.cursor
    if (page.records.length) onRecords?.(records.size)
    if (!page.more) break
    await store.set(partialKey, { records, cursor })
  }
  if (!records.has(canonical(repo))) {
    await store.delete(partialKey)
    throw pending()
  }
  await store.set('record-sync:' + repo, { records, cursor })
  await store.delete(partialKey)
}

function refresh(repo, onRecords) {
  if (!synchronizations.has(repo)) {
    synchronizations.set(repo, syncRecords(repo, onRecords).finally(() => synchronizations.delete(repo)))
  }
  return synchronizations.get(repo)
}

function selectRecords(records, repoId) {
  const repository = records.get(repoId)
  if (repository?.parsed.type !== 'git-repo' || typeof repository.parsed.name !== 'string') throw pending()
  const verified = new Map()
  const visiting = new Set()
  function authorize(id) {
    if (verified.has(id)) return verified.get(id)
    const record = records.get(id)
    const update = record?.parsed
    if (visiting.has(id) || update?.type !== 'git-update' || update.repo?.format !== 'anproto' ||
        update.repo.id !== repoId || !commitPattern.test(update.commit) || update.objectFormat !== 'sha1' ||
        typeof update.ref !== 'string' || !update.ref.startsWith('refs/heads/') ||
        !validHash(update.bundle?.id) || !['andfs-v1', 'andfs-git-increment-v1'].includes(update.bundle.format)) return null
    visiting.add(id)
    try {
      const parents = [update.previous, ...(Array.isArray(update.mergeParents) ? update.mergeParents : [])].filter(Boolean)
      if (parents.some(parent => authorize(parent)?.parsed.ref !== update.ref)) return null
      if (update.policy) {
        let policyId = update.policy
        let expectedEpoch
        const policies = new Set()
        while (policyId) {
          if (policies.has(policyId)) return null
          policies.add(policyId)
          const entry = records.get(policyId)
          const policy = entry?.parsed
          if (entry?.author !== repository.author || policy?.type !== 'git-writers' ||
              policy.repo?.id !== repoId || policy.ref !== update.ref ||
              !Number.isSafeInteger(policy.epoch) || policy.epoch < 1 ||
              (expectedEpoch !== undefined && policy.epoch !== expectedEpoch) ||
              !Array.isArray(policy.writers)) return null
          if (policyId === update.policy) {
            if (record.author !== repository.author && !policy.writers.includes(record.author)) return null
            if (policy.base !== repoId && authorize(policy.base)?.parsed.ref !== update.ref) return null
            if (policy.base !== repoId && !parents.some(parent =>
              parent === policy.base || verified.get(parent)?.parsed.policy === update.policy)) return null
          }
          expectedEpoch = policy.epoch - 1
          policyId = policy.previousPolicy
        }
        if (expectedEpoch !== 0) return null
      } else if (record.author !== repository.author || parents.some(parent => verified.get(parent)?.parsed.policy)) return null
      if (update.bundle.format === 'andfs-git-increment-v1' &&
          (!update.previous || authorize(update.previous)?.parsed.commit !== update.bundle.baseCommit ||
            update.bundle.baseCommit === update.commit || update.mergeParents || update.proposal)) return null
      verified.set(id, record)
      return record
    } finally { visiting.delete(id) }
  }
  for (const id of records.keys()) authorize(id)
  const superseded = new Set()
  for (const { parsed } of verified.values()) {
    for (const parent of [parsed.previous, ...(parsed.mergeParents || [])]) superseded.add(parent)
  }
  const tips = [...verified.values()].filter(({ id }) => !superseded.has(id))
  function selectTip(ref) {
    const invalid = [...records.values()].filter(record => record.author === repository.author &&
      record.parsed.type === 'git-update' && record.parsed.ref === ref && !verified.has(record.id))
    if (invalid.length) throw pending()
    let policy
    for (;;) {
      const next = [...records.values()].filter(record => record.author === repository.author &&
        record.parsed.type === 'git-writers' && record.parsed.repo?.id === repoId && record.parsed.ref === ref &&
        record.parsed.epoch === (policy?.parsed.epoch ?? 0) + 1 &&
        (record.parsed.previousPolicy ?? null) === (policy?.id ?? null))
      if (next.length > 1) throw conflict(next.map(record => record.id))
      if (!next.length) break
      const candidate = next[0]
      const base = verified.get(candidate.parsed.base)
      if (!Array.isArray(candidate.parsed.writers) ||
          (candidate.parsed.base !== repoId &&
            (base?.parsed.ref !== ref || ((base.parsed.policy ?? null) !== (policy?.id ?? null) &&
              candidate.parsed.base !== policy?.parsed.base)))) throw pending()
      policy = candidate
    }
    let candidates = tips.filter(record => record.parsed.ref === ref &&
      (record.parsed.policy ?? null) === (policy?.id ?? null))
    if (!candidates.length && policy?.parsed.base !== repoId && policy) {
      candidates = [verified.get(policy.parsed.base)]
    }
    if (new Set(candidates.map(record => record.parsed.commit)).size > 1) {
      throw conflict(candidates.map(record => record.id))
    }
    return { entry: candidates.sort((a, b) => a.id.localeCompare(b.id)).at(-1), policy }
  }
  return { repository, verified, tips, selectTip }
}

const readBlock = createVerifiedBlockReader({ store, hash,
  getOrigins: async () => (await import('./peer-connections')).bundlePeerOrigins() })

export async function block(id, signal, localOnly) {
  signal?.throwIfAborted()
  if (!validHash(id)) throw Error('Invalid Git block hash')
  try {
    return await readBlock(id, { signal, localOnly })
  } catch (error) {
    signal?.throwIfAborted()
    throw Object.assign(pending(), { invalid: error.invalid })
  }
}

async function readPack(update, signal, localOnly, onPiece) {
  const manifest = parseManifest(await block(update.bundle.id, signal, localOnly))
  if (manifest.size > 256 * 1024 * 1024) throw Error('Git bundle exceeds the browser size limit')
  const bundle = new Uint8Array(manifest.size)
  let next = 0
  async function readChunks() {
    while (next < manifest.chunks.length) {
      const index = next++
      try {
        const bytes = await block(manifest.chunks[index], signal, localOnly)
        const offset = index * manifest.chunkSize
        if (bytes.length !== Math.min(manifest.chunkSize, manifest.size - offset)) throw Error('Invalid Git bundle chunk size')
        bundle.set(bytes, offset)
        onPiece?.(index)
      } catch (error) { next = manifest.chunks.length; throw error }
    }
  }
  await Promise.all(Array.from({ length: 6 }, readChunks))
  const header = decoder.decode(bundle.subarray(0, 65536))
  const end = header.indexOf('\n\n')
  const [version, ...lines] = header.slice(0, end).split('\n')
  const prerequisites = lines.filter(line => line.startsWith('-')).map(line => /^-([0-9a-f]{40})(?: |$)/.exec(line)?.[1])
  const heads = lines.filter(line => !line.startsWith('-') && !line.startsWith('@'))
  const base = update.bundle.baseCommit
  if (end < 0 || !['# v2 git bundle', '# v3 git bundle'].includes(version) ||
      !heads.includes(update.commit + ' ' + update.ref) ||
      heads.some(line => line !== update.commit + ' ' + update.ref && line !== update.commit + ' HEAD') ||
      (prerequisites.some(id => !id) || (base ? !prerequisites.includes(base) : prerequisites.length !== 0))) {
    throw Error('Git bundle does not match its signed update')
  }
  // Git header comments can contain UTF-8. Find the byte offset independently.
  const start = new TextEncoder().encode(header.slice(0, end + 2)).length
  const pack = bundle.subarray(start)
  if (decoder.decode(pack.subarray(0, 4)) !== 'PACK') throw Error('Invalid Git pack')
  return { pack, prerequisites }
}

// Reuse verified pack files and their generated indexes within this page session.
// Keep each reader's object set isolated: objects from another branch or
// candidate pack must not silently become part of a pinned read.
const indexedPacks = new Map()
const maxIndexedPacks = 12
const maxIndexedBytes = 48 * 1024 * 1024
let indexedBytes = 0

function cachedPack(recordId) {
  const entry = indexedPacks.get(recordId)
  if (entry) {
    indexedPacks.delete(recordId)
    indexedPacks.set(recordId, entry)
  }
  return entry
}

function rememberPack(recordId, entry) {
  const size = entry.pack.buffer.byteLength + entry.index.buffer.byteLength
  if (size > maxIndexedBytes) return
  indexedBytes -= indexedPacks.get(recordId)?.size || 0
  indexedPacks.delete(recordId)
  indexedPacks.set(recordId, { ...entry, size })
  indexedBytes += size
  while (indexedPacks.size > maxIndexedPacks || indexedBytes > maxIndexedBytes) {
    const oldest = indexedPacks.keys().next().value
    indexedBytes -= indexedPacks.get(oldest).size
    indexedPacks.delete(oldest)
  }
}

function packReader() {
  const files = new Map()
  const absent = () => Object.assign(Error('Git object unavailable'), { code: 'ENOENT' })
  const stat = async path => {
    if (!files.has(path)) throw absent()
    return { isFile: () => true, isDirectory: () => false }
  }
  const unsupported = async () => { throw absent() }
  const fs = { promises: {
    readFile: async path => {
      if (!files.has(path)) throw absent()
      return files.get(path)
    },
    writeFile: async (path, bytes) => { files.set(path, bytes) },
    readdir: async path => [...files.keys()].filter(key => key.startsWith(path + '/')).map(key => key.slice(path.length + 1)),
    mkdir: async () => {},
    stat,
    lstat: stat,
    unlink: async path => { files.delete(path) },
    rmdir: unsupported,
    readlink: unsupported,
    symlink: unsupported,
  } }
  const options = { fs, dir: '/', gitdir: '/git', cache: {} }
  return {
    options,
    async add(id, pack, index, signal) {
      const filepath = 'git/objects/pack/pack-' + id
      files.set('/' + filepath + '.pack', pack)
      try {
        index ??= await indexPackInWorker(pack, signal)
        signal?.throwIfAborted()
        if (index) files.set('/' + filepath + '.idx', index)
        else await git.indexPack({ ...options, filepath: filepath + '.pack' })
      } catch (error) {
        files.delete('/' + filepath + '.pack')
        throw error
      }
      return files.get('/' + filepath + '.idx')
    },
  }
}

async function trackDownload(plan, signal, onProgress) {
  const stored = new Set(await store.keys(IDBKeyRange.bound('block:', 'block:\uffff')))
  return trackBundles(await Promise.all(plan.map(async ({ id, timestamp, parsed }) => {
    // Without its manifest a push is listed, but its size is still unknown.
    const manifest = await block(parsed.bundle.id, signal).then(parseManifest).catch(() => null)
    const ready = indexedPacks.get(id)
    return { id, timestamp, verified: Boolean(ready), subject: ready?.subject ?? '', commit: parsed.commit, full: parsed.bundle.format === 'andfs-v1', size: manifest?.size ?? null,
      pieces: manifest?.chunks.map((chunk, index) => ({
        bytes: Math.min(manifest.chunkSize, manifest.size - index * manifest.chunkSize),
        saved: stored.has('block:' + chunk),
      })) ?? [] }
  })), onProgress)
}

// The bundles an update still needs, oldest first.
function bundlePlan(selected, verified, loaded) {
  const plan = []
  let entry = selected
  while (!loaded.has(entry.id)) {
    plan.push(entry)
    if (entry.parsed.bundle.format === 'andfs-v1') break
    if (plan.length > 32) throw Error('Git bundle checkpoint limit exceeded')
    entry = verified.get(entry.parsed.previous)
    if (!entry) throw pending()
  }
  return plan.reverse()
}

async function loadUpdate(reader, selected, verified, loaded, signal, localOnly, { onLoaded, onProgress } = {}) {
  const plan = bundlePlan(selected, verified, loaded)
  const progress = onProgress && plan.length && await trackDownload(plan, signal, onProgress)
  for (const [position, record] of plan.entries()) {
    const { parsed } = record
    signal?.throwIfAborted()
    const cached = cachedPack(record.id)
    const { pack, prerequisites } = cached ?? await readPack(parsed, signal, localOnly, piece => progress?.received(record.id, piece))
    // Like the native APDS reader, accept additional boundary commits only
    // when the already verified signed base contains them (merge history).
    for (const prerequisite of prerequisites) {
      if (prerequisite !== parsed.bundle.baseCommit &&
          !await git.isDescendent({ ...reader.options, oid: parsed.bundle.baseCommit, ancestor: prerequisite }))
        throw Error('Git bundle prerequisite is outside its signed base')
    }
    const index = await reader.add(parsed.bundle.id, pack, cached?.index, signal)
    const { commit } = await git.readCommit({ ...reader.options, oid: parsed.commit })
    const subject = commit.message.split('\n')[0]
    if (!cached) rememberPack(record.id, { pack, index, prerequisites, subject })
    loaded.add(record.id)
    await store.set('materialized:' + record.id, true).catch(() => {})
    progress?.verified(record.id, subject)
    if (position < plan.length - 1) await onLoaded?.(record, plan[position + 1])
  }
}

const summarize = ({ oid, commit }) => ({
  hash: oid,
  author: commit.author.name,
  date: new Date(commit.author.timestamp * 1000).toISOString(),
  subject: commit.message.split('\n')[0],
  message: commit.message,
  parents: commit.parent,
})

async function changes(options, base, head, onPreview, signal) {
  const entries = await changedEntries(base, head,
    async oid => (await git.readTree({ ...options, oid })).tree, signal)
  const jobs = entries.map(({ before, after, ...file }) => ({
    ...file,
    readContent: () => Promise.all([before, after].map(async oid =>
      oid ? (await git.readBlob({ ...options, oid })).blob : null)),
  }))
  if (options.setHistoryMode) {
    // A collapsed row needs only its name and status. Opening it resolves
    // the path again from the same pinned commit, even after a branch moves.
    const files = entries.map(({ path, status, newMode }) => ({ path, status, newMode, deferred: true }))
    if (onPreview && jobs.length) {
      const [first] = await countChanges(jobs.slice(0, 1), readFileDiff,
        ([pending]) => onPreview([pending, ...files.slice(1)]), signal)
      files[0] = first
    }
    return files
  }
  return countChanges(jobs, readFileDiff, onPreview, signal)
}

async function pathDiff(options, base, head, path, signal) {
  const parts = path.split('/')
  const filename = parts.pop()
  async function find(oid) {
    if (!oid) return
    for (const directory of parts) {
      const { tree } = await git.readTree({ ...options, oid })
      oid = tree.find(item => item.path === directory && item.type === 'tree')?.oid
      if (!oid) return
    }
    const { tree } = await git.readTree({ ...options, oid })
    return tree.find(item => item.path === filename && item.type !== 'tree')
  }
  const [before, after] = await Promise.all([find(base), find(head)])
  if (before?.oid === after?.oid && before?.mode === after?.mode) throw missing()
  const content = async entry => entry?.type === 'blob' ? (await git.readBlob({ ...options, oid: entry.oid })).blob : null
  return {
    path,
    newMode: after?.mode ?? '000000',
    status: !before ? 'A' : !after ? 'D' : 'M',
    ...await readFileDiff(path, () => Promise.all([content(before), content(after)]), true, signal),
  }
}

export async function localWorkspaceSelection(readRemote, signal) {
  const configured = import.meta.env.ANPROTO_GIT_REPO
  const stored = await store.get('workspace-selection')
  if (stored) return stored
  const selection = await readRemote({ signal }).catch(error => {
    if (!configured) throw error
    return { repo: configured }
  })
  if (selection) await store.set('workspace-selection', selection)
  return selection
}

export async function readBrowserGit(request, options) {
  try {
    return await readRepository(request, options)
  } catch (error) {
    if (error.code === 'NotFoundError') throw missing()
    throw error
  }
}

// onVersion receives older verified versions of an unpinned page while newer
// bundles download. onProgress reports which pieces of each push are saved.
async function readRepository(request, { signal, localOnly = false, onVersion, onProgress, onHeader, onPreview } = {}) {
  const { repo, kind, path = '' } = request
  if (!repoPattern.test(repo)) throw missing()
  const repoId = canonical(repo)
  const readRecords = async () => (await store.get('record-sync:' + repo))?.records || await store.get('records:' + repo) || new Map()
  let records = await readRecords()
  // Retain previously verified data when the transport is offline.
  if (!localOnly && (!records.size || !request.rev || !commitPattern.test(request.rev))) {
    await refresh(repo, records => onProgress?.({ records })).catch(() => {})
    records = await readRecords()
  }
  const { repository, verified, tips, selectTip } = selectRecords(records, repoId)
  // Show signed repository metadata while the browser assembles Git objects.
  // The requested commit still needs to be resolved against verified Git objects.
  onHeader?.({ name: gitRepositoryDisplayName(repo, repository.parsed.name),
    commit: commitPattern.test(request.rev) ? request.rev : null })
  const reader = packReader()
  const loaded = new Set()
  const ownerRefs = new Set([...verified.values()].filter(record =>
    record.author === repository.author && !record.parsed.policy).map(record => record.parsed.ref))
  const checked = new Set()
  async function checkHistory(entry, options = reader.options, seen = checked) {
    const history = [entry]
    while (history.length) {
      signal?.throwIfAborted()
      const current = history.pop()
      if (seen.has(current.id)) continue
      for (const id of [current.parsed.previous, ...(current.parsed.mergeParents || [])].filter(Boolean)) {
        const previous = verified.get(id)
        if (previous.parsed.commit !== current.parsed.commit &&
            !await git.isDescendent({ ...options, oid: current.parsed.commit, ancestor: previous.parsed.commit })
              .catch(error => { if (error.code === 'NotFoundError') return false; throw error })) {
          throw conflict([current.id, id])
        }
        history.push(previous)
      }
      seen.add(current.id)
    }
  }
  function pushesBehind(entry, tip) {
    let count = 0
    for (let id = tip.id; id && id !== entry.id; id = verified.get(id)?.parsed.previous) count++
    return count
  }
  // Newest update, from the tip backwards, whose bundles are all stored here.
  async function readCached(tip) {
    const keys = new Set(await store.keys(IDBKeyRange.bound('materialized:', 'materialized:\uffff')))
    for (let entry = tip; entry; entry = verified.get(entry.parsed.previous)) {
      if (!keys.has('materialized:' + entry.id)) continue
      const own = packReader()
      try {
        await loadUpdate(own, entry, verified, new Set(), signal, true)
        await checkHistory(entry, own.options, new Set())
        return { entry, options: own.options }
      } catch (error) { if (!error.pending) throw error }
    }
    return null
  }
  const defaultRef = repository.parsed.defaultRef || (ownerRefs.size === 1 ? [...ownerRefs][0] : 'refs/heads/master')
  // The relay supplies bytes only. Every root below comes from the locally
  // authorized graph. A pasted hash without an exact signed update must
  // first be proven reachable through verified parent links.
  async function resolveObjects(rev, options) {
    if (rev?.startsWith('update:')) {
      const pin = rev.slice(7)
      const entry = verified.get(repoPattern.test(pin) ? canonical(pin) : pin)
      if (!entry) throw pending()
      return { entry, commit: entry.parsed.commit, pinnedUpdate: entry.id, options }
    }
    if (commitPattern.test(rev)) {
      const exact = [...verified.values()].find(record => record.parsed.commit === rev)
      if (exact) return { entry: exact, commit: rev, options }
      options.setHistoryMode(true)
      for (const entry of tips) {
        if (await git.isDescendent({ ...options, oid: entry.parsed.commit, ancestor: rev })) {
          return { entry, commit: rev, options }
        }
      }
      throw pending()
    }
    if (/^[0-9a-f]{7,39}$/i.test(rev || '')) throw Object.assign(Error('A full commit hash is required'), { status: 400 })
    const ref = rev ? (rev.startsWith('refs/') ? rev : 'refs/heads/' + rev) : defaultRef
    const { entry, policy } = selectTip(ref)
    if (!entry && (rev || (!policy && verified.size))) throw pending()
    if (entry) {
      options.setHistoryMode(true)
      await checkHistory(entry, options, new Set())
    }
    return { entry, policy, commit: entry?.parsed.commit ?? null, options }
  }

  async function resolve(rev) {
    if (rev?.startsWith('update:')) {
      const pin = rev.slice(7)
      const entry = verified.get(repoPattern.test(pin) ? canonical(pin) : pin)
      if (!entry) throw pending()
      await loadUpdate(reader, entry, verified, loaded, signal, localOnly, { onProgress })
      return { entry, commit: entry.parsed.commit, pinnedUpdate: entry.id }
    }
    if (commitPattern.test(rev)) {
      const exact = [...verified.values()].filter(record => record.parsed.commit === rev)
      const contains = async (entry, options) => {
        await git.readCommit({ ...options, oid: rev })
        return entry.parsed.commit === rev || git.isDescendent({ ...options, oid: entry.parsed.commit, ancestor: rev })
      }
      // A tip contains every earlier push, so never download those one by one.
      const heads = exact.length ? tips.filter(tip => exact.some(({ parsed }) => parsed.ref === tip.parsed.ref)) : tips
      const searched = new Set()
      // A comparison needs both commits in the shared reader.
      if (kind !== 'compare') for (const tip of heads) {
        try {
          const cached = await readCached(tip)
          if (!cached) continue
          searched.add(cached.entry.id)
          if (await contains(cached.entry, cached.options)) return { entry: cached.entry, commit: rev, options: cached.options }
        } catch (error) {
          signal?.throwIfAborted()
          if (!error.conflictingTips && error.code !== 'NotFoundError') throw error
        }
      }
      // Newer records may name this commit. Read them before any bundle.
      if (!exact.length && !localOnly && !request.synced) throw pending()
      for (const entry of kind === 'compare' ? new Set([...heads, ...exact]) : commitCandidates(heads, exact, verified)) {
        if (searched.has(entry.id)) continue
        try {
          await loadUpdate(reader, entry, verified, loaded, signal, localOnly, { onProgress })
          if (await contains(entry, reader.options)) return { entry, commit: rev }
        } catch (error) {
          signal?.throwIfAborted()
          if (!error.pending && error.code !== 'NotFoundError') throw error
        }
      }
      throw pending()
    }
    if (/^[0-9a-f]{7,39}$/i.test(rev || '')) throw Object.assign(Error('A full commit hash is required'), { status: 400 })
    const ref = rev ? (rev.startsWith('refs/') ? rev : 'refs/heads/' + rev) : defaultRef
    const { entry, policy } = selectTip(ref)
    if (!entry && (rev || (!policy && verified.size))) throw pending()
    if (entry && localOnly) {
      const cached = await readCached(entry)
      if (!cached) throw pending()
      return { entry: cached.entry, policy, commit: cached.entry.parsed.commit, options: cached.options,
        behind: pushesBehind(cached.entry, entry) }
    }
    if (entry) {
      const show = onVersion && (async (older, options) => {
        // A file added later may be missing here. Wait for the next version.
        const data = await view({ entry: older, policy, commit: older.parsed.commit, options,
          behind: pushesBehind(older, entry) }).catch(() => null)
        if (data) onVersion(data)
      })
      const stored = id => store.get('materialized:' + id)
      if (show && !await stored(entry.id)) {
        const plan = bundlePlan(entry, verified, loaded)
        // A new checkpoint replaces the stored bundles instead of extending them.
        if (!await stored(plan[0].id)) {
          const cached = await readCached(entry)
          if (cached) await show(cached.entry, cached.options)
        }
      }
      await loadUpdate(reader, entry, verified, loaded, signal, false, { onProgress,
        onLoaded: show && (async (older, newer) => {
          if (await stored(newer.id)) return
          await checkHistory(older)
          await show(older)
        }) })
      await checkHistory(entry)
    }
    return { entry, policy, commit: entry?.parsed.commit ?? null }
  }
  const target = kind === 'compare' ? request.head : request.rev
  // Reuse a complete verified pack locally before asking a relay for loose objects.
  const candidate = commitPattern.test(target)
    ? [...verified.values()].find(entry => entry.parsed.commit === target)
    : !target ? selectTip(defaultRef).entry : null
  const packed = candidate && await store.get('materialized:' + candidate.id)
  const objects = createObjectReader({ repo, store, signal, localOnly: localOnly || packed })
  try {
    const selected = await resolveObjects(target, objects)
    objects.setHistoryMode(kind === 'commits')
    if (selected.commit) await git.readCommit({ ...objects, oid: selected.commit })
    const result = await view(selected)
    if (!objects.failed()) return result
  } catch (error) {
    signal?.throwIfAborted()
    // A missing object, unsupported endpoint or corrupt response can be
    // recovered independently through signed AndFS bundles. A real branch
    // conflict must never be mistaken for a transport failure.
    if (!objects.failed() && !error.pending) throw error
  }
  let selected
  try { selected = await resolve(kind === 'compare' ? request.head : request.rev) }
  catch (error) {
    if (!localOnly && error.pending && records.size && commitPattern.test(request.rev) && !request.synced) {
      await refresh(repo).catch(() => {})
      return readBrowserGit({ ...request, synced: true }, { signal, onProgress, onHeader, onPreview })
    }
    throw error
  }
  return view(selected)

  async function view({ entry, commit, pinnedUpdate, behind = 0, options = reader.options, ...selected }) {
    const update = entry?.parsed
    const policy = selected.policy || records.get(update?.policy)
    const ref = update?.ref || defaultRef
    const published = update?.commit === commit ? entry : [...verified.values()].find(record =>
      record.parsed.commit === commit && record.parsed.ref === ref)
    const data = { repository: { id: repo, recordId: repoId, name: gitRepositoryDisplayName(repo, repository.parsed.name),
      description: typeof repository.parsed.description === 'string' ? repository.parsed.description : undefined,
      owner: repository.author, ref, updateId: entry?.id, policyId: policy?.id,
      policyEpoch: policy?.parsed.epoch ?? 0, writers: policy?.parsed.writers ?? [] },
      revision: { commit, ref }, path, pinnedUpdate, behind,
      publisher: published ? { author: published.author, name: published.parsed.name } : null }
    if (kind === 'refs') return { ...data, tags: [], branches: [...new Set(tips.map(record => record.parsed.ref))]
      .sort().map(ref => ({ ref, name: ref.slice(11) })) }
    if (!commit) return { ...data, entries: [] }
    switch (kind) {
      case 'overview':
      case 'tree': {
        const { tree } = await git.readTree({ ...options, oid: commit, filepath: path || undefined })
        const page = directoryPage(tree, request.offset)
        const readme = kind === 'overview' && tree.find(item => item.type === 'blob' && /^readme(?:\.|$)/i.test(item.path))
        const commitSubject = kind === 'overview' ? summarize(await git.readCommit({ ...options, oid: commit })).subject : undefined
        return { ...data, ...page, commitSubject, ...(readme && {
          readmeEntries: tree.filter(item => item.type === 'tree').map(item => ({ name: item.path, type: item.type })),
          readme: { path: readme.path, ...preview((await git.readBlob({ ...options, oid: readme.oid })).blob) },
        }) }
      }
      case 'blob': {
        const { blob } = await git.readBlob({ ...options, oid: commit, filepath: path })
        return { ...data, file: preview(blob) }
      }
      case 'commits': {
        const offset = Math.max(0, Math.min(10000, Number.parseInt(request.offset, 10) || 0))
        const log = await git.log({ ...options, ref: commit, depth: offset + 51 })
        return { ...data, offset, hasMore: log.length > offset + 50, commits: log.slice(offset, offset + 50).map(summarize) }
      }
      case 'commit':
      case 'diff':
      case 'compare': {
        const details = summarize(await git.readCommit({ ...options, oid: commit }))
        const base = kind === 'compare'
          ? (await (options.setHistoryMode ? resolveObjects(request.base, options) : resolve(request.base))).commit
          : details.parents[0]
        options.setHistoryMode?.(false)
        if (kind === 'compare' && options.setHistoryMode) await git.readCommit({ ...options, oid: base })
        if (path) {
          const file = await pathDiff(options, base, commit, path, signal)
          return { ...data, base: { commit: base }, file, patch: file.patch }
        }
        const previewFiles = kind === 'commit' && onPreview
          ? files => { if (!options.failed?.()) onPreview({ ...data, details, files }) } : undefined
        const files = await changes(options, base, commit, previewFiles, signal)
        if (kind === 'commit') return { ...data, details, files }
        if (base === commit || (details.parents.length === 1 && details.parents[0] === base)) {
          const commits = base === commit ? [] : [details]
          return { ...data, base: { commit: base }, files, totalFiles: files.length, commits, totalCommits: commits.length }
        }
        options.setHistoryMode?.(true)
        const ancestors = new Set((await git.log({ ...options, ref: base })).map(item => item.oid))
        const commits = (await git.log({ ...options, ref: commit })).filter(item => !ancestors.has(item.oid)).map(summarize)
        return { ...data, base: { commit: base }, files, totalFiles: files.length, commits: commits.slice(0, 50), totalCommits: commits.length }
      }
      default: throw missing()
    }
  }
}
