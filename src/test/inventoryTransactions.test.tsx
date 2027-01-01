import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { Change, type Line } from '../components/Fulfilment'
import { MaterialStores } from '../components/MaterialStores'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function mount(child: React.ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>{child}</ToastProvider>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

it('offers only eligible routes for crushed plastic, including direct hopper drying', async () => {
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items =
      path === '/factory/stores'
        ? [{ id: 'bin', name: 'Blue chips', store: 'Crushed', rm_type: 'PP', qty: 60 }]
        : [{ kind: 'Workflow' }]
    return Promise.resolve({ items, total: 1, page: 1, page_size: 100, pages: 1 })
  })
  const user = mount(
    <MaterialStores
      company="ck"
      tab="chip"
      can={(p) => p === 'inventory.write'}
      values={new Map()}
      detail={vi.fn()}
    />,
  )
  await user.click(await screen.findByText('Next step →'))
  for (const operation of ['Hopper Dryer', 'Washing', 'Pelletizer'])
    expect(screen.getByText(operation + ' →')).toBeVisible()
  expect(screen.queryByText('Final production →')).toBeNull()
  expect(screen.getByText('60 kg available')).toBeVisible()
})

it('previews reservation impact and submits only confirmed quantities within stock and order limits', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  const row = {
    id: 14,
    revision: 8,
    order_no: 'ORD',
    customer_name: 'Buyer',
    product_name: 'Crate',
    sku: 'C',
    ordered: 25,
    fulfilled: 10,
    outstanding: 15,
    reserved: 3,
    ready: 19,
    packed: 22,
  } as Line
  const user = mount(<Change choice={{ action: 'reserve', row }} close={vi.fn()} />)
  const submit = screen.getByRole('button', { name: 'Reserve packed stock' })
  await user.type(screen.getByRole('spinbutton'), '13')
  expect(submit).toBeDisabled()
  expect(screen.getByText(/exceeds the maximum of 12/)).toBeVisible()
  await user.click(screen.getByText(/Use maximum/))
  expect(screen.getByText('3 → 15')).toBeVisible()
  expect(screen.getByText('19 → 7')).toBeVisible()
  await user.click(submit)
  expect(post).not.toHaveBeenCalled()
  await user.click(screen.getByRole('checkbox'))
  await user.click(submit)
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/customer-order-fulfilment',
      { action: 'reserve', line_id: 14, quantity: 12, revision: 8, manual_confirmation: true },
      expect.any(String),
    ),
  )
})
