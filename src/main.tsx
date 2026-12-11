import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClientProvider } from '@tanstack/react-query'
import { createBusinessQueryClient } from './lib/queryClient'
import { configurationError } from './lib/supabase'
import { AuthProvider } from './auth/AuthProvider'
import { ToastProvider } from './components/Toast'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ConfigurationError } from './components/ConfigurationError'
import { App } from './App'
import { BRAND_LOGO_URL } from './lib/brand'
import './styles.css'

const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.createElement('link')
favicon.rel = 'icon'
favicon.href = BRAND_LOGO_URL
if (!favicon.parentNode) document.head.appendChild(favicon)

const queryClient = createBusinessQueryClient()

const apiConfigurationError = null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      {configurationError || apiConfigurationError ? (
        <ConfigurationError message={configurationError || apiConfigurationError || 'Configuration is incomplete.'} />
      ) : (
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <ToastProvider>
              <AuthProvider><App /></AuthProvider>
            </ToastProvider>
          </BrowserRouter>
        </QueryClientProvider>
      )}
    </ErrorBoundary>
  </StrictMode>,
)
