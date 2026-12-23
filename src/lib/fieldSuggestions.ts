import { useQuery } from '@tanstack/react-query'
import { api, getActiveCompanyId } from './api'

export type SavedField =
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

export function useSavedFieldOptions(field: SavedField, {
  enabled = true, context = '', presets = [],
}: { enabled?: boolean; context?: string; presets?: readonly string[] } = {}) {
  const company = getActiveCompanyId()
  const contextKey = field === 'bank_branch' ? normalizeSuggestion(context) : ''
  const query = useQuery({
    queryKey: ['field-suggestions', company, field, contextKey],
    enabled: enabled && !!company && (field !== 'bank_branch' || !!contextKey),
    queryFn: async ({ signal }) => {
      const values: string[] = []
      for (let page = 1; ; page++) {
        const response = await api.list<FieldSuggestion>('/field-suggestions', {
          field, context: contextKey, page, page_size: 100, sort: 'value', descending: false,
        }, signal)
        values.push(...response.items.map(row => row.value))
        if (page >= Math.max(1, response.pages)) return values
      }
    },
    retry: false,
  })
  return mergeFieldOptions(presets, query.data ?? [])
}
