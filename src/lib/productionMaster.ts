import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { ShiftSettings } from '../types/api'
import { productionHours } from './productionInputs'

export function useProductionShift(company: string, enabled: boolean, shift = 'Day') {
  const { data } = useQuery({
    queryKey: ['shift-settings', company, 'production'],
    queryFn: async ({ signal }) => {
      const result = await api.list<ShiftSettings>(
        '/shift-settings', { page: 1, page_size: 1, fields: 'production' }, signal,
      )
      return result.items[0] ?? null
    },
    enabled,
    retry: false,
  })
  const dayStart = data?.day_start?.slice(0, 5) || '08:30'
  const dayEnd = data?.day_end?.slice(0, 5) || '17:30'
  const start = shift === 'Night' ? data?.night_start?.slice(0, 5) || dayEnd : dayStart
  const end = shift === 'Night' ? data?.night_end?.slice(0, 5) || dayStart : dayEnd
  return { start, end, hours: productionHours(start, end) }
}

async function all<T>(path: string, signal?: AbortSignal, year?: number) {
  const rows: T[] = []
  for (let page = 1; ; page++) {
    const [endpoint, machineId] = path.split('?machine_id=')
    const response = await api.list<T>(
      endpoint!,
      {
        page,
        page_size: 100,
        ...(year ? { from_date: year + '-01-01', to_date: year + '-12-31' } : {}),
        ...(machineId ? { machine_id: machineId } : {}),
      },
      signal,
    )
    rows.push(...response.items)
    if (page >= response.pages || !response.items.length) return rows
  }
}
export function useMaster<T>(company: string, path: string, enabled = true, year?: number) {
  return useQuery({
    queryKey: year ? ['master', company, path, year] : ['master', company, path],
    queryFn: ({ signal }) => all<T>(path, signal, year),
    enabled,
  })
}

export type FactoryLabel = { id: string; kind: string; name: string }
export const useFactory = (company: string) => useMaster<FactoryLabel>(company, '/factory/labels')
