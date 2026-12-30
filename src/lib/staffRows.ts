import { employeeNumberRange } from './employeeNumberRange'
import { api } from './api'

export async function fetchStaffRows<T>(
  path: string,
  filters: Parameters<typeof api.list<T>>[1],
  signal: AbortSignal,
  verifyComplete = false,
) {
  const rows: T[] = []
  const ids = new Set<string>()
  for (let page = 1; ; page += 1) {
    const result = await api.list<T>(path, { ...filters, page, page_size: 100 }, signal)
    if (verifyComplete) {
      if (result.page !== page || !Number.isInteger(result.pages) || !Number.isInteger(result.total))
        throw Error('Could not verify all pages. Refresh the report.')
      for (const item of result.items) {
        const row = item as { id?: string; source_id?: string; source_type?: string }
        const id = row.id ?? (row.source_id && row.source_type + '/' + row.source_id)
        if (!id) continue
        if (ids.has(id)) throw Error('Duplicate records across pages. Refresh the report.')
        ids.add(id)
      }
      if (result.total_is_estimate || result.count_is_estimate) {
        rows.push(...result.items)
        if (result.items.length < result.page_size) return rows
        continue
      }
      if (page >= result.pages && rows.length + result.items.length !== result.total)
        throw Error('Records changed during export. Refresh the report.')
    }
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

// Mirror the company sequence used by the insert trigger. Include inactive
// employees and ignore legacy IDs, gaps and other companies' numbers.
export function nextEmployeeNumber(companyCode: string, directory: readonly {employee_no?: string | null | undefined}[]) {
  const prefix = companyCode.toUpperCase() + '-EMP-'
  const range = employeeNumberRange(companyCode.toUpperCase())
  let highest = (range?.min ?? 1) - 1
  for (const {employee_no} of directory) {
    if (!employee_no?.startsWith(prefix)) continue
    const suffix = employee_no.slice(prefix.length)
    if (!/^[0-9]+$/.test(suffix)) continue
    const number = Number(suffix)
    if (!range || number <= range.max) highest = Math.max(highest, number)
  }
  if (range && highest >= range.max) return null
  return prefix + String(highest + 1).padStart(3, '0')
}
