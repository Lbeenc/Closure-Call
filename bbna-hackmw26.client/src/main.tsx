import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { DEMO_MODE, installDemoApi } from './demo'

// The hosted demo answers the API in the browser; see src/demo.
if (DEMO_MODE) installDemoApi()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
