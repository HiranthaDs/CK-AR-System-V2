import { api } from './api'

export async function fetchStaffRows<T>(
  path: string,
  filters: Parameters<typeof api.list<T>>[1],
  signal: AbortSignal,
) {
  const rows: T[] = []
  for (let page = 1; ; page += 1) {
    const result = await api.list<T>(path, { ...filters, page, page_size: 100 }, signal)
    rows.push(...result.items)
    if (page >= Math.max(1, result.pages || 1)) return rows
  }
}

export function salaryMonthRange(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { from_date: undefined, to_date: undefined }
  const year = Number(month.slice(0, 4))
  const monthNumber = Number(month.slice(5, 7))
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return {
    from_date: `${month}-01`,
    to_date: `${month}-${String(lastDay).padStart(2, '0')}`,
  }
}
