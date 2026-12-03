import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { logClientError } from './lib/db'
import { isBenignRejection } from './utils/benignRejection.js'

// Errors outside React's render tree (event handlers, async) — report them too.
// Skip the opaque cross-origin "Script error." (no message/stack — browser hides
// the detail; it's almost always a browser extension or a third-party script,
// never our code), so it doesn't create unactionable Watchdog noise.
window.addEventListener('error', (e) => {
  if (!e.error && (!e.message || e.message === 'Script error.')) return
  logClientError({ message: e.message, stack: e.error?.stack })
})
// A stolen auth lock is a RECOVERY, not an error — see benignRejection.js for
// what it is and why reporting it was noise. Everything else still reports.
window.addEventListener('unhandledrejection', (e) => {
  const message = e.reason?.message || String(e.reason)
  if (isBenignRejection(message)) return
  logClientError({ message: 'Unhandled rejection: ' + message, stack: e.reason?.stack })
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Register the service worker (production only) so the app is installable and
// loads instantly on repeat visits. Dev is skipped to avoid HMR interference.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
