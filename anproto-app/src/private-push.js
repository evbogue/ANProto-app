const preferenceKey = 'wiredove-shadcn:private-push-author'

export const privatePushAvailable = () =>
  Boolean(globalThis.document?.querySelector('meta[name="anproto-private-push"][content="1"]'))

export function privatePushAuthor() {
  try { return localStorage.getItem(preferenceKey) }
  catch { return null }
}

export const privatePushSelected = author => Boolean(author && privatePushAuthor() === author)

export function setPrivatePushSelected(enabled, author) {
  if (enabled) localStorage.setItem(preferenceKey, author)
  else localStorage.removeItem(preferenceKey)
}

export async function currentPushSubscription() {
  const worker = new URL(import.meta.env.BASE_URL + 'post-notifications.js', location.origin)
  const registration = await navigator.serviceWorker?.getRegistration(worker.href)
  return registration?.pushManager.getSubscription()
}

export async function savePrivatePush(subscription, rooms) {
  const response = await fetch('/api/notifications/private', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: subscription.endpoint, auth: subscription.toJSON().keys?.auth, rooms }),
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw Error('Could not update private message alerts. Try again.')
}
