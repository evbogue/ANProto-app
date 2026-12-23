import { createRoot } from 'react-dom/client'
import { ResetPreview } from './ResetPreview'
import { resetRequested } from './reset-preview'
import { trackVisualViewport } from './visual-viewport'
import './index.css'

trackVisualViewport()

const root = createRoot(document.getElementById('root'))
if (resetRequested()) root.render(<ResetPreview />)
else void import('./App').then(({ default: App }) => {
  root.render(<App />)
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    void (async () => {
      await navigator.serviceWorker.register('/post-notifications.js')
      const registration = await navigator.serviceWorker.ready
      // The offline shell must include the lazily loaded Git viewer. Fetch it
      // after the first render so its files are listed below.
      await Promise.all([import('./Workspace'), import('./peer-connections')])
      const assets = performance.getEntriesByType('resource').map(entry => new URL(entry.name))
        .filter(url => url.origin === location.origin && url.pathname.startsWith('/assets/'))
        .map(url => url.pathname)
      assets.push(new URL(import.meta.url).pathname)
      registration.active?.postMessage({ type: 'cache-app-shell', assets })
    })().catch(() => {})
  }
})
