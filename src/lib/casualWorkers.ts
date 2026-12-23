import type { Employee } from '../types/api'

export function isCasualWorker(employee: Employee) {
  return ['casual', 'part time', 'part-time', 'temporary', 'manpower'].includes(employee.employment_type?.trim().toLowerCase() ?? '')
}

export function normalizeNic(value: string) {
  const clean = value.trim().replace(/[\s-]/g, '').toUpperCase()
  return /^\d{9}[VX]$/.test(clean) ? '19' + clean.slice(0, 5) + '0' + clean.slice(5, 9) : clean
}

