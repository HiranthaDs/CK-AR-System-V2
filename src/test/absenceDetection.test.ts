import { describe, expect, it } from 'vitest'
import { detectMissingAttendance } from '../lib/absenceDetection'
import type { Employee, AttendanceRule } from '../types/api'

const date = '2026-12-24'
const employee = { id: 'e', name: 'Worker', shift: 'Day', status: 'active' } as Employee
const input = {
  from: date,
  to: date,
  today: date,
  time: '19:00',
  ready: true,
  staff: [employee],
  rules: [],
  shifts: undefined,
  assignments: new Map(),
  recorded: new Set<string>(),
}

describe('automatic absence suggestions', () => {
  it.each([
    ['08:29', 'upcoming'],
    ['08:30', 'waiting'],
    ['08:59', 'waiting'],
    ['09:00', 'possible'],
    ['17:30', 'approval'],
  ])('at %s reports %s', (time, state) => {
    expect(detectMissingAttendance({ ...input, time })[0]?.state).toBe(state)
  })
  it('does not mark people off shift, on recorded leave, not employed or already scanned as absent', () => {
    expect(
      detectMissingAttendance({
        ...input,
        staff: [
          employee,
          { ...employee, id: 'later', joined_date: '2027-01-01' },
          { ...employee, id: 'inactive', status: 'inactive' },
          { ...employee, id: 'leave' },
        ],
        recorded: new Set(['e:' + date, 'leave:' + date]),
      }),
    ).toEqual([])
    expect(
      detectMissingAttendance({
        ...input,
        assignments: new Map([['e:' + date, { employee_id: 'e', work_date: date, scheduled_shift: 'off' }]]),
      })[0]?.state,
    ).toBe('off')
  })
  it('uses explicit Sunday assignments and carries a night shift into Monday', () => {
    const sunday = '2026-12-20'
    const request = { ...input, from: sunday, to: sunday, today: '2026-12-21', time: '05:00' }
    expect(detectMissingAttendance(request)[0]?.state).toBe('off')
    const assignments = new Map([['e:' + sunday, { employee_id: 'e', work_date: sunday, scheduled_shift: 'night' as const }]])
    expect(detectMissingAttendance({ ...request, assignments })[0]?.state).toBe('possible')
    expect(detectMissingAttendance({ ...request, assignments, time: '08:30' })[0]?.state).toBe('approval')
  })
  it('respects named templates, half-day cutoffs and sync delays', () => {
    const assignments = new Map([
      [
        'e:' + date,
        { employee_id: 'e', work_date: date, scheduled_shift: 'day' as const, scheduled_half: true, template_key: 'a' },
      ],
    ])
    const rules = [
      {
        effective_date: date,
        shift_templates: { a: { start: '10:00', end: '19:00', policy: { half_day_cutoff: '13:00', sync_delay_minutes: 15 } } },
      },
    ] as unknown as AttendanceRule[]
    for (const [time, state] of [
      ['09:45', 'upcoming'],
      ['13:14', 'possible'],
      ['13:15', 'approval'],
    ] as const) {
      expect(detectMissingAttendance({ ...input, assignments, rules, time })[0]?.state).toBe(state)
    }
  })
  it('requires verification when sync is uncertain or a rotating shift has no schedule', () => {
    expect(detectMissingAttendance({ ...input, ready: false })[0]?.state).toBe('verify')
    expect(detectMissingAttendance({ ...input, staff: [{ ...employee, shift: 'Rotating' }] })[0]?.state).toBe('unassigned')
  })
})
