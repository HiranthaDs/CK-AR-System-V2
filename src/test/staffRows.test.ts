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
    expect(nextEmployeeNumber('AR', directory)).toBe('AR-EMP-501')
  })
  it('starts at the company minimum and compares numeric suffixes, not row counts', () => {
    expect(nextEmployeeNumber('CK', [])).toBe('CK-EMP-001')
    expect(nextEmployeeNumber('AR', [])).toBe('AR-EMP-501')
    expect(nextEmployeeNumber('CK', [{employee_no:'CK-EMP-9'},{employee_no:'CK-EMP-099'}])).toBe('CK-EMP-100')
  })
  it.each([
    ['CK', '499', '500'],
    ['AR', '999', '1000'],
  ])('allows the final %s number and stops there', (company, previous, last) => {
    const rows = [{employee_no: company + '-EMP-' + previous}, {employee_no: company + '-EMP-1001'}]
    const finalNumber = company + '-EMP-' + last
    expect(nextEmployeeNumber(company, rows)).toBe(finalNumber)
    expect(nextEmployeeNumber(company, [...rows, {employee_no: finalNumber}])).toBeNull()
  })
})
