import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CalendarCheck, Plus, ScanLine, Users, WalletCards } from 'lucide-react'
import { api } from '../../lib/api'
import { colomboDateTime, colomboTimestamp, isCasualWorker, normalizeNic, paidWorkUnits, shiftHours, workerIdFromQr, type CasualShift, type ManpowerAgency, type ManpowerWorker } from '../../lib/casualWorkers'
import { money, numberValue, shortDate } from '../../lib/format'
import type { Employee, OpenEarning, Payroll, SalaryAdvance } from '../../types/api'
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, StatCard, TableWrap, Tabs } from '../UI'
import { Dialog, ConfirmDialog } from '../Dialog'
import { useToast } from '../Toast'
import { ActionMenu } from '../ActionMenu'
import { allRows } from './casualData'
import { CasualWorkerCard, WorkerQrScanner } from './CasualWorkerCard'
import { ManpowerAgencies } from './ManpowerAgencies'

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

export function CasualWorkspace({ company, year, today, canRegister, canPay, canCheck = canPay, onRegister, onProfile, onEdit, onPayroll, onPayment, onAdvance, onLog, onOvertime }: {
  company: string
  year: number
  today: string
  canRegister: boolean
  canPay: boolean
  canCheck?: boolean
  onRegister: (nic: string) => void
  onProfile: (worker: Employee) => void
  onEdit: (worker: Employee) => void
  onPayroll: (worker: Employee, month: string) => void
  onPayment: (payroll: Payroll) => void
  onAdvance: (worker: Employee, date: string, amount: number) => void
  onLog: (worker: Employee) => void
  onOvertime: (worker: Employee) => void
}) {
  const [section, setSection] = useState<'workers' | 'agencies'>('workers')
  const [date, setDate] = useState(today)
  const [cardWorker, setCardWorker] = useState<Employee | null>(null)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [checkInWorker, setCheckInWorker] = useState<Employee | null>(null)
  const [checkOutShift, setCheckOutShift] = useState<CasualShift | null>(null)
  const [punchTime, setPunchTime] = useState('')
  const [overrideUnits, setOverrideUnits] = useState('')
  const [shiftNotes, setShiftNotes] = useState('')
  const [cancelShift, setCancelShift] = useState<CasualShift | null>(null)
  const [cancelReason, setCancelReason] = useState('')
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
  const shifts = useQuery({ queryKey: ['casual-shifts', company, month], queryFn: ({ signal }) => allRows<CasualShift>('/casual-shifts', filters, signal) })
  const openShifts = useQuery({ queryKey: ['casual-shifts', company, 'open'], queryFn: ({ signal }) => allRows<CasualShift>('/casual-shifts', { open: 'true' }, signal) })
  const agencies = useQuery({ queryKey: ['manpower-agencies', company], queryFn: ({ signal }) => allRows<ManpowerAgency>('/manpower-agencies', {}, signal) })
  const assignments = useQuery({ queryKey: ['manpower-workers', company], queryFn: ({ signal }) => allRows<ManpowerWorker>('/manpower-workers', {}, signal) })

  const refresh = async () => {
    await Promise.all(['casual-wages', 'casual-shifts', 'open-earnings', 'payroll', 'dashboard'].map(key => client.invalidateQueries({ queryKey: [key] })))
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
  const attendanceMutation = useMutation({
    mutationFn: ({ path, body, remove }: { path: string; body: unknown; remove?: boolean }) =>
      remove ? api.delete(path, body) : api.post(path, body),
    onSuccess: async () => {
      setCheckInWorker(null); setCheckOutShift(null); setCancelShift(null); await refresh(); toast.success('Attendance saved')
    },
    onError: error => toast.error('Could not save attendance', error.message),
  })
  const queries = [employees, wages, open, payrolls, advances, shifts, openShifts, agencies, assignments]
  const failed = queries.find(query => query.isError)
  const navigation = <Tabs value={section} onChange={setSection} ariaLabel="Casual workspace sections" items={[{ value: 'workers', label: 'Workers & attendance', icon: Users }, { value: 'agencies', label: 'Manpower agencies', icon: WalletCards }]} />
  if (section === 'agencies') return <div className="page-stack casual-workspace">{navigation}<ManpowerAgencies company={company} today={today} canManage={canRegister && canPay} canPay={canPay} /></div>
  if (failed) return <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
  if (queries.some(query => query.isPending)) return <LoadingState />
  const directory = employees.data ?? []
  const workers = directory.filter(isCasualWorker)
  const workerIds = new Set(workers.map(worker => worker.id))
  const dailyRows = (wages.data ?? []).filter(wage => wage.status === 'posted' && workerIds.has(wage.employee_id))
  const openIds = new Set((open.data ?? []).filter(row => row.source_type === 'daily_work').map(row => row.source_id))
  const todaysRows = dailyRows.filter(row => row.work_date === date)
  const activeShifts = [...new Map([...(shifts.data ?? []), ...(openShifts.data ?? [])].map(row => [row.id, row])).values()].filter(row => !row.cancelled_at)
  const dayShifts = activeShifts.filter(row => row.work_date === date)
  const agencyList = agencies.data ?? []
  const membership = assignments.data ?? []
  const agencyName = (id: string | null | undefined) => agencyList.find(row => row.id === id)?.name
  const agencyCost = dayShifts.filter(row => row.agency_id && row.checked_out_at).reduce((sum, row) => sum + numberValue(row.amount), 0)
  const worked = new Set([...todaysRows.map(row => row.employee_id), ...dayShifts.map(row => row.employee_id)])
  const scannedId = workerIdFromQr(search)
  const monthPayrolls = (payrolls.data ?? []).filter(row => row.status !== 'reversed' && row.salary_month === month && workerIds.has(row.employee_id))
  const matching = directory.filter(worker => scannedId === worker.id.toLowerCase() || [worker.name, worker.employee_no, worker.nic].some(value => value?.toLowerCase().includes(search.trim().toLowerCase())) || (!!worker.nic && normalizeNic(worker.nic) === normalizeNic(search)))
  const visible = (search.trim() ? matching : workers).filter(worker => {
    const recorded = worked.has(worker.id)
    return workFilter === 'all' || (workFilter === 'recorded' ? recorded : worker.status === 'active' && !recorded)
  })
  const exactNic = directory.find(worker => worker.nic && normalizeNic(worker.nic) === normalizeNic(search))
  const validNic = /^\d{12}$|^\d{9}[VX]$/i.test(search.trim().replace(/[\s-]/g, ''))
  const beginWage = (worker: Employee, shift?: CasualShift) => {
    const value = String(shift?.work_units ?? 1)
    setSelected(worker); setUnits(value); setCustomUnits(!['1', '0.5', '0.25', '0.75'].includes(value))
    setRate(String(numberValue(shift?.daily_rate ?? worker.daily_rate) || '')); setNotes(shift?.notes ?? '')
  }
  const openCheckIn = (worker: Employee) => {
    const now = colomboDateTime()
    if (date === now.slice(0, 10)) {
      attendanceMutation.mutate({ path: '/casual-shifts', body: { employee_id: worker.id, work_date: date } })
    } else {
      setCheckInWorker(worker); setPunchTime(date + 'T08:00'); setShiftNotes('')
    }
  }
  const openCheckOut = (shift: CasualShift) => {
    setCheckOutShift(shift)
    const now = colomboDateTime()
    setPunchTime(shift.work_date === now.slice(0, 10) || Date.parse(colomboTimestamp(now)) - Date.parse(shift.checked_in_at) < 24 * 3600_000 ? now : shift.work_date + 'T17:00')
    setOverrideUnits(''); setShiftNotes(shift.notes ?? '')
  }
  const handleScan = (value: string) => {
    setScannerOpen(false)
    const id = workerIdFromQr(value)
    if (!directory.some(worker => worker.id.toLowerCase() === id)) {
      toast.error('Worker not found', 'This card is not registered in the selected company.')
      return
    }
    setSearch(value); setWorkFilter('all')
    const openShift = activeShifts.find(row => row.employee_id.toLowerCase() === id && !row.checked_out_at)
    if (openShift) setDate(openShift.work_date)
  }
  const previewUnits = checkOutShift && punchTime ? paidWorkUnits(checkOutShift.checked_in_at, colomboTimestamp(punchTime), checkOutShift.standard_hours) : 0
  return <div className="page-stack casual-workspace">
    {navigation}
    <div className="staff-summary">
      <StatCard label="Registered workers" value={workers.length} icon={Users} />
      <StatCard label="Worked on selected day" value={worked.size} icon={CalendarCheck} tone="green" />
      <StatCard label="Daily labour cost" value={money(todaysRows.reduce((sum, row) => sum + numberValue(row.base_amount), 0) + agencyCost)} icon={WalletCards} />
      <StatCard label="Unclaimed wages this month" value={money(dailyRows.filter(row => openIds.has(row.id)).reduce((sum, row) => sum + numberValue(row.base_amount), 0))} icon={WalletCards} tone="amber" />
    </div>
    <Card>
      <div className="casual-toolbar">
        <Field label="Work date"><Input type="date" min={year + '-01-01'} max={year + '-12-31'} value={date} onChange={event => { if (event.target.value) setDate(event.target.value) }} /></Field>
        <Field label="Find worker by NIC, name or number"><Input type="search" value={search} placeholder="NIC, name, number or QR" onChange={event => { setSearch(event.target.value); setWorkFilter('all') }} /></Field>
        <Field label="Work status"><select className="input" value={workFilter} onChange={event => setWorkFilter(event.target.value)}><option value="all">All workers</option><option value="recorded">Recorded on date</option><option value="unrecorded">Not recorded</option></select></Field>
        <div className="casual-actions"><Button icon={ScanLine} variant="secondary" onClick={() => setScannerOpen(true)}>Scan card</Button>
        {canRegister && <Button icon={Plus} disabled={!!exactNic || !!scannedId} onClick={() => onRegister(validNic ? search.trim() : '')}>Register worker</Button>}</div>
      </div>
      {(exactNic || scannedId) && <p className="table-subtext">{scannedId ? 'Scanned worker: ' + (matching[0]?.name || 'Not registered in this company') : 'Existing worker found. Select an attendance or wage action.'}</p>}
      <TableWrap><table><thead><tr><th>Worker</th><th>Type</th><th>Daily rate</th><th>Selected day</th><th>Month wages</th><th>Advances paid</th><th>Payroll balance</th><th>Actions</th></tr></thead><tbody>
        {visible.map(worker => {
          const wage = todaysRows.find(row => row.employee_id === worker.id)
          const shift = dayShifts.find(row => row.employee_id === worker.id)
          const currentShift = activeShifts.find(row => row.employee_id === worker.id && !row.checked_out_at)
          const assignment = membership.find(row => row.id === worker.id)
          const agencyId = shift ? shift.agency_id : currentShift ? currentShift.agency_id : wage ? null : assignment?.agency_id
          const agencyPaid = !!agencyId || !!assignment
          const workerRate = shift?.daily_rate ?? wage?.daily_rate ?? (assignment ? assignment.daily_rate ?? agencyList.find(row => row.id === assignment.agency_id)?.default_daily_rate : worker.daily_rate)
          const pending = dailyRows.filter(row => row.employee_id === worker.id && openIds.has(row.id))
          const payroll = monthPayrolls.find(row => row.employee_id === worker.id)
          const workerAdvances = (advances.data ?? []).filter(row => row.employee_id === worker.id && row.status !== 'reversed')
          const advancesPaid = workerAdvances.reduce((sum, row) => sum + numberValue(row.amount), 0)
          const available = Math.max(0, pending.reduce((sum, row) => sum + numberValue(row.base_amount), 0) - advancesPaid)
          return <tr key={worker.id}>
            <td><div><strong>{worker.name}</strong><span className="table-subtext">{worker.employee_no || '—'} · {worker.nic ? '••••' + worker.nic.slice(-4) : 'No NIC'}</span></div></td>
            <td><div>{worker.employment_type || '—'}{agencyId && <span className="table-subtext">{agencyName(agencyId) || 'Agency'}</span>}{worker.status !== 'active' && <Badge tone="danger">Inactive</Badge>}</div></td>
            <td><span className="casual-money">{money(workerRate)}</span></td>
            <td><div>{wage ? <Badge tone="success">{money(wage.base_amount)}</Badge> : shift?.checked_out_at ? <><Badge tone="success">Checked out</Badge><span className="table-subtext">{money(shift.amount)}</span></> : currentShift ? <><Badge tone="info">Working</Badge><span className="table-subtext">{colomboDateTime(currentShift.checked_in_at).replace('T', ' ')}</span></> : '—'}</div></td>
            <td>{agencyPaid ? 'Agency billing' : <>{money(pending.reduce((sum, row) => sum + numberValue(row.base_amount), 0))} unclaimed</>}</td>
            <td><div>{agencyPaid ? '—' : <><span className="casual-money">{money(advancesPaid)}</span>{!payroll && <span className="table-subtext">{money(available)} accrued balance</span>}</>}</div></td>
            <td><div>{payroll ? <><Badge tone={numberValue(payroll.balance_due) > 0 ? 'warning' : 'success'}>{numberValue(payroll.balance_due) > 0 ? 'Payable' : 'Paid'}</Badge><span className="table-subtext">{money(payroll.balance_due)}</span></> : '—'}</div></td>
            <td><div className="casual-actions">
              {canCheck && isCasualWorker(worker) && worker.status === 'active' && !currentShift && !shift && !wage && (agencyPaid || !payroll) &&
                <Button size="small" onClick={() => openCheckIn(worker)} loading={attendanceMutation.isPending}>Check in</Button>}
              {canCheck && currentShift && <Button size="small" onClick={() => openCheckOut(currentShift)}>Check out</Button>}
              {canPay && !agencyPaid && isCasualWorker(worker) && worker.status === 'active' && !wage && !payroll && !currentShift &&
                <Button size="small" variant={shift?.checked_out_at ? 'primary' : 'secondary'} onClick={() => beginWage(worker, shift)}>Record wage</Button>}
              {canPay && payroll && numberValue(payroll.balance_due) > 0 &&
                <Button size="small" onClick={() => onPayment(payroll)}>Pay balance</Button>}
              {canPay && !agencyPaid && !payroll && worker.status === 'active' && isCasualWorker(worker) && available > 0 &&
                <Button size="small" variant="secondary" onClick={() => onAdvance(worker, date, available)}>Pay advance</Button>}
              <ActionMenu>
                <Button variant="ghost" onClick={() => onProfile(worker)}>Profile</Button>
                <Button variant="ghost" onClick={() => setCardWorker(worker)}>Worker QR card</Button>
                <Button variant="ghost" onClick={() => onLog(worker)}>Attendance history</Button>
                {canRegister && <Button variant="ghost" onClick={() => onEdit(worker)}>Edit worker</Button>}
                {canPay && !agencyPaid && !payroll && worker.status === 'active' && isCasualWorker(worker) && <>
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
      <h3>Attendance register · {month}</h3>
      <TableWrap><table><thead><tr><th>Date</th><th>Worker</th><th>In</th><th>Out</th><th>Hours</th><th>Paid units</th><th>Billing</th><th>Actions</th></tr></thead><tbody>
        {activeShifts.map(shift => <tr key={shift.id}>
          <td>{shortDate(shift.work_date)}</td><td>{directory.find(worker => worker.id === shift.employee_id)?.name || 'Worker'}</td>
          <td>{colomboDateTime(shift.checked_in_at).replace('T', ' ')}</td><td>{shift.checked_out_at ? colomboDateTime(shift.checked_out_at).replace('T', ' ') : <Badge tone="info">Working</Badge>}</td>
          <td>{shift.checked_out_at ? shiftHours(shift).toFixed(2) : '—'}</td><td>{shift.work_units ?? '—'}</td>
          <td><div>{shift.agency_id ? <>{agencyName(shift.agency_id) || 'Agency'}<span className="table-subtext">{shift.invoice_id ? 'Invoiced' : 'Unbilled'}</span></> : shift.daily_work_id ? 'Wage recorded' : 'Individual'}</div></td>
          <td><div className="casual-actions">
            {canCheck && !shift.checked_out_at && <Button size="small" onClick={() => openCheckOut(shift)}>Check out</Button>}
            {canCheck && !shift.invoice_id && !shift.daily_work_id && <Button size="small" variant="ghost" onClick={() => { setCancelShift(shift); setCancelReason('') }}>Cancel shift</Button>}
          </div></td>
        </tr>)}
      </tbody></table></TableWrap>
      {!activeShifts.length && <EmptyState title="No attendance shifts" message="Check in a worker or scan their QR card." />}
    </Card>
    <Card>
      <h3>Wage register · {month}</h3>
      <p className="table-subtext">Record verified work once per day. Use advances for daily or weekly payments, then prepare payroll after the last work day of the month.</p>
      <TableWrap><table><thead><tr><th>Date</th><th>Worker</th><th>Units</th><th>Rate</th><th>Amount</th><th>Status</th><th>Notes</th><th>Actions</th></tr></thead><tbody>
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
    {cardWorker && <CasualWorkerCard worker={cardWorker} onClose={() => setCardWorker(null)} />}
    {scannerOpen && <WorkerQrScanner onScan={handleScan} onClose={() => setScannerOpen(false)} />}
    {checkInWorker && <Dialog open title={'Check in · ' + checkInWorker.name} onClose={() => setCheckInWorker(null)} closeDisabled={attendanceMutation.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); attendanceMutation.mutate({ path: '/casual-shifts', body: { employee_id: checkInWorker.id, work_date: date, checked_in_at: colomboTimestamp(punchTime), notes: shiftNotes } }) }}>
        <Field label="Check-in time (Sri Lanka)" required><Input type="datetime-local" required min={date + 'T00:00'} max={date + 'T23:59'} value={punchTime} onChange={event => setPunchTime(event.target.value)} /></Field>
        <Field label="Notes"><Input maxLength={2000} value={shiftNotes} onChange={event => setShiftNotes(event.target.value)} /></Field>
        <Button type="submit" loading={attendanceMutation.isPending}>Confirm check-in</Button>
      </form>
    </Dialog>}
    {checkOutShift && <Dialog open title="Check out worker" onClose={() => setCheckOutShift(null)} closeDisabled={attendanceMutation.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); attendanceMutation.mutate({ path: '/casual-shifts/' + checkOutShift.id + '/checkout', body: { checked_out_at: colomboTimestamp(punchTime), work_units: overrideUnits ? Number(overrideUnits) : null, notes: shiftNotes } }) }}>
        <p>In: {colomboDateTime(checkOutShift.checked_in_at).replace('T', ' ')} · {checkOutShift.standard_hours} standard hours</p>
        <Field label="Check-out time (Sri Lanka)" required><Input type="datetime-local" required value={punchTime} onChange={event => setPunchTime(event.target.value)} /></Field>
        <Field label="Paid day fraction (optional override)" hint="Calculated from elapsed hours, capped at one day. Adjust for breaks or agreed paid hours."><Input type="number" min="0.0001" max="1" step="0.0001" placeholder={String(previewUnits)} value={overrideUnits} onChange={event => setOverrideUnits(event.target.value)} /></Field>
        <Field label="Job / notes"><Input maxLength={2000} value={shiftNotes} onChange={event => setShiftNotes(event.target.value)} /></Field>
        <strong>Estimated wage {money((overrideUnits ? Number(overrideUnits) : previewUnits) * numberValue(checkOutShift.daily_rate))}</strong>
        <Button type="submit" loading={attendanceMutation.isPending} disabled={!previewUnits}>Confirm check-out</Button>
      </form>
    </Dialog>}
    {cancelShift && <Dialog open title="Cancel attendance shift" onClose={() => setCancelShift(null)} closeDisabled={attendanceMutation.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); attendanceMutation.mutate({ path: '/casual-shifts/' + cancelShift.id, body: { reason: cancelReason }, remove: true }) }}>
        <Field label="Reason" required><Input required maxLength={1000} value={cancelReason} onChange={event => setCancelReason(event.target.value)} /></Field>
        <Button type="submit" variant="danger" loading={attendanceMutation.isPending}>Cancel shift</Button>
      </form>
    </Dialog>}
  </div>
}
