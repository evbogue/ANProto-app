import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { privatePushAvailable, privatePushSelected, setPrivatePushSelected, currentPushSubscription } from './private-push.js'
import { claimFirstPostOffer } from './first-post-notifications.js'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Field, FieldLabel } from '@/components/ui/field'
import { Switch } from '@/components/ui/switch'

const categories = [
  ['posts', 'New posts'],
  ['replies', 'Replies'],
  ['git', 'Git push announcements'],
]
const allCategories = categories.map(([id]) => id)

async function registerSubscription(subscription, enabled, selected) {
  const response = await fetch('/api/notifications/' + (enabled ? 'subscribe' : 'unsubscribe'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(enabled ? { ...subscription.toJSON(), categories: selected } : { endpoint: subscription.endpoint }),
  })
  if (response.ok) {
    if (!enabled) return
    const result = await response.json().catch(() => null)
    if (!result && selected !== undefined) throw Error('This server does not support notification preferences yet.')
    return result?.categories ?? allCategories
  }
  if (response.status === 404 || response.status === 405) {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
    throw Error(local
      ? 'This local backend does not serve notification subscriptions. Restart the ANProto App backend with the current code, then try again.'
      : 'This server does not serve notification subscriptions. Contact the site operator.')
  }
  const action = enabled ? 'enable' : 'disable'
  throw Error(`Could not ${action} notifications on this device (server returned HTTP ${response.status}). Try again.`)
}

async function updatePeriodicSync(registration, enabled) {
  // Periodic Background Sync is an opportunistic refresh where supported
  // (installed Chromium apps); Web Push remains the closed-app alert path.
  try {
    if (!registration.periodicSync) return
    if (!enabled) {
      await registration.periodicSync.unregister('anproto-posts')
      return
    }
    const status = await navigator.permissions.query({ name: 'periodic-background-sync' })
    if (status.state === 'granted') {
      await registration.periodicSync.register('anproto-posts', { minInterval: 12 * 60 * 60 * 1000 })
    }
  } catch {
    // Unsupported or not installed: push wake-up and foreground sync still work.
  }
}

const workerUrl = () => new URL(import.meta.env.BASE_URL + 'post-notifications.js', location.origin)
const supportsPostNotifications = () => window.isSecureContext && 'Notification' in window
  && 'serviceWorker' in navigator && 'PushManager' in window

async function setPostNotifications(next, selected) {
  if (next && Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
    throw Error('Permission was not granted.')
  }
  await navigator.serviceWorker.register(workerUrl().href)
  const registration = await navigator.serviceWorker.ready
  let sub = await registration.pushManager.getSubscription()
  if (next && !sub) {
    const response = await fetch('/vapid-public-key')
    if (!response.ok) throw Error('Push service unavailable. Try again.')
    const { key } = await response.json()
    const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
    sub = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes })
  }
  if (sub) {
    const saved = await registerSubscription(sub, next, selected)
    await updatePeriodicSync(registration, next)
    if (!next) await sub.unsubscribe()
    return saved
  }
}

export async function offerFirstPostNotifications() {
  if (!supportsPostNotifications() || Notification.permission === 'denied') return
  try {
    const registration = await navigator.serviceWorker.getRegistration(workerUrl().href)
    if (await registration?.pushManager?.getSubscription()) return
    if (Notification.permission === 'denied' || !claimFirstPostOffer(localStorage)) return
  } catch { return }
  toast('Get notified about new posts?', {
    duration: 12000,
    description: 'Use the Notifications bell to change this any time.',
    action: {
      label: 'Enable',
      onClick: () => void setPostNotifications(true).then(
        () => toast.success('Notifications enabled'),
        error => toast.error(error.message),
      ),
    },
    cancel: { label: 'Skip', onClick: () => {} },
  })
}

export function PostNotifications({ identity }) {
  const supported = supportsPostNotifications()
  const blocked = supported && Notification.permission === 'denied'
  const [enabled, setEnabled] = useState(false)
  const [privateEnabled, setPrivateEnabled] = useState(() => privatePushSelected(identity))
  const [selected, setSelected] = useState(allCategories)
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState('')
  const worker = workerUrl()
  useEffect(() => {
    let active = true
    async function refresh() {
      if (!supported || blocked) return
      const registration = await navigator.serviceWorker.getRegistration(worker.href)
      if (registration?.active?.scriptURL !== worker.href) return
      const sub = await registration.pushManager.getSubscription()
      if (sub) {
        const saved = await registerSubscription(sub, true)
        await updatePeriodicSync(registration, true)
        if (active) {
          setSelected(saved)
          setEnabled(true)
        }
      }
    }
    refresh().catch(error => { if (active) setMessage(error.message) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [supported, blocked, worker.href])

  async function toggle(next) {
    setBusy(true)
    setMessage('')
    try {
      const saved = await setPostNotifications(next)
      if (saved) setSelected(saved)
      if (!next) {
        setPrivatePushSelected(false, identity)
        setPrivateEnabled(false)
      }
      setEnabled(next)
    } catch (error) { setMessage(error.message) }
    finally { setBusy(false) }
  }

  async function toggleCategory(id, checked) {
    setBusy(true)
    setMessage('')
    try {
      const registration = await navigator.serviceWorker.getRegistration(worker.href)
      const subscription = await registration?.pushManager.getSubscription()
      if (!subscription) throw Error('The browser subscription expired. Turn notifications off and back on.')
      const next = checked ? [...selected, id] : selected.filter(category => category !== id)
      setSelected(await registerSubscription(subscription, true, next))
    } catch (error) { setMessage(error.message) }
    finally { setBusy(false) }
  }

  async function togglePrivate(next) {
    setBusy(true)
    setMessage('')
    try {
      const { configurePrivatePush } = await import('./private-browser.js')
      const subscription = await currentPushSubscription()
      if (!subscription) throw Error('Enable browser notifications first.')
      await configurePrivatePush(identity, subscription, next)
      setPrivateEnabled(next)
    } catch (error) { setMessage(error.message) }
    finally { setBusy(false) }
  }

  const status = !supported ? 'Browser notifications are unavailable here.'
    : blocked ? 'Allow notifications in your browser’s site settings.' : message
  return <>
    <Field orientation="horizontal">
      <Switch id="post-notifications" checked={enabled} onCheckedChange={toggle} disabled={busy || !supported || blocked} />
      <FieldLabel htmlFor="post-notifications">Browser notifications on this device</FieldLabel>
    </Field>
    {enabled && <fieldset className="space-y-2 border-l pl-3" disabled={busy || blocked}>
      <legend className="mb-2 text-sm text-muted-foreground">Notify me about</legend>
      {categories.map(([id, label]) => <Field key={id} orientation="horizontal">
        <Switch id={`notify-${id}`} checked={selected.includes(id)}
          onCheckedChange={checked => toggleCategory(id, checked)} disabled={busy || blocked} />
        <FieldLabel htmlFor={`notify-${id}`}>{label}</FieldLabel>
      </Field>)}
      {identity && privatePushAvailable() && <Field orientation="horizontal">
        <Switch id="notify-private" checked={privateEnabled}
          onCheckedChange={togglePrivate} disabled={busy || blocked} />
        <FieldLabel htmlFor="notify-private">Private messages (prototype)</FieldLabel>
      </Field>}
    </fieldset>}
    {status && <Alert role="status"><AlertDescription>{status}</AlertDescription></Alert>}
  </>
}
