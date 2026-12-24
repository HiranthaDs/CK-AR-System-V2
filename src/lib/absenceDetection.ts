import { attendanceRuleForDate, getClockMinutes, shiftCalendarDate } from './attendance'
import type { AttendanceRule, Employee, EmployeeShiftRoster, ShiftSettings } from '../types/api'

interface Schedule {
  from: string
  to: string
  today: string
  time: string
  ready: boolean
  staff: Employee[]
  rules: AttendanceRule[]
  shifts: ShiftSettings | undefined
  assignments: Map<string, EmployeeShiftRoster>
  recorded: Set<string>
}

export const absenceLabels = {
  upcoming: 'Not started',
  waiting: 'Waiting for IN',
  possible: 'Possible absent',
  verify: 'Verification required',
  approval: 'Absent · Pending approval',
  off: 'Day off',
  unassigned: 'Shift required',
}
export type Detection = {
  employee: Employee
  date: string
  shift: string
  state: keyof typeof absenceLabels
  schedule: string
}

// Suggestions exist only in the view. Neither leave nor payroll is changed here.
export function detectMissingAttendance(input: Schedule) {
  const { from, to, today, time, staff, rules, shifts, assignments, recorded, ready } = input
  const result: Detection[] = []
  const active = staff.filter((e) => e.status === 'active')
  for (let date = from; date <= to && date <= today; date = shiftCalendarDate(date, 1440)) {
    const sunday = new Date(date).getUTCDay() === 0
    const rule = attendanceRuleForDate(rules, date)
    const now = (Date.parse(today) - Date.parse(date)) / 60000 + getClockMinutes(time)
    for (const employee of active) {
      const key = employee.id + ':' + date
      if (
        recorded.has(key) ||
        (employee.joined_date && employee.joined_date > date) ||
        (employee.left_date && employee.left_date < date)
      )
        continue
      const roster = assignments.get(key)
      const shift = roster?.scheduled_shift ?? (sunday ? 'off' : employee.shift?.trim().toLowerCase() || 'day')
      const item = { employee, date, shift }
      if (shift === 'off') {
        result.push({ ...item, state: 'off', schedule: 'Day off' })
        continue
      }
      const template = roster?.template_key ? rule.shift_templates?.[roster.template_key] : undefined
      if ((shift !== 'day' && shift !== 'night') || (roster?.template_key && !template)) {
        result.push({ ...item, state: 'unassigned', schedule: 'Check roster' })
        continue
      }
      const policy = template?.policy ?? rule.shift_policies?.[shift]
      const start = template?.start ?? (shift === 'day' ? (shifts?.day_start ?? '08:30') : (shifts?.night_start ?? '17:30'))
      const end = roster?.scheduled_half
        ? policy?.half_day_cutoff
        : (template?.end ?? (shift === 'day' ? (shifts?.day_end ?? '17:30') : (shifts?.night_end ?? '08:30')))
      if (!end || getClockMinutes(end) === getClockMinutes(start)) {
        result.push({ ...item, state: 'unassigned', schedule: 'Check shift times' })
        continue
      }
      const begins = getClockMinutes(start)
      const overnight = getClockMinutes(end) < begins
      const closes = getClockMinutes(end) + (overnight ? 1440 : 0) + (policy?.sync_delay_minutes ?? 0)
      const schedule = start.slice(0, 5) + ' – ' + end.slice(0, 5) + (overnight ? ' (+1)' : '')
      const state =
        now < begins
          ? 'upcoming'
          : now < Math.min(begins + 30, closes)
            ? 'waiting'
            : !ready
              ? 'verify'
              : now < closes
                ? 'possible'
                : 'approval'
      result.push({ ...item, state, schedule })
    }
  }
  return result
}
