import { useQuery } from '@tanstack/react-query'
import { api } from './api'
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
