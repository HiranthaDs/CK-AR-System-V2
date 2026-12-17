import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { attendanceLabel, fingerprintUidRange, formatFingerprintUid, localPunchTime, parseFingerprintUid } from '../lib/attendance'
import { localIsoDate, money, shortDate } from '../lib/format'
import type { AttendanceDay, AttendanceHistoryEntry, AttendancePunch, AttendancePunchPair, AttendanceSettings, Employee, FingerprintAssignment, FingerprintSyncSettings, MutationReceipt } from '../types/api'
import { useToast } from './Toast'
import { Dialog } from './Dialog'
import { FingerprintConnectionStatus } from './FingerprintConnectionStatus'
import { RemoteSelect } from './RemoteSelect'
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Pagination, SectionTitle, TableWrap } from './UI'

export interface AttendancePrefill {
  employeeId: string
  date: string
  inTime: string
  outDate: string
  outTime: string
  punchIds: string[]
  scheduledShift?: 'day' | 'night' | undefined
}

export function useAttendanceSettings(company: string, enabled = true) {
  return useQuery({
    queryKey: ['attendance-settings', company],
    queryFn: ({ signal }) => api.list<AttendanceSettings>('/attendance/settings', { page_size: 1 }, signal),
    select: (result) => result.items[0],
    enabled,
  })
}

export function AttendanceWorkspace({ company, companyCode, year, canWrite, supervisor, admin, groupAdmin, settings, onEdit, onCreate }: {
  company: string
  companyCode: string
  year: number
  canWrite: boolean
  supervisor: boolean
  admin: boolean
  groupAdmin: boolean
  settings: AttendanceSettings | undefined
  onEdit: (day: AttendanceDay) => void
  onCreate: (prefill?: AttendancePrefill) => void
}) {
  const [section, setSection] = useState('days')
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [reviewing, setReviewing] = useState<AttendanceDay | null>(null)
  const [selected, setSelected] = useState<AttendancePunch[]>([])
  const days = useQuery({
    queryKey: ['attendance-history', company, year, page, filter],
    queryFn: ({ signal }) => api.list<AttendanceHistoryEntry>('/attendance/history', {
      from_date: year + '-01-01', to_date: year + '-12-31', page, page_size: 25, kind: filter,
    }, signal),
    enabled: section === 'days',
  })
  const punches = useQuery({
    queryKey: ['attendance-punches', company, page],
    queryFn: ({ signal }) => api.list<AttendancePunch>('/attendance/punches', { page, page_size: 25 }, signal),
    enabled: section === 'punches',
  })
  const pair = [...selected].sort((a, b) => Date.parse(a.punch_at) - Date.parse(b.punch_at))
  const [first, last] = pair
  const canPair = first && last && first.employee_id && first.employee_id === last.employee_id
    && Date.parse(last.punch_at) > Date.parse(first.punch_at)
    && Date.parse(last.punch_at) - Date.parse(first.punch_at) < 86400000
  function openPair() {
    if (!canPair || !first.employee_id) return
    const arrival = localPunchTime(first.punch_at)
    const departure = localPunchTime(last.punch_at)
    onCreate({ employeeId: first.employee_id, date: arrival.date, inTime: arrival.time,
      outDate: departure.date, outTime: departure.time, punchIds: [first.id, last.id] })
  }
  return (
    <Card>
      <SectionTitle title="Attendance" actions={canWrite ? <Button onClick={() => onCreate()}>Record Daily Work</Button> : undefined} />
      {groupAdmin && <FingerprintConnectionStatus company={company} />}
      <div className="row-actions">
        {['days', 'punches', ...(admin || supervisor ? ['setup'] : [])].map((option) => (
          <Button key={option} size="small" variant={section === option ? 'primary' : 'secondary'}
            onClick={() => { setSection(option); setPage(1) }}>
            {option === 'days' ? 'Attendance records' : option === 'punches' ? 'Fingerprint punches' : 'Setup'}
          </Button>
        ))}
      </div>
      {section === 'setup' && <AttendanceSetup company={company} companyCode={companyCode} year={year} admin={admin} supervisor={supervisor}
        groupAdmin={groupAdmin} settings={settings} />}
      {section === 'days' && (
        <>
          <Field label="Show entries">
            <select className="input" value={filter} onChange={(event) => { setFilter(event.target.value); setPage(1) }}>
              <option value="all">All attendance</option><option value="present">Present</option><option value="late">Late</option>
              <option value="no_pay">No Pay</option><option value="pending">Pending review</option><option value="ot">Overtime</option>
            </select>
          </Field>
          {days.isLoading ? <LoadingState /> : days.isError ? <ErrorState error={days.error} onRetry={() => void days.refetch()} />
          : !days.data?.items.length ? <EmptyState title="No attendance entries" message="Daily Work entries for the selected filter will appear here." />
          : <TableWrap><table>
            <thead><tr><th>Date</th><th>Employee</th><th>In / Out</th><th>Outcome</th><th>Late</th><th>OT</th><th>Deduction</th><th>Actions</th></tr></thead>
            <tbody>{days.data.items.map((row) => {
              const entry = row.attendance
              const outcome = entry ? attendanceLabel(entry) : row.is_absent ? 'Absent' : row.is_late ? 'Late' : 'Present'
              return (
                <tr key={row.id}>
                  <td>{shortDate(row.work_date)}</td><td>{row.employee_name}</td>
                  <td>{row.in_time?.slice(0, 5) ?? '—'} / {row.out_time?.slice(0, 5) ?? '—'}</td>
                  <td><Badge tone={entry?.outcome === 'pending' ? 'warning' : entry?.outcome === 'no_pay' ? 'danger' : 'neutral'}>
                    {outcome}</Badge>
                    {entry?.leave_remaining != null && entry.choice === 'absent' && <small className="table-subtext">{entry.leave_remaining} leave days left</small>}
                    {entry?.reason && <small className="table-subtext">{entry.reason}</small>}
                  </td>
                  <td>{entry ? `${entry.late_minutes} min · ${entry.half_hours / 2} h deductible` : '—'}</td>
                  <td>{entry ? `${entry.ot_minutes} min${entry.ot_approved ? ' · approved' : ''}` : '—'}</td>
                  <td>{entry ? money(entry.deduction) : '—'}{entry?.claimed_payroll_id && <small className="table-subtext">Claimed by payroll</small>}</td>
                  <td>{entry && !entry.claimed_payroll_id && <>
                    {canWrite && <Button size="small" variant="secondary" onClick={() => onEdit(entry)}>Edit</Button>}
                    {supervisor && <Button size="small" variant="secondary" onClick={() => setReviewing(entry)}>Review</Button>}
                  </>}</td>
                </tr>
              )
            })}</tbody>
          </table></TableWrap>}
          {days.data && <Pagination page={page} pages={days.data.pages} total={days.data.total} onChange={setPage} />}
        </>
      )}
      {section === 'punches' && (
        <>
          <FingerprintPunchSuggestions key={company + ':' + year} company={company} year={year} canWrite={canWrite} onOpen={onCreate} />
          <SectionTitle title="Individual scans" />
          {canWrite && <Button disabled={!canPair} onClick={openPair}>Review selected IN / OUT pair</Button>}
          {punches.isLoading ? <LoadingState /> : punches.isError ? <ErrorState error={punches.error} onRetry={() => void punches.refetch()} />
          : !punches.data?.items.length ? <EmptyState title="No fingerprint punches" message="Scans will appear here when the collector delivers them." />
          : <TableWrap><table><thead><tr><th>Select</th><th>Machine UID</th><th>Employee</th><th>Device time</th></tr></thead>
            <tbody>{punches.data.items.map((punch) => {
              const checked = selected.some(({ id }) => id === punch.id)
              const local = localPunchTime(punch.punch_at)
              return <tr key={punch.id}>
                <td><input type="checkbox" aria-label={'Select scan at ' + local.time} checked={checked}
                  disabled={!canWrite || !punch.employee_id || (!checked && selected.length === 2)}
                  onChange={() => setSelected((items) => checked ? items.filter((item) => item.id !== punch.id) : [...items, punch])} /></td>
                <td className="mono">{formatFingerprintUid(punch.device_user_id)} · {punch.device_id}</td>
                <td>{punch.employee?.name || (punch.employee_id ? 'Assigned' : 'Unmapped')}</td>
                <td>{local.date} {local.time}</td>
              </tr>
            })}</tbody>
          </table></TableWrap>}
          {punches.data && <Pagination page={page} pages={punches.data.pages} total={punches.data.total} onChange={setPage} />}
        </>
      )}
      {reviewing && <AttendanceReview key={reviewing.id} row={reviewing} onClose={() => setReviewing(null)} />}
    </Card>
  )
}

const punchPairLabels: Record<AttendancePunchPair['status'], string> = {
  ready: 'Ready', incomplete: 'Missing IN or OUT', review: 'Review scans', shift_required: 'Select actual shift', recorded: 'Recorded',
}

function FingerprintPunchSuggestions({ company, year, canWrite, onOpen }: {
  company: string
  year: number
  canWrite: boolean
  onOpen: (prefill: AttendancePrefill) => void
}) {
  const [page, setPage] = useState(1)
  const pairs = useQuery({
    queryKey: ['attendance-punch-pairs', company, year, page],
    queryFn: ({ signal }) => api.list<AttendancePunchPair>('/attendance/punch-pairs', {
      from_date: `${year}-01-01`, to_date: `${year}-12-31`, page, page_size: 25,
    }, signal),
    refetchInterval: 15_000,
  })

  return <>
    <SectionTitle title="Suggested IN / OUT" />
    {pairs.isLoading ? <LoadingState /> : pairs.isError ? <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} />
      : !pairs.data?.items.length ? <EmptyState title="No fingerprint shifts" message="Assigned scans appear here when the collector delivers them." />
      : <TableWrap><table>
        <thead><tr><th>Shift date</th><th>Employee</th><th>IN</th><th>OUT</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>{pairs.data.items.map((row) => {
          const arrival = row.in_at ? localPunchTime(row.in_at) : null
          const departure = row.out_at ? localPunchTime(row.out_at) : null
          const punchIds = row.pair_ids
          return <tr key={row.id}>
            <td>{shortDate(row.work_date)}</td>
            <td>{row.employee_name}</td>
            <td>{arrival?.time ?? '—'}</td>
            <td>{departure ? `${departure.time}${departure.date !== row.work_date ? ` · ${shortDate(departure.date)}` : ''}` : '—'}</td>
            <td><Badge tone={row.status === 'ready' ? 'success' : row.status === 'recorded' ? 'neutral' : 'warning'}>{punchPairLabels[row.status]}</Badge></td>
            <td>{canWrite && row.status === 'ready' && arrival && departure && punchIds &&
              <Button size="small" variant="secondary" onClick={() => onOpen({
                employeeId: row.employee_id, date: row.work_date, inTime: arrival.time, outDate: departure.date,
                outTime: departure.time, punchIds, scheduledShift: row.scheduled_shift ?? undefined,
              })}>Open Daily Work</Button>}</td>
          </tr>
        })}</tbody>
      </table></TableWrap>}
    {pairs.data && <Pagination page={page} pages={pairs.data.pages} total={pairs.data.total} onChange={setPage} />}
  </>
}

export function AttendanceReview({ row, onClose }: { row: AttendanceDay; onClose: () => void }) {
  const toast = useToast()
  const client = useQueryClient()
  const [reason, setReason] = useState('')
  const [cover, setCover] = useState('')
  const [ot, setOt] = useState('')
  const [override, setOverride] = useState('')
  const canCover = row.choice === 'absent' && row.notice && row.permanent === false
  const review = useMutation({
    mutationFn: () => api.post('/attendance/days/' + row.id + '/review', {
      reason, expected_updated_at: row.updated_at,
      covered: cover ? cover === 'yes' : undefined,
      ot_approved: ot ? ot === 'yes' : undefined,
      override_deduction: override === 'reset' ? null : override ? Number(override) : undefined,
    }),
    onSuccess: async () => {
      await Promise.all(['attendance-days', 'attendance-history', 'employee-daily-log'].map((key) => client.invalidateQueries({ queryKey: [key] })))
      onClose()
      toast.success('Attendance decision saved')
    },
  })
  return <Dialog open title="Review attendance" description={row.employee_name + ' · ' + shortDate(row.work_date)} onClose={onClose}>
    <form className="form-stack" onSubmit={(event) => { event.preventDefault(); review.mutate() }}>
      {canCover && <Field label="Covering"><select className="input" value={cover} onChange={(event) => setCover(event.target.value)}>
        <option value="">Keep current</option><option value="yes">Covered</option><option value="no">No covering · No Pay</option>
      </select></Field>}
      {row.ot_minutes > 0 && <Field label="Overtime"><select className="input" value={ot} onChange={(event) => setOt(event.target.value)}>
        <option value="">Keep current</option><option value="yes">Approve OT</option><option value="no">Remove OT approval</option>
      </select></Field>}
      {['present', 'no_pay'].includes(row.outcome) && <Field label="Deduction override" hint="Enter zero to waive the deduction.">
        <Input type="number" min="0" step="0.01" value={override === 'reset' ? '' : override}
          onChange={(event) => setOverride(event.target.value)} />
        <label><input type="checkbox" checked={override === 'reset'} onChange={(event) => setOverride(event.target.checked ? 'reset' : '')} /> Restore automatic calculation</label>
      </Field>}
      <Field label="Reason" required><Input value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={500} /></Field>
      {review.error && <ErrorState error={review.error} />}
      <Button type="submit" loading={review.isPending} disabled={!reason.trim() || (!cover && !ot && !override)}>Save decision</Button>
    </form>
  </Dialog>
}

function AttendanceSetup({ company, companyCode, year, admin, supervisor, groupAdmin, settings }: {
  company: string; companyCode: string; year: number; admin: boolean; supervisor: boolean; groupAdmin: boolean; settings?: AttendanceSettings | undefined
}) {
  const client = useQueryClient()
  const toast = useToast()
  const [device, setDevice] = useState('')
  const [employee, setEmployee] = useState('')
  const [token, setToken] = useState('')
  const [mode, setMode] = useState<AttendanceSettings['mode'] | ''>('')
  const [effective, setEffective] = useState('')
  const [autoSync, setAutoSync] = useState<boolean | undefined>()
  const [uidDraft, setUidDraft] = useState<string | null>(null)
  const [endAssignment, setEndAssignment] = useState(false)
  const syncSettings = useQuery({
    queryKey: ['fingerprint-settings', company],
    queryFn: ({ signal }) => api.list<FingerprintSyncSettings>('/attendance/fingerprint/settings', { page_size: 1 }, signal),
    select: (result) => result.items[0],
    enabled: admin,
  })
  const selectedDevice = device || syncSettings.data?.device_id || ''
  const syncNewEmployees = autoSync ?? syncSettings.data?.auto_sync ?? false
  const assignment = useQuery({
    queryKey: ['attendance-assignments', company, selectedDevice, employee, 'active'],
    queryFn: ({ signal }) => api.list<FingerprintAssignment>('/attendance/assignments', {
      employee_id: employee, device_id: selectedDevice, active: true, page_size: 1,
    }, signal),
    select: (result) => result.items[0],
    enabled: admin && !!employee && !!selectedDevice,
  })
  const activeUid = assignment.data?.device_user_id
  const uidRange = fingerprintUidRange(companyCode)
  const rangeLabel = uidRange && `${companyCode} ${formatFingerprintUid(uidRange.min)}–${formatFingerprintUid(uidRange.max)}`
  const uidInput = uidDraft ?? (activeUid == null ? '' : formatFingerprintUid(activeUid))
  const parsedUid = uidRange ? parseFingerprintUid(uidInput, uidRange) : null
  const assignmentUid = endAssignment ? activeUid : parsedUid
  const save = useMutation({
    mutationFn: ({ url, body }: { url: string; body: object }) =>
      api.post<MutationReceipt & { token?: string }, object>('/attendance/' + url, body),
    onSuccess: async (receipt, { url }) => {
      if (url === 'devices') setToken(receipt.token || '')
      await Promise.all(['attendance-settings', 'attendance-days', 'attendance-punch-pairs', 'attendance-assignments', 'fingerprint-settings', 'fingerprint-jobs'].map((key) =>
        client.invalidateQueries({ queryKey: [key, company] })))
      if (url === 'assignments') {
        setUidDraft(null)
        setEndAssignment(false)
      }
      toast.success('Attendance setup saved')
    },
  })
  function submit(event: FormEvent<HTMLFormElement>, url: string) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (url === 'settings') save.mutate({ url, body: { mode: data.get('mode'), effective_date: data.get('effective_date') } })
    if (url === 'assignments' && assignmentUid != null) save.mutate({ url, body: {
      device_id: selectedDevice, employee_id: employee,
      device_user_id: formatFingerprintUid(assignmentUid), remove: endAssignment,
    } })
    if (url === 'leave-opening') save.mutate({ url, body: { employee_id: employee, year, days_used: Number(data.get('days_used')) } })
  }
  return <div className="form-stack">
    {admin && <form className="form-grid" onSubmit={(event) => submit(event, 'settings')}>
      <Field label="Company attendance mode"><select className="input" name="mode" value={mode || settings?.mode || 'off'} onChange={(event) => setMode(event.target.value as AttendanceSettings['mode'])}>
        <option value="off">Off</option><option value="attendance">Attendance only</option>
        <option value="preview">Payroll preview</option><option value="payroll">Payroll enabled</option>
      </select></Field>
      <Field label="Effective date"><Input type="date" name="effective_date" value={effective || settings?.effective_date || localIsoDate()} onChange={(event) => setEffective(event.target.value)} required /></Field>
      <Button type="submit" loading={save.isPending}>Save attendance settings</Button>
    </form>}
    {admin && <Field label="Terminal identifier"><Input value={selectedDevice} onChange={(event) => {
      setDevice(event.target.value); setToken(''); setUidDraft(null); setEndAssignment(false)
    }} placeholder="Device ID from the terminal" /></Field>}
    {groupAdmin && <div className="row-actions">
      <Button disabled={!selectedDevice.trim()} loading={save.isPending} onClick={() => save.mutate({ url: 'devices', body: { device_id: selectedDevice.trim() } })}>Register / rotate token</Button>
      <Button variant="secondary" disabled={!selectedDevice.trim()} loading={save.isPending} onClick={() => save.mutate({ url: 'devices', body: { device_id: selectedDevice.trim(), revoke: true } })}>Revoke token</Button>
    </div>}
    {token && <Field label="Collector token"><Input readOnly value={token} onFocus={(event) => event.target.select()} /></Field>}
    {admin && <form className="form-grid" onSubmit={(event) => {
      event.preventDefault()
      save.mutate({ url: 'fingerprint/settings', body: { device_id: selectedDevice.trim(), auto_sync: syncNewEmployees } })
    }}>
      <label><input type="checkbox" checked={syncNewEmployees} onChange={(event) => setAutoSync(event.target.checked)} />
        Automatically sync new employee profiles</label>
      <Button type="submit" disabled={!selectedDevice.trim()} loading={save.isPending}>Save employee sync settings</Button>
    </form>}
    {syncSettings.isError && <ErrorState error={syncSettings.error} onRetry={() => void syncSettings.refetch()} />}
    <RemoteSelect<Employee> label="Employee" endpoint="/employees" queryKey="attendance-setup-employee"
      query={{ status: 'active' }} value={employee} onChange={(value) => {
        setEmployee(value); setUidDraft(null); setEndAssignment(false)
      }}
      optionValue={(row) => row.id} optionLabel={(row) => row.name} />
    {admin && <form className="form-grid" onSubmit={(event) => submit(event, 'assignments')}>
      <Field label="Machine UID" hint={rangeLabel ? `${rangeLabel}. Enter the employee’s UID from the terminal.` : undefined}
        error={uidDraft && parsedUid === null ? 'Enter a UID in this company’s range.' : undefined}>
        <Input type="text" name="device_user_id" inputMode="numeric" maxLength={8}
          placeholder={uidRange ? formatFingerprintUid(uidRange.min) : undefined} value={uidInput}
          disabled={!employee || !selectedDevice || assignment.isFetching || endAssignment}
          onChange={(event) => setUidDraft(event.target.value)}
          onBlur={() => { if (parsedUid != null && uidDraft !== null) setUidDraft(formatFingerprintUid(parsedUid)) }} />
      </Field>
      <label><input type="checkbox" checked={endAssignment} disabled={activeUid == null || assignment.isFetching}
        onChange={(event) => setEndAssignment(event.target.checked)} /> End active assignment</label>
      {assignment.isError && <ErrorState error={assignment.error} onRetry={() => void assignment.refetch()} />}
      <Button type="submit" disabled={!employee || !selectedDevice.trim() || assignmentUid == null ||
        assignment.isFetching || assignment.isError || (!endAssignment && assignmentUid === activeUid)}
        loading={save.isPending}>{endAssignment ? 'End UID assignment' : 'Save fingerprint assignment'}</Button>
    </form>}
    {supervisor && <form className="form-grid" onSubmit={(event) => submit(event, 'leave-opening')}>
      <Field label={'Leave already used in ' + year}><Input type="number" name="days_used" min="0" max="21" required /></Field>
      <Button type="submit" disabled={!employee} loading={save.isPending}>Save opening leave usage</Button>
    </form>}
    {save.error && <ErrorState error={save.error} />}
  </div>
}
