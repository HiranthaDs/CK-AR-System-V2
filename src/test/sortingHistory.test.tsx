import { ToastProvider } from '../components/Toast'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { FactoryPanel } from '../components/Factory'
import { api } from '../lib/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows sorting quantities, crew and waste breakdown and filters by raw material', async () => {
  const user = userEvent.setup()
  const event = {
    id: 'sort1', work_date: '2026-12-01', rm_id: 'rm1', input_qty: 100, output_qty: 82,
    loss: 3, crew: ['staff1'], notes: 'Morning batch',
    details: { waste: [{ category: 'Labels', kg: 10 }, { category: 'Caps', kg: 5 }] },
  }
  const records: Record<string, unknown[]> = {
    '/factory/stores': [
      { store: 'Bulk RM', rm_id: 'rm1', rm_type: 'PET' },
      { store: 'Bulk RM', rm_id: 'rm2', rm_type: 'HDPE' },
    ],
    '/factory/crew': [{ id: 'staff1', name: 'Nimal' }],
    '/factory/sorting': [event],
  }
  vi.spyOn(api, 'list').mockImplementation((path, query) => {
    if (path === '/factory/sorting' && query?.page_size === 100) {
      const page = Number(query.page)
      return Promise.resolve({ items: [{ ...event, id: String(page) }], total: 2, pages: 2, page, page_size: 100 })
    }
    const items = query?.rm_id === 'rm2' ? [] : records[path] ?? []
    return Promise.resolve({ items, total: items.length, page: 1, pages: 1, page_size: 20 })
  })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FactoryPanel company="ck" area="sort" write={false} />
    </QueryClientProvider>,
  )
  const table = await screen.findByRole('table', { name: 'Sorting history' })
  for (const value of ['PET', '100 kg', '82 kg', '82%', '15 kg', 'Labels 10 kg, Caps 5 kg', '3 kg', 'Nimal', 'Morning batch']) {
    expect(table).toHaveTextContent(value)
  }
  await user.selectOptions(screen.getByRole('combobox', { name: 'RM type' }), 'rm2')
  expect(await screen.findByText('No matching sorting records.')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(await screen.findByText('Morning batch')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Report' }))
  const report = await screen.findByRole('table', { name: 'Sorting report' })
  expect(report.querySelector('tfoot')).toHaveTextContent('Total2 records200 kg164 kg30 kgLabels 20 kg, Caps 10 kg6 kg82%')
  expect(screen.getByRole('button', { name: 'Save PDF' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Print' })).toBeEnabled()
})

it('fills the selected balance and requires a positive pure weight below the editable input', async () => {
  const user = userEvent.setup()
  const records: Record<string, unknown[]> = {
    '/factory/labels': [{ kind: 'Workflow' }],
    '/factory/stores': [
      { id: 'a', store: 'Bulk RM', rm_id: 'a', rm_type: 'PET', qty: 24.25 },
      { id: 'b', store: 'Bulk RM', rm_id: 'b', rm_type: 'HDPE', qty: 12 },
    ],
  }
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = records[path] ?? []
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 20, total: items.length })
  })
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <FactoryPanel company="ck" area="sort" write />
  </ToastProvider></QueryClientProvider>)
  await user.click(await screen.findByRole('button', { name: 'Sort bulk RM' }))
  const source = screen.getByRole('combobox', { name: /Source store/ })
  const input = screen.getByRole('spinbutton', { name: /Input · kg/ })
  const pure = screen.getByRole('spinbutton', { name: /Pure · kg/ })
  const save = screen.getByRole('button', { name: 'Save record' })
  expect(input).toBeRequired()
  expect(pure).toBeRequired()
  await user.selectOptions(source, 'a')
  expect(input).toHaveValue(24.25)
  expect(save).toBeDisabled()
  await user.clear(input)
  await user.type(input, '10')
  await user.type(pure, '10')
  expect(screen.getByText('Pure RM must be less than input.')).toBeVisible()
  expect(save).toBeDisabled()
  await user.clear(pure)
  await user.type(pure, '9.999999')
  expect(pure).toBeValid()
  expect(save).toBeEnabled()
  await user.selectOptions(source, 'b')
  expect(input).toHaveValue(12)
  expect(pure).toHaveValue(null)
  await user.selectOptions(source, '')
  expect(input).toHaveValue(null)
})

it('shows the selected Shredder source balance separately from bulk and other stock', async () => {
  const user = userEvent.setup()
  const client = new QueryClient()
  const stock = [
    { id: 'bulk', store: 'Bulk RM', rm_id: 'hips', rm_type: 'HIPS', qty: 10000 },
    { id: 'pure', store: 'Pure', rm_id: 'hips', rm_type: 'HIPS', qty: 9699.999998 },
    { id: 'abs', store: 'Pure', rm_id: 'abs', rm_type: 'ABS', qty: 5500 },
    { id: 'damage', store: 'Damaged', detail: 'Shredder', rm_id: 'hips', rm_type: 'HIPS', qty: 5 },
    { id: 'shredded', store: 'Shredded', rm_id: 'hips', rm_type: 'HIPS', qty: 100 },
  ]
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = path === '/factory/stores' ? stock : path === '/factory/labels' ? [{ kind: 'Workflow' }] : []
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  render(<QueryClientProvider client={client}><ToastProvider>
    <FactoryPanel company="ck" area="process" write launch={{ stage: 'Shredder', source: 'Pure', rm: '' }} />
  </ToastProvider></QueryClientProvider>)

  const form = within(await screen.findByRole('dialog', { name: 'Record conversion' }))
  expect(form.getByLabelText(/Start time/)).toHaveValue('08:30')
  expect(form.getByLabelText(/End time/)).toHaveValue('17:30')
  const source = form.getByRole('combobox', { name: /Source store/ })
  const input = form.getByRole('spinbutton', { name: /Input · kg/ })
  expect(within(source).queryByText(/kg|Bulk RM/)).not.toBeInTheDocument()
  await user.selectOptions(source, 'pure')
  const balance = form.getByText('Available Pure').parentElement
  expect(balance).toHaveTextContent('9,699.999998 kg')
  expect(input).toHaveAttribute('max', '9699.999998')
  client.setQueryData(['master', 'ck', '/factory/stores'], stock.map(row =>
    row.id === 'pure' ? { ...row, qty: 9600 } : row,
  ))
  expect(await form.findByText('9,600 kg', { selector: 'strong' })).toBeVisible()
  expect(input).toHaveAttribute('max', '9600')
  await user.selectOptions(source, 'abs')
  expect(balance).toHaveTextContent('5,500 kg')
  await user.selectOptions(source, 'damage')
  expect(balance).toHaveTextContent('Available Damaged')
  expect(balance).toHaveTextContent('5 kg')
  expect(input).toHaveAttribute('max', '5')
  await user.selectOptions(source, '')
  expect(balance).toHaveTextContent('—')
  expect(input).not.toHaveAttribute('max')
  await user.selectOptions(form.getByRole('combobox', { name: 'Process' }), 'Crusher')
  expect(balance).not.toBeInTheDocument()
  expect(source).toHaveTextContent('Shredded · HIPS · 100 kg')
})
