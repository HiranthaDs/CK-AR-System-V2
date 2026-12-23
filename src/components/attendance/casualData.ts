import { api } from '../../lib/api'

export async function allRows<T>(path: string, filters: Record<string, string>, signal: AbortSignal) {
  const rows: T[] = []
  for (let page = 1; ; page++) {
    const result = await api.list<T>(path, { ...filters, page, page_size: 100 }, signal)
    rows.push(...result.items)
    if (page >= Math.max(1, result.pages)) return rows
  }
}
