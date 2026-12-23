import { describe, expect, it } from 'vitest'
import { isCasualWorker, normalizeNic, paidWorkUnits, workerIdFromQr, workerQrValue } from '../lib/casualWorkers'
import type { Employee } from '../types/api'

describe('casual worker identification', () => {
  it('matches old and new NIC formats, case and spacing', () => {
    expect(normalizeNic('901234567v')).toBe('199012304567')
    expect(normalizeNic('1990 1230 4567')).toBe(normalizeNic('901234567X'))
  })
  it('includes temporary and manpower workers and excludes permanent staff', () => {
    const worker: Employee = { id: 'worker', name: 'Worker', status: 'active' }
    for (const employment_type of ['Casual', 'Part time', 'Part-time', 'Temporary', 'Manpower']) {
      expect(isCasualWorker({ ...worker, employment_type })).toBe(true)
    }
    expect(isCasualWorker({ ...worker, employment_type: 'Permanent' })).toBe(false)
  })
})

describe('worker QR and attendance calculations', () => {
  it('matches a worker QR to its opaque ID and ignores NIC or arbitrary text', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    expect(workerIdFromQr(workerQrValue(id))).toBe(id)
    expect(workerIdFromQr('901234567V')).toBeNull()
    expect(workerIdFromQr('https://example.com')).toBeNull()
  })
  it('calculates a half shift and caps the paid day for overnight work', () => {
    expect(paidWorkUnits('2026-12-23T08:00:00+05:30', '2026-12-23T12:00:00+05:30', 8)).toBe(0.5)
    expect(paidWorkUnits('2026-12-23T20:00:00+05:30', '2026-12-24T06:00:00+05:30', 8)).toBe(1)
    expect(paidWorkUnits('2026-12-23T12:00:00+05:30', '2026-12-23T08:00:00+05:30', 8)).toBe(0)
  })
})
