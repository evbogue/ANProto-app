import { chan, getPeers, hasRoom, makeRoom, stopRoom } from '../../shared/gossip.js'
import { resumeQueue } from '../../shared/network_queue.js'
import { makeWs, stopWs } from '../../shared/websocket.js'
import { acceptPeerBlob, primePeerFeed, setRecordSources } from './peer-sync'
import { preparePeerStorage } from './peer-apds'
import { attachMediaRoom, setMediaRelay } from './peer-media'

const configuredURL = name => {
  const raw = document.querySelector(`meta[name="${name}"]`)?.content
  return raw && URL.canParse(raw) ? new URL(raw).href : undefined
}
export const alternateRelay = configuredURL('apds-alternate-relay')
export const defaultRelay = configuredURL('apds-relay') || 'wss://pub.wiredove.net/'
export const presetRelays = [
  { url: 'wss://pub.wiredove.net/', name: 'Wiredove Pub' },
  { url: 'wss://apds.anproto.com/', name: 'ANProto APDS' },
]
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
export const localRelay = loopbackHosts.has(new URL(defaultRelay).hostname) ? defaultRelay : null
const relayPreference = 'wiredove-shadcn:default-relay-enabled'
const roomPreference = 'wiredove-shadcn:trystero-enabled'
let startup
const stopHeadDiscovery = new Map()
let detachMediaRoom

export function additionalTipSources() {
  const relays = new Set([...configuredRelays(), ...stopHeadDiscovery.keys()])
  relays.delete(defaultRelay)
  return [...relays].map(relay => {
    const origin = relay.replace(/^ws/, 'http')
    return {
      tipsURL: new URL('/gossip/heads/v2', origin),
      recordsURL: new URL('/records/sync', origin),
    }
  })
}

export const useLocalRelayFirst = () => Boolean(localRelay && defaultEnabled(relayPreference))
setRecordSources(additionalTipSources, {
  localConfigured: Boolean(localRelay),
  localEnabled: useLocalRelayFirst,
  // Hosted apps usually configure only a primary public relay.
  profileHistorySources: () => !localRelay && configuredURL('apds-relay') && defaultEnabled(relayPreference)
    ? [new URL(defaultRelay.replace(/^ws/, 'http')).origin] : [],
})

export function bundlePeerOrigins() {
  const relays = configuredRelays()
  if (configuredURL('apds-relay') && defaultEnabled(relayPreference)) relays.unshift(defaultRelay)
  return [...new Set(relays.map(relay => new URL(relay.replace(/^ws/, 'http')).origin))]
}

function defaultEnabled(key) {
  try { return localStorage.getItem(key) !== 'false' }
  catch { return true }
}

function savePreference(key, enabled) {
  try { localStorage.setItem(key, String(enabled)) }
  catch { /* The connection can still be changed for this tab. */ }
}

function configuredRelays() {
  const sources = []
  if (alternateRelay && alternateRelay !== defaultRelay && defaultEnabled(relayPreference + ':' + alternateRelay)) {
    sources.push(alternateRelay)
  }
  try {
    const saved = JSON.parse(localStorage.getItem('wiredove-shadcn:peer-relays') || '[]')
    const known = [...presetRelays.map(({ url }) => url), ...(Array.isArray(saved) ? saved : [])]
    for (const relay of known) {
      if (typeof relay !== 'string' || !URL.canParse(relay)) continue
      const url = new URL(relay)
      if (['ws:', 'wss:'].includes(url.protocol) && !url.username && !url.password && !url.hash
          && localStorage.getItem(relayPreference + ':' + relay) === 'true') sources.push(relay)
    }
  } catch { /* Saved relays are unavailable. */ }
  return [...new Set(sources)].filter(relay => relay !== defaultRelay)
}

async function updateRelay(url, enabled, beforePoll) {
  if (!enabled) {
    stopHeadDiscovery.get(url)?.()
    stopHeadDiscovery.delete(url)
    setMediaRelay(url, false)
    stopWs(url)
    return
  }

  if (stopHeadDiscovery.has(url)) return
  stopHeadDiscovery.set(url, undefined)
  try {
    await preparePeerStorage()
    resumeQueue()
    await makeWs(url, { waitForReady: false, catchUp: false, startNow: true, beforePoll, acceptBlob: acceptPeerBlob })
    setMediaRelay(url, true)
    const prioritized = document.querySelector('meta[name="anproto-bootstrap-author"]')
    if (!prioritized) stopHeadDiscovery.set(url, await primePeerFeed(url))
  } catch (error) {
    stopHeadDiscovery.delete(url)
    stopWs(url)
    throw error
  }
}

async function updateRoom(enabled) {
  if (!enabled) {
    detachMediaRoom?.()
    detachMediaRoom = undefined
    await stopRoom()
    return
  }

  await preparePeerStorage()
  if (hasRoom()) return
  resumeQueue()
  await makeRoom('wiredovev1', { acceptBlob: acceptPeerBlob })
  try {
    detachMediaRoom = attachMediaRoom(chan, () => getPeers().filter(peer => peer.enabled).map(peer => peer.id))
  } catch (error) {
    await stopRoom()
    throw error
  }
}

export function startDefaultPeers() {
  if (startup) return startup
  const enabled = defaultEnabled(relayPreference)
  const recent = Promise.resolve()
  startup = Promise.allSettled([
    enabled ? updateRelay(defaultRelay, true, recent) : recent,
    ...configuredRelays().map(relay => updateRelay(relay, true, recent)),
    defaultEnabled(roomPreference) ? updateRoom(true) : undefined,
  ]).then(results => {
    for (const result of results) {
      if (result.status === 'rejected') console.warn('Could not start a default peer connection', result.reason)
    }
  })
  return startup
}

export async function setRelayEnabled(url, enabled) {
  await startDefaultPeers()
  await updateRelay(url, enabled)
  if (url === defaultRelay) savePreference(relayPreference, enabled)
  if (url !== defaultRelay) savePreference(relayPreference + ':' + url, enabled)
}

export async function setRoomEnabled(enabled) {
  await startDefaultPeers()
  await updateRoom(enabled)
  savePreference(roomPreference, enabled)
}
