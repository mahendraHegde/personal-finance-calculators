import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { watchForUpdates } from './lib/app-update'
import { APP_BUILT_AT, APP_VERSION } from './version'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Register the PWA service worker and listen for new releases (production only; dev stays
// uncached).
if (import.meta.env.PROD) watchForUpdates({ version: APP_VERSION, builtAt: APP_BUILT_AT }, import.meta.env.BASE_URL)
