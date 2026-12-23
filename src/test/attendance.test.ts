import { describe, it, expect } from 'vitest'
import { shiftTimeline, shiftCalendarDate, calculateAttendance, fingerprintUidRange, formatFingerprintUid, isFingerprintCheckoutWithinShift, lateAmount, parseFingerprintUid } from '../lib/attendance'
import type { Employee, ShiftSettings } from '../types/api'

const shifts: ShiftSettings = {
  company_id: 'CK', day_start: '08:30', day_end: '17:30', night_start: '17:30', night_end: '08:30',
}

describe('fingerprint shift checkout', () => {
  it('keeps both morning times on the day after a year-end shift starts', () => {
    const shift = shiftTimeline('00:30', '09:30', '17:30', '08:30')
    expect(shiftCalendarDate('2026-12-31', shift.arrival)).toBe('2027-01-01')
    expect(shiftCalendarDate('2026-12-31', shift.departure)).toBe('2027-01-01')
    expect(shift.departure - shift.end).toBe(60)
    expect(isFingerprintCheckoutWithinShift('2026-12-31', '2027-01-02', '08:30', '17:30', '08:30')).toBe(false)
    expect(isFingerprintCheckoutWithinShift('2026-12-31', '2026-12-30', '08:30', '17:30', '08:30')).toBe(false)
  })
  it('keeps the next morning check-in out of the previous day shift', () => {
    expect(isFingerprintCheckoutWithinShift('2026-12-13', '2026-12-14', '08:25', shifts.day_start, shifts.day_end)).toBe(false)
    expect(isFingerprintCheckoutWithinShift('2026-12-13', '2026-12-13', '18:15', shifts.day_start, shifts.day_end)).toBe(true)
  })

  it('accepts a night checkout the next morning before the next night shift', () => {
    expect(isFingerprintCheckoutWithinShift('2026-12-13', '2026-12-14', '08:30', shifts.night_start, shifts.night_end)).toBe(true)
    expect(isFingerprintCheckoutWithinShift('2026-12-13', '2026-12-14', '17:30', shifts.night_start, shifts.night_end)).toBe(false)
  })
})

describe('fingerprint machine UID', () => {
  it('accepts and displays terminal UIDs with eight digits in each company range', () => {
    const ck = fingerprintUidRange('CK')!
    const ar = fingerprintUidRange('AR')!
    expect(formatFingerprintUid(2)).toBe('00000002')
    expect(parseFingerprintUid('2', ck)).toBe(2)
    expect(parseFingerprintUid('00000500', ck)).toBe(500)
    expect(parseFingerprintUid('00000501', ck)).toBeNull()
    expect(parseFingerprintUid('00000500', ar)).toBeNull()
    expect(parseFingerprintUid('00000501', ar)).toBe(501)
    expect(parseFingerprintUid('00001000', ar)).toBe(1000)
    expect(parseFingerprintUid('00001001', ar)).toBeNull()
    expect(parseFingerprintUid('5e2', ck)).toBeNull()
  })
})

describe('CK and AR company mapping', () => {
  it('uses mappings as the authoritative company route, not UID ranges alone', () => {
    const ck = fingerprintUidRange('CK')!
    const ar = fingerprintUidRange('AR')!
    expect(parseFingerprintUid('00000089', ck)).toBe(89)
    expect(parseFingerprintUid('00000502', ar)).toBe(502)
  })
})

describe('attendance payroll preview', () => {
  it.each([
    ['08:30', 0, 0], ['08:31', 1, 175], ['08:35', 5, 175], ['08:50', 20, 175],
    ['09:00', 30, 175], ['09:01', 31, 350], ['09:05', 35, 350], ['09:30', 60, 350],
    ['09:31', 61, 525], ['09:45', 75, 525], ['10:00', 90, 525], ['10:01', 91, 700],
  ])('rounds %s per arrival before an out time is entered', (arrival, minutes, deduction) => {
    const preview = calculateAttendance(arrival, '', shifts, false)
    expect(preview.late).toBe(minutes)
    expect(lateAmount(preview.blocks, { monthly_rate: 60000, monthly_incentive: 10000 } as Employee)).toBe(deduction)
  })

  it('counts only worked time after Day End and handles midnight', () => {
    expect(calculateAttendance('08:30', '17:30', shifts, false).ot).toBe(0)
    expect(calculateAttendance('18:00', '18:45', shifts, false).ot).toBe(0.75)
    expect(calculateAttendance('17:10', '01:00', shifts, false).ot).toBe(7.5)
    expect(calculateAttendance('17:30', '08:30', shifts, true)).toMatchObject({ late: 0, ot: 0, total: 15 })
  })
})
