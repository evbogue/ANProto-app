import { apds } from 'apds'
import { readRecordSyncPage } from './vendor/apds/record-sync.js'
import { deliverToRenderers } from './client/runtime/render-delivery.js'
import { noteReceived, registerNetworkSenders } from './network_queue.js'
import { getModerationState, isBlockedAuthor } from './moderation.js'
import { adaptiveConcurrency } from './adaptive_concurrency.js'
import { perfMeasure, perfStart, perfEnd } from './perf.js'

const pubs = new Set()
let generation = 0
let primaryRelay = null
const connections = new Map()
const HTTP_POLL_INTERVAL_MS = 5000
const WS_CONNECT_TIMEOUT_MS = 10000
const RECENT_LATEST_WINDOW_MS = 24 * 60 * 60 * 1000
const INCOMING_BATCH_CONCURRENCY = adaptiveConcurrency({ base: 6, min: 2, max: 10, type: 'network' })
const pollHistory = new Map()

let wsReadyResolver
const createWsReadyPromise = () => new Promise(resolve => {
  wsReadyResolver = resolve
})
export let wsReady = createWsReadyPromise()

const isWsOpen = (ws) => ws && ws.readyState === WebSocket.OPEN

const safeWsSend = (ws, msg) => {
  if (!isWsOpen(ws)) { return false }
  try {
    ws.send(msg)
    return true
  } catch (err) {
    console.warn('ws send failed', err)
    return false
  }
}

const deliverWs = (msg) => {
  pubs.forEach(pub => {
    const sent = safeWsSend(pub, msg)
    if (!sent && pub.readyState !== WebSocket.CONNECTING) {
      pubs.delete(pub)
    }
  })
}

const isHash = (msg) => typeof msg === 'string' && msg.length === 44
const parseOpenedTimestamp = (opened) => {
  if (typeof opened !== 'string' || opened.length < 13) { return 0 }
  const ts = Number.parseInt(opened.substring(0, 13), 10)
  return Number.isFinite(ts) ? ts : 0
}

const mapLimit = async (items, limit, worker) => {
  if (!Array.isArray(items) || !items.length) { return [] }
  const results = new Array(items.length)
  let cursor = 0
  const lanes = Math.max(1, Math.min(limit, items.length))
  const runLane = async () => {
    while (true) {
      const index = cursor
      if (index >= items.length) { return }
      cursor += 1
      results[index] = await worker(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: lanes }, () => runLane()))
  return results
}

const processIncomingBatch = async (messages, state) => {
  if (!Array.isArray(messages) || !messages.length) { return }
  const token = perfStart('net.batch.process')
  const seen = new Set()
  const deduped = messages.filter((msg) => {
    if (typeof msg !== 'string' || !msg.length) { return false }
    if (seen.has(msg)) { return false }
    seen.add(msg)
    return true
  })
  await mapLimit(deduped, INCOMING_BATCH_CONCURRENCY, async (msg) => {
    if (!state.abort.signal.aborted) await handleIncoming(msg, state)
  })
  perfEnd(token)
}

const handleIncoming = async (msg, state) => {
  const current = generation
  if (!isHash(msg)) noteReceived(msg)
  if (isHash(msg)) {
    const blob = await apds.get(msg)
    if (current !== generation || state?.abort.signal.aborted) return
    if (blob) {
      if (pubs.size) {
        deliverWs(blob)
      } else {
        await sendHttp(blob, state)
      }
    }
    return
  }
  if (state?.acceptBlob && !await state.acceptBlob(msg)) return
  const author = msg.substring(0, 44)
  if (await isBlockedAuthor(author) || state?.abort.signal.aborted) { return }
  await deliverToRenderers('shouldWe', msg)
  await apds.make(msg)
  await apds.add(msg)
  await deliverToRenderers('blob', msg, 'ws')
}

const toHttpBase = (wsUrl) => wsUrl.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:')
const pollHttpSince = async (state, cursor) => {
  try {
    const signal = AbortSignal.any([state.abort.signal, AbortSignal.timeout(10000)])
    const page = await readRecordSyncPage(async params => {
      const url = new URL('/records/sync', state.baseUrl)
      url.search = params
      const response = await perfMeasure('net.http.poll', () => fetch(url, { cache: 'no-store', signal, redirect: 'error' }))
      if (!response.ok) throw Error('Record sync unavailable')
      return response.json()
    }, cursor, { recent: state.history.startNow, hasRecord: async id => {
      const signature = await apds.get(id)
      if (!signature) return false
      const opened = await apds.open(signature).catch(() => null)
      return Boolean(opened && await apds.get(opened.slice(13)))
    } })
    // Same verified input and delivery path as live gossip.
    for (const record of page.records) {
      const opened = await apds.open(record.signature)
      if (!opened || await apds.hash(record.signature) !== record.id ||
          await apds.hash(record.content) !== opened.slice(13)) throw Error('Invalid record')
      await handleIncoming(record.content, state)
      await handleIncoming(record.signature, state)
      if (signal.aborted) return null
    }
    return page
  } catch {
    return null
  }
}

const pollHttp = async state => {
  const signal = state.abort.signal
  if (signal.aborted) return
  let delay = HTTP_POLL_INTERVAL_MS
  try {
    if (!state.catchUp && isWsOpen(state.socket)) {
      state.polling = 'Standby'
      return
    }
    const polled = await pollHttpSince(state, state.history.cursor)
    if (signal.aborted) return
    if (!polled) { state.polling = 'Unavailable'; return }
    if (signal.aborted) return
    state.polling = 'Active'
    state.history.lastPollAt = Date.now()
    if (polled.more) delay = state.catchUpDelay || 50
    state.history.cursor = polled.cursor
  } catch (error) {
    if (!signal.aborted) {
      state.polling = 'Unavailable'
      console.warn('APDS poll processing failed', error)
    }
  } finally {
    if (!signal.aborted) state.pollTimer = setTimeout(() => void pollHttp(state), delay)
  }
}

const sendHttp = async (msg, state = connections.get(primaryRelay)) => {
  if (!state || state.readOnly) return false
  const signal = state.abort.signal
  try {
    const response = await perfMeasure('net.http.send', () => fetch(new URL('/gossip', state.baseUrl), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), method: 'POST',
      headers: { 'Content-Type': 'text/plain' }, body: msg,
    }))
    if (!response.ok) return false
    const data = await response.json()
    if (!signal.aborted) await processIncomingBatch(data.messages, state)
    return !signal.aborted
  } catch (err) {
    if (!signal.aborted) console.warn('http gossip send failed', err)
    return false
  }
}

// Keep exact outgoing bytes until the relay accepts them. The network queue
// does not await its senders, so retries belong to each relay connection.
const flushHttp = async state => {
  if (state.sending || state.sendTimer !== null || state.abort.signal.aborted) return
  state.sending = true
  try {
    while (state.outbox.size && !state.abort.signal.aborted) {
      const msg = state.outbox.values().next().value
      if (!await sendHttp(msg, state)) break
      state.outbox.delete(msg)
    }
  } finally {
    state.sending = false
    if (state.outbox.size && !state.abort.signal.aborted) {
      state.sendTimer = setTimeout(() => {
        state.sendTimer = null
        void flushHttp(state)
      }, state.sendDelay)
      state.sendDelay = Math.min(state.sendDelay * 2, 60000)
    } else state.sendDelay = 1000
  }
}

export const getRelayStatus = (url = primaryRelay) => {
  const state = connections.get(url)
  return {
    enabled: !!state,
    connected: pubs.has(state?.socket),
    polling: state?.polling || 'Off',
    lastPollAt: pollHistory.get(url)?.lastPollAt ?? null,
  }
}

export const sendWs = async (msg) => {
  deliverWs(msg)
  await Promise.all([...connections.values()].filter(state => !state.readOnly && !isWsOpen(state.socket)).map(async state => {
    // Hash lookups are ephemeral; signed records and content need retry.
    if (isHash(msg)) return sendHttp(msg, state)
    state.outbox.add(msg)
    return flushHttp(state)
  }))
}

export const hasWs = () => [...connections.values()].some(state => !state.readOnly)

const lastHashRelay = new Map()
async function sendWsHash(hash) {
  const available = [...connections.values()].filter(state => !state.readOnly)
  if (!available.length) return
  const last = lastHashRelay.get(hash)
  const index = available.indexOf(last)
  const state = available[(index + 1) % available.length]
  lastHashRelay.delete(hash)
  lastHashRelay.set(hash, state)
  if (lastHashRelay.size > 1800) lastHashRelay.delete(lastHashRelay.keys().next().value)
  if (!safeWsSend(state.socket, hash)) await sendHttp(hash, state)
}

registerNetworkSenders({
  sendWs,
  sendWsHash,
  hasWs
})

export const makeWs = async (pub, { waitForReady = true, catchUp = false, catchUpDelay = 0, primary = false, readOnly = false, waitForInitialPoll = false, beforePoll, acceptBlob, startNow = false } = {}) => {
  if (connections.has(pub)) return waitForReady ? wsReady : undefined
  if (!readOnly && (primary || !primaryRelay)) primaryRelay = pub
  if (!pollHistory.has(pub)) pollHistory.set(pub, { cursor: null, startNow, lastPollAt: null })
  const state = {
    delayMs: 1000, timer: null, socket: null, abort: new AbortController(),
    baseUrl: toHttpBase(pub), catchUp, catchUpDelay, readOnly, acceptBlob, history: pollHistory.get(pub), polling: 'Waiting', pollTimer: null,
    outbox: new Set(), sending: false, sendTimer: null, sendDelay: 1000, connectTimer: null,
  }
  connections.set(pub, state)
  const active = () => connections.get(pub) === state

  const scheduleReconnect = () => {
    if (!active() || state.timer) return
    state.timer = setTimeout(() => {
      state.timer = null
      connectWs()
      state.delayMs = Math.min(state.delayMs * 2, 60000)
    }, state.delayMs)
  }

  const connectWs = () => {
    if (!active()) return
    let ws
    try { ws = new WebSocket(pub) }
    catch {
      scheduleReconnect()
      return
    }
    state.socket = ws
    state.connectTimer = setTimeout(() => {
      if (active() && state.socket === ws && ws.readyState === WebSocket.CONNECTING) ws.close()
    }, WS_CONNECT_TIMEOUT_MS)

    ws.onopen = async () => {
      clearTimeout(state.connectTimer)
      if (!active()) { ws.close(); return }
      pubs.add(ws)
      state.delayMs = 1000
      wsReadyResolver?.()
      const now = Date.now()
      let pubkeys = []
      try {
        const next = await apds.getPubkeys()
        pubkeys = Array.isArray(next) ? next : []
      } catch (err) {
        console.warn('getPubkeys failed', err)
      }
      const moderation = await getModerationState()
      const blocked = new Set(moderation.blockedAuthors || [])
      const announceable = pubkeys.filter(key => !blocked.has(key))
      await mapLimit(announceable, INCOMING_BATCH_CONCURRENCY, async key => {
        if (!active() || !safeWsSend(ws, key)) return
        const latest = await apds.getLatest(key)
        const openedTs = parseOpenedTimestamp(latest?.opened)
        if (active() && openedTs && now - openedTs <= RECENT_LATEST_WINDOW_MS && latest.sig) {
          safeWsSend(ws, latest.sig)
        }
      })
    }

    ws.onmessage = async event => {
      if (active()) await handleIncoming(event.data, state)
    }

    ws.onerror = () => {
      if (active()) ws.close()
    }

    ws.onclose = () => {
      clearTimeout(state.connectTimer)
      pubs.delete(ws)
      if (state.socket === ws) state.socket = null
      if (!pubs.size) wsReady = createWsReadyPromise()
      scheduleReconnect()
    }
  }

  const httpOnly = readOnly || /^https?:/.test(pub)
  try {
    if (!httpOnly) connectWs()
  } catch (error) {
    stopWs(pub)
    throw error
  }
  const initialPoll = beforePoll ? beforePoll.then(() => pollHttp(state)) : pollHttp(state)
  if (waitForInitialPoll) await initialPoll
  return waitForReady && !httpOnly ? wsReady : undefined
}

export const stopWs = pub => {
  const state = connections.get(pub)
  if (!state) return
  connections.delete(pub)
  state.abort.abort()
  clearTimeout(state.pollTimer)
  clearTimeout(state.timer)
  clearTimeout(state.sendTimer)
  clearTimeout(state.connectTimer)
  const ws = state.socket
  if (ws) {
    pubs.delete(ws)
    ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
    ws.close()
  }
  if (!pubs.size) wsReady = createWsReadyPromise()
  if (primaryRelay === pub) primaryRelay = [...connections].find(([, entry]) => !entry.readOnly)?.[0] ?? null
}

export const stopNetwork = () => {
  generation += 1
  primaryRelay = null
  pollHistory.clear()
  for (const pub of connections.keys()) stopWs(pub)
  wsReady = createWsReadyPromise()
}
