// Offline only. Inputs are authorized employee-period source snapshots.
// All monetary values are minor units. Rates use basis points or cents.
function round(numerator, denominator) {
  const n = BigInt(numerator)
  const d = BigInt(denominator)
  if (d <= 0n) throw new Error('Invalid divisor')
  return n < 0n ? -round(-n, d) : (n + d / 2n) / d
}

function calculate(employee, records, policy) {
  const pay = {
    salary: 0n, daily: 0n, piece: 0n, regularOT: 0n, holidayOT: 0n,
    incentive: 0n, allowance: 0n, manual: 0n, noPay: 0n, late: 0n,
    advance: 0n, deduction: 0n,
  }
  const claims = new Set()
  const terms = employee.history.toSorted((a, b) => b.from - a.from)
  for (const row of records) {
    if (row.day < employee.join || row.day > employee.leave) continue
    if (row.status !== 'approved' && row.status !== 'posted') continue
    if (!row.id || row.claim || claims.has(row.id)) throw new Error('Duplicate claim')
    claims.add(row.id)
    const rate = terms.find(item => item.from <= row.day)
    if (!rate) throw new Error('Missing terms')
    if (row.kind === 'shift') {
      const shift = policy.shifts[row.shift]
      const base = BigInt(rate.base)
      if (rate.model === 'monthly') {
        pay.salary += round(base, policy.days)
        if (row.absent) pay.noPay += round(base, policy.days)
      } else if (rate.model === 'daily' && !row.absent) {
        pay.daily += base
      } else if (rate.model === 'piece' && !row.absent) {
        pay.piece += round(base * BigInt(row.grams), 1000)
      } else if (!['daily','piece'].includes(rate.model)) throw new Error('Unknown model')
      if (row.absent) continue
      const end = row.end < row.start ? row.end + 1440 : row.end
      const minutes = BigInt(Math.max(0, end - shift.cutoff))
      const holiday = row.holiday && !row.covering
      const multiplier = holiday ? policy.holiday : policy.regular
      if (row.otApproved) {
        pay[holiday ? 'holidayOT' : 'regularOT'] += round(minutes * BigInt(rate.ot) * BigInt(multiplier), 600000)
      }
      pay.late += BigInt(Math.max(0, row.start - shift.start)) * BigInt(policy.latePerMinute)
      pay.incentive += BigInt(row.units) * BigInt(rate.perUnit)
    } else {
      if (!['allowance','manual','advance','deduction'].includes(row.kind)) throw new Error('Unknown source')
      pay[row.kind] += BigInt(row.amount)
    }
  }
  const basis = pay.salary + pay.daily + pay.piece - pay.noPay
  const contribution = bp => round(basis * BigInt(bp), 10000)
  const employeeEPF = contribution(policy.employeeEPF)
  const employerEPF = contribution(policy.employerEPF)
  const ETF = contribution(policy.ETF)
  const gross = pay.salary + pay.daily + pay.piece + pay.regularOT + pay.holidayOT
    + pay.incentive + pay.allowance + pay.manual
  const deductions = pay.noPay + pay.late + pay.advance + pay.deduction + employeeEPF
  return { ...pay, employeeEPF, employerEPF, ETF, gross, deductions,
    contributions: employerEPF + ETF, net: gross - deductions }
}

export function candidate(company, roster, sources, policy) {
  const results = new Map()
  for (const employee of roster) {
    if (employee.company !== company) continue
    if (results.has(employee.id)) throw new Error('Duplicate employee')
    const rows = sources.filter(row => row.company === company && row.employee === employee.id)
    results.set(employee.id, calculate(employee, rows, policy))
  }
  return results
}
