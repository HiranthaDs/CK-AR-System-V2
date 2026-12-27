import { describe, expect, it } from 'vitest'
import { paysheetSummary } from '../lib/paysheetSummary'

function line(earning_type: string, line_kind: string, amount: number, quantity?: number) {
  return { id: earning_type, description: earning_type, earning_type, line_kind, amount, quantity: quantity ?? null }
}

describe('monthly paysheet summary', () => {
  it('separates deductions from company contributions and sums posted OT at different rates', () => {
    const result = paysheetSummary([
      line('employee_epf', 'deduction', 4000),
      line('epf_employee', 'deduction', 800),
      line('employer_epf', 'employer_contribution', 7200),
      line('employer_etf', 'employer_contribution', 1800),
      line('loan_repayment', 'deduction', 5000),
      line('attendance_overtime', 'earning', 650, 1.25),
      line('overtime', 'earning', 1200, 2),
      line('attendance_ot_target', 'earning', 250),
    ])
    expect(result).toEqual({
      funds: { epf: { employee: 4800, employer: 7200 }, etf: { employee: 0, employer: 1800 } },
      otHours: '3.25',
      otPay: 1850,
    })
  })

  it('keeps posted OT pay visible when the hours are missing', () => {
    expect(paysheetSummary([line('ot', 'earning', 500)])).toMatchObject({ otHours: 'Unavailable', otPay: 500 })
  })
})
