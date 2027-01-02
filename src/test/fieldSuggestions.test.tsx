import { FactoryMaster } from '../components/Factory'
import { ToastProvider } from '../components/Toast'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SavedSuggestionInput } from '../components/SavedSuggestionInput'
import { mergeFieldOptions } from '../lib/fieldSuggestions'
import { api, setActiveCompanyId } from '../lib/api'
import type { Page } from '../types/api'

afterEach(() => { cleanup(); setActiveCompanyId(null); vi.restoreAllMocks() })

describe('saved field suggestions', () => {
  it('merges custom values with presets without duplicates caused by case or whitespace', () => {
    expect(mergeFieldOptions(['Manager', 'Machine operator'], [' manager ', 'MACHINE   OPERATOR', 'Packing helper', '   ']))
      .toEqual(['Manager', 'Machine operator', 'Packing helper'])
  })

  it('loads previously saved roles and still accepts a new value', async () => {
    setActiveCompanyId('company-a')
    const list = vi.spyOn(api, 'list').mockImplementation(<T,>(): Promise<Page<T>> => Promise.resolve({
      items: [{ id: 'saved', value: 'Packing helper' } as T], page: 1, pages: 1, page_size: 100, total: 1,
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}>
      <label>Job role <SavedSuggestionInput fieldKey="job_role" presets={['Manager']} /></label>
    </QueryClientProvider>)
    const input = screen.getByRole('combobox', { name: 'Job role' })
    await userEvent.click(input)
    expect(await screen.findByRole('option', { name: 'Packing helper' })).toBeInTheDocument()
    await userEvent.keyboard('pack{Enter}')
    expect(input).toHaveValue('Packing helper')
    await userEvent.clear(input)
    expect(list).toHaveBeenCalledWith('/field-suggestions', expect.objectContaining({ field: 'job_role' }), expect.anything())
    await userEvent.type(input, 'New job role')
    expect(input).toHaveValue('New job role')
  })

  it('requests bank branches only in their selected bank context', async () => {
    setActiveCompanyId('company-a')
    const list = vi.spyOn(api, 'list').mockResolvedValue({ items: [], page: 1, pages: 0, page_size: 100, total: 0 })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { rerender } = render(<QueryClientProvider client={client}><SavedSuggestionInput fieldKey="bank_branch" contextKey="" /></QueryClientProvider>)
    expect(list).not.toHaveBeenCalled()
    rerender(<QueryClientProvider client={client}><SavedSuggestionInput fieldKey="bank_branch" contextKey="Bank  of Ceylon" /></QueryClientProvider>)
    await waitFor(() => expect(list).toHaveBeenCalledWith('/field-suggestions', expect.objectContaining({
      field: 'bank_branch', context: 'bank of ceylon',
    }), expect.anything()))
  })
})

it('removes a saved custom suggestion without offering removal of a normalized preset', async () => {
  setActiveCompanyId('company-a')
  const rows = [{ id: 'a', value: ' manager ' }, { id: 'b', value: 'Packing helper' }]
  vi.spyOn(api, 'list').mockImplementation(() => Promise.resolve({
    items: [...rows], page: 1, pages: 1, page_size: 100, total: rows.length,
  }))
  const post = vi.spyOn(api, 'post').mockImplementation(() => {
    rows.pop()
    return Promise.resolve({})
  })
  render(<QueryClientProvider client={new QueryClient()}>
    <SavedSuggestionInput fieldKey="job_role" presets={['Manager']} />
  </QueryClientProvider>)
  await userEvent.click(screen.getByRole('button', { name: 'Choose or add Job role' }))
  const remove = await screen.findByRole('button', { name: 'Remove Packing helper' })
  expect(screen.queryByRole('button', { name: 'Remove Manager' })).toBeNull()
  await userEvent.click(remove)
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(post).not.toHaveBeenCalled()
  await userEvent.click(remove)
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(post).toHaveBeenCalledWith('/field-suggestions/remove', { source: 'saved', id: 'b' })
  await waitFor(() => expect(remove).not.toBeInTheDocument())
})

it('removes a waste option inside the open picker and keeps the other options', async () => {
  setActiveCompanyId('ck')
  const rows = [{ id: 'iron', name: 'Iron', kind: 'Waste' }, { id: 'sample', name: 'Sample', kind: 'Waste' }]
  vi.spyOn(api, 'list').mockImplementation(() => Promise.resolve({
    items: [...rows], page: 1, pages: 1, page_size: 100, total: rows.length,
  }))
  const post = vi.spyOn(api, 'post').mockImplementation(() => {
    rows.pop()
    return Promise.resolve({})
  })
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <FactoryMaster company="ck" kind="Waste" write admin />
  </ToastProvider></QueryClientProvider>)
  await userEvent.click(await screen.findByRole('button', { name: 'Waste category' }))
  await userEvent.click(screen.getByRole('button', { name: 'Remove Sample' }))
  expect(post).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(post).toHaveBeenCalledWith('/field-suggestions/remove', { source: 'factory', id: 'sample' })
  await waitFor(() => expect(screen.queryByRole('option', { name: 'Sample' })).toBeNull())
  expect(screen.getByRole('option', { name: 'Iron' })).toBeInTheDocument()
})
