import { numberValue, titleCase } from './format'
import type { SpecialOt, AttendanceDay, AttendanceHistoryEntry, Employee, OvertimeBand, ShiftSettings, ShiftAttendancePolicy, AttendanceRule } from '../types/api'

export const attendancePayrollTypes = new Set(['attendance_late', 'attendance_no_pay', 'attendance_overtime', 'attendance_ot_target', 'daily_allowance'])

export function templateRateLabel(rate: SpecialOt) {
  return (rate.mode==='full' ? 'Full OT' : 'Half OT')+' · '+rate.factor+'× '+
    (rate.basis==='basic' ? 'basic hourly rate' : 'employee OT rate')+' · '+rate.target+'× OT target'
}

export function formatFingerprintUid(uid: number | null) {
  if (uid === null) return '—'
  return String(uid).padStart(8, '0')
}

export function fingerprintUidRange(companyCode: string) {
  if (companyCode === 'CK') return { min: 1, max: 500 }
  if (companyCode === 'AR') return { min: 501, max: 1000 }
  return null
}

export function parseFingerprintUid(value: string, range: { min: number; max: number }) {
  const input = value.trim()
  if (!/^[0-9]{1,8}$/.test(input)) return null
  const uid = Number(input)
  return uid >= range.min && uid <= range.max ? uid : null
}

export function getClockMinutes(time: string) {
  const [hour = 0, minute = 0] = time.slice(0, 5).split(':').map(Number)
  return hour * 60 + minute
}

// Minutes relative to midnight on the roster date, including the next morning.
export function shiftTimeline(inTime: string, outTime: string, shiftStart: string, shiftEnd: string) {
  const start = getClockMinutes(shiftStart)
  const endClock = getClockMinutes(shiftEnd)
  const overnight = endClock < start
  const end = endClock + (overnight ? 1440 : 0)
  const arrivalClock = getClockMinutes(inTime)
  const arrival = arrivalClock + (overnight && arrivalClock <= endClock ? 1440 : 0)
  const departureClock = getClockMinutes(outTime)
  const departure = departureClock + (arrival - arrivalClock) + (departureClock < arrivalClock ? 1440 : 0)
  return { start, end, arrival, departure }
}

export function shiftCalendarDate(workDate: string, minutes: number) {
  const day = Date.parse(workDate)
  if (!Number.isFinite(day)) return ''
  return new Date(day + Math.floor(minutes / 1440) * 86400000).toISOString().slice(0, 10)
}

export function isFingerprintCheckoutWithinShift(workDate: string, checkoutDate: string, checkoutTime: string, shiftStart: string, shiftEnd: string) {
  if (workDate === checkoutDate) return true

  const start = getClockMinutes(shiftStart)
  return checkoutDate === shiftCalendarDate(workDate, 1440) && getClockMinutes(shiftEnd) < start && getClockMinutes(checkoutTime) < start
}

// The scan window determines when a punch needs review. Count the actual
// time worked outside the shift, applying the OT minimum and rounding once.
export function calculateAttendance(
  inTime: string, outTime: string, shift: ShiftSettings, night: boolean, rounding = 30,
  policy?: Pick<ShiftAttendancePolicy, 'ot_enabled' | 'ot_minimum_minutes' | 'ot_rounding_minutes'>,
) {
  if (!inTime) return { late: 0, blocks: 0, total: 0, day: 0, ot: 0 }
  const { start, end, arrival, departure } = shiftTimeline(inTime, outTime,
    night ? shift.night_start : shift.day_start, night ? shift.night_end : shift.day_end)
  const late = Math.max(0, arrival - start)
  const blocks = Math.ceil(late / rounding)
  if (!outTime || outTime === inTime) return { late, blocks, total: 0, day: 0, ot: 0 }
  const early = Math.max(0, Math.min(departure, start) - arrival)
  const extra = Math.max(0, departure - Math.max(arrival, end))
  const minutes = early + extra
  const step = policy?.ot_rounding_minutes ?? 1
  const eligible = (policy?.ot_enabled ?? !night) && minutes >= (policy?.ot_minimum_minutes ?? 0)
  return {
    late,
    blocks,
    total: (departure - arrival) / 60,
    day: Math.min(8, Math.max(0, Math.min(departure, end) - Math.max(arrival, start)) / 60),
    ot: eligible ? Math.floor(minutes / step) * step / 60 : 0,
  }
}

export function manualOtMinutes(hours: string) {
  const input = hours.trim()
  if (!input) return 0
  if (!/^[+-]?(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(input)) return null
  const value = Number(input)
  return Math.abs(value) <= 24 ? Math.round(value * 60) : null
}

export interface OtPricing {
  rate: number
  bands: OvertimeBand[]
}

// Match apply_attendance_rules: only actual post-shift minutes use rate bands.
// Calculate in cents and round once after combining the different rates.
export function previewOtPay(
  pricing: OtPricing, timeline: ReturnType<typeof shiftTimeline>, autoMinutes: number, adjustment: number,
) {
  const minutes = autoMinutes + adjustment
  const { arrival, departure, end } = timeline
  const offset = Math.max(0, arrival - end)
  const afterShift = Math.min(autoMinutes, departure - Math.max(arrival, end))
  const bandMinutes = Math.max(0, afterShift + Math.min(0, adjustment))
  const baseCents = Math.round(pricing.rate * 100)
  let weightedCents = baseCents * minutes
  for (const band of pricing.bands) {
    const from = Math.max(offset, band.from_minute)
    const to = Math.min(offset + bandMinutes, band.to_minute)
    weightedCents += Math.max(0, to - from) * (Math.round(band.hourly_rate * 100) - baseCents)
  }
  const amountCents = Math.round(weightedCents / 60)
  const rateCents = minutes > 0 && bandMinutes > 0 && pricing.bands.length
    ? Math.round(amountCents * 60 / minutes) : baseCents
  return { rate: rateCents / 100, amount: amountCents / 100 }
}

export function lateAmount(blocks: number, employee: Employee | null, rounding = 30, divisor = 200) {
  const basic = numberValue(employee?.monthly_rate)
  if (!basic) return null
  return Math.round((blocks * (basic + numberValue(employee?.monthly_incentive)) * rounding / (60 * divisor) + Number.EPSILON) * 100) / 100
}

export function attendanceTone(row: AttendanceHistoryEntry) {
  const day = row.attendance
  if (day?.outcome === 'no_pay' || (!day && row.is_absent)) return 'danger'
  if (row.fingerprint_status || day?.outcome === 'pending' ||
      day?.departure_status === 'half_day' || day?.departure_status === 'early_out') return 'warning'
  if (row.is_late || day?.late_minutes) return 'danger'
  return day && day.outcome !== 'present' ? 'neutral' : 'success'
}

export function attendanceLabel(day: AttendanceDay) {
  if (day.outcome === 'pending') return 'Pending review'
  if (day.departure_status === 'half_day') return 'Half Day'
  if (day.departure_status === 'early_out') return 'Early Out'
  if (day.outcome === 'present' && day.late_minutes) return 'Late'
  return day.outcome === 'no_pay' ? 'No Pay' : titleCase(day.outcome.replaceAll('_', ' '))
}

const colomboClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const colomboDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
})

export function localPunchTime(instant: string) {
  const stamp = new Date(instant)
  return { date: colomboDate.format(stamp), time: colomboClock.format(stamp) }
}

export interface FingerprintDeviceReport {
  device: string
  reported: string | null
  health: { lastTraffic: string | null } | null
}

const collectorTimeout = 60_000
const terminalTimeout = 90_000

export function fingerprintConnection(report: FingerprintDeviceReport, checkedAt: number) {
  const heartbeat = Date.parse(report.reported ?? '')
  if (!Number.isFinite(heartbeat) || checkedAt - heartbeat > collectorTimeout) {
    return { label: 'Collector offline', tone: 'warning' } as const
  }

  const traffic = Date.parse(report.health?.lastTraffic ?? '')
  if (!Number.isFinite(traffic)) {
    return { label: 'Waiting for machine', tone: 'warning' } as const
  }
  if (checkedAt - traffic > terminalTimeout) {
    return { label: 'Machine not responding', tone: 'danger' } as const
  }
  return { label: 'Machine connected', tone: 'success' } as const
}

export const defaultAttendanceRule = { rounding_minutes: 30, salary_divisor: 200, no_pay_rate: 1200, annual_leave: 21, monthly_late_allowance: undefined, shift_policies: undefined, shift_templates: undefined }

export function attendanceRuleForDate(rules: AttendanceRule[] | undefined, date: string) {
  return rules?.find((rule) => rule.effective_date <= date) ?? defaultAttendanceRule
}

export function deductibleHours(day: AttendanceDay) {
  return (day.deductible_minutes ?? day.half_hours * 30) / 60
}

// Daily Work and the OT register store hours and rates to two decimal places.
export function payForHours(hours: number, rate: number) {
  const hundredths = Math.round(hours * 100)
  const cents = Math.round(rate * 100)
  return Math.round(hundredths * cents / 100) / 100
}
