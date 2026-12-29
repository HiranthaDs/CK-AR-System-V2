import { useQuery } from '@tanstack/react-query'
import { api } from './api'
async function all<T>(path: string, signal?: AbortSignal) {
  const rows: T[] = []
  for (let page = 1; ; page++) {
    const [endpoint, machineId] = path.split('?machine_id=')
    const response = await api.list<T>(
      endpoint!,
      { page, page_size: 100, ...(machineId ? { machine_id: machineId } : {}) },
      signal,
    )
    rows.push(...response.items)
    if (page >= response.pages || !response.items.length) return rows
  }
}
export function useMaster<T>(company: string, path: string, enabled = true) {
  return useQuery({ queryKey: ['master', company, path], queryFn: ({ signal }) => all<T>(path, signal), enabled })
}
