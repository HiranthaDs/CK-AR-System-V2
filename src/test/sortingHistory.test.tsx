import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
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
