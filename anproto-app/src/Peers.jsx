import { useEffect, useState } from 'react'
import { getRelayStatus } from '../../shared/websocket.js'
import { getPeers, hasRoom, setPeerEnabled } from '../../shared/gossip.js'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { HelpPopover } from './HelpPopover'
import { defaultRelay, setRelayEnabled, setRoomEnabled } from './peer-connections'
import { usePreference } from './hooks/use-preview-state'

function relayAddress(value) {
  const address = value.trim()
  if (!URL.canParse(address)) throw new Error('Enter a valid relay address.')
  const url = new URL(address)
  if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash) {
    throw new Error('Enter a relay address like wss://relay.example.com/')
  }
  return url.href
}

function relayName(value) {
  try { return new URL(value).hostname || value } catch { return value }
}

function connectionSnapshot() {
  return { room: hasRoom(), peers: getPeers() }
}

export default function Peers() {
  const [savedRelays, setSavedRelays] = usePreference('peer-relays', '[]')
  const alternateRelay = document.querySelector('meta[name="apds-alternate-relay"]')?.content
  const customRelays = JSON.parse(savedRelays)
  const relays = [...new Set([defaultRelay, alternateRelay, ...customRelays].filter(Boolean))]
  const [address, setAddress] = useState('')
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
    void change(() => {
      const url = relayAddress(address)
      if (relays.includes(url)) throw new Error('This relay is already listed.')
      setSavedRelays(JSON.stringify([...customRelays, url]))
      setAddress('')
    })
  }

  const connected = snapshot.peers.length > 0 || relays.some(url => getRelayStatus(url).connected)

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          <h1 className="text-xl font-semibold">Connections</h1>
          <HelpPopover label="About connections">
            Posts can reach you through a relay or directly from another person. Your browser checks who signed each post, without asking a central server.
          </HelpPopover>
        </div>
        <p className="text-sm text-muted-foreground" role="status">
          {connected ? 'Connected — posts can reach you' : 'Not connected'}
        </p>
      </div>
      <Card>
        <CardHeader><CardTitle>Relays</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <ul className="divide-y divide-border">
            {relays.map(url => {
              const state = getRelayStatus(url)
              return (
                <li key={url} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <div title={url}>{relayName(url)}</div>
                    <div className="text-sm text-muted-foreground">
                      {state.connected ? 'Connected' : 'Not connected'}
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
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Direct connections</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {snapshot.room ? `${snapshot.peers.length} connected` : 'Not connected'}
            </p>
            <Button size="sm" variant="outline" disabled={pending}
              onClick={() => change(() => setRoomEnabled(!snapshot.room))}>
              {snapshot.room ? 'Disconnect' : 'Connect'}
            </Button>
          </div>
          {snapshot.peers.length > 0 && (
            <ul className="divide-y divide-border">
              {snapshot.peers.map(peer => (
                <li key={peer.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div className="min-w-0 break-all">
                    <div>Direct connection</div>
                    <div className="text-sm text-muted-foreground">{peer.enabled ? 'Connected' : 'Paused'}</div>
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
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Advanced</summary>
        <form onSubmit={addRelay} className="mt-3 space-y-2">
          <Label htmlFor="peer-relay-url">Relay address</Label>
          <div className="flex gap-2">
            <Input id="peer-relay-url" type="url" required value={address}
              onChange={event => setAddress(event.target.value)} placeholder="wss://relay.example.com/" />
            <Button type="submit" variant="outline" disabled={pending}>Add relay</Button>
          </div>
        </form>
      </details>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  )
}
