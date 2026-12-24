import { absenceLabels, type Detection } from './absenceDetection'
import { api } from './api'
import { endOfMonth, format, startOfWeek, subDays } from 'date-fns'
import type { AttendanceHistoryEntry, Employee, EmployeeShiftRoster } from '../types/api'
import { attendanceLabel, localPunchTime, shiftCalendarDate, shiftTimeline } from './attendance'

export async function readAttendanceRows<T>(endpoint: string, params: Record<string, string | number>, signal: AbortSignal) {
  const items: T[] = []
  for (let page = 1; ; page += 1) {
    const response = await api.list<T>(endpoint, { ...params, page, page_size: 100 }, signal)
    items.push(...response.items)
    if (page >= response.pages) return items
  }
}

export const periods = ['Today', 'Yesterday', 'This week', 'This month', 'Custom'] as const
export type Period = (typeof periods)[number]
export function recordRange(period: Period, today: string) {
  const date = new Date(today + 'T12:00:00')
  const iso = (day: Date) => format(day, 'yyyy-MM-dd')
  const yesterday = iso(subDays(date, 1))
  if (period === 'Yesterday') return [yesterday, yesterday] as const
  if (period === 'This week') return [iso(startOfWeek(date, { weekStartsOn: 1 })), today] as const
  if (period === 'This month') return [today.slice(0, 8) + '01', iso(endOfMonth(date))] as const
  return [today, today] as const
}

export const filters = {
  all: 'All records',
  present: 'Present',
  absent: 'Absent',
  late: 'Late',
  ot: 'Overtime',
  pending: 'Need review',
  working: 'Working',
  missing: 'Missing IN / OUT',
  leave: 'On leave',
  half: 'Half day',
  no_pay: 'No Pay',
  locked: 'Locked',
  detected: 'Possible / pending absence',
  verify: 'Verification required',
  waiting: 'Waiting for IN',
  upcoming: 'Not started',
  off: 'Day off',
}
export type RecordFilter = keyof typeof filters
export const summaryFilters = ['all', 'present', 'absent', 'late', 'ot', 'pending'] as const

export function describeRecord(row: AttendanceHistoryEntry, employee?: Employee, roster?: EmployeeShiftRoster) {
  const day = row.attendance
  const scan = row.fingerprint_status
  const locked = !!day?.claimed_payroll_id
  const leave = day?.outcome === 'paid_leave'
  const absent = !!(row.is_absent || day?.choice === 'absent' || day?.choice === 'no_pay')
  const working = scan === 'waiting_out' && !row.out_time
  const missing = scan === 'missing_in' || scan === 'missing_out' || scan === 'incomplete'
  const pending =
    !locked &&
    !!(
      (scan && scan !== 'waiting_out' && scan !== 'recorded') ||
      day?.outcome === 'pending' ||
      day?.ot_pending ||
      day?.target_pending
    )
  const half = (day?.departure_status ?? row.departure_status) === 'half_day'
  const late = day?.late_minutes ?? row.preview_late_minutes
  const ot = day?.ot_minutes ?? row.preview_ot_minutes
  const isLate = !absent && (row.is_late || (late ?? 0) > 0)
  const status = working
    ? 'Working'
    : scan === 'waiting_out'
      ? 'OT closing'
      : scan === 'missing_in'
        ? 'Missing IN'
        : scan === 'missing_out'
          ? 'Missing OUT'
          : scan === 'shift_required'
            ? 'Shift required'
            : missing
              ? 'Incomplete'
              : leave
                ? 'On leave'
                : half
                  ? 'Half day'
                  : day
                    ? attendanceLabel(day)
                    : absent
                      ? 'Absent'
                      : row.departure_status === 'early_out'
                        ? 'Early out'
                        : isLate
                          ? 'Late'
                          : pending
                            ? 'Review scans'
                            : 'Present'
  const tone = leave
    ? 'purple'
    : absent || missing || day?.outcome === 'no_pay'
      ? 'danger'
      : scan === 'waiting_out'
        ? 'info'
        : isLate || pending || half || day?.departure_status === 'early_out'
          ? 'warning'
          : 'success'
  const matches: Record<RecordFilter, boolean> = {
    detected: false,
    verify: false,
    waiting: false,
    upcoming: false,
    off: false,
    all: true,
    present: !absent && !leave && !!row.in_time,
    absent: absent && !leave,
    late: isLate,
    ot: !absent && (ot ?? 0) > 0,
    pending,
    working,
    missing,
    leave,
    half,
    no_pay: day?.outcome === 'no_pay',
    locked,
  }
  const timeline =
    row.in_time && row.out_time
      ? shiftTimeline(row.in_time, row.out_time, day?.shift_start ?? '00:00', day?.shift_end ?? '00:00')
      : null
  const minutes = row.worked_minutes ?? (timeline ? timeline.departure - timeline.arrival : null)
  const hours = absent
    ? '—'
    : working
      ? 'Running'
      : minutes == null
        ? '—'
        : Math.floor(minutes / 60) + 'h ' + String(minutes % 60).padStart(2, '0') + 'm'
  const last = row.scan_sequence?.at(-1)
  const inDate = row.first_scan_at
    ? localPunchTime(row.first_scan_at).date
    : shiftCalendarDate(row.work_date, timeline?.arrival ?? 0)
  const outDate = last && row.out_time ? localPunchTime(last.at).date : shiftCalendarDate(row.work_date, timeline?.departure ?? 0)
  const canConfirm = !!(
    row.scan_preview &&
    row.employee_id &&
    row.in_time &&
    row.last_scan_at &&
    last &&
    last.id !== row.id &&
    (scan === 'waiting_out' || scan === 'ready' || scan === 'review' || scan === 'missing_out')
  )
  const estimate = row.scan_preview?.options[row.scan_preview.suggested]
  const shift =
    day?.scheduled_shift ?? row.scan_preview?.shift ?? roster?.scheduled_shift ?? (employee?.shift?.trim() || 'Unknown')
  return {
    row,
    day,
    status,
    tone,
    matches,
    hours,
    inDate,
    outDate,
    shift,
    late,
    ot,
    estimate,
    canConfirm,
    employeeNo: employee?.employee_no ?? '',
    amount: day?.deduction ?? estimate?.amount,
    deductionType: day ? 'Recorded' : estimate?.amount != null ? 'Estimate' : scan ? 'Pending' : '—',
  } as const
}
export type AttendanceRecord = Omit<ReturnType<typeof describeRecord>, 'status' | 'tone'> & {
  status: string
  tone: 'success' | 'warning' | 'danger' | 'purple' | 'info' | 'neutral'
  detection?: Detection
}

export function describeDetection(detection: Detection): AttendanceRecord {
  const { employee, date, state, shift } = detection
  const base = describeRecord(
    {
      id: 'scheduled:' + employee.id + ':' + date,
      employee_id: employee.id,
      employee_name: employee.name,
      work_date: date,
      in_time: null,
      out_time: null,
      is_absent: false,
      is_late: false,
      attendance: null,
    },
    employee,
  )
  const detected = state === 'possible' || state === 'approval' || state === 'verify'
  return {
    ...base,
    detection,
    shift,
    status: absenceLabels[state],
    tone:
      state === 'approval' ? 'danger' : detected || state === 'unassigned' ? 'warning' : state === 'waiting' ? 'info' : 'neutral',
    matches: {
      ...base.matches,
      detected,
      off: state === 'off',
      waiting: state === 'waiting',
      upcoming: state === 'upcoming',
      verify: state === 'verify',
      pending: detected || state === 'unassigned',
    },
  }
}
