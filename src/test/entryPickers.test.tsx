import { BulkRmPurchaseDialog, type BulkRmPurchaseMutationInput } from '../components/BulkRmSetup'
import type { MutationReceipt } from '../types/api'
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteSelect } from '../components/RemoteSelect'
import { api, type ApiQuery } from '../lib/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('keeps stock search read-only, ignores stale matches and keeps an off-page selection visible', async () => {
  const user = userEvent.setup()
  const picked = vi.fn()
  const first = { id: '1', name: 'Stand', sku: 'FP-001' }
  const second = { id: '2', name: 'Stand', sku: 'FP-002' }
  vi.spyOn(api, 'list').mockImplementation(<T,>(_path: string, query?: ApiQuery) =>
    Promise.resolve({
      items: [query?.q === second.sku ? second : first] as T[],
      page: 1,
      page_size: 50,
      pages: 1,
      total: 1,
    }),
  )
  function Picker() {
    const [value, setValue] = useState('')
    return (
      <RemoteSelect<typeof first>
        label="Stock"
        endpoint="/inventory/finished"
        queryKey="stock-test"
        required
        value={value}
        onChange={setValue}
        onSelectItem={picked}
        optionValue={(item) => item.id}
        optionLabel={(item) => item.name + ' · ' + item.sku}
      />
    )
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Picker />
    </QueryClientProvider>,
  )
  const trigger = screen.getByRole('combobox', { name: 'Stock' })
  await user.click(trigger)
  await screen.findByRole('option', { name: /FP-001/ })
  expect(screen.queryByRole('button', { name: /add|use value|save/i })).toBeNull()
  await user.keyboard('FP-002{Enter}')
  expect(picked).not.toHaveBeenCalled()
  await screen.findByRole('option', { name: /FP-002/ })
  await user.keyboard('{ArrowDown}{Enter}')
  expect(picked).toHaveBeenCalledWith(second)
  await waitFor(() => expect(trigger).toHaveTextContent('Stand · FP-002'))
  await user.click(trigger)
  await screen.findByRole('option', { name: /FP-001/ })
  await user.keyboard('{Escape}')
  expect(trigger).toHaveTextContent('Stand · FP-002')
})

it('fills the selected supplier contact and clears the old number when the name changes', async () => {
  const user = userEvent.setup()
  const suppliers = [
    { id: '1', supplier_name: 'Example', supplier_phone: '0771000000' },
    { id: '2', supplier_name: 'Example', supplier_phone: '0772000000' },
    { id: '3', supplier_name: 'Example', supplier_phone: '0773000000', status: 'reversed' },
  ]
  vi.spyOn(api, 'list').mockImplementation(<T,>(path: string) =>
    Promise.resolve({
      items: (path === '/rm-purchases' ? suppliers : []) as T[],
      page: 1,
      pages: 1,
      page_size: 100,
      total: 3,
    }),
  )
  function Purchase() {
    const mutation = useMutation<MutationReceipt, Error, BulkRmPurchaseMutationInput>({})
    return <BulkRmPurchaseDialog open company="ck" record={null} mutation={mutation} onClose={() => {}} />
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Purchase />
    </QueryClientProvider>,
  )
  const name = screen.getByRole('combobox', { name: 'Supplier name' })
  const phone = screen.getByLabelText('Supplier phone')
  await user.type(name, 'Example')
  expect(phone).toHaveValue('')
  expect(screen.queryByRole('option', { name: /0773/ })).toBeNull()
  await user.click(await screen.findByRole('option', { name: /0772/ }))
  expect(name).toHaveValue('Example')
  expect(phone).toHaveValue('0772000000')
  await user.clear(name)
  expect(phone).toHaveValue('')
})

it('uses the last posted material price and accepts an exact bill total without a master', async () => {
  const user = userEvent.setup()
  const bill = (purchase_date: string, price: number, status = 'posted') => ({
    id: String(price),
    purchase_date,
    status,
    purchase_items: [{ inventory_items: { name: 'Blue resin' }, rate_per_kg: price }],
  })
  const bills = [
    bill('2024-01-01', 11),
    bill('2025-01-01', 15),
    bill('2025-01-02', 16, 'reversed'),
    bill('2099-01-01', 20),
  ]
  vi.spyOn(api, 'list').mockImplementation(<T,>(path: string) =>
    Promise.resolve({
      items: (path === '/rm-purchases' ? bills : []) as T[],
      page: 1,
      pages: 1,
      page_size: 100,
      total: 4,
    }),
  )
  const save = vi.fn()
  function Purchase() {
    const mutation = useMutation<MutationReceipt, Error, BulkRmPurchaseMutationInput>({ mutationFn: save })
    return <BulkRmPurchaseDialog open company="ck" record={null} mutation={mutation} onClose={() => {}} />
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Purchase />
    </QueryClientProvider>,
  )
  await user.click(screen.getByRole('button', { name: 'Material 1' }))
  await user.click(await screen.findByRole('option', { name: 'Blue resin' }))
  const rate = screen.getByLabelText('Rate 1')
  expect(rate).toHaveValue(15)
  const date = screen.getByLabelText(/Purchase date/)
  fireEvent.change(date, { target: { value: '2024-05-01' } })
  await waitFor(() => expect(rate).toHaveValue(11))
  await user.type(screen.getByLabelText('Quantity 1'), '30000')
  const total = screen.getByLabelText('Total cost 1')
  expect(total).toHaveValue(330000)
  await user.clear(total)
  await user.type(total, '100000')
  fireEvent.change(date, { target: { value: '2025-05-01' } })
  expect(rate).toHaveValue(3.333333)
  await user.click(screen.getByText('Save purchase & create invoice'))
  await waitFor(() => expect(save).toHaveBeenCalled())
  expect(save.mock.calls[0]?.[0].body.items).toEqual([
    {
      material_type: 'Blue resin',
      quantity_kg: 30000,
      rate_per_kg: 3.333333,
      total_cost: 100000,
      notes: null,
    },
  ])
})
