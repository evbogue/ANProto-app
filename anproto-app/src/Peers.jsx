import { useEffect, useState } from 'react'
import { getRelayStatus } from '../../shared/websocket.js'
import { getPeers, hasRoom, setPeerEnabled } from '../../shared/gossip.js'
import { getQueueStatusSnapshot } from '../../shared/network_queue.js'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { HelpPopover } from './HelpPopover'
import { alternateRelay, defaultRelay, localRelay, presetRelays, setRelayEnabled, setRoomEnabled, isLocalRelayPreferred } from './peer-connections'
import { usePreference } from './hooks/use-preview-state'

function relayAddress(value) {
  const address = value.trim()
  if (!URL.canParse(address)) throw new Error('Enter a complete relay address, such as wss://pub.wiredove.net/.')
  const url = new URL(address)
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error('Use wss:// or ws:// at the start of the relay address.')
  if (url.username || url.password || url.hash) throw new Error('Remove the credentials or fragment from the relay address.')
  return url.href
}

function connectionSnapshot() {
  return { room: hasRoom(), peers: getPeers(), queue: getQueueStatusSnapshot() }
}

export default function Peers() {
  const [savedRelays, setSavedRelays] = usePreference('peer-relays', '[]')
  const customRelays = JSON.parse(savedRelays)
  const relays = [...new Set([defaultRelay, alternateRelay, ...presetRelays.map(({ url }) => url), ...customRelays].filter(Boolean))]
  const [address, setAddress] = useState('')
  const [addressError, setAddressError] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [snapshot, setSnapshot] = useState(connectionSnapshot)

  function refresh() {
    setSnapshot(connectionSnapshot())
  }

  useEffect(() => {
    const timer = setInterval(() => setSnapshot(connectionSnapshot()), 1000)
    return () => clearInterval(timer)
  }, [])

  async function change(action) {
    setPending(true)
    setError('')
    try {
      await action()
    } catch (issue) {
      setError(issue.message || 'Could not change the connection.')
    } finally {
      refresh()
      setPending(false)
    }
  }

  function addRelay(event) {
    event.preventDefault()
    try {
      const url = relayAddress(address)
      if (relays.includes(url)) throw new Error('This relay is already listed.')
      setSavedRelays(JSON.stringify([...customRelays, url]))
      setAddress('')
      setAddressError('')
    } catch (issue) {
      setAddressError(issue.message)
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          <h1 className="text-xl font-semibold">Peers</h1>
          <HelpPopover label="About peers and decentralization">
            The same signed post can reach you through different relays or directly from another peer. ANProto App checks who signed it and whether its contents match what they signed, without asking a central server.
          </HelpPopover>
        </div>
        <p className="text-sm text-muted-foreground">
          {snapshot.queue.total} queued · {snapshot.queue.high} high · {snapshot.queue.normal} normal · {snapshot.queue.low} low
        </p>
      </div>
      <Card>
        <CardHeader><CardTitle>WebSocket relays</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <ul className="divide-y divide-border">
            {relays.map(url => {
              const state = getRelayStatus(url)
              const local = url === localRelay
              const name = local ? 'Local relay' : presetRelays.find(relay => relay.url === url)?.name
              return (
                <li key={url} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 break-all">
                    {name && <div className="font-medium">{name}</div>}
                    <div>{url}</div>
                    <div className="text-sm text-muted-foreground">
                      {state.connected ? 'Connected' : state.enabled ? 'Connecting or reconnecting' : 'Disconnected'}
                      {!state.connected && state.polling === 'Active' && ' · HTTP polling active'}
                      {local && isLocalRelayPreferred() && ' · First for record lookup'}
                    </div>
                  </div>
                  <Button size="sm" variant="outline" disabled={pending}
                    onClick={() => change(() => setRelayEnabled(url, !state.enabled))}>
                    {state.enabled ? 'Disconnect' : 'Connect'}
                  </Button>
                </li>
              )
            })}
          </ul>
          <form onSubmit={addRelay} noValidate className="space-y-2">
            <Label htmlFor="peer-relay-url">WebSocket URL</Label>
            <div className="flex gap-2">
              <Input id="peer-relay-url" type="url" required value={address} aria-invalid={Boolean(addressError)}
                aria-describedby={addressError ? 'relay-address-error' : undefined}
                onChange={event => { setAddress(event.target.value); setAddressError('') }}
                placeholder="wss://relay.example.com/" />
              <Button type="submit" variant="outline" disabled={pending}>Add relay</Button>
            </div>
            {addressError && <p id="relay-address-error" role="alert" className="text-sm text-destructive">{addressError}</p>}
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Trystero peers</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {snapshot.room ? `${snapshot.peers.length} connected` : 'Room disconnected'}
            </p>
            <Button size="sm" variant="outline" disabled={pending}
              onClick={() => change(() => setRoomEnabled(!snapshot.room))}>
              {snapshot.room ? 'Leave room' : 'Join room'}
            </Button>
          </div>
          {snapshot.peers.length > 0 && (
            <ul className="divide-y divide-border">
              {snapshot.peers.map(peer => (
                <li key={peer.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 break-all">
                    <div>{peer.id}</div>
                    <div className="text-sm text-muted-foreground">{peer.enabled ? 'Sync enabled' : 'Sync paused'}</div>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => {
                    setPeerEnabled(peer.id, !peer.enabled)
                    refresh()
                  }}>{peer.enabled ? 'Pause' : 'Resume'}</Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  )
}
