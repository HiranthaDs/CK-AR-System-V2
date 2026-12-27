import type { PayrollLine } from '../types/api'
import { money, numberValue } from './format'

export function normalizePayrollType(line: PayrollLine) {
  return String(line.earning_type ?? line.type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
}

export function paysheetSummary(details: PayrollLine[]) {
  const funds = { epf: { employee: 0, employer: 0 }, etf: { employee: 0, employer: 0 } }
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
    const fund = type.split('_').find(part => part === 'epf' || part === 'etf')
    if (!fund) continue
    if (kind === 'deduction' || (!kind && type.includes('employee'))) {
      funds[fund].employee += numberValue(line.amount)
    } else if (kind === 'employer_contribution' || kind === 'contribution' || (!kind && type.includes('employer'))) {
      funds[fund].employer += numberValue(line.amount)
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
    ['Employee EPF deduction', money(funds.epf.employee), 'Company EPF contribution', money(funds.epf.employer)],
    ['Employee ETF deduction', money(funds.etf.employee), 'Company ETF contribution', money(funds.etf.employer)],
  ] as const
}
