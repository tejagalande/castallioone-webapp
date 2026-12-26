import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import App from './App.tsx'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import { initCrashReporting } from './lib/firebaseCrashlytics'

// Automatically recover once if a browser tab open across a deployment hits a stale hashed chunk
window.addEventListener('vite:preloadError', (event) => {
  const reloadKey = 'castallio_chunk_reload_at'
  const lastReload = Number(sessionStorage.getItem(reloadKey) || '0')
  if (Date.now() - lastReload > 15_000) {
    event.preventDefault()
    sessionStorage.setItem(reloadKey, String(Date.now()))
    window.location.reload()
  }
})

void initCrashReporting()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>,
)
