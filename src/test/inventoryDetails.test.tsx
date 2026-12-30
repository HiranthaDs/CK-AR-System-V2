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
      active_company_code: 'CK',
      companies: [{company_id:'ar',code:'AR',permission_codes:['inventory.read']},
        {company_id:'hidden',code:'Hidden',permission_codes:[]}],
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
    vi.spyOn(api, 'get').mockResolvedValue({
      bulk: { item_count: 1, total_quantity: 10, shared_total_quantity: 15, total_value: 1000 },
      chips: { item_count: 1, total_quantity: 20, shared_total_quantity: 25, total_value: 2000 },
      finished: { item_count: 1, total_quantity: 30, shared_total_quantity: 40, total_value: 3000 },
      total_quantity: 60,
      shared_total_quantity: 80,
      total_value: 6000,
    })
    const list = vi.spyOn(api, 'list').mockResolvedValue({
      items: [{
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
      }],
      total: 1,
      page: 1,
      page_size: 25,
      pages: 1,
    })

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter><InventoryPage /></MemoryRouter>
      </QueryClientProvider>,
    )

    await user.click(await screen.findByRole('button', { name: 'View Finished products details' }))
    const dialog = screen.getByRole('dialog', { name: 'Finished products details' })
    expect(within(dialog).getByText('Blue crate')).toBeInTheDocument()
    expect(within(dialog).getByText(/LKR\s*250\.00/)).toBeInTheDocument()
    expect(within(dialog).getByText(/LKR\s*100\.00/)).toBeInTheDocument()
    expect(within(dialog).getAllByText('30')).not.toHaveLength(0)
    expect(within(dialog).getAllByText('40')).not.toHaveLength(0)
    await waitFor(() => expect(list).toHaveBeenCalledWith('/inventory/position', {
      page: 1,
      page_size: 25,
      descending: false,
      stage: 'finished',
    }, expect.any(AbortSignal), 'ck'))
  })
})

it('separates warehouse availability from the selected company stock',async()=>{
  const user = userEvent.setup()
  const stage = {item_count:1, total_quantity:0, shared_total_quantity:7, total_value:0, in_stock:0,shared_in_stock:1}
  vi.spyOn(api,'get').mockResolvedValue({bulk:stage,chips:stage,finished:stage,total_value:0})
  const list=vi.spyOn(api,'list').mockResolvedValue({items:[{
    item_id:'a',item_name:'Chip A',stage:'finished',quantity_on_hand:0,shared_quantity_on_hand:7,is_active:true,
  }],total:1,page:1,pages:1,page_size:30})
  render(<QueryClientProvider client={new QueryClient()}><InventoryPage/></QueryClientProvider>)
  expect(screen.queryByRole('button',{name:'Hidden'})).toBeNull()
  await user.click(screen.getByRole('button',{name:'AR'}))
  expect(await screen.findByText('AR stock value')).toBeInTheDocument()
  await user.selectOptions(screen.getByLabelText('Availability'),'out')
  expect(list).toHaveBeenCalledWith('/inventory/finished',expect.objectContaining({stock:'owned_out'}),expect.any(AbortSignal),'ar')
  expect(await screen.findByText('Out of stock',{selector: 'span'})).toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Shared warehouse'}))
  await user.selectOptions(screen.getByLabelText('Availability'),'in')
  expect(await screen.findByText('Available')).toBeInTheDocument()
  expect(list).toHaveBeenCalledWith('/inventory/finished',expect.objectContaining({stock:'shared_in'}),expect.any(AbortSignal),'ck')
})
