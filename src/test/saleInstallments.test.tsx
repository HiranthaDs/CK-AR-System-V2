import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SaleActions } from '../components/SaleActions'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import type { SaleInstallment } from '../types/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const sale = {
  id: 'sale-1',
  invoice_no: 'INV-001',
  reference_no: 'INV-001',
  sale_date: '2026-12-01',
  customer_name: 'Buyer',
  status: 'posted',
  total_amount: 300,
  paid_amount: 0,
  balance_due: 300,
  sale_items: [],
  sale_payments: [],
}

function mount(installments: SaleInstallment[] = []) {
  const list = vi.spyOn(api, 'list').mockResolvedValue({
    items: installments,
    page: 1,
    pages: 1,
    page_size: 36,
    total: installments.length,
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <SaleActions
          canWrite
          paymentSale={sale}
          reverseSale={null}
          setPaymentSale={vi.fn()}
          setReverseSale={vi.fn()}
          invalidate={vi.fn().mockResolvedValue(undefined)}
        />
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), list, post }
}

it('creates a schedule only when amounts equal the invoice balance', async () => {
  const { user, post } = mount()
  await user.click(await screen.findByRole('button', { name: 'Create schedule' }))
  expect(screen.getByRole('button', { name: 'Save schedule' })).toBeEnabled()

  const first = screen.getByRole('spinbutton', { name: 'Installment 1 amount' })
  await user.clear(first)
  await user.type(first, '100.001')
  expect(screen.getByText('Installment amounts must be positive values with at most two decimal places.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Save schedule' })).toBeDisabled()

  await user.clear(first)
  await user.type(first, '100')
  expect(screen.getByRole('button', { name: 'Save schedule' })).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('must exactly match')

  await user.clear(first)
  await user.type(first, '150')
  await user.click(screen.getByRole('button', { name: 'Save schedule' }))
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  expect(post).toHaveBeenCalledWith('/sales/sale-1/installments', expect.any(Object), expect.any(String))
  expect(post.mock.calls[0]?.[1]).toMatchObject({ installments: [{ amount: 150 }, { amount: 150 }] })
})

it('links a receipt to one selected installment and caps it at that installment balance', async () => {
  const installments: SaleInstallment[] = [
    { id: 'installment-1', sale_id: 'sale-1', installment_no: 1, due_date: '2027-01-01', amount: 150, paid_amount: 25, balance_due: 125, status: 'partial' },
    { id: 'installment-2', sale_id: 'sale-1', installment_no: 2, due_date: '2027-02-01', amount: 150, paid_amount: 0, balance_due: 150, status: 'pending' },
  ]
  const { user, post } = mount(installments)
  const amount = await screen.findByRole('spinbutton', { name: /Amount/ })
  await waitFor(() => expect(amount).toHaveValue(125))
  expect(amount).toHaveAttribute('max', '125')
  await user.click(screen.getByRole('button', { name: 'Post receipt' }))
  expect(post).toHaveBeenCalledWith(
    '/sales/sale-1/payments',
    expect.objectContaining({ amount: 125, installment_id: 'installment-1' }),
    expect.any(String),
  )
})
