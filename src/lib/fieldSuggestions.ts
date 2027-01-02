import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getActiveCompanyId } from './api'

export const BULK_RM_TYPES = [
  'ABS',
  'HIPS',
  'PP - Polypropylene',
  'HDPE - High Density Polyethylene',
  'LDPE - Low Density Polyethylene',
  'LLDPE - Linear Low Density Polyethylene',
  'PET - Polyethylene Terephthalate',
  'PVC - Polyvinyl Chloride',
  'Black Masterbatch',
  'Color Masterbatch',
  'Packing Bags',
] as const

export const BANK_NAMES = [
  'Bank of Ceylon',
  'Peoples Bank',
  'Commercial Bank',
  'Hatton National Bank',
  'Sampath Bank',
  'Seylan Bank',
  'National Savings Bank',
]

export type SavedField =
  | 'catalog_material'
  | 'catalog_dimensions'
  | 'catalog_packaging'
  | 'catalog_colours'
  | 'mold_location'
  | 'cheque_bank'
  | 'job_role'
  | 'department'
  | 'bank_name'
  | 'bank_branch'
  | 'machine'
  | 'bulk_rm_type'
  | 'product_category'
  | 'conversion_work_type'

interface FieldSuggestion {
  id: string
  value: string
}

export function normalizeSuggestion(value: string) {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Keep the preset order and spelling, then add persisted custom values once. */
export function mergeFieldOptions(presets: readonly string[], saved: readonly string[]) {
  const values = new Map<string, string>()
  for (const value of [...presets, ...saved]) {
    const key = normalizeSuggestion(value)
    if (key && !values.has(key)) values.set(key, value.trim().replace(/\s+/g, ' '))
  }
  return [...values.values()]
}

export function useRemoveSuggestion() {
  const cache = useQueryClient()
  const company = getActiveCompanyId()
  return async (source: 'factory' | 'saved', id: string) => {
    if (company !== getActiveCompanyId()) throw new Error('Company changed. Reopen the form.')
    await api.post('/field-suggestions/remove', { source, id })
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['field-suggestions', company] }),
      cache.invalidateQueries({ queryKey: ['master', company, '/factory/labels'] }),
    ])
  }
}

export function useSavedFieldOptions(field: SavedField, {
  enabled = true, context = '', presets = [],
}: { enabled?: boolean; context?: string; presets?: readonly string[] } = {}) {
  const company = getActiveCompanyId()
  const remove = useRemoveSuggestion()
  const contextKey = field === 'bank_branch' ? normalizeSuggestion(context) : ''
  const query = useQuery({
    queryKey: ['field-suggestions', company, field, contextKey],
    enabled: enabled && !!company && (field !== 'bank_branch' || !!contextKey),
    queryFn: async ({ signal }) => {
      const values: FieldSuggestion[] = []
      for (let page = 1; ; page++) {
        const response = await api.list<FieldSuggestion>('/field-suggestions', {
          field, context: contextKey, page, page_size: 100, sort: 'value', descending: false,
        }, signal)
        values.push(...response.items)
        if (page >= Math.max(1, response.pages)) return values
      }
    },
    retry: false,
  })
  const rows = query.data ?? []
  const fixed = new Set(presets.map(normalizeSuggestion))
  const saved = new Map(rows.map(row => [normalizeSuggestion(row.value), row.id]))
  return {
    options: mergeFieldOptions(presets, rows.map(row => row.value)),
    removeOption: (value: string) => {
      const key = normalizeSuggestion(value)
      const id = saved.get(key)
      return id && !fixed.has(key) ? () => remove('saved', id) : undefined
    },
  }
}
