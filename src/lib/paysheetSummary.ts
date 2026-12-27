import type { PayrollLine } from '../types/api'
import { money, numberValue } from './format'

export function normalizePayrollType(line: PayrollLine) {
  return String(line.earning_type ?? line.type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

export function paysheetSummary(details: PayrollLine[]) {
  const funds = { employeeEpf: 0, employerEpf: 0, employerEtf: 0 }
  let hours = 0
  let amount = 0
  let missingHours = false
  for (const line of details) {
    const type = normalizePayrollType(line)
    const kind = line.line_kind
    if (['ot', 'overtime', 'attendance_overtime'].includes(type) && (!kind || kind === 'earning')) {
      amount += numberValue(line.amount)
      if (line.quantity == null) missingHours = true
      else hours += numberValue(line.quantity)
    }
    if (!kind || kind === 'deduction') {
      if (type === 'employee_epf' || type === 'epf_employee') funds.employeeEpf += numberValue(line.amount)
    }
    if (!kind || kind === 'employer_contribution' || kind === 'contribution') {
      if (type === 'employer_epf' || type === 'epf_employer') funds.employerEpf += numberValue(line.amount)
      if (type === 'employer_etf' || type === 'etf_employer') funds.employerEtf += numberValue(line.amount)
    }
  }
  return {
    funds,
    otHours: missingHours ? 'Unavailable' : String(Number(hours.toFixed(2))),
    otPay: amount,
  }
}

export function paysheetSummaryRows({ funds, otHours, otPay }: ReturnType<typeof paysheetSummary>) {
  return [
    ['OT hours', otHours, 'OT pay', money(otPay)],
    ['Employee EPF deduction', money(funds.employeeEpf)],
    ['Company EPF contribution', money(funds.employerEpf), 'Company ETF contribution', money(funds.employerEtf)],
  ] as const
}
