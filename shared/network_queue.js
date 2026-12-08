const SEND_DELAY_MS = 100
const HASH_RETRY_MS = 800
const HASH_QUEUE_COOLDOWN_MS = 30000
// A hash request that stays queued this long without a ready transport is
// treated as failed so the UI can offer retry instead of spinning forever.
const QUEUED_TIMEOUT_MS = 45000
const MAX_QUEUE_ITEMS = 1800

const PRIORITY_ORDER = ['high', 'normal', 'low']
const PRIORITY_RANK = { high: 3, normal: 2, low: 1 }

const queues = {
  high: [],
  normal: [],
  low: []
}

const pending = new Map()
const hashCooldown = new Map()
let drainTimer = null
let draining = false
let paused = false
const hashTargets = ['http', 'ws', 'gossip']
const transportQuality = new Map()
let nextHashTarget = 'ws'

const senders = {
  ws: null,
  hasWs: null,
  gossip: null,
  hasGossip: null
}
const queueListeners = new Set()
const hashRequests = new Map()
const hashListeners = new Map()
const publishHashState = (hash, state) => {
  hashListeners.get(hash)?.forEach(listener => {
    try { listener({ state }) } catch (err) { console.warn('hash status listener failed', err) }
  })
}
export const subscribeHashRequest = (hash, listener) => {
  if (!hashListeners.has(hash)) hashListeners.set(hash, new Set())
  hashListeners.get(hash).add(listener)
  listener({ state: hashRequests.get(hash)?.state || 'idle' })
  return () => {
    const listeners = hashListeners.get(hash)
    listeners?.delete(listener)
    if (!listeners?.size) hashListeners.delete(hash)
  }
}
function recordOutcome(target, score) {
  const previous = transportQuality.get(target) ?? 0.5
  transportQuality.set(target, previous * 0.8 + score * 0.2)
}
export const completeHashRequest = (hash, source) => {
  const item = pending.get(hash)
  if (source && source !== 'local' && item?.sentAt[source]) {
    recordOutcome(source, 0.65 + 0.35 / (1 + (Date.now() - item.sentAt[source]) / HASH_RETRY_MS))
    for (const target of hashTargets) {
      if (target !== source && item.sentAt[target] && Date.now() - item.sentAt[target] >= HASH_RETRY_MS) {
        recordOutcome(target, 0)
      }
    }
  }
  clearTimeout(hashRequests.get(hash)?.timer)
  hashRequests.delete(hash)
  noteReceived(hash)
  publishHashState(hash, 'received')
}
const abandonHashRequest = hash => {
  clearTimeout(hashRequests.get(hash)?.timer)
  hashRequests.delete(hash)
  publishHashState(hash, 'idle')
}
const trackHashRequest = (hash, state) => {
  const previous = hashRequests.get(hash)
  clearTimeout(previous?.timer)
  const request = { state }
  hashRequests.set(hash, request)
  if (state === 'requested') request.timer = setTimeout(() => {
    hashRequests.delete(hash)
    const item = pending.get(hash)
    if (item) {
      for (const target of hashTargets) if (item.sentAt[target]) recordOutcome(target, 0)
      noteReceived(hash)
    }
    publishHashState(hash, 'idle')
    notifyQueueListeners()
  }, 15000)
  if (state === 'queued') request.timer = setTimeout(() => {
    const current = hashRequests.get(hash)
    if (!current || current.state !== 'queued') return
    hashRequests.delete(hash)
    const item = pending.get(hash)
    if (item) { pending.delete(hash); removeFromQueue(queues[item.priority], item) }
    publishHashState(hash, 'idle')
    notifyQueueListeners()
  }, QUEUED_TIMEOUT_MS)
  publishHashState(hash, state)
}

const normalizePriority = (priority) => {
  if (priority === 'high' || priority === 'normal' || priority === 'low') { return priority }
  return 'normal'
}

const totalQueueSize = () => queues.high.length + queues.normal.length + queues.low.length

const getKey = (msg) => (typeof msg === 'string' ? msg : null)

const isHash = (msg) => typeof msg === 'string' && msg.length === 44

const flipTarget = (target) => (target === 'ws' ? 'gossip' : 'ws')

const removeFromQueue = (queue, item) => {
  const idx = queue.indexOf(item)
  if (idx >= 0) {
    queue.splice(idx, 1)
    return true
  }
  return false
}

const promoteItem = (item, nextPriority) => {
  const current = item.priority
  if (PRIORITY_RANK[nextPriority] <= PRIORITY_RANK[current]) { return }
  removeFromQueue(queues[current], item)
  item.priority = nextPriority
  queues[nextPriority].push(item)
}

const trimOverflow = () => {
  while (totalQueueSize() > MAX_QUEUE_ITEMS) {
    const low = queues.low.shift()
    if (low) {
      if (low.key) { low.abortHttp?.abort(); pending.delete(low.key); abandonHashRequest(low.key) }
      continue
    }
    const normal = queues.normal.shift()
    if (normal) {
      if (normal.key) { normal.abortHttp?.abort(); pending.delete(normal.key); abandonHashRequest(normal.key) }
      continue
    }
    // Never drop high-priority traffic automatically unless the queue is only high.
    const high = queues.high.shift()
    if (!high) { break }
    if (high.key) { high.abortHttp?.abort(); pending.delete(high.key); abandonHashRequest(high.key) }
  }
}

export const registerNetworkSenders = (config = {}) => {
  if (config.sendWs) { senders.ws = config.sendWs }
  if (config.sendWsHash) { senders.wsHash = config.sendWsHash }
  if (config.hasWs) { senders.hasWs = config.hasWs }
  if (config.sendGossip) { senders.gossip = config.sendGossip }
  if (config.hasGossip) { senders.hasGossip = config.hasGossip }
  notifyQueueListeners()
}

const isTargetReady = (target) => {
  if (target === 'ws') { return senders.hasWs?.() }
  if (target === 'gossip') { return senders.hasGossip?.() }
  return false
}

const sendToTarget = (target, msg) => {
  if (target === 'ws') { senders.ws?.(msg) }
  if (target === 'gossip') { senders.gossip?.(msg) }
}

const queueSnapshot = () => ({
  total: totalQueueSize(),
  high: queues.high.length,
  normal: queues.normal.length,
  low: queues.low.length,
  draining,
  paused,
  wsReady: Boolean(isTargetReady('ws')),
  gossipReady: Boolean(isTargetReady('gossip'))
})

const notifyQueueListeners = () => {
  const state = queueSnapshot()
  queueListeners.forEach((listener) => {
    try {
      listener(state)
    } catch (err) {
      console.warn('queue status listener failed', err)
    }
  })
}

const removeItem = (item, lane, index) => {
  if (item.key) { pending.delete(item.key) }
  queues[lane].splice(index, 1)
  notifyQueueListeners()
}

const pickHashTarget = item => {
  if (item.requestLocal && !item.sent.local) return 'local'
  if (item.localPending) return null
  if (item.lastAttempt && Date.now() - item.lastAttempt < HASH_RETRY_MS) return null
  const order = item.requestHttp
    ? ['http', nextHashTarget, flipTarget(nextHashTarget)]
    : [nextHashTarget, flipTarget(nextHashTarget)]
  const ready = order.filter(target => target === 'http' ? !item.sent.http : isTargetReady(target))
  const untried = ready.filter(target => !item.sent[target])
  if (untried.length) {
    return untried.reduce((best, target) =>
      (transportQuality.get(target) ?? 0.5) > (transportQuality.get(best) ?? 0.5) ? target : best)
  }
  return ready.find(target => target !== 'http' && item.sent[target] < 3) ?? null
}

const trySendItem = (item, lane, index) => {
  if (item.kind === 'hash') {
    const target = pickHashTarget(item)
    if (!target) return false
    const first = !Object.keys(item.sentAt).length
    item.lastAttempt = Date.now()
    item.sent[target] = (item.sent[target] || 0) + 1
    item.sentAt[target] = item.lastAttempt
    if (first) trackHashRequest(item.msg, 'requested')
    if (first && (target === 'ws' || target === 'gossip')) nextHashTarget = flipTarget(target)
    if (target === 'http' || target === 'local') {
      const controller = new AbortController()
      item.abortHttp = controller
      const local = target === 'local'
      item.localPending = local
      const request = local ? item.requestLocal : item.requestHttp
      Promise.resolve().then(() => request(item.msg, controller.signal)).catch(() => false).then(found => {
        if (controller.signal.aborted || pending.get(item.key) !== item) return
        if (local) {
          item.localPending = false
          item.lastAttempt = null
        } else if (!found) recordOutcome('http', 0)
      })
    } else {
      const sendHash = target === 'ws' && senders.wsHash
      if (sendHash) void sendHash(item.msg).catch(() => {})
      else sendToTarget(target, item.msg)
    }
    return true
  }

  const wsReady = !item.sent.ws && isTargetReady('ws')
  const gossipReady = !item.sent.gossip && isTargetReady('gossip')
  if (!wsReady && !gossipReady) { return false }
  if (wsReady) {
    sendToTarget('ws', item.msg)
    item.sent.ws = true
  }
  if (gossipReady) {
    sendToTarget('gossip', item.msg)
    item.sent.gossip = true
  }
  if (item.sent.ws && item.sent.gossip) {
    removeItem(item, lane, index)
  }
  return true
}

const drainQueue = () => {
  drainTimer = null
  if (paused) return
  if (draining) {
    drainTimer = setTimeout(drainQueue, SEND_DELAY_MS)
    return
  }
  draining = true
  try {
    let sent = false
    for (const lane of PRIORITY_ORDER) {
      const queue = queues[lane]
      for (let i = 0; i < queue.length; i += 1) {
        if (trySendItem(queue[i], lane, i)) {
          sent = true
          break
        }
      }
      if (sent) { break }
    }
  } finally {
    draining = false
  }
  if (totalQueueSize() > 0) {
    drainTimer = setTimeout(drainQueue, SEND_DELAY_MS)
  }
  notifyQueueListeners()
}

export const queueSend = (msg, options = {}) => {
  const priority = normalizePriority(options.priority)
  const key = getKey(msg)
  if (key && pending.has(key)) {
    const existing = pending.get(key)
    promoteItem(existing, priority)
    if (options.requestLocal) existing.requestLocal ||= options.requestLocal
    if (options.requestHttp) existing.requestHttp ||= options.requestHttp
    if (!paused && !drainTimer) { drainTimer = setTimeout(drainQueue, 0) }
    notifyQueueListeners()
    return false
  }
  if (isHash(msg)) {
    const now = Date.now()
    const last = hashCooldown.get(msg) || 0
    if (!options.retry && now - last < HASH_QUEUE_COOLDOWN_MS) { return false }
    hashCooldown.set(msg, now)
  }

  const item = {
    msg,
    key,
    priority,
    kind: isHash(msg) ? 'hash' : 'blob',
    sent: { ws: false, gossip: false },
    sentAt: {},
    requestHttp: options.requestHttp,
    requestLocal: options.requestLocal,
    lastAttempt: null
  }
  if (item.kind === 'hash') trackHashRequest(msg, 'queued')
  queues[priority].push(item)
  if (key) { pending.set(key, item) }
  trimOverflow()
  if (!paused && !drainTimer) { drainTimer = setTimeout(drainQueue, 0) }
  notifyQueueListeners()
  return true
}

export const noteReceived = (msg) => {
  const key = getKey(msg)
  if (!key) { return }
  const item = pending.get(key)
  if (!item) { return }
  pending.delete(key)
  item.abortHttp?.abort()
  removeFromQueue(queues[item.priority], item)
  notifyQueueListeners()
}

export const getQueueSize = () => totalQueueSize()
export const getQueueStatusSnapshot = () => queueSnapshot()
export const subscribeQueueStatus = (listener) => {
  queueListeners.add(listener)
  listener(queueSnapshot())
  return () => {
    queueListeners.delete(listener)
  }
}

export const clearQueue = () => {
  queues.high.length = 0
  queues.normal.length = 0
  queues.low.length = 0
  for (const [hash, request] of hashRequests) { clearTimeout(request.timer); publishHashState(hash, 'idle') }
  hashRequests.clear()
  for (const item of pending.values()) item.abortHttp?.abort()
  pending.clear()
  hashCooldown.clear()
  transportQuality.clear()
  nextHashTarget = 'ws'
  if (drainTimer) {
    clearTimeout(drainTimer)
    drainTimer = null
  }
  draining = false
  notifyQueueListeners()
}

// Suspend delivery without discarding exact queued bytes or publication state.
// Publish tracked hash requests as 'paused' while suspended so the UI shows
// "waiting for connection" instead of "waiting to request".
export const pauseQueue = () => {
  paused = true
  clearTimeout(drainTimer)
  drainTimer = null
  for (const item of pending.values()) item.abortHttp?.abort()
  for (const [hash, request] of hashRequests) {
    clearTimeout(request.timer)
    request.timer = null
    if (request.state !== 'paused') request.pausedFrom = request.state
    request.state = 'paused'
    publishHashState(hash, 'paused')
  }
}
export const resumeQueue = () => {
  if (!paused) {
    if (!drainTimer && totalQueueSize()) drainTimer = setTimeout(drainQueue, 0)
    notifyQueueListeners()
    return
  }
  paused = false
  for (const item of pending.values()) {
    item.sent = { ws: false, gossip: false }
    item.sentAt = {}
    item.lastAttempt = null
    item.localPending = false
    item.abortHttp?.abort()
  }
  for (const hash of hashRequests.keys()) {
    const request = hashRequests.get(hash)
    if (request?.state === 'paused') trackHashRequest(hash, request.pausedFrom || 'queued')
  }
  if (!drainTimer && totalQueueSize()) drainTimer = setTimeout(drainQueue, 0)
  notifyQueueListeners()
}
