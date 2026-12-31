import { Buffer } from 'buffer'
import { createBrowserStore } from '../../shared/client/runtime/browser-store.js'
import { draftChanged, draftKey, draftPartBytes, draftPartKey, newerDraft } from './draft-sync-state.js'

const drafts = createBrowserStore('anproto-composer-drafts')
const prefix = author => draftKey(author, '', '').slice(0, -1)
const writeEvent = 'composer-draft-write'
export const composerDraftWrite = writeEvent
export const composerDraftChanged = draftChanged
export const readComposerDraft = key => navigator.locks.request(key, () => drafts.get(key))

export async function listComposerDrafts(author) {
  const start = prefix(author)
  const keys = await drafts.keys(IDBKeyRange.bound(start, start + '\uffff'))
  const rows = await Promise.all(keys.map(key => drafts.get(key)))
  return rows.filter(Boolean)
}

export async function findComposerDraft(author, kind, target) {
  const start = draftKey(author, kind, target + '/')
  return (await listComposerDrafts(author))
    .filter(entry => entry.status === 'draft' && entry.key.startsWith(start))
    .sort((a, b) => b.active - a.active)[0]
}

export function newComposerDraft(author, kind, target = '') {
  return draftKey(author, kind, target + '/' + crypto.randomUUID())
}

function notify(event = writeEvent) {
  window.dispatchEvent(new Event(draftChanged))
  if (event !== draftChanged) window.dispatchEvent(new Event(event))
}

export function saveComposerDraft(key, draft) {
  return navigator.locks.request(key, async () => {
    const previous = await drafts.get(key)
    if (previous && previous.status !== 'draft') throw Error('This draft has already been closed.')
    await drafts.set(key, { body: '', ...previous, ...draft, key, status: 'draft',
      active: Math.max(Date.now(), (previous?.active || 0) + 1), pending: true })
    notify()
  })
}

export function clearComposerDraft(key, revision, status = 'deleted', link) {
  return navigator.locks.request(key, async () => {
    const previous = await drafts.get(key)
    if (!previous || (previous.status !== 'draft' && previous.status !== 'publishing') || previous.revision !== revision) return false
    await drafts.set(key, { ...previous, status, link, pending: true, revision: crypto.randomUUID(),
      active: Math.max(Date.now(), previous.active + 1) })
    notify()
    return true
  })
}

export async function markComposerDraftPublished(author, id) {
  const entry = (await listComposerDrafts(author)).find(row => row.status === 'publishing' && row.link === id)
  if (entry) await clearComposerDraft(entry.key, entry.revision, 'published', id)
}

function attachmentManifest(attachments = []) {
  return attachments.map(({ id, alt, file, positioned }) => ({
    id, alt, ...(positioned && { positioned: true }), name: file.name, type: file.type, count: Math.ceil(file.size / draftPartBytes),
  }))
}

function restoreAttachments(entry, parts, previous) {
  return (entry.media || []).map(({ id, alt, name, type, count, positioned }) => {
    const saved = previous?.attachments?.find(item => item.id === id)
    if (saved) return { ...saved, alt, positioned: positioned === true }
    if (!Number.isInteger(count) || count < 1 || count > 16384) throw Error('Invalid draft attachment')
    const data = Array.from({ length: count }, (_, index) => parts[draftPartKey({ id, index })]?.data)
    if (data.some(part => !part)) throw Error('Draft attachment is still syncing')
    return { id, alt, positioned: positioned === true, file: new File(data.map(part => Buffer.from(part, 'base64')), name, { type }) }
  })
}

export async function syncComposerDrafts(author, sync) {
  const rows = await listComposerDrafts(author)
  const byKey = new Map(rows.map(row => [row.key, row]))
  const pending = rows.filter(row => row.pending).map(({ attachments, pending: _pending, ...entry }) => ({
    ...entry, media: attachmentManifest(attachments),
  }))
  async function* partsFor(entry, existing) {
    for (const { id, file } of byKey.get(entry.key)?.attachments || []) {
      for (let offset = 0, index = 0; offset < file.size; offset += draftPartBytes, index++) {
        if (existing[draftPartKey({ id, index })]) continue
        const bytes = await file.slice(offset, offset + draftPartBytes).arrayBuffer()
        yield { id, index, data: Buffer.from(bytes).toString('base64') }
      }
    }
  }
  const remote = await sync(author, pending, partsFor)
  if (!remote) return
  let changed = false
  for (const entry of Object.values(remote.drafts)) {
    await navigator.locks.request(entry.key, async () => {
      const previous = await drafts.get(entry.key)
      if (newerDraft(entry, previous)) {
        const attachments = restoreAttachments(entry, remote.parts, previous)
        await drafts.set(entry.key, { ...entry, attachments })
        changed = true
      } else if (previous?.revision === entry.revision && previous.pending) {
        await drafts.set(entry.key, { ...previous, pending: false })
      }
    })
  }
  if (changed) notify(draftChanged)
}
