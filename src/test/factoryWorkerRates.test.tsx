import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { FactoryForm } from '../components/Factory'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const workDate = '2026-11-15'
const crusher = { id: 'type', name: 'Crusher', status: 'active' }
const original = { id: 'old', conversion_type_id: 'type', work_type: 'Grinding', rate_per_kg: 5, status: 'active', effective_from: workDate }

function setup(types: unknown[], rates: unknown[], stage = 'Crusher', preview = false) {
  const data: Record<string, unknown[]> = {
    '/conversion-types': types,
    '/piecework-rates': rates,
    '/factory/crew': [{ id: 'worker', name: 'Anil', status: 'active' }],
    '/production-options': [
      { field: 'machine_category', label: 'Conversions', active: true },
      { field: 'machine_type', parent: 'Conversions', label: 'Crusher', active: true, conversion: true },
    ],
    '/machines': [{ id: 'machine', category: 'Conversions', name: 'Crusher 1', kind: 'Crusher', status: 'Active' }],
  }
  vi.spyOn(api, 'list').mockImplementation(async path => {
    const items = data[path] ?? []
    return { items, total: items.length, page: 1, page_size: 100, pages: 1 }
  })
  const post = vi.spyOn(api, 'post').mockImplementation(async (path, body) => {
    const id = path === '/conversion-types' ? 'type' : 'new'
    data[path] = [...(data[path] ?? []), { ...body, id }]
    return { id }
  })
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <FactoryForm company="ck" action="process" initialStage={stage} selected="stock" close={vi.fn()}
      labels={[]} inspections={[]} initialProduct={null} previewReason={preview ? 'Preview only' : undefined}
      stock={[{ id: 'stock', store: stage === 'Crusher' ? 'Shredded' : 'Crushed', rm_type: 'ABS', name: 'ABS', rm_id: 'abs', detail: '', qty: 100 }]} />
  </ToastProvider></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText(/Date/), { target: { value: workDate } })
  return { user: userEvent.setup(), post }
}

async function saveRate(user: ReturnType<typeof userEvent.setup>) {
  const dialog = within(await screen.findByRole('dialog', { name: 'Add conversion rate' }))
  expect(dialog.getByLabelText('Rate conversion type')).toHaveValue('type')
  expect(dialog.getByLabelText('Rate conversion type')).toBeDisabled()
  expect(dialog.getByLabelText(/Effective from/)).toHaveValue(workDate)
  const price = dialog.getByRole('spinbutton', { name: 'Rate per kg' })
  await user.clear(price)
  await user.type(price, '12.5')
  await user.click(dialog.getByRole('button', { name: 'Save rate' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add conversion rate' })).toBeNull())
}

it('sets up a missing process and rate without losing the draft, then posts the selected rate ID', async () => {
  const { user, post } = setup([], [])
  await user.selectOptions(screen.getByLabelText('Machine'), await screen.findByRole('option', { name: /Crusher 1/ }))
  await user.selectOptions(screen.getByLabelText('Employee'), 'worker')
  await user.type(screen.getByLabelText(/Input · kg/), '20')
  await user.type(screen.getByLabelText(/Output · kg/), '18')
  await user.type(screen.getByLabelText('Notes'), 'Batch A')
  await user.click(screen.getByText('Add rate'))
  expect(post).not.toHaveBeenCalled()
  await user.click(await screen.findByText('Save type & continue'))
  await saveRate(user)
  expect(post).toHaveBeenCalledWith('/conversion-types', expect.objectContaining({ name: 'Crusher', status: 'active' }))
  expect(post).toHaveBeenCalledWith('/piecework-rates', expect.objectContaining({
    conversion_type_id: 'type', work_type: 'Crusher', effective_from: workDate, rate_per_kg: 12.5, status: 'active',
  }))
  expect(screen.getByLabelText('Rate per kg')).toHaveValue('new')
  expect(screen.getByText(/Estimated pay/)).toHaveTextContent('250.00')
  expect(post).toHaveBeenCalledTimes(2)
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByText('Save record'))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/factory', expect.objectContaining({
    process: 'Crusher', source: 'stock', type_id: 'type', date: workDate, machine: 'machine', notes: 'Batch A',
    workers: [{ employee_id: 'worker', quantity_kg: 20, rate_per_kg: 12.5, rate_id: 'new', task: 'Crusher' }],
  }), expect.any(String)))
})

it('keeps the first worker’s rate when a second worker gets a new rate', async () => {
  const { user, post } = setup([crusher], [original])
  await screen.findByRole('option', { name: /Grinding/ })
  await user.click(screen.getByText('Add worker'))
  await user.click(screen.getAllByText('Add rate')[1]!)
  await saveRate(user)
  const fields = screen.getAllByLabelText('Rate per kg')
  expect(fields[0]).toHaveValue('old')
  expect(fields[1]).toHaveValue('new')
  expect(post).toHaveBeenCalledTimes(1)
  fireEvent.change(screen.getByLabelText(/Date/), { target: { value: '2026-11-14' } })
  expect(screen.queryByRole('option', { name: /Grinding/ })).toBeNull()
  expect(screen.getByText('Save record')).toBeDisabled()
})

it('keeps a newly saved washing rate unavailable pending method approval', async () => {
  const { user, post } = setup([{ ...crusher, name: 'Washing' }], [], 'Washing')
  await screen.findByText(/No approved Machine rate/)
  await user.click(screen.getByText('Add rate'))
  await saveRate(user)
  expect(post).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText('Rate per kg')).toHaveValue('')
  expect(screen.getByText('Save record')).toBeDisabled()
})

it('does not offer rate creation in a read-only preview', async () => {
  setup([crusher], [], 'Crusher', true)
  await screen.findByText(/No active worker rate/)
  expect(screen.queryByText('Add rate')).toBeNull()
})
