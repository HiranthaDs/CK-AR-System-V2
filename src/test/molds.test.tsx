import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { MoldMaster, ProductionPlans } from '../components/Molds'
import { api } from '../lib/api'
import { localIsoDate } from '../lib/format'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
const products = [24, 26].map((size) => ({
  id: String(size),
  name: size + '" Double Side Stand',
  product_category: 'Frame Stand',
  product_type: 'Double Side Stand',
  selling_price: 80,
  is_active: true,
}))
const data: Record<string, unknown[]> = {
  '/shift-settings': [{ day_start: '08:00:00', day_end: '16:45:00' }],
  '/products': products,
  '/mold-catalog': products.map((p) => ({
    ...p,
    product_name: p.name,
    mold_name: p.name.replace('Stand', 'Mold'),
    prefix: p.id + 'DS',
    next_no: p.id === '24' ? 5 : 2,
  })),
  '/molds': ['Active', 'Maintenance', 'Damaged', 'Retired', 'Active'].map((status, i) => ({
    id: 'm' + i,
    product_id: i === 4 ? '26' : '24',
    code: (i === 4 ? '26' : '24') + 'DS-M0' + (i === 4 ? 1 : i + 1),
    location: 'Block A',
    acquired_on: '2020-01-01',
    status,
  })),
  '/production-options': [
    { field: 'machine_category', active: true, label: 'Production' },
    {
      field: 'machine_type',
      parent: 'Production',
      label: 'Injection Molding Machine',
      active: true,
      production: true,
    },
  ],
  '/machines': ['Injection Molding Machine', 'Packing Machine', 'Crusher Machine'].map((kind, i) => ({
    id: 'machine' + i,
    name: kind,
    kind,
    location: 'Block B',
    category: i === 2 ? 'Conversions' : 'Production',
    status: 'Active',
  })),
}
function setup(master = false, plans: unknown[] = []) {
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = path === '/production-plans' ? plans : (data[path] ?? [])
    return Promise.resolve({ items, pages: 1, page: 1, page_size: 100, total: items.length })
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        {master ? (
          <MoldMaster company="ck" write initialProduct="24" onDismiss={() => {}} />
        ) : (
          <ProductionPlans company="ck" year={Number(localIsoDate().slice(0, 4))} write />
        )}
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), post }
}

it('preselects the saved product, groups codes and previews multiple physical tools', async () => {
  const { user, post } = setup(true)
  const form = within(await screen.findByRole('dialog'))
  await waitFor(() => expect(form.getByLabelText(/Final product name/)).toHaveValue('24'))
  expect(form.getByLabelText(/Product type/)).toHaveValue('Double Side Stand')
  expect(screen.getByText('4 total')).toBeVisible()
  expect(screen.getByText('1 maintenance')).toBeVisible()
  await user.clear(form.getByLabelText(/Quantity/))
  await user.type(form.getByLabelText(/Quantity/), '3')
  expect(form.getByText('24DS-M05 – 24DS-M07')).toBeVisible()
  await user.type(form.getByRole('combobox', { name: /Location/ }), 'Block C')
  await user.click(form.getByRole('button', { name: 'Add molds' }))
  expect(post).toHaveBeenCalledWith(
    '/molds',
    expect.objectContaining({ quantity: 3, product_id: '24', location: 'Block C' }),
  )
})
it('links selection in both directions, hides unavailable molds and clears the mold on packing', async () => {
  const { user, post } = setup()
  await user.click(await screen.findByText('New plan'))
  expect(screen.queryByLabelText(/^Mold/)).toBeNull()
  expect(screen.queryByText(/Crusher Machine/)).toBeNull()
  await user.selectOptions(screen.getByLabelText(/Machine/), 'machine0')
  const mold = screen.getByLabelText(/^Mold/)
  expect(within(mold).getAllByRole('option')).toHaveLength(3)
  await user.selectOptions(mold, 'm4')
  expect(screen.getByLabelText(/Final product name/)).toHaveValue('26')
  await user.selectOptions(screen.getByLabelText(/Final product name/), '24')
  expect(mold).toHaveValue('m0')
  expect(within(mold).getAllByRole('option')).toHaveLength(2)
  await user.selectOptions(mold, 'm0')
  await user.selectOptions(screen.getByLabelText(/Machine/), 'machine1')
  expect(screen.queryByLabelText(/^Mold/)).toBeNull()
  await user.type(screen.getByLabelText(/Planned units/), '50')
  await user.click(screen.getByText('Save plan'))
  expect(post).toHaveBeenCalledWith(
    '/production-plans',
    expect.objectContaining({ product_id: '24', machine_id: 'machine1', units: 50 }),
  )
  expect(post.mock.calls[0]?.[1]).not.toHaveProperty('mold_id')
})
it('disables an already reserved mold on another machine and submits Sri Lanka time', async () => {
  const day = localIsoDate()
  const { user, post } = setup(false, [
    {
      id: 'p',
      machine_id: 'another',
      mold_id: 'm0',
      product_id: '24',
      starts_at: day + 'T08:00:00+05:30',
      ends_at: day + 'T09:00:00+05:30',
      units: 10,
    },
  ])
  await user.click(await screen.findByText('New plan'))
  await user.selectOptions(screen.getByLabelText(/Machine/), 'machine0')
  expect(screen.getByRole('option', { name: /24DS-M01/ })).toBeDisabled()
  await user.selectOptions(screen.getByLabelText(/^Mold/), 'm4')
  await user.type(screen.getByLabelText(/Planned units/), '12')
  await user.click(screen.getByText('Save plan'))
  expect(post).toHaveBeenCalledWith(
    '/production-plans',
    expect.objectContaining({ product_id: '26', mold_id: 'm4', starts_at: day + 'T08:00:00+05:30', ends_at: day + 'T16:45:00+05:30' }),
  )
})
