import { validPrivateMedia } from './private-media.js'
import { draftPartKey, newerDraft, validDraft, validDraftPart } from './draft-sync-state.js'
import { activityRoomKind, mergeActivityEntries, validActivityEntries } from './activity-sync-state.js'
import { isMessageHash } from '../../shared/client/protocol.js'
import { validPublicationCredits } from '../../shared/client/publication-credits.js'
import { canEditDocument, documentRevisions, validWriters } from '../../shared/client/document-revisions.js'
import { validEmoji } from '../../shared/client/interactions.js'

// What a conversation means, once its Send Groups are decrypted. Send Groups have
// no order between them, so everything here must come out the same whichever order
// events arrive in: messages sort by time, and membership is a set of registers
// where the latest write wins.
//
// `at` is a hybrid clock: the sender's wall clock, pushed past anything they had
// already seen. An event therefore always sorts after what it responds to.
const day = 86400000
export const publicKey = /^[A-Za-z0-9+/]{43}=$/
const validTime = (at) => Number.isSafeInteger(at) && at > 0 && at < Date.now() + day

export const deviceNameLimit = 40
export const validDeviceName = (name) => typeof name === 'string' && name.length <= deviceNameLimit &&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(name)

export function deviceLabel(thread, key) {
  const fingerprint = 'Device ' + key.slice(0, 6)
  const name = thread.devices[key]?.name
  return name ? name + ' · ' + fingerprint : fingerprint
}

export const deviceRemovalTitle = (thread, key, person) => `Remove ${deviceLabel(thread, key)} for ${person}?`

function updateDeviceName(device, name, at) {
  if (validDeviceName(name) && validTime(at) && at > (device.named || 0)) {
    device.name = name.trim()
    device.named = at
  }
}

export const historyRoomKind = 'device-history'

export function newThread(owner, kind) {
  return {
    owner, ...(kind === activityRoomKind && { activity: {}, drafts: {}, authorized: {} }),
    ...(kind === historyRoomKind && { historyInbox: {}, historyAcks: {} }),
    people: { [owner]: { on: true, at: 0, off: 0 } }, devices: {}, roles: {},
    messages: [], revisions: {}, reactions: [], unreacted: {}, notices: [], joined: {}, count: 0, queued: {}, unqueued: {},
  }
}
export function notice(thread, entry) {
  thread.notices.push(entry)
  thread.notices.sort((a, b) => a.at - b.at)
}

// The DGroup: every device that should be in every Send Group. A device counts only
// if it was added after its person was last removed.
export function enrolled(thread, key) {
  const device = thread.devices[key], person = thread.people[device?.author]
  return Boolean(device?.on && person?.on && device.at > person.off)
}
export const devicesOf = (thread) =>
  Object.keys(thread.devices).filter((key) => enrolled(thread, key)).map((key) => ({ key, author: thread.devices[key].author }))
// Someone chose to remove this device. It is not added back without asking.
export function refused(thread, key) {
  const device = thread.devices[key]
  return Boolean(device && !device.on && !device.void && device.at > (thread.people[device.author]?.off || 0))
}

// Only the owner's identity admits and removes people. Everyone adds and removes
// their own devices, and can take themselves out. `trusted` is one of my own devices.
function mergePeople(thread, sender, people, trusted, id) {
  for (const [author, next] of Object.entries(people)) {
    if (!publicKey.test(author) || author === thread.owner || !next || !validTime(next.at)) continue
    if (!trusted && sender !== thread.owner && !(sender === author && next.on === false && next.left)) continue
    const off = Math.max(thread.people[author]?.off || 0, validTime(next.off) ? next.off : 0, next.on ? 0 : next.at)
    const before = thread.people[author]
    // At the same instant, removal wins.
    if (before && (next.at < before.at || (next.at === before.at && (next.on || !before.on)))) {
      before.off = off
      continue
    }
    thread.people[author] = { on: next.on === true, at: next.at, off, ...(next.left && !next.on ? { left: true } : {}) }
    if (Boolean(before?.on) === (next.on === true)) continue
    if (!next.on) delete thread.joined[author]
    if (id) notice(thread, { id, type: next.on ? 'added' : next.left ? 'left' : 'removed', author, at: next.at })
  }
  thread.roles = Object.fromEntries(Object.keys(thread.people)
    .filter((author) => author !== thread.owner && thread.people[author].on).map((author) => [author, 'member']))
}
function mergeDevices(thread, sender, devices, trusted) {
  for (const [key, next] of Object.entries(devices)) {
    if (!publicKey.test(key) || !next || !publicKey.test(next.author) || !validTime(next.at)) continue
    const authority = trusted || sender === thread.owner
    if (!authority && next.author !== sender) continue
    const before = thread.devices[key]
    // The caller checked that an offer proves whose key this is. Without one, only
    // an authority may introduce a key.
    if (before ? before.author !== next.author : !next.offer && (next.on || !authority)) continue
    const device = before || { author: next.author, on: false, at: 0, fresh: 0 }
    if (next.at > device.at || (next.at === device.at && !next.on)) {
      device.on = next.on === true
      device.at = next.at
      if (next.void && !next.on) device.void = true
      else delete device.void
      if (!next.on && next.void && next.retired && sender === next.author) device.retired = true
      else delete device.retired
      if (!next.on && next.suspended && sender === next.author) device.suspended = true
      else delete device.suspended
    }
    if (next.offer && validTime(next.fresh) && next.fresh > device.fresh) {
      device.offer = next.offer
      device.fresh = next.fresh
    }
    if (sender === next.author || sender === thread.owner) updateDeviceName(device, next.name, next.named)
    thread.devices[key] = device
  }
}

// Messages written before the other person can be invited. Only my own devices hear
// of them. Whichever device gets through sends them, so each has a key that stays
// the same however many devices do.
export const privateMessageLimit = 16000
const validMessage = (text) => typeof text === 'string' && text.length <= privateMessageLimit && Boolean(text.trim())
const queueKey = /^[a-f0-9]{64}$/
const isPrivateRevisionId = id => typeof id === 'string' && queueKey.test(id)
export const privatePublicationTypes = ['publication-proposal', 'publication-signoff', 'publication-complete']

function rememberPublicationEvent(thread, { author, key }, event, id) {
  const { type, target, version, head, grant, writers, credits, proposal, approved, post, at } = event
  if (!isPrivateRevisionId(target)) return false
  let fields
  if (type === 'publication-proposal') {
    if (!isPrivateRevisionId(version) || !isPrivateRevisionId(head) || (grant !== undefined && !isPrivateRevisionId(grant)) ||
        !validWriters(writers, author) ||
        !validPublicationCredits(credits, author) || credits.some(credit => !writers.includes(credit.author))) return false
    fields = { version, head, grant, writers, credits }
  } else {
    if (!isPrivateRevisionId(proposal)) return false
    if (type === 'publication-signoff' && typeof approved === 'boolean') fields = { proposal, approved }
    else if (type === 'publication-complete' && isMessageHash(post)) fields = { proposal, post }
    else return false
  }
  const events = ((thread.publications ||= {})[target] ||= [])
  if (events.some(row => row.id === id)) return false
  events.push({ id, type, author, key, at, ...fields })
  return true
}

const asRevision = ({ id, author, at, text, target, editBase, writerGrant, writers }) => ({
  id, author, timestamp: at ?? 0,
  parsed: { body: text, edit: target, editBase, writerGrant, writers },
})

export function privateWriters(thread, message) {
  return [...new Set(devicesOf(thread).map(device => device.author))].filter(author =>
    author !== message.author && (thread.draftWorkspace && message.author === thread.owner || thread.people[author].at <= (message.at ?? Infinity)))
}

export function privateDocument(thread, message) {
  const revisions = (thread.revisions?.[message.id] || []).map(asRevision)
  // A late invite starts at the owner's grant. Other devices retain the full
  // ancestry and evaluate the same grant against the actual prior revision.
  const baseline = revisions.find(row => row.id === message.draftBaseline)
  if (baseline) {
    baseline.parsed.editBase = message.id
    baseline.parsed.writerGrant = undefined
  }
  const document = documentRevisions(asRevision(message), revisions, isPrivateRevisionId)
  if (!baseline) return document
  const inherited = message.draftContributors || []
  const parent = new Map(document.versions.map(row => [row.id, row.parsed.editBase]))
  const contributorsFor = (version = document.current?.id || message.id) => {
    const contributors = document.contributorsFor(version)
    for (let ancestor = version; ancestor && ancestor !== message.id; ancestor = parent.get(ancestor)) {
      if (ancestor === baseline.id) return [...new Set([...inherited, ...contributors])]
    }
    return version === message.id ? inherited : contributors
  }
  return { ...document, contributors: contributorsFor(), contributorsFor }
}

export function canSendPrivateRevision(thread, author, event) {
  if (event.type === 'message' && event.writers !== undefined) {
    return validWriters(event.writers, author) && event.writers.every(key => privateWriters(thread, { author }).includes(key))
  }
  if (event.type !== 'message-revision') return true
  const message = thread.messages.find(row => row.id === event.target)
  if (!message) return false
  const { policy, current, versions } = privateDocument(thread, message)
  if (!canEditDocument(message, policy, author) || event.writerGrant !== policy?.id) return false
  if (author !== message.author && !privateWriters(thread, message).includes(author)) return false
  if (event.writers !== undefined) {
    return author === message.author && event.editBase === (current?.id || message.id) &&
      validWriters(event.writers, author) && event.writers.every(key => privateWriters(thread, message).includes(key))
  }
  return event.editBase === message.id || versions.some(row => row.id === event.editBase)
}

export const queuedIn = (thread) =>
  Object.entries(thread.queued).map(([key, item]) => ({ key, ...item })).sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))
function queue(thread, key, { text, reply, at }) {
  if (!queueKey.test(key) || thread.unqueued[key] || !validTime(at)) return
  if (!validMessage(text)) return
  thread.queued[key] = { text, reply: typeof reply === 'string' ? reply : null, at }
}
function unqueue(thread, key) {
  if (!queueKey.test(key)) return
  thread.unqueued[key] = true
  delete thread.queued[key]
}

// Bounded transcript batches for approved sibling sync and owner invitations.
// Each transport authenticates its sender before merging.
const deviceHash = /^[a-f0-9]{64}$/
const noticeTypes = ['added', 'left', 'removed', 'joined', 'title', 'here', 'returned', 'device']
function validHistoryMessage(m) {
  return m && isPrivateRevisionId(m.id) && publicKey.test(m.author) && validTime(m.at) &&
    (m.media === undefined ? validMessage(m.text)
      : typeof m.text === 'string' && m.text.length <= privateMessageLimit && validPrivateMedia(m.media)) &&
    (m.reply === null || m.reply === undefined || isPrivateRevisionId(m.reply)) &&
    (m.writers === undefined || validWriters(m.writers, m.author)) &&
    (m.draftBaseline === undefined || isPrivateRevisionId(m.draftBaseline)) &&
    (m.draftContributors === undefined || validWriters(m.draftContributors, m.author))
}
const cleanHistoryMessage = (m) => ({
  id: m.id, author: m.author, text: m.text, at: m.at, reply: m.reply || null,
  ...(m.media && { media: m.media }),
  ...(m.forwarded && { forwarded: true }), ...(m.writers?.length && { writers: m.writers }),
  ...(m.draftBaseline && { draftBaseline: m.draftBaseline, draftContributors: m.draftContributors || [] }),
})
function validHistoryRevision(r) {
  return r && isPrivateRevisionId(r.id) && isPrivateRevisionId(r.target) && isPrivateRevisionId(r.editBase) &&
    publicKey.test(r.author) && validTime(r.at) && validMessage(r.text) &&
    (r.writerGrant === undefined || isPrivateRevisionId(r.writerGrant)) &&
    (r.writers === undefined || validWriters(r.writers, r.author))
}
const cleanHistoryRevision = (r) => ({
  id: r.id, author: r.author, at: r.at, target: r.target, editBase: r.editBase, text: r.text,
  ...(r.writerGrant && { writerGrant: r.writerGrant }), ...(r.writers && { writers: r.writers }),
})
export function mergeHistory(thread, entry, forwarded = false) {
  let changed = false
  const known = new Map(thread.messages.map((m) => [m.id, m]))
  for (const m of entry.messages || []) {
    if (!validHistoryMessage(m)) continue
    const previous = known.get(m.id)
    // An earlier grant may have supplied just a placeholder for this root.
    if (previous && !(previous.draftBaseline && !m.draftBaseline && previous.author === m.author)) continue
    const message = cleanHistoryMessage(m)
    if (forwarded) message.forwarded = true
    if (previous) thread.messages[thread.messages.indexOf(previous)] = message
    else thread.messages.push(message)
    known.set(m.id, message)
    changed = true
  }
  for (const [target, rows] of Object.entries(entry.revisions || {})) {
    if (!isPrivateRevisionId(target) || !Array.isArray(rows)) continue
    const revisions = ((thread.revisions ||= {})[target] ||= [])
    for (const r of rows) if (validHistoryRevision(r) && r.target === target && !revisions.some((row) => row.id === r.id)) {
      revisions.push(cleanHistoryRevision(r))
      changed = true
    }
  }
  for (const r of entry.reactions || []) {
    if (!r || !isPrivateRevisionId(r.id) || !isPrivateRevisionId(r.target) || !publicKey.test(r.author) ||
        !validTime(r.at) || !validEmoji(r.emoji)) continue
    const same = row => row.author === r.author && row.target === r.target && row.emoji === r.emoji
    const removed = thread.unreacted?.[JSON.stringify([r.target, r.author, r.emoji])] || 0
    if (r.at > removed && !thread.reactions.some(row => row.id === r.id || (same(row) && row.at >= r.at))) {
      thread.reactions = thread.reactions.filter(row => !same(row))
      thread.reactions.push({ id: r.id, target: r.target, author: r.author, emoji: r.emoji, at: r.at })
      changed = true
    }
  }
  for (const n of entry.notices || []) {
    if (!n || typeof n.id !== 'string' || n.id.length > 80 || !noticeTypes.includes(n.type) ||
        !publicKey.test(n.author) || !validTime(n.at)) continue
    if (!thread.notices.some((row) => row.id === n.id && row.type === n.type)) {
      thread.notices.push({ id: n.id, type: n.type, author: n.author, at: n.at,
        ...(typeof n.text === 'string' && n.text.length <= 80 && { text: n.text }) })
      changed = true
    }
  }
  if (changed) {
    thread.messages.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    thread.messages.forEach((m, index) => { m.n = index + 1 })
    thread.count = thread.messages.length
    thread.reactions.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    thread.notices.sort((a, b) => a.at - b.at)
  }
  return changed
}
export function historyBatches(thread) {
  const items = [
    ...thread.messages.map((m) => ({ messages: [cleanHistoryMessage(m)] })),
    ...Object.entries(thread.revisions || {}).flatMap(([target, rows]) =>
      rows.map((r) => ({ revisions: { [target]: [cleanHistoryRevision(r)] } }))),
    ...thread.reactions.map((r) => ({ reactions: [{ id: r.id, target: r.target, author: r.author, emoji: r.emoji, at: r.at }] })),
    ...thread.notices.map((n) => ({ notices: [n] })),
  ]
  const batches = []
  let batch = { messages: [], revisions: {}, reactions: [], notices: [] }, size = 0, count = 0
  for (const item of items) {
    const bytes = JSON.stringify(item).length
    if (size && (size + bytes > 49152 || count === 200)) {
      batches.push(batch)
      batch = { messages: [], revisions: {}, reactions: [], notices: [] }
      size = 0
      count = 0
    }
    size += bytes
    count++
    if (item.messages) batch.messages.push(...item.messages)
    if (item.reactions) batch.reactions.push(...item.reactions)
    if (item.notices) batch.notices.push(...item.notices)
    for (const [target, rows] of Object.entries(item.revisions || {}))
      (batch.revisions[target] ||= []).push(...rows)
  }
  if (size) batches.push(batch)
  return batches
}
function mergeAuthorized(thread, authorized) {
  thread.authorized ??= {}
  for (const [device, next] of Object.entries(authorized || {})) {
    if (!deviceHash.test(device) || !next || typeof next.on !== 'boolean' || !validTime(next.at)) continue
    if (next.at > (thread.authorized[device]?.at || 0)) thread.authorized[device] = { on: next.on, at: next.at }
  }
}

// `from` is { author, key, trusted, first }. The sender is whoever owns the Send Group.
export function applyEvent(thread, from, event, id) {
  const { author } = from
  if (!event || typeof event !== 'object' || !validTime(event.at)) return false
  if (!thread.people[author]?.on && !from.first) return false
  const { at } = event
  if (thread.historyInbox) {
    if (!from.trusted || author !== thread.owner) return false
    if (event.type === 'history-batch' || event.type === 'history-ack') {
      if (!enrolled(thread, from.key) || !deviceHash.test(event.batch)) return false
      if (event.type === 'history-batch' &&
          (!deviceHash.test(event.thread) ||
           ![event.messages, event.reactions, event.notices, ...Object.values(event.revisions || {})]
             .every(rows => Array.isArray(rows) && rows.length <= 200))) return false
      if (from.historyPeer === from.key) {
        if (event.type === 'history-batch') thread.historyInbox[event.batch] = event
        else thread.historyAcks[event.batch] = at
      }
      return true
    }
    if (!['state', 'update', 'device-name'].includes(event.type)) return false
  }
  if (thread.activity) {
    if (!from.trusted || author !== thread.owner) return false
    if (event.type === 'draft-part') {
      if (!enrolled(thread, from.key) || !validDraftPart(event.part)) return false
      thread.draftParts ??= {}
      thread.draftParts[draftPartKey(event.part)] ??= event.part
      return true
    }
    if (event.type === 'draft') {
      const entry = event.entry
      if (!enrolled(thread, from.key) || !validDraft(entry) || entry.key.split(':')[1] !== author) return false
      thread.drafts ??= {}
      if (newerDraft(entry, thread.drafts[entry.key])) thread.drafts[entry.key] = entry
      return true
    }
    if (event.type === 'activity') {
      if (!enrolled(thread, from.key) || !validActivityEntries(event.entries)) return false
      mergeActivityEntries(thread.activity, event.entries)
      return true
    }
    if (event.type === 'device-auth') {
      if (!enrolled(thread, from.key) || !deviceHash.test(event.device) || typeof event.on !== 'boolean') return false
      mergeAuthorized(thread, { [event.device]: { on: event.on, at } })
      return true
    }
    if (!['state', 'update', 'device-name', 'joined'].includes(event.type)) return false
    if (event.type === 'state' && (
      Object.keys(event.people || {}).some(key => key !== author) ||
      Object.values(event.devices || {}).some(device => device?.author !== author)
    )) return false
  }
  if (privatePublicationTypes.includes(event.type)) {
    const accepted = rememberPublicationEvent(thread, from, event, id)
    if (accepted && event.type === 'publication-complete' && thread.draftWorkspace &&
        author === thread.owner && thread.messages.find(message => message.author === author)?.id === event.target) {
      thread.draftClosed = true
    }
    return accepted
  }
  if (event.type === 'device-name') {
    const device = thread.devices[from.key]
    if (device?.author !== author || !enrolled(thread, from.key) || !validDeviceName(event.name)) return false
    updateDeviceName(device, event.name, at)
    return true
  }
  if (event.type === 'state') {
    if (thread.activity && from.trusted) mergeAuthorized(thread, event.authorized)
    if (event.people && typeof event.people === 'object') mergePeople(thread, author, event.people, from.trusted, from.first ? null : id)
    if (event.devices && typeof event.devices === 'object') mergeDevices(thread, author, event.devices, from.trusted)
    if (event.draftWorkspace === true && author === thread.owner) {
      thread.draftWorkspace = true
      thread.isGroup = true
    }
    if (event.draftClosed === true && author === thread.owner && thread.draftWorkspace) thread.draftClosed = true
    const { title, draftTitle } = event
    if (thread.draftWorkspace && author === thread.owner && typeof draftTitle?.text === 'string' &&
        draftTitle.text.length <= 80 && validTime(draftTitle.at) && draftTitle.at > (thread.draftTitle?.at || 0)) {
      thread.draftTitle = { text: draftTitle.text.trim(), at: draftTitle.at }
    }
    if (title && (author === thread.owner || from.trusted) && typeof title.text === 'string' && title.text.length <= 80 && validTime(title.at)) {
      // Also marks the thread as a group, whose membership can grow in place.
      const text = title.text.trim()
      if (title.at > (thread.titled || 0)) {
        if (!from.first && text && text !== thread.title) notice(thread, { id, type: 'title', text, at: title.at })
        thread.title = text
        thread.titled = title.at
      }
      thread.isGroup = true
    }
    if (from.trusted) {
      if (event.awaiting && publicKey.test(event.awaiting.author)) thread.awaiting = event.awaiting
      for (const key of Object.keys(event.unqueued || {})) unqueue(thread, key)
      for (const [key, item] of Object.entries(event.queued || {})) queue(thread, key, item)
    }
    return true
  }
  if (event.type === 'update') {
    mergeDevices(thread, author, { [from.key]: { ...thread.devices[from.key], offer: event.offer, fresh: at } }, false)
    return true
  }
  if (event.type === 'queue' || event.type === 'unqueue') {
    if (!from.trusted || !queueKey.test(event.key)) return false
    if (event.type === 'queue' && (event.media !== undefined || !validMessage(event.text))) return false
    if (event.type === 'queue') queue(thread, event.key, event)
    else unqueue(thread, event.key)
    return true
  }
  if (event.type === 'message') {
    const { text, media } = event
    if (media === undefined ? !validMessage(text)
      : thread.draftWorkspace || typeof text !== 'string' || text.length > privateMessageLimit || !validPrivateMedia(media)) return false
    if (event.writers !== undefined && !validWriters(event.writers, author)) return false
    if (from.trusted && event.key) unqueue(thread, event.key)
    const existing = thread.messages.find(message => message.id === id)
    if (existing && !existing.draftBaseline) return false
    if (existing) thread.messages = thread.messages.filter(message => message !== existing)
    thread.messages.push({ id, author, text, ...(media && { media }), ...(event.writers?.length && { writers: event.writers }), reply: typeof event.reply === 'string' ? event.reply : null, at, n: ++thread.count })
    thread.messages.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  } else if (event.type === 'message-revision') {
    const { editBase, writerGrant } = event
    const { target, text, writers, draftBaseline, draftContributors } = event
    if (!isPrivateRevisionId(target) || !isPrivateRevisionId(editBase) ||
      (writerGrant !== undefined && !isPrivateRevisionId(writerGrant)) || !validMessage(text) ||
      (writers !== undefined && !validWriters(writers, author))) return false
    // The original and its revisions can arrive from different send groups.
    const revisions = ((thread.revisions ||= {})[target] ||= [])
    if (revisions.some(row => row.id === id)) return false
    if (draftBaseline !== undefined) {
      if (!thread.draftWorkspace || author !== thread.owner || !writers || !validTime(draftBaseline) ||
          draftBaseline > at || !validWriters(draftContributors, author)) return false
      const earliest = thread.draftBaselineAt
      thread.draftBaselineAt = earliest ? Math.min(earliest, at) : at
      if (!thread.messages.some(message => message.id === target)) {
        thread.messages.push({ id: target, author, at: draftBaseline, text, reply: null, draftBaseline: id, draftContributors, n: ++thread.count })
        thread.messages.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
      }
    }
    revisions.push({ id, author, at, target, editBase, writerGrant, text, writers })
  } else if (event.type === 'reaction') {
    // Its message may still be on the way from another Send Group.
    const { target, emoji, active } = event
    if (!validEmoji(emoji) || typeof active !== 'boolean' || typeof target !== 'string' || target.length !== 64) return false
    const same = (item) => item.target === target && item.author === author && item.emoji === emoji
    const slot = JSON.stringify([target, author, emoji])
    const before = Math.max(thread.reactions.find(same)?.at || 0, thread.unreacted[slot] || 0)
    if (at > before) {
      thread.reactions = thread.reactions.filter((item) => !same(item))
      delete thread.unreacted[slot]
      if (active) thread.reactions.push({ id, target, author, emoji, at })
      else thread.unreacted[slot] = at
      thread.reactions.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    }
  } else if (event.type !== 'joined') return false
  // Anything a member says proves they joined.
  if (author !== thread.owner && !thread.joined[author]) {
    thread.joined[author] = at
    if (event.type === 'joined') notice(thread, { id, type: 'joined', author, at })
  }
  return true
}

// History is delivered separately from membership, never broadcast here.
export function snapshot(thread) {
  return {
    type: 'state',
    ...(thread.activity && { authorized: thread.authorized || {} }),
    ...(thread.draftWorkspace && { draftWorkspace: true, draftClosed: Boolean(thread.draftClosed) }), people: thread.people,
    devices: Object.fromEntries(Object.entries(thread.devices).map(([key, { offer, ...device }]) =>
      [key, enrolled(thread, key) ? { ...device, offer } : device])),
    ...(thread.draftWorkspace && thread.draftTitle && { draftTitle: thread.draftTitle }),
    ...(thread.isGroup && !thread.draftWorkspace ? { title: { text: thread.title || '', at: thread.titled } } : {}),
    // Only while nobody but me is here to read it.
    ...(Object.keys(thread.roles).length ? {} : { awaiting: thread.awaiting, queued: thread.queued, unqueued: thread.unqueued }),
  }
}
