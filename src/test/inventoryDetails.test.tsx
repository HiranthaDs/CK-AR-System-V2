import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { InventoryPage } from '../pages/InventoryPage'

vi.mock('../layout/AppShell', () => ({
  useAppContext: () => ({
    me: {
      active_company_id: 'ck',
      permission_codes: ['inventory.read', 'inventory.write', 'reports.read'],
      active_company_code: 'CK',
      companies: [
        { company_id: 'ar', code: 'AR', permission_codes: ['inventory.read'] },
        { company_id: 'hidden', code: 'Hidden', permission_codes: [] },
      ],
      active_company_name: 'CK Plastics',
    },
  }),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('inventory summary drill-downs', () => {
  it('opens finished-product details with quantities, values, costs, and selling prices', async () => {
    const user = userEvent.setup()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const list = vi.spyOn(api, 'list').mockImplementation((path) =>
      Promise.resolve({
        items:
          path === '/inventory/ledger'
            ? [
                {
                  id: 1,
                  company_id: 'ck',
                  item_id: 'finished-1',
                  item_name: 'Blue crate',
                  reason: 'Production',
                  reference_no: 'PR-01',
                  machine: 'Injection 01',
                  operator_name: 'Test operator',
                  unit: 'unit',
                  source_type: 'production_run',
                  quantity_delta: 30,
                  balance: 30,
                  value_delta: 3000,
                },
              ]
            : [
                {
                  item_id: 'finished-1',
                  sku: 'FP-001',
                  item_name: 'Blue crate',
                  stage: 'finished',
                  unit: 'unit',
                  quantity_on_hand: 30,
                  shared_quantity_on_hand: 40,
                  selling_price: 250,
                  average_unit_cost: 100,
                  inventory_value: 3000,
                  is_active: true,
                },
              ],
        total: 1,
        page: 1,
        page_size: 25,
        pages: 1,
      }),
    )

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <InventoryPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await user.click(await screen.findByRole('button', { name: 'View Finished products details' }))
    await user.click(await screen.findByRole('button', { name: 'Blue crate' }))
    const dialog = screen.getByRole('dialog', { name: 'Blue crate' })
    expect(within(dialog).getByText(/LKR\s*250\.00/)).toBeInTheDocument()
    expect(within(dialog).getByText(/LKR\s*100\.00/)).toBeInTheDocument()
    expect(within(dialog).getAllByText('30')).not.toHaveLength(0)
    expect(within(dialog).getAllByText('40')).not.toHaveLength(0)
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith(
        '/inventory/ledger',
        expect.objectContaining({ item_id: 'finished-1' }),
        expect.any(AbortSignal),
        'ck',
      ),
    )
    await user.click(await within(dialog).findByRole('button', { name: 'PR-01' }))
    expect(within(dialog).getByText(/Test operator/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Close entry' }))
    expect(within(dialog).queryByText(/Test operator/)).toBeNull()
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const minimum = within(dialog).getByRole('spinbutton')
    await user.clear(minimum)
    await user.type(minimum, '45')
    await user.click(within(dialog).getByRole('button', { name: 'Save minimum' }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/inventory/minimum', { item_id: 'finished-1', minimum: 45 }),
    )
  })
})

it('separates warehouse availability from company stock and applies owner minimums', async () => {
  const user = userEvent.setup()
  const list = vi.spyOn(api, 'list').mockImplementation((_path, _query, _signal, company) =>
    Promise.resolve({
      items: [
        {
          item_id: 'a',
          item_name: 'Chip A',
          stage: 'chip',
          unit: 'kg',
          quantity_on_hand: company === 'ar' ? 7 : 0,
          minimum: 9,
          shared_quantity_on_hand: 7,
          is_active: true,
        },
      ],
      total: 1,
      page: 1,
      pages: 1,
      page_size: 100,
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InventoryPage />
    </QueryClientProvider>,
  )
  expect(screen.queryByRole('button', { name: 'Hidden' })).toBeNull()
  await user.click(await screen.findByRole('button', { name: 'View Out of stock details' }))
  expect(screen.getByText('Chip A')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'AR' }))
  await user.click(await screen.findByRole('button', { name: 'View Low stock details' }))
  expect(screen.getByText('Short 2')).toBeInTheDocument()
  expect(list).toHaveBeenCalledWith('/inventory/watch', expect.anything(), expect.any(AbortSignal), 'ar')
  await user.click(screen.getByRole('button', { name: 'Shared warehouse' }))
  await user.selectOptions(screen.getByLabelText('Availability'), 'in')
  expect(screen.getByText('7 kg')).toBeInTheDocument()
  expect(screen.getAllByText('7')).toHaveLength(2)
  expect(screen.getByRole('columnheader', { name: 'CK' })).toBeInTheDocument()
  expect(screen.getByRole('columnheader', { name: 'AR' })).toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: 'Reports' })).toBeNull()
})
