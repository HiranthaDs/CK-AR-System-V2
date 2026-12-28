import assert from 'node:assert/strict'
import { test } from 'vitest'
import { candidate } from './candidate.mjs'

const policy = {
  days: 30, regular: 15000, holiday: 20000, latePerMinute: 5,
  employeeEPF: 800, employerEPF: 1200, ETF: 300,
  shifts: { day: { start: 480, cutoff: 1020 }, night: { start: 1200, cutoff: 1740 } },
}
const terms = { from: 1, model: 'monthly', base: 300000, ot: 1200, perUnit: 25 }
const ck = { company: 'CK', id: 1, join: 15, leave: 17,
  history: [terms, { ...terms, from: 16, base: 600000 }] }
const ar = { ...ck, company: 'AR', history: [{ ...terms, model: 'daily', base: 4000 }] }
const piece = { ...ck, id: 2, history: [{ ...terms, model: 'piece', base: 501 }] }
const shift = { company: 'CK', employee: 1, kind: 'shift', status: 'approved',
  day: 15, shift: 'day', start: 485, end: 1080, otApproved: true, units: 4 }
const rows = [
  { ...shift, id: 'before', day: 14 },
  { ...shift, id: 'first' },
  { ...shift, id: 'night', day: 16, shift: 'night', start: 1200, end: 360, holiday: true },
  { ...shift, id: 'absent', day: 17, absent: true },
  { ...shift, id: 'after', day: 18 },
  { ...shift, id: 'first', company: 'AR', holiday: true, covering: true },
  { ...shift, id: 'piece', employee: 2, grams: 1500, otApproved: false },
  ...Object.entries({ allowance: 300, advance: 500, manual: 250, deduction: 100 })
    .map(([kind, amount]) => ({ ...shift, kind, amount, id: kind, status: 'posted' })),
  { ...shift, id: 'void', status: 'reversed' },
  { ...shift, id: 'denied', status: 'rejected' },
]
const roster = [ck, ar, piece]
// Literal hand calculations. Each vector includes zero components.
const cases = [
  [ck, [50000,0,0,1800,2400,200,300,250,20000,25,500,100,2400,3600,900,54950,23025,4500,31925]],
  [ar, [0,4000,0,1800,0,100,0,0,0,25,0,0,320,480,120,5900,345,600,5555]],
  [piece, [0,0,752,0,0,100,0,0,0,25,0,0,60,90,23,852,85,113,767]],
]
const fields = ['salary','daily','piece','regularOT','holidayOT','incentive','allowance',
  'manual','noPay','late','advance','deduction','employeeEPF','employerEPF','ETF',
  'gross','deductions','contributions','net']
for (const [person, amounts] of cases) {
  test(person.company + ' ' + person.history[0].model, () => {
    const expected = Object.fromEntries(fields.map((field, i) => [field, BigInt(amounts[i])]))
    const bulk = candidate(person.company, roster, rows, policy)
    assert.equal(bulk.size, person.company === 'CK' ? 2 : 1)
    assert.deepEqual(bulk.get(person.id), expected)
    assert.deepEqual(candidate(person.company, [person], rows, policy).get(person.id), expected)
  })
}
test('rejects repeated sources and active claims', () => {
  for (const extra of [rows[1], { ...shift, id: 'claimed', claim: 'existing' }]) {
    assert.throws(() => candidate('CK', roster, [...rows, extra], policy), /Duplicate claim/)
  }
})
