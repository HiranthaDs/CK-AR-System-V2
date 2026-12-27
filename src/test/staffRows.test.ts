import { describe, expect, it } from 'vitest'
import { nextEmployeeNumber } from '../lib/staffRows'

describe('employee number preview', () => {
  const directory = [
    {employee_no:'CK-EMP-002', status:'inactive'},
    {employee_no:'AR-EMP-004'},
    {employee_no:'CKP 070'},
    {employee_no:'CK-EMP-010x'},
    {employee_no:null},
  ]
  it('keeps CK and AR sequences separate and includes inactive employees', () => {
    expect(nextEmployeeNumber('CK', directory)).toBe('CK-EMP-003')
    expect(nextEmployeeNumber('AR', directory)).toBe('AR-EMP-005')
  })
  it('starts at 001 and compares numeric suffixes, not row counts', () => {
    expect(nextEmployeeNumber('AR', [])).toBe('AR-EMP-001')
    expect(nextEmployeeNumber('CK', [{employee_no:'CK-EMP-9'},{employee_no:'CK-EMP-099'}])).toBe('CK-EMP-100')
  })
})
