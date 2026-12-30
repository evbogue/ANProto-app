import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Laptop, Smartphone, Wifi, WifiOff } from 'lucide-react'
import { Toaster, toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PostActivity } from '../../src/PostActivity'
import { indexMessages, socialHref } from '../../src/messages'
import { postActivity } from '../../src/post-activity'
import { activityState, openDevices, updateActivity } from './devices'
import './preview.css'

const now = Date.now()
const viewer = 'Demo'
const id = letter => letter.repeat(42) + 'A='
const row = (letter, author, minutes, body, fields) => ({
  id: id(letter), author, timestamp: now - minutes * 60_000, parsed: { body, name: author, ...fields },
})
const records = [
  row('A', viewer, 130, 'Made my first ceramic mug this weekend.'),
  row('B', viewer, 180, 'The early ferry is the quietest part of the day.'),
  row('C', 'Nora', 4, 'That glaze looks like **sea glass**!', { reply: id('A') }),
  row('D', 'Jules', 8, '', { type: 'reaction', target: id('B'), emoji: '🌊', active: true }),
  row('E', 'Sam', 15, '', { type: 'reaction', target: id('A'), emoji: '❤️', active: true }),
  row('F', 'Mika', 28, 'The deck is almost empty at sunrise.', { type: 'quote', target: id('B') }),
]
const messages = indexMessages(records)
const feed = postActivity(messages, viewer)
const known = new Set(feed.map(item => item.id))
const profiles = new Map()
const session = openDevices()

function Device({ device }) {
  const [thread, setThread] = useState(null)
  const [online, setOnline] = useState(device.online)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const Icon = device.name === 'Phone' ? Smartphone : Laptop

  useEffect(() => {
    let active = true
    let timer
    async function poll() {
      try {
        await device.run(async () => {
          const next = device.online ? await device.api.sync(device.room) : await device.load(device.room)
          if (active) {
            setThread(next)
            setError('')
          }
        })
      } catch {
        if (active) setError('Relay unavailable. Retrying.')
      } finally {
        if (active) timer = setTimeout(poll, 650)
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [device])

  function change(field, value, ids) {
    if (!ids.length) return
    void device.run(async () => setThread(await updateActivity(device, field, value, ids)))
      .catch(() => toast.error('Could not save activity on the ' + device.name.toLowerCase()))
  }

  const { read, archived } = thread ? activityState(thread, known) : { read: new Set(), archived: new Set() }
  const items = feed.filter(item => !archived.has(item.id))
  const archivedItems = feed.filter(item => archived.has(item.id))
  const unread = items.filter(item => !read.has(item.id)).length
  const readIds = items.filter(item => read.has(item.id)).map(item => item.id)
  const activity = {
    read, items, archivedItems, unread, canArchive: readIds.length > 0,
    mark: ids => change('read', true, ids),
    markUnread: id => change('read', false, [id]),
    markAll: () => change('read', true, items.map(item => item.id)),
    archive: id => change('archive', true, [id]),
    restore: id => change('archive', false, [id]),
    archiveRead: () => change('archive', true, readIds),
    restoreAll: () => change('archive', false, archivedItems.map(item => item.id)),
  }

  return <section aria-label={device.name} className="min-w-0 rounded-2xl border bg-background">
    <header className="flex items-center justify-between gap-2 border-b px-4 py-2">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 font-semibold"><Icon className="size-4" /> {device.name}</h2>
        <p className="text-sm text-muted-foreground" role="status">{error || (!online
          ? thread?.out.length ? 'Offline · Changes queued' : 'Offline'
          : thread?.out.length ? 'Syncing…' : thread ? `${unread} unread · Connected` : 'Connecting…')}</p>
      </div>
      <Button variant="outline" size="sm" className="min-h-11" onClick={() => {
        device.online = !device.online
        setOnline(device.online)
      }}>{online ? <><WifiOff /> Go offline</> : <><Wifi /> Reconnect</>}</Button>
    </header>
    <div className="p-3" onClick={event => {
      const link = event.target.closest('a[href^="#"]')
      const record = link && records.find(entry => socialHref(entry.id) === link.getAttribute('href'))
      if (record) {
        event.preventDefault()
        setSelected(record)
      }
    }}>
      {!thread ? <p className="text-sm text-muted-foreground">Opening the activity inbox…</p> : selected
        ? <article className="space-y-2">
          <Button variant="ghost" onClick={() => setSelected(null)}>Back to activity</Button>
          <p><strong>{selected.parsed.name}</strong></p>
          <p>{selected.parsed.body}</p>
        </article>
        : <PostActivity swipeToArchive edits={messages.edits} profiles={profiles} identity={viewer} activity={activity} />}
    </div>
  </section>
}

function App() {
  const [setup, setSetup] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    session.then(setSetup, error => {
      console.error(error)
      setFailed(true)
    })
  }, [])
  return <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">Activity sync</h1>
      <p className="text-sm text-muted-foreground">Local DMLS sandbox · Fake notifications</p>
      <p className="text-sm text-muted-foreground">Read or archive an item on either device. Go offline to try changes that sync after reconnecting.</p>
    </header>
    {setup ? <div className="grid items-start gap-4 md:grid-cols-[minmax(17rem,23rem)_minmax(0,1fr)]">
      {setup.devices.map(device => <Device key={device.name} device={device} />)}
    </div> : <p role="status">{failed ? 'Could not connect the demo devices. Reload to try again.' : 'Enrolling two demo devices…'}</p>}
  </main>
}

createRoot(document.getElementById('root')).render(<TooltipProvider><App /><Toaster theme="dark" /></TooltipProvider>)
