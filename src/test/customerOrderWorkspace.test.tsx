import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import { SalesPage } from '../pages/SalesPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('filters customer order cards by the selected status bucket', async () => {
  const list = vi.spyOn(api, 'list').mockImplementation((path, query) => {
    if (path === '/customer-orders') {
      const bucket = typeof query?.order_bucket === 'string' ? query.order_bucket : 'all'
      const statuses = bucket === 'waiting' ? ['confirmed', 'ready'] : bucket === 'pending' ? ['pending'] : ['pending', 'confirmed']
      return Promise.resolve({
        items: statuses.map((orderStatus, index) => ({
          id: `${bucket}-${index}`,
          order_no: `ORD-${index}`,
          customer_name: 'Buyer',
          customer_phone: '0771234567',
          customer_order_items: [{
            id: index,
            product_name: 'Frame stand',
            quantity: 2,
            unit_price: 250,
            line_total: 500,
          }],
          total_amount: 500,
          status: orderStatus,
          source: 'staff',
          created_at: '2026-12-01',
        })),
        page: 1,
        pages: 1,
        total: statuses.length,
        page_size: 30,
      })
    }
    return Promise.resolve({ items: [], page: 1, pages: 1, total: 0, page_size: 30 })
  })
  vi.spyOn(api, 'get').mockResolvedValue({})
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter>
          <Routes>
            <Route element={<Outlet context={{ year: 2026, me: { active_company_id: 'company', permission_codes: ['sales.read'] } }} />}>
              <Route index element={<SalesPage />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('tab', { name: 'Orders' }))
  expect(await screen.findByRole('tab', { name: 'All orders', selected: true })).toBeInTheDocument()
  expect(await screen.findAllByRole('article')).toHaveLength(2)
  expect(screen.getAllByRole('article')[0]).toHaveClass('sales-order-card')
  expect(screen.getAllByText('Frame stand')).toHaveLength(2)
  expect(screen.queryByRole('table')).toBeNull()

  await user.click(screen.getByRole('tab', { name: 'Waiting' }))
  expect(await screen.findByRole('tab', { name: 'Waiting', selected: true })).toBeInTheDocument()
  expect(await screen.findAllByText('Buyer')).toHaveLength(2)
  expect(list).toHaveBeenCalledWith('/customer-orders', expect.objectContaining({ order_bucket: 'waiting' }), expect.anything())
})
