import { apds } from 'apds'
import { joinRoom } from 'trystero'
import { deliverToRenderers } from './client/runtime/render-delivery.js'
import { noteReceived, registerNetworkSenders } from './network_queue.js'
import { isBlockedAuthor } from './moderation.js'

export let chan
let sendHash, sendBlob

let roomReadyResolver
const createRoomReady = () => new Promise(resolve => {
  roomReadyResolver = resolve
})
export let roomReady = createRoomReady()

const pausedPeers = new Set()
const peerIds = room => Object.keys(room?.getPeers?.() || {})
const enabledPeers = room => peerIds(room).filter(id => !pausedPeers.has(id))
const canSync = (room, id) => chan === room && !pausedPeers.has(id)

export const getPeers = () => peerIds(chan).map(id => ({ id, enabled: !pausedPeers.has(id) }))
export const setPeerEnabled = (id, enabled) => {
  if (enabled) pausedPeers.delete(id)
  else pausedPeers.add(id)
}

// Spread first requests across peers, then rotate each outstanding hash
// independently so interleaved retries can't keep hitting the same peer.
let nextPeer = 0
const lastHashPeer = new Map()
const maxTrackedHashes = 4096

export const sendTry = message => {
  const room = chan
  const targets = enabledPeers(room)
  if (!targets.length) return
  if (message.length === 44) {
    // A hash is a request, not a publication: ask one peer at a time,
    // rotating across the room, so a popular record isn't answered by
    // every peer that holds it. Retries (re-queued by the caller) advance
    // the cursor, so each attempt asks a different peer.
    const last = targets.indexOf(lastHashPeer.get(message))
    const peer = targets[(last < 0 ? nextPeer++ : last + 1) % targets.length]
    lastHashPeer.delete(message)
    lastHashPeer.set(message, peer)
    if (lastHashPeer.size > maxTrackedHashes) lastHashPeer.delete(lastHashPeer.keys().next().value)
    void sendHash(message, { target: [peer] }).catch(() => {})
  } else void sendBlob(message, { target: targets }).catch(() => {})
}

export const hasRoom = () => !!chan

registerNetworkSenders({
  sendGossip: sendTry,
  hasGossip: () => enabledPeers(chan).length > 0,
})

export const makeRoom = async (pubkey, { acceptBlob, relayConfig, rtcConfig } = {}) => {
  if (pubkey && pubkey.length === 44 && await isBlockedAuthor(pubkey)) {
    return roomReady
  }
  if (!chan) {
    const room = joinRoom({ appId: 'anproto.com/apds-sync-v1', ...(relayConfig && { relayConfig }), ...(rtcConfig && { rtcConfig }) }, pubkey)
    const hashAction = room.makeAction('hash')
    const blobAction = room.makeAction('blob')

    sendHash = (...args) => hashAction.send(...args)
    sendBlob = (...args) => blobAction.send(...args)

    hashAction.onMessage(async (hash, { peerId: id }) => {
      if (typeof hash !== 'string' || hash.length !== 44 || !canSync(room, id)) return
      const get = await apds.get(hash)
      if (!canSync(room, id)) return
      if (get) await blobAction.send(get, { target: id }).catch(() => {})
      const latest = await apds.getLatest(hash)
      if (!canSync(room, id)) return
      if (latest?.sig) await blobAction.send(latest.sig, { target: id }).catch(() => {})
    }) 

    blobAction.onMessage(async (blob, { peerId: id }) => {
      if (typeof blob !== 'string' || !canSync(room, id) || (acceptBlob && !await acceptBlob(blob))) return
      noteReceived(blob)
      const author = blob.substring(0, 44)
      if (await isBlockedAuthor(author) || !canSync(room, id)) { return }
      //await process(blob) <-- trystero and ws should use the same process function
      await apds.make(blob)
      if (!canSync(room, id)) return
      await apds.add(blob)
      await deliverToRenderers('blob', blob, 'gossip')
    })

    room.onPeerJoin(async ({ peerId: id }) => {
      if (!canSync(room, id)) return
      const latest = await apds.getLatest(await apds.pubkey())
      if (!canSync(room, id)) return
      if (latest?.hash) {
        await hashAction.send(latest.hash, { target: id }).catch(() => {})
      } else if (latest?.sig) {
        const sigHash = await apds.hash(latest.sig)
        if (!canSync(room, id)) return
        await hashAction.send(sigHash, { target: id }).catch(() => {})
      }
    })

    room.onPeerLeave(({ peerId: id }) => {
      pausedPeers.delete(id)
    })

    chan = room
    roomReadyResolver?.()
  }

  return roomReady
}

export const stopRoom = async () => {
  const previous = chan
  chan = null
  sendHash = sendBlob = undefined
  pausedPeers.clear()
  lastHashPeer.clear()
  nextPeer = 0
  roomReady = createRoomReady()
  await previous?.leave()
}
