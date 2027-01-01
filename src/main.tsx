import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ApiError } from './lib/api'
import { configurationError } from './lib/supabase'
import { AuthProvider } from './auth/AuthProvider'
import { ToastProvider } from './components/Toast'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ConfigurationError } from './components/ConfigurationError'
import { App } from './App'
import TargetCursor from './components/TargetCursor'
import './styles.css'

const cursorTargets = [
  'option', 'tbody > tr:has(> td:not([colspan]))',
  '.stat-card', '.metric', '.product-admin-card', '.line-card', '.review-card', '.review-primary',
  '.transaction-review [aria-live] > *', '.v2-metrics > section', '.order-kpis > section',
  '.order-review__summary > section', '.payroll-editor__metric', '.paysheet-summary-card',
  '.order-summary', '.inventory-detail-summary', '.employee-log-summary', '.ot-entry-summary',
  'button', 'a[href]', 'summary', '.cursor-target',
  'input:not([type="hidden"])', 'textarea', 'select',
  '[contenteditable]:not([contenteditable="false"])', '[role="combobox"]', '[role="textbox"]',
  '[role="button"]', '[role="tab"]', '[role="switch"]', '[role="option"]',
  '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
].join(', ')

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Business data remains memory-only. Only the encrypted-in-transit Supabase
      // session tokens are persisted by the auth client.
      staleTime: 10_000,
      gcTime: 2 * 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      refetchOnMount: 'always',
      retry: (failureCount, error) => {
        // The API already retries transient database failures. Retry only a
        // lost connection or an unstructured proxy error once in the browser.
        return failureCount < 1 && error instanceof ApiError &&
          (error.status === 0 || (error.status >= 500 && !error.code))
      },
    },
    mutations: { retry: false },
  },
})

const apiConfigurationError = null

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <TargetCursor
        targetSelector={cursorTargets}
        targetsOnly
        hideDefaultCursor={false}
        dotSize={0}
        cornerSize={9}
        thickness={2}
        padding={3}
      />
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
