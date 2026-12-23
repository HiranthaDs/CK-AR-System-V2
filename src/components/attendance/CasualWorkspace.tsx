import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarCheck, Plus, Users, WalletCards } from 'lucide-react'
import { api } from '../../lib/api'
import { isCasualWorker, normalizeNic } from '../../lib/casualWorkers'
import { money, numberValue, shortDate } from '../../lib/format'
import type { Employee, OpenEarning, Payroll, SalaryAdvance } from '../../types/api'
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, StatCard, TableWrap } from '../UI'
import { Dialog, ConfirmDialog } from '../Dialog'
import { useToast } from '../Toast'
import { ActionMenu } from '../ActionMenu'

interface Wage {
  id: string
  employee_id: string
  work_date: string
  work_units: number
  daily_rate: number
  base_amount: number
  status: string
  auto_created: boolean
  notes?: string
}

async function allRows<T>(path: string, filters: Record<string, string>, signal: AbortSignal) {
  const rows: T[] = []
  for (let page = 1; ; page++) {
    const result = await api.list<T>(path, { ...filters, page, page_size: 100 }, signal)
    rows.push(...result.items)
    if (page >= Math.max(1, result.pages)) return rows
  }
}

export function CasualWorkspace({ company, year, today, canRegister, canPay, onRegister, onProfile, onEdit, onPayroll, onPayment, onAdvance, onLog, onOvertime }: {
  company: string
  year: number
  today: string
  canRegister: boolean
  canPay: boolean
  onRegister: (nic: string) => void
  onProfile: (worker: Employee) => void
  onEdit: (worker: Employee) => void
  onPayroll: (worker: Employee, month: string) => void
  onPayment: (payroll: Payroll) => void
  onAdvance: (worker: Employee, date: string, amount: number) => void
  onLog: (worker: Employee) => void
  onOvertime: (worker: Employee) => void
}) {
  const [date, setDate] = useState(today)
  const [search, setSearch] = useState('')
  const [workFilter, setWorkFilter] = useState('all')
  const [selected, setSelected] = useState<Employee | null>(null)
  const [units, setUnits] = useState('1')
  const [customUnits, setCustomUnits] = useState(false)
  const [rate, setRate] = useState('')
  const [notes, setNotes] = useState('')
  const [reverse, setReverse] = useState<Wage | null>(null)
  const client = useQueryClient()
  const toast = useToast()
  const month = date.slice(0, 7)
  const monthEnd = new Date(Number(month.slice(0, 4)), Number(month.slice(5)), 0).getDate()
  const filters = { from_date: month + '-01', to_date: month + '-' + monthEnd }
  const employees = useQuery({ queryKey: ['employees', company, 'casual-directory'], queryFn: ({ signal }) => allRows<Employee>('/employees', {}, signal) })
  const wages = useQuery({ queryKey: ['casual-wages', company, month], queryFn: ({ signal }) => allRows<Wage>('/casual-wages', filters, signal) })
  const open = useQuery({ queryKey: ['open-earnings', company, month, 'casual'], queryFn: ({ signal }) => allRows<OpenEarning>('/open-earnings', filters, signal) })
  const payrolls = useQuery({ queryKey: ['payroll', company, month, 'casual'], queryFn: ({ signal }) => allRows<Payroll>('/payroll', { salary_month: month }, signal) })
  const advances = useQuery({ queryKey: ['salary-advances', company, month, 'casual'], queryFn: ({ signal }) => allRows<SalaryAdvance>('/salary-advances', filters, signal) })
  const refresh = async () => {
    await Promise.all(['casual-wages', 'open-earnings', 'payroll', 'dashboard'].map(key => client.invalidateQueries({ queryKey: [key] })))
  }
  const save = useMutation({
    mutationFn: () => api.post('/casual-wages', { employee_id: selected!.id, work_date: date, work_units: Number(units), daily_rate: Number(rate), notes }),
    onSuccess: async () => { setSelected(null); await refresh(); toast.success('Daily wage recorded') },
    onError: error => toast.error('Could not record wage', error.message),
  })
  const reverseMutation = useMutation({
    mutationFn: (wage: Wage) => api.delete('/casual-wages/' + wage.id, { reason: 'Corrected from casual worker wage register' }),
    onSuccess: async () => { setReverse(null); await refresh(); toast.success('Wage reversed') },
    onError: error => toast.error('Could not reverse wage', error.message),
  })
  const queries = [employees, wages, open, payrolls, advances]
  const failed = queries.find(query => query.isError)
  if (failed) return <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
  if (queries.some(query => query.isPending)) return <LoadingState />
  const directory = employees.data ?? []
  const workers = directory.filter(isCasualWorker)
  const workerIds = new Set(workers.map(worker => worker.id))
  const dailyRows = (wages.data ?? []).filter(wage => wage.status === 'posted' && workerIds.has(wage.employee_id))
  const openIds = new Set((open.data ?? []).filter(row => row.source_type === 'daily_work').map(row => row.source_id))
  const todaysRows = dailyRows.filter(row => row.work_date === date)
  const monthPayrolls = (payrolls.data ?? []).filter(row => row.status !== 'reversed' && row.salary_month === month && workerIds.has(row.employee_id))
  const matching = directory.filter(worker => [worker.name, worker.employee_no, worker.nic].some(value => value?.toLowerCase().includes(search.trim().toLowerCase())) || (!!worker.nic && normalizeNic(worker.nic) === normalizeNic(search)))
  const visible = (search.trim() ? matching : workers).filter(worker => {
    const recorded = todaysRows.some(row => row.employee_id === worker.id)
    return workFilter === 'all' || (workFilter === 'recorded' ? recorded : worker.status === 'active' && !recorded)
  })
  const exactNic = directory.find(worker => worker.nic && normalizeNic(worker.nic) === normalizeNic(search))
  const validNic = /^\d{12}$|^\d{9}[VX]$/i.test(search.trim().replace(/[\s-]/g, ''))
  const beginWage = (worker: Employee) => { setSelected(worker); setUnits('1'); setCustomUnits(false); setRate(String(numberValue(worker.daily_rate) || '')); setNotes('') }
  return <div className="page-stack">
    <div className="staff-summary">
      <StatCard label="Registered workers" value={workers.length} icon={Users} />
      <StatCard label="Worked on selected day" value={todaysRows.length} icon={CalendarCheck} tone="green" />
      <StatCard label="Daily labour cost" value={money(todaysRows.reduce((sum, row) => sum + numberValue(row.base_amount), 0))} icon={WalletCards} />
      <StatCard label="Unclaimed wages this month" value={money(dailyRows.filter(row => openIds.has(row.id)).reduce((sum, row) => sum + numberValue(row.base_amount), 0))} icon={WalletCards} tone="amber" />
    </div>
    <Card>
      <div className="casual-toolbar">
        <Field label="Work date"><Input type="date" min={year + '-01-01'} max={year + '-12-31'} value={date} onChange={event => { if (event.target.value) setDate(event.target.value) }} /></Field>
        <Field label="Find worker by NIC, name or number"><Input type="search" value={search} placeholder="Enter NIC or name" onChange={event => { setSearch(event.target.value); setWorkFilter('all') }} /></Field>
        <Field label="Work status"><select className="input" value={workFilter} onChange={event => setWorkFilter(event.target.value)}><option value="all">All workers</option><option value="recorded">Recorded on date</option><option value="unrecorded">Not recorded</option></select></Field>
        {canRegister && <Button icon={Plus} disabled={!!exactNic} onClick={() => onRegister(validNic ? search.trim() : '')}>Register worker</Button>}
      </div>
      {exactNic && <p className="table-subtext">Existing worker found. Open their profile or record a wage for the selected date.</p>}
      <TableWrap><table><thead><tr><th>Worker</th><th>Type</th><th>Daily rate</th><th>Selected day</th><th>Month wages</th><th>Advances paid</th><th>Payroll balance</th><th>Actions</th></tr></thead><tbody>
        {visible.map(worker => {
          const wage = todaysRows.find(row => row.employee_id === worker.id)
          const pending = dailyRows.filter(row => row.employee_id === worker.id && openIds.has(row.id))
          const payroll = monthPayrolls.find(row => row.employee_id === worker.id)
          const workerAdvances = (advances.data ?? []).filter(row => row.employee_id === worker.id && row.status !== 'reversed')
          const advancesPaid = workerAdvances.reduce((sum, row) => sum + numberValue(row.amount), 0)
          const available = Math.max(0, pending.reduce((sum, row) => sum + numberValue(row.base_amount), 0) - advancesPaid)
          return <tr key={worker.id}>
            <td><strong>{worker.name}</strong><span className="table-subtext">{worker.employee_no || '—'} · {worker.nic ? '••••' + worker.nic.slice(-4) : 'No NIC'}</span></td>
            <td>{worker.employment_type || '—'}{worker.status !== 'active' && <Badge tone="danger">Inactive</Badge>}</td>
            <td>{money(worker.daily_rate)}</td>
            <td>{wage ? <Badge tone="success">{money(wage.base_amount)}</Badge> : '—'}</td>
            <td>{money(pending.reduce((sum, row) => sum + numberValue(row.base_amount), 0))} unclaimed</td>
            <td>{money(advancesPaid)}{!payroll && <span className="table-subtext">{money(available)} accrued balance</span>}</td>
            <td>{payroll ? <><Badge tone={numberValue(payroll.balance_due) > 0 ? 'warning' : 'success'}>{numberValue(payroll.balance_due) > 0 ? 'Payable' : 'Paid'}</Badge><span className="table-subtext">{money(payroll.balance_due)}</span></> : '—'}</td>
            <td><div className="casual-actions">
              {canPay && isCasualWorker(worker) && worker.status === 'active' && !wage && !payroll &&
                <Button size="small" onClick={() => beginWage(worker)}>Record wage</Button>}
              {canPay && payroll && numberValue(payroll.balance_due) > 0 &&
                <Button size="small" onClick={() => onPayment(payroll)}>Pay balance</Button>}
              {canPay && !payroll && worker.status === 'active' && isCasualWorker(worker) && available > 0 &&
                <Button size="small" variant="secondary" onClick={() => onAdvance(worker, date, available)}>Pay advance</Button>}
              <ActionMenu>
                <Button variant="ghost" onClick={() => onProfile(worker)}>Profile</Button>
                <Button variant="ghost" onClick={() => onLog(worker)}>Attendance history</Button>
                {canRegister && <Button variant="ghost" onClick={() => onEdit(worker)}>Edit worker</Button>}
                {canPay && !payroll && worker.status === 'active' && isCasualWorker(worker) && <>
                  <Button variant="ghost" onClick={() => onOvertime(worker)}>Overtime</Button>
                  {available <= 0 && <Button variant="ghost" onClick={() => onAdvance(worker, date, 0)}>Record advance</Button>}
                  {pending.length > 0 && <Button variant="ghost" onClick={() => onPayroll(worker, month)}>Prepare payroll</Button>}
                </>}
              </ActionMenu>
            </div></td>
          </tr>
        })}
      </tbody></table></TableWrap>
      {!visible.length && <EmptyState title="No workers found" message="Search another NIC or register a worker." />}
    </Card>
    <Card>
      <h3>Wage register · {month}</h3>
      <p className="table-subtext">Record verified work once per day. Use advances for daily or weekly payments, then prepare payroll after the last work day of the month.</p>
      <TableWrap><table><thead><tr><th>Date</th><th>Worker</th><th>Units</th><th>Rate</th><th>Amount</th><th>Status</th><th>Notes</th><th /></tr></thead><tbody>
        {dailyRows.map(wage => <tr key={wage.id}><td>{shortDate(wage.work_date)}</td><td>{directory.find(worker => worker.id === wage.employee_id)?.name}</td><td>{wage.work_units}</td><td>{money(wage.daily_rate)}</td><td>{money(wage.base_amount)}</td><td><Badge tone={openIds.has(wage.id) ? 'warning' : 'success'}>{openIds.has(wage.id) ? 'Unclaimed' : 'In payroll'}</Badge></td><td>{wage.notes || '—'}</td><td>{canPay && openIds.has(wage.id) && !wage.auto_created && <Button size="small" variant="ghost" onClick={() => setReverse(wage)}>Reverse</Button>}</td></tr>)}
      </tbody></table></TableWrap>
      {!dailyRows.length && <EmptyState title="No wages recorded this month" message="Select a worker and record their verified work." />}
    </Card>
    <Dialog open={!!selected} title={'Record wage · ' + (selected?.name ?? '')} onClose={() => setSelected(null)} closeDisabled={save.isPending}>
      <form className="page-stack" onSubmit={event => { event.preventDefault(); save.mutate() }}>
        <p>{shortDate(date)}</p>
        <Field label="Work units"><select className="input" value={customUnits ? 'custom' : units} onChange={event => { setCustomUnits(event.target.value === 'custom'); if (event.target.value !== 'custom') setUnits(event.target.value) }}><option value="1">Full day</option><option value="0.5">Half day</option><option value="0.25">Quarter day</option><option value="0.75">Three-quarter day</option><option value="custom">Custom fraction</option></select></Field>
        {customUnits && <Field label="Fraction of work day" hint="Enter worked hours divided by the standard hours per day." required><Input type="number" min="0.0001" max="1" step="0.0001" required value={units} onChange={event => setUnits(event.target.value)} /></Field>}
        <Field label="Daily rate" required><Input type="number" min="0.01" max="100000000" step="0.01" required value={rate} onChange={event => setRate(event.target.value)} /></Field>
        <Field label="Job / notes"><Input value={notes} maxLength={2000} onChange={event => setNotes(event.target.value)} /></Field>
        <strong>Total wage {money(Number(units) * Number(rate))}</strong>
        <Button type="submit" loading={save.isPending} disabled={!Number(rate)}>Record wage</Button>
      </form>
    </Dialog>
    {reverse && <ConfirmDialog open title="Reverse daily wage?" message="The wage and its accounting entry will be reversed." onCancel={() => setReverse(null)} onConfirm={() => reverseMutation.mutate(reverse)} busy={reverseMutation.isPending} destructive />}
  </div>
}
