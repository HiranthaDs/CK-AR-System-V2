import {PayrollComposition,isReconciled} from './Metrics'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, getActiveCompanyId } from '../lib/api'
import { money, monthLabel, numberValue, localIsoDate } from '../lib/format'
import { fetchStaffRows, salaryMonthRange } from '../lib/staffRows'
import { payrollWageBase, sumPayrollMoney, seedPayrollForEmployee } from '../pages/employeesPayroll'
import type { Employee, Payroll, DailyWork, OvertimeRecord, OpenEarning, VerifiedPayrollTotals } from '../types/api'
import { Dialog } from './Dialog'
import { Button, ErrorState, LoadingState, TableWrap } from './UI'

function draftFor(employee: Employee, month: string, date: string, work: OpenEarning[], ot: OvertimeRecord[], targets: DailyWork[]) {
  const ids = (types: string[]) => work.filter(row => types.includes(row.source_type)).map(row => row.source_id)
  const wages = ids(['daily_work', 'daily_wage'])
  const conversion = ids(['conversion_worker', 'conversion_piecework'])
  const piecework = ids(['manual_piecework', 'daily_work_piecework'])
  if (work.some(row => ![...wages, ...conversion, ...piecework].includes(row.source_id) && !row.source_type.includes('overtime')))
    throw Error('Review other earnings individually')
  if (employee.pay_effective_from && employee.pay_effective_from > month + '-01')
    throw Error('Review salary revision individually')
  if (employee.joined_date && employee.joined_date > month + '-01') throw Error('Review partial month')
  if (targets.some(t => t.target_pending)) throw Error('Target review pending')
  const salary = ['daily', 'piecework'].includes(employee.pay_model ?? '') ? 0 : employee.monthly_rate
  const base = payrollWageBase([{type:'monthly_salary', amount:salary}], work)
  if (base <= 0 && !conversion.length && !piecework.length) throw Error('No basic salary or work earnings')
  const seed = seedPayrollForEmployee(employee, base)
  return {
    employee_id: employee.id, salary_month: month, payroll_date: date, status: 'payable',
    earnings: seed.earnings.map(line => ({ ...line, account_code: line.account_code || 'WAGES_EXPENSE' })),
    deductions: seed.deductions.map(line => ({ ...line, account_code: line.account_code || 'PAYROLL_DEDUCTIONS_PAYABLE' })),
    employer_contributions: seed.employerContributions.map(line => ({ ...line, account_code: line.account_code || 'EMPLOYER_CONTRIBUTION_PAYABLE' })),
    daily_work_ids: wages, conversion_worker_ids: conversion, manual_piecework_ids: piecework,
    overtime_ids: ot.map(row => row.id), daily_target_ids: targets.map(row => row.id),
  }
}

type Row = { employee: Employee; message: string; draft?: ReturnType<typeof draftFor>; totals?: VerifiedPayrollTotals; posted?: boolean }

export function PayrollRun({ company, month, onClose, onPosted, onIndividual }: {
  company: string; month: string; onClose: () => void; onPosted: () => Promise<void>; onIndividual: (employee: Employee) => void
}) {
  const [verifiedAt, setVerifiedAt] = useState<number>()
  const [rows, setRows] = useState<Row[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [date, setDate] = useState(localIsoDate)
  const [error, setError] = useState('')
  const inputs = useQuery({
    queryKey: ['payroll-run', company, month],
    queryFn: async ({ signal }) => {
      const range = salaryMonthRange(month)
      const [employees, posted, work, ot, targets] = await Promise.all([
        fetchStaffRows<Employee>('/employees', { status: 'active' }, signal, true),
        fetchStaffRows<Payroll>('/payroll', { salary_month: month, status: 'posted' }, signal, true),
        fetchStaffRows<OpenEarning>('/open-earnings', range, signal, true),
        fetchStaffRows<OvertimeRecord>('/overtime', range, signal, true),
        fetchStaffRows<DailyWork>('/daily-work', range, signal, true),
      ])
      return { employees, posted, work, ot, targets }
    },
    refetchOnWindowFocus: false, gcTime: 0,
  })

  const unlisted = new Set<string>()
  if (inputs.data) {
    const { employees, work, ot, targets } = inputs.data
    const active = new Set(employees.map(e => e.id))
    for (const row of [...work, ...ot, ...targets]) {
      if (!active.has(row.employee_id) && row.status !== 'reversed' && !row.claimed_payroll_id)
        unlisted.add(row.employee_id)
    }
  }

  async function verify() {
    if (!inputs.isSuccess || inputs.isFetching || busy) return
    setVerifiedAt(undefined)
    setSelected([])
    setRows([])
    setError('')
    setBusy(true)
    try {
      const snapshot = await inputs.refetch({ throwOnError: true })
      const { employees, posted, work, ot, targets } = snapshot.data!
      setVerifiedAt(snapshot.dataUpdatedAt)
      for (const employee of employees) {
        if (getActiveCompanyId() !== company) break
        const own = (row: { employee_id: string; status?: string; claimed_payroll_id?: string | null }) =>
          row.employee_id === employee.id && row.status !== 'reversed' && !row.claimed_payroll_id
        let row: Row
        try {
          if (posted.some(p => p.employee_id === employee.id)) row = { employee, posted: true, message: 'Posted' }
          else {
            const draft = draftFor(employee, month, date, work.filter(own), ot.filter(own), targets.filter(own))
            const { totals } = await api.post<{ totals: VerifiedPayrollTotals }>('/payroll/preview', draft)
            if (!isReconciled(totals) || numberValue(totals.net) <= 0) throw Error('Review net pay')
            row = { employee, draft, totals, message: 'Verified' }
          }
        } catch (e) { row = { employee, message: e instanceof Error ? e.message : 'Review individually' } }
        setRows(prev => [...prev, row])
      }
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load payroll') }
    finally { setBusy(false) }
  }

  const ready = rows.filter(row => row.draft && row.totals && isReconciled(row.totals) && !row.posted)
  const chosen = ready.filter(row => selected.includes(row.employee.id))
  const net = sumPayrollMoney(chosen.map(row=>row.totals?.net))
  const complete = verifiedAt === inputs.dataUpdatedAt && inputs.isSuccess && !inputs.isFetching && !inputs.isPaused
  async function post() {
    if (busy || !complete || !chosen.length || !window.confirm(`Post ${chosen.length} payable salaries for ${monthLabel(month)} totaling ${money(net)}? Each employee posts separately.`)) return
    setBusy(true)
    try {
      for (const row of chosen) {
        if (getActiveCompanyId() !== company) break
        let next: Row
        try {
          await api.post('/payroll', { ...row.draft, expected_totals: row.totals })
          next = { ...row, posted: true, message: 'Posted' }
        } catch (e) {
          next = { employee: row.employee, message: e instanceof Error ? e.message : 'Verify again' }
        }
        setRows(prev => prev.map(r => r === row ? next : r))
      }
      setSelected([])
      await onPosted()
    } finally { setBusy(false) }
  }

  return <Dialog open size="wide" title={'Monthly payroll · ' + monthLabel(month)} onClose={onClose} closeDisabled={busy}
    description="Includes recorded work, targets, overtime and payroll defaults. Verify the totals, then select salaries to post as payable. Payments are separate.">
    <div className="page-stack">
      <div className="row-actions">
        <label>Posting date <input type="date" className="input" value={date} disabled={busy} onChange={event => { setDate(event.target.value); setRows([]); setSelected([]) }} /></label>
        <Button disabled={busy || !date || !inputs.isSuccess || inputs.isFetching} onClick={() => void verify()}>Verify all</Button>
        <Button variant="secondary" disabled={busy || !ready.length} onClick={() => setSelected(chosen.length === ready.length ? [] : ready.map(r => r.employee.id))}>
          {ready.length && chosen.length === ready.length ? 'Clear selection' : 'Select verified'}
        </Button>
      </div>
      {unlisted.size > 0 && <p role="alert">{unlisted.size} employees outside the active list have work to review. Check their final pay separately before closing this month.</p>}
      {inputs.isLoading && <LoadingState />}
      {inputs.isError && <ErrorState error={inputs.error} onRetry={() => void inputs.refetch()} />}
      {error && <p role="alert">{error}</p>}
      <p role="status">{rows.length} of {inputs.data?.employees.length ?? 0} checked · {ready.length} ready · {rows.filter(r => r.posted).length} posted</p>
      {!!rows.length && <TableWrap><table>
        <thead><tr><th>Employee</th><th>Gross</th><th>Deductions</th><th>Net</th><th>Status</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.employee.id}>
          <td><label><input type="checkbox" disabled={busy || !row.draft || row.posted} checked={!row.posted && selected.includes(row.employee.id)}
            onChange={event => setSelected(event.target.checked ? [...selected, row.employee.id] : selected.filter(id => id !== row.employee.id))} /> {row.employee.name} · {row.employee.employee_no}</label></td>
          <td>{row.totals ? money(row.totals.gross) : '—'}</td><td>{row.totals ? money(row.totals.deductions) : '—'}</td>
          <td>{row.totals ? money(row.totals.net) : '—'}
          {complete&&row.totals&&!row.posted&&<details><summary>Breakdown</summary><PayrollComposition {...row.totals}/></details>}</td>
          <td>{row.message} {!row.posted && <Button size="small" variant="ghost" disabled={busy} onClick={() => onIndividual(row.employee)}>Review</Button>}</td>
        </tr>)}</tbody>
      </table></TableWrap>}
      <Button disabled={busy || !complete || !chosen.length} onClick={() => void post()}>Post selected ({chosen.length}) · {money(net)}</Button>
    </div>
  </Dialog>
}
