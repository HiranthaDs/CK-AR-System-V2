import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { FactoryPanel } from '../components/Factory'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function mount(status = 'posted') {
  const sale = {
    id: 'sale1', invoice_no: 'WS-001', sale_date: '2026-12-01', customer_name: 'Buyer', status,
    total_amount: 500, paid_amount: 200, balance_due: 300, payment_method: 'cash', sale_payments: [],
    sale_items: [{ id: 'line1', item_id: 'bin1', quantity: 5, unit_price: 100 }],
  }
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = path === '/factory/stores'
      ? [{ id: 'bin1', store: 'Waste', detail: 'Caps', rm_type: 'PET', qty: 12 }]
      : path === '/factory/waste-sales' ? [sale] : []
    return Promise.resolve({ items, page: 1, page_size: 20, pages: 1, total: items.length })
  })
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <FactoryPanel company="ck" area="waste" write />
  </ToastProvider></QueryClientProvider>)
  return userEvent.setup()
}

it('shows the material and balance, updates payment and requires confirmation before reversal', async () => {
  const user = mount()
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  const remove = vi.spyOn(api, 'delete').mockResolvedValue({})
  expect(await screen.findByText('12 kg')).toBeInTheDocument()
  expect(screen.queryByText('WS-001')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Waste sales history' }))
  const table = await screen.findByRole('table', { name: 'Waste sales' })
  expect(screen.queryByText('12 kg')).not.toBeInTheDocument()
  for (const value of ['WS-001', 'Buyer', 'Caps', 'PET', '5 kg', '300.00']) expect(table).toHaveTextContent(value)
  await user.click(screen.getByRole('button', { name: 'Invoices' }))
  expect(screen.getByRole('table', { name: 'Waste invoices' })).toHaveTextContent('Cash')
  await user.click(screen.getByRole('button', { name: 'Actions' }))
  expect(screen.getByRole('button', { name: 'Invoice' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Update payment' }))
  await user.click(screen.getByRole('button', { name: 'Post receipt' }))
  expect(post).toHaveBeenCalledWith('/sales/sale1/payments', expect.objectContaining({ amount: 300 }), expect.any(String))
  await user.click(await screen.findByRole('button', { name: 'Actions' }))
  await user.click(screen.getByRole('button', { name: 'Reverse' }))
  expect(remove).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Post reversal' }))
  expect(remove).toHaveBeenCalledWith('/sales/sale1', expect.any(Object))
})

it('leaves the reversed invoice available without allowing another reversal or payment', async () => {
  const user = mount('reversed')
  await user.click(await screen.findByRole('button', { name: 'Waste sales history' }))
  await user.click(await screen.findByRole('button', { name: 'Actions' }))
  expect(screen.getByRole('button', { name: 'Invoice' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Reverse' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Update payment' })).toBeDisabled()
})

it('loads paginated production history only when selected and restores the stock view', async () => {
  const user = userEvent.setup()
  const list = vi.spyOn(api, 'list').mockImplementation((path, query) => {
    const page = Number(query?.page)
    const history = path === '/factory/events'
    const items = history ? [{ id: 'evt', work_date: '2026-12-01', crew: [], details: {}, notes: 'Batch ' + page }] : []
    return Promise.resolve({ items, page, page_size: 20, pages: history ? 2 : 1, total: history ? 21 : 0 })
  })
  render(<QueryClientProvider client={new QueryClient()}>
    <FactoryPanel company="ck" area="stores" write={false} />
  </QueryClientProvider>)
  const tab = await screen.findByRole('button', { name: 'Production & packing history' })
  expect(list.mock.calls.some(([path]) => path === '/factory/events')).toBe(false)
  await user.type(screen.getByPlaceholderText('Material or category'), 'PET')
  await user.click(tab)
  expect(await screen.findByText('Batch 1')).toBeInTheDocument()
  expect(screen.queryByPlaceholderText('Material or category')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Next page' }))
  expect(await screen.findByText('Batch 2')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Material stores' }))
  expect(screen.getByPlaceholderText('Material or category')).toHaveValue('PET')
  expect(screen.queryByText('Batch 2')).toBeNull()
})
