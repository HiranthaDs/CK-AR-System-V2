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
    const datalist = document.getElementById(input.getAttribute('list') || '')
    await waitFor(() => expect(datalist?.querySelector('option[value="Packing helper"]')).toBeInTheDocument())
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
