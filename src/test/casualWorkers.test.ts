import { describe, expect, it } from 'vitest'
import { isCasualWorker, normalizeNic } from '../lib/casualWorkers'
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
