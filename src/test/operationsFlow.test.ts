import { describe, expect, it } from 'vitest'
import { leaveBalance, previewCoverage, sampleShift, type LeaveEvent } from '../lib/leavePreview'
import { runningAt, clockRange } from '../lib/workInterval'

describe('Colombo machine history', () => {
  it('uses half-open intervals and excludes undated legacy times', () => {
    const run = { activity_date: '2026-12-31', start_time: '23:30:00', end_time: '01:10:00' }
    expect(runningAt(run, '2026-12-31T23:30')).toBe(true)
    expect(runningAt(run, '2027-01-01T00:00')).toBe(true)
    expect(runningAt(run, '2027-01-01T01:10')).toBe(false)
    expect(runningAt({ activity_date: run.activity_date }, '2026-12-31T23:30')).toBe(false)
    expect(clockRange(run)).toContain('+1 day')
  })
})
describe('short leave ledger', () => {
  const entry = (request_id: string, minutes: number, state: LeaveEvent['state'], version: number) =>
    ({ request_id, minutes, state, version }) as LeaveEvent
  it.each([[120], [60, 60], [30, 30, 30, 30], [30, 90]].map((split) => ({ split })))(
    'allocates 120 once for $split',
    ({ split }) => {
      const events = split.flatMap((minutes, i) => [
        entry(String(i), minutes, 'consumed', 3),
        entry(String(i), minutes, 'pending', 1),
        entry(String(i), minutes, 'approved', 2),
      ])
      expect(leaveBalance([...events, ...events], 120)).toMatchObject({
        pending: 0,
        approved: 0,
        consumed: 120,
        remaining: 0,
      })
    },
  )
  it('releases only cancelled and rejected holds', () => {
    expect(
      leaveBalance(
        [
          entry('a', 30, 'pending', 1),
          entry('b', 30, 'approved', 2),
          entry('c', 30, 'cancelled', 3),
          entry('d', 15, 'rejected', 2),
          entry('e', -15, 'adjusted', 1),
        ],
        120,
      ),
    ).toMatchObject({ remaining: 45, consumed: 0 })
  })
})
describe('coverage examples only', () => {
  it.each([
    ['08:00', 0, 0],
    ['08:10', 0, 0],
    ['08:15', 0, 0],
    ['08:16', 1, 16],
    ['08:25', 10, 25],
  ] as const)('models both threshold choices at %s', (arrival, excess, full) => {
    const example = { ...sampleShift, arrival, leaveStart: '', leaveEnd: '' }
    expect(previewCoverage(example)?.totals.late).toBe(excess)
    expect(previewCoverage({ ...example, full: true })?.totals.late).toBe(full)
  })
  it('uses the union of grace and absence intervals', () => {
    expect(previewCoverage(sampleShift)?.totals.late).toBe(15)
    expect(previewCoverage({ ...sampleShift, leaveStart: '08:15', leaveEnd: '08:45' })?.totals.late).toBe(0)
  })
  it('separates unpaid breaks, regular time, absence and extensions overnight', () => {
    const example = {
      ...sampleShift,
      start: '22:00',
      end: '06:00',
      arrival: '21:50',
      departure: '07:00',
      breakStart: '00:00',
      breakEnd: '00:30',
      leaveStart: '23:45',
      leaveEnd: '00:15',
    }
    expect(previewCoverage(example)?.totals).toEqual({
      regular: 435,
      extension: 60,
      break: 30,
      leave: 15,
      late: 0,
      grace: 0,
      early: 0,
    })
    expect(previewCoverage({ ...example, departure: '' })).toBeNull()
  })
})
