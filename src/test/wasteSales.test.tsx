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
  const table = await screen.findByRole('table', { name: 'Waste sales' })
  expect(screen.getByText('12 kg')).toBeInTheDocument()
  expect(screen.getByText('Waste sales history')).toBeInTheDocument()
  await user.type(screen.getByPlaceholderText('Material or category'), 'unrelated')
  expect(screen.getByText('No matching stock.')).toBeInTheDocument()
  expect(table).toBeInTheDocument()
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
  await user.click(await screen.findByRole('button', { name: 'Actions' }))
  expect(screen.getByRole('button', { name: 'Invoice' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Reverse' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Update payment' })).toBeDisabled()
})
