import type { Employee } from '../types/api'

export function isCasualWorker(employee: Employee) {
  return ['casual', 'part time', 'part-time', 'temporary', 'manpower'].includes(employee.employment_type?.trim().toLowerCase() ?? '')
}

export function normalizeNic(value: string) {
  const clean = value.trim().replace(/[\s-]/g, '').toUpperCase()
  return /^\d{9}[VX]$/.test(clean) ? '19' + clean.slice(0, 5) + '0' + clean.slice(5, 9) : clean
}


export interface CasualShift {
  id: string
  employee_id: string
  work_date: string
  checked_in_at: string
  checked_out_at: string | null
  standard_hours: number
  daily_rate: number
  work_units: number | null
  amount: number | null
  agency_id: string | null
  invoice_id: string | null
  daily_work_id: string | null
  notes: string | null
  cancelled_at: string | null
}

export interface ManpowerAgency {
  id: string
  name: string
  phone: string | null
  contact_name: string | null
  default_daily_rate: number
  status: 'active' | 'inactive'
}

export interface ManpowerWorker {
  id: string
  agency_id: string
  daily_rate: number | null
}

export interface ManpowerInvoice {
  id: string
  agency_id: string
  reference_no: string
  invoice_date: string
  total: number
  paid_amount: number
  balance_due: number
  status: 'posted' | 'reversed'
}

export interface ManpowerInvoiceLine {
  id: string
  invoice_id: string
  employee_id: string
  work_date: string
  work_units: number
  daily_rate: number
  amount: number
}

export interface ManpowerPayment {
  id: string
  invoice_id: string
  payment_date: string
  amount: number
  method: 'cash' | 'bank_transfer' | 'cheque'
  notes: string | null
  status: 'posted' | 'reversed'
}

export function workerQrValue(id: string) {
  return 'CKWORKER:' + id
}

export function workerIdFromQr(value: string) {
  return /^CKWORKER:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value.trim())?.[1]?.toLowerCase() ?? null
}

export function colomboDateTime(value: string | Date = new Date()) {
  return new Date(new Date(value).valueOf() + 330 * 60_000).toISOString().slice(0, 16)
}

export function colomboTimestamp(value: string) {
  return value + ':00+05:30'
}

export function shiftHours(shift: CasualShift) {
  return shift.checked_out_at ? Math.max(0, (Date.parse(shift.checked_out_at) - Date.parse(shift.checked_in_at)) / 3_600_000) : 0
}

export function paidWorkUnits(checkIn: string, checkOut: string, standardHours: number) {
  const hours = (Date.parse(checkOut) - Date.parse(checkIn)) / 3_600_000
  return Math.round(Math.max(0, Math.min(1, hours / standardHours)) * 10_000) / 10_000
}
