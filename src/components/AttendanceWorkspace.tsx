import { ClipboardCheck, Fingerprint, LogOut, Pencil, UserRoundSearch } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { attendanceLabel, attendanceTone, attendanceRuleForDate, deductibleHours, fingerprintConnection, fingerprintUidRange, formatFingerprintUid, localPunchTime, shiftCalendarDate, shiftTimeline, parseFingerprintUid } from '../lib/attendance'
import { localIsoDate, money, numberValue, shortDate } from '../lib/format'
import type { AttendanceDay, AttendanceHistoryEntry, AttendancePunch, AttendancePunchPair, AttendanceReconciliationPreview, AttendanceSettings, Employee, FingerprintAssignment, FingerprintDeviceManagement, FingerprintSyncSettings, MutationReceipt } from '../types/api'
import { useToast } from './Toast'
import { Dialog } from './Dialog'
import { FingerprintConnectionStatus } from './FingerprintConnectionStatus'
import { RemoteSelect } from './RemoteSelect'
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Pagination, SectionTitle, TableWrap } from './UI'

import { ScanDecision } from './attendance/ScanDecision'
import { AttendanceReview } from './attendance/AttendanceReview'
import { AttendanceRulesEditor, AttendanceOverview, AttendanceApprovals, ShiftRoster, punchPairLabels, useAttendanceRules } from './attendance/AttendanceOperations'

export { AttendanceReview } from './attendance/AttendanceReview'
export { useAttendanceRules } from './attendance/AttendanceOperations'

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
  const [decision, setDecision] = useState<{ company: string; row: AttendanceHistoryEntry } | null>(null)
  const [selected, setSelected] = useState<AttendancePunch[]>([])
  const [unmappedOnly, setUnmappedOnly] = useState(false)
  const [resolving, setResolving] = useState<AttendancePunch | null>(null)
  const days = useQuery({
    queryKey: ['attendance-history', company, year, page, filter],
    queryFn: ({ signal }) => api.list<AttendanceHistoryEntry>('/attendance/history', {
      from_date: year + '-01-01', to_date: year + '-12-31', page, page_size: 25, kind: filter,
    }, signal),
    enabled: section === 'days',
    refetchInterval: 15_000,
  })
  const punches = useQuery({
    queryKey: ['attendance-punches', company, page, unmappedOnly],
    queryFn: ({ signal }) => api.list<AttendancePunch>('/attendance/punches', { page, page_size: 25, unmapped: unmappedOnly || undefined }, signal),
    enabled: section === 'punches',
    refetchInterval: 15_000,
  })
  const pair = [...selected].sort((a, b) => Date.parse(a.punch_at) - Date.parse(b.punch_at))
  const [first, last] = pair
  const canPair = first && last && first.employee_id && first.employee_id === last.employee_id
    && Math.floor(Date.parse(last.punch_at) / 60_000) > Math.floor(Date.parse(first.punch_at) / 60_000)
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
        {['days', 'overview', 'approvals', 'deductions', 'punches', ...(admin || supervisor ? ['roster', 'device-management', 'setup'] : [])].map((option) => (
          <Button key={option} size="small" variant={section === option ? 'primary' : 'secondary'}
            onClick={() => { setSection(option); setPage(1) }}>
            {option === 'days' ? 'Attendance records' : option === 'overview' ? 'Overview' : option === 'approvals' ? 'Approvals' : option === 'deductions' ? 'Late & No Pay' : option === 'punches' ? 'Fingerprint punches'
              : option === 'device-management' ? 'Device management' : option === 'roster' ? 'Shift roster' : 'Setup'}
          </Button>
        ))}
      </div>
      {section === 'device-management' && <FingerprintDeviceManagement company={company} admin={admin} supervisor={supervisor} groupAdmin={groupAdmin} />}
      {section === 'roster' && <ShiftRoster company={company} year={year} supervisor={supervisor} />}
      {section === 'setup' && <AttendanceSetup company={company} companyCode={companyCode} year={year} admin={admin} supervisor={supervisor}
        groupAdmin={groupAdmin} settings={settings} />}
      {section === 'overview' && <AttendanceOverview company={company} year={year} canWrite={canWrite && settings?.mode !== 'off' && !!settings} />}
      {section === 'approvals' && <AttendanceApprovals company={company} year={year} supervisor={supervisor} canWrite={canWrite} onEdit={onEdit} />}
      {section === 'deductions' && <AttendanceDeductionRegister company={company} year={year}
        supervisor={supervisor} canWrite={canWrite} onEdit={onEdit} onCreate={() => onCreate()} />}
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
          : <div className="attendance-records attendance-records--history"><table aria-label="Attendance records">
            <thead><tr><th>Shift date</th><th>Employee</th><th>In / Out</th><th>Outcome</th><th>Late</th><th>OT</th><th>Deduction</th><th>Actions</th></tr></thead>
            <tbody>{days.data.items.map((row) => {
              const entry = row.attendance
              const fingerprintPending = !!row.fingerprint_status
              const absent = row.is_absent || entry?.choice === 'absent'
              const late = entry?.late_minutes ?? row.preview_late_minutes
              const preview = row.scan_preview
              const estimate = preview?.options[preview.suggested]
              const balance = entry?.late_allowance_remaining ?? preview?.balance
              const last = row.scan_sequence?.at(-1)
              const times = entry?.shift_start && entry.shift_end && row.in_time && row.out_time
                ? shiftTimeline(row.in_time, row.out_time, entry.shift_start, entry.shift_end) : null
              const outDate = times ? shiftCalendarDate(row.work_date, times.departure)
                : last && row.out_time ? localPunchTime(last.at).date : undefined
              const canConfirm = preview && row.employee_id && row.in_time && row.last_scan_at && last && last.id !== row.id
              const outcome = entry ? attendanceLabel(entry) : fingerprintPending ? (row.departure_status === 'half_day' ? 'Half Day · Pending' : row.departure_status === 'early_out' ? 'Early Out · Pending' : row.preview_late_minutes ? 'Late · Pending' : row.in_time ? 'Present · Pending review' : 'Pending review') : row.is_absent ? 'Absent' : row.is_late ? 'Late' : 'Present'
              return (
                <tr key={row.id}>
                  <td data-label="Shift date">{shortDate(row.work_date)}</td><td data-label="Employee"><strong>{row.employee_name}</strong></td>
                  <td data-label="In / Out"><div className="attendance-time-pair"><PunchTime direction="in" date={times && times.arrival >= 1440 ? shiftCalendarDate(row.work_date, times.arrival) : undefined} time={row.in_time?.slice(0,5)} /><PunchTime direction="out" date={outDate !== row.work_date ? outDate : undefined} time={row.out_time?.slice(0,5)} pending={fingerprintPending && row.fingerprint_status !== 'ready' && row.fingerprint_status !== 'missing_out'} /></div></td>
                  <td data-label="Outcome"><div><Badge tone={attendanceTone(row)}>{outcome}</Badge>
                    {row.fingerprint_status && <small className="table-subtext">{punchPairLabels[row.fingerprint_status]}</small>}
                    {fingerprintPending && <FingerprintScanDetails row={row} />}
                    {fingerprintPending && !row.in_time && !row.out_time && !row.scan_sequence?.length && row.first_scan_at && <small className="table-subtext">
                      Scan: {localPunchTime(row.first_scan_at).time}{row.last_scan_at ? ` / ${localPunchTime(row.last_scan_at).time}` : ''}
                    </small>}
                    {entry?.leave_remaining != null && entry.choice === 'absent' && <small className="table-subtext">{entry.leave_remaining} leave days left</small>}
                    {entry?.target_pending && <small className="table-subtext">Daily target review required</small>}
                    {entry?.reason && <small className="table-subtext">{entry.reason}</small>}
                  </div></td>
                  <td data-label="Late"><div>{!absent && late != null ? <Badge tone={late > 0 ? 'danger' : 'success'}>{late} min</Badge> : '—'}
                    {!absent && entry && deductibleHours(entry) > 0 && <small className="table-subtext">{deductibleHours(entry)} h deductible</small>}
                    {!absent && balance != null && <small className="table-subtext">{balance} min left</small>}
                  </div></td>
                  <td data-label="OT">{absent ? '—' : entry ? `${entry.ot_minutes} min${entry.ot_approved ? ' · approved' : entry.ot_reviewed ? ' · rejected' : entry.ot_pending ? ' · pending' : ''}` : row.preview_ot_minutes != null ? `${row.preview_ot_minutes} min · preview` : '—'}</td>
                  <td data-label="Deduction"><div><strong className={numberValue(entry?.deduction ?? estimate?.amount) > 0 ? 'attendance-deduction-value' : undefined}>
                    {entry ? money(entry.deduction) : estimate?.amount != null ? money(estimate.amount) : fingerprintPending ? 'Pending' : '—'}
                    </strong>{estimate && <small className="table-subtext">{canConfirm ? 'If OUT ' + localPunchTime(last.at).time : 'Late only'}</small>}
                    {entry?.claimed_payroll_id && <small className="table-subtext">Claimed by payroll</small>}
                  </div></td>
                  <td data-label="Actions"><div className="record-actions">
                    {entry && !entry.claimed_payroll_id && <>
                      {canWrite && supervisor && <Button size="small" icon={Pencil} onClick={() => onEdit(entry)}>Edit</Button>}
                      {supervisor && <Button size="small" icon={ClipboardCheck} className="review-action" onClick={() => setReviewing(entry)}>Review</Button>}
                    </>}
                    {fingerprintPending && canWrite && supervisor && (canConfirm
                      ? <Button size="small" variant={row.out_time ? 'primary' : 'success'} icon={row.out_time ? ClipboardCheck : LogOut} className={row.out_time ? 'review-action' : undefined} onClick={() => setDecision({ company, row })}>{row.out_time ? 'Review' : 'Mark as OUT'}</Button>
                      : <Button size="small" variant="secondary" icon={Fingerprint} onClick={() => { setSection('punches'); setPage(1) }}>View scans</Button>)}
                    {entry?.claimed_payroll_id ? 'Locked' : !supervisor || (!canWrite && fingerprintPending) ? 'View only' : null}
                  </div></td>
                </tr>
              )
            })}</tbody>
          </table></div>}
          {days.data && <Pagination page={page} pages={days.data.pages} total={days.data.total} onChange={setPage} />}
        </>
      )}
      {section === 'punches' && (
        <>
          <FingerprintPunchSuggestions key={company + ':' + year} company={company} year={year} canWrite={canWrite} onOpen={onCreate} canPrepare={canWrite && supervisor} autoPrepare={settings?.auto_prepare === true} />
          <SectionTitle title="Individual scans" actions={<label><input type="checkbox" checked={unmappedOnly} onChange={event=>{setUnmappedOnly(event.target.checked);setSelected([]);setPage(1)}} /> Show unmapped only</label>} />
          {canWrite && <Button disabled={!canPair} onClick={openPair}>Review selected IN / OUT pair</Button>}
          {punches.isLoading ? <LoadingState /> : punches.isError ? <ErrorState error={punches.error} onRetry={() => void punches.refetch()} />
          : !punches.data?.items.length ? <EmptyState title="No fingerprint punches" message="Scans will appear here when the collector delivers them." />
          : <div className="attendance-records"><table aria-label="Fingerprint scans"><thead><tr><th>Select</th><th>Machine UID</th><th>Employee</th><th>Device time</th><th>Actions</th></tr></thead>
            <tbody>{punches.data.items.map((punch) => {
              const checked = selected.some(({ id }) => id === punch.id)
              const local = localPunchTime(punch.punch_at)
              return <tr key={punch.id}>
                <td data-label="Select"><input type="checkbox" aria-label={'Select scan at ' + local.time} checked={checked}
                  disabled={!canWrite || !punch.employee_id || (!checked && selected.length === 2)}
                  onChange={() => setSelected((items) => checked ? items.filter((item) => item.id !== punch.id) : [...items, punch])} /></td>
                <td data-label="Machine UID" className="mono">{formatFingerprintUid(punch.device_user_id)} · {punch.device_id}</td>
                <td data-label="Employee">{punch.employee?.name || (punch.employee_id ? 'Assigned' : 'Unmapped')}</td>
                <td data-label="Device time">{local.date} {local.time}</td><td data-label="Actions">{supervisor && !punch.employee_id && <Button size="small" icon={UserRoundSearch} onClick={()=>setResolving(punch)}>Resolve employee</Button>}</td>
              </tr>
            })}</tbody>
          </table></div>}
          {punches.data && <Pagination page={page} pages={punches.data.pages} total={punches.data.total} onChange={setPage} />}
        </>
      )}
      {decision?.company === company && decision.row.scan_preview && canWrite && supervisor && <ScanDecision row={decision.row} preview={decision.row.scan_preview} onClose={() => setDecision(null)} />}
      {resolving && <ResolvePunch key={resolving.id} punch={resolving} onClose={()=>setResolving(null)} />}
      {reviewing && <AttendanceReview key={reviewing.id} row={reviewing} onClose={() => setReviewing(null)} />}
    </Card>
  )
}

function FingerprintDeviceManagement({ company, admin, supervisor, groupAdmin }: {
  company: string
  admin: boolean
  supervisor: boolean
  groupAdmin: boolean
}) {
  const toast = useToast()
  const client = useQueryClient()
  const [confirmBulk, setConfirmBulk] = useState(false)
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [inventoryBeforeRequest, setInventoryBeforeRequest] = useState<string | null>(null)
  const [fromDate, setFromDate] = useState(() => localIsoDate().slice(0, 7) + '-01')
  const [toDate, setToDate] = useState(() => localIsoDate())
  const [preview, setPreview] = useState<AttendanceReconciliationPreview | null>(null)
  const dashboard = useQuery({
    queryKey: ['fingerprint-device-management', company],
    queryFn: ({ signal }) => api.get<FingerprintDeviceManagement>('/attendance/device-management', undefined, signal),
    refetchInterval: 15_000,
  })
  const previewMutation = useMutation({
    mutationFn: () => api.post<AttendanceReconciliationPreview, { from_date: string; to_date: string }>(
      '/attendance/reconciliation/preview',
      { from_date: fromDate, to_date: toDate },
    ),
    onSuccess: (result) => setPreview(result),
    onError: (error) => toast.error('Reconciliation preview failed', error instanceof Error ? error.message : 'Try again.'),
  })
  const individualSync = useMutation({
    mutationFn: ({ employeeId }: { employeeId: string }) =>
      api.post<MutationReceipt, { employee_id: string }>('/attendance/fingerprint/jobs', { employee_id: employeeId }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['fingerprint-device-management', company] })
      toast.success('Employee synchronization queued')
    },
    onError: (error) => toast.error('Employee synchronization could not be queued', error instanceof Error ? error.message : 'Try again.'),
  })
  const bulkSync = useMutation({
    mutationFn: (failedOnly: boolean) =>
      api.post<{ queued: unknown[] }, { failed_only: boolean }>(
        '/attendance/fingerprint/bulk-sync',
        { failed_only: failedOnly },
        'fingerprint-bulk-' + company,
      ),
    onSuccess: async () => {
      setConfirmBulk(false)
      await client.invalidateQueries({ queryKey: ['fingerprint-device-management', company] })
      toast.success('Employee synchronization jobs queued')
    },
    onError: (error) => toast.error('Bulk synchronization could not start', error instanceof Error ? error.message : 'Try again.'),
  })
  const retryDelivery = useMutation({
    mutationFn: () => api.post<unknown, { device_id: string; action: 'sync' }>('/attendance/monitor', {
      device_id: dashboard.data?.device ?? '',
      action: 'sync',
    }),
    onSuccess: async () => {
      setConfirmRetry(false)
      await client.invalidateQueries({ queryKey: ['fingerprint-device-management', company] })
      toast.success('Attendance delivery retry requested')
    },
    onError: (error) => toast.error('Attendance retry could not start', error instanceof Error ? error.message : 'Try again.'),
  })
  const refreshInventory = useMutation({
    mutationFn: () => api.post<unknown, { device_id: string; action: 'sync' }>('/attendance/monitor', {
      device_id: dashboard.data?.device ?? '', action: 'sync',
    }),
    onSuccess: async () => {
      setInventoryBeforeRequest(dashboard.data?.employeeSync.inventoryCheckedAt ?? '')
      await client.invalidateQueries({ queryKey: ['fingerprint-device-management', company] })
      toast.success('Device inventory refresh requested', 'The collector will check the machine when connected.')
    },
    onError: error => toast.error('Inventory refresh failed', error instanceof Error ? error.message : 'Try again.'),
  })
  if (dashboard.isLoading) return <LoadingState label="Loading fingerprint device management..." />
  if (dashboard.isError) return <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />
  const data = dashboard.data
  if (!data) return <EmptyState title="Device management unavailable" message="Device information could not be loaded." />
  const connectionTone = data.connection.status === 'reported'
    ? (data.connection.lastError ? 'warning' : data.connection.collectorPaused ? 'warning' : 'success')
    : 'neutral'
  const employeeNames = new Map(data.employeeSync.employees.map(employee => [employee.id, employee.name]))
  const enrollment = new Map((data.employeeSync.enrollment ?? []).map(row => [row.uid, row]))
  const inventoryPending = data.connection.inventoryRefreshing || (inventoryBeforeRequest != null &&
    (data.employeeSync.inventoryCheckedAt ?? '') === inventoryBeforeRequest)
  const manualRemovals = data.employeeSync.inactiveDeviceUsers ?? []
  const requiresRemoval = manualRemovals.filter(row => row.present !== false && row.enabled !== false).length
  const physicalStatus = fingerprintConnection({ device: data.device ?? '', reported: data.connection.reportedAt, health: { lastTraffic: data.connection.lastTraffic } }, dashboard.dataUpdatedAt)
  const futurePunch = !!data.connection.lastPunch && Date.parse(data.connection.lastPunch) > dashboard.dataUpdatedAt + 10 * 60_000
  const failedJobs = data.employeeSync.jobs.filter(job => job.status === 'failed')

  return (
    <div className="form-stack">
      <SectionTitle title="Fingerprint device" />
      {futurePunch && <Card><Badge tone="danger">Terminal timestamp needs review</Badge><p>The last received punch is more than 10 minutes ahead of the current time. Verify the terminal clock and inspect held scans before reconciling attendance.</p></Card>}
      {numberValue(data.connection.unmapped) > 0 && <Card><Badge tone="warning">Unmapped scans</Badge><p>Review employee UID assignments in Fingerprint punches before calculating payroll.</p></Card>}
      <div className="row-actions" role="status" aria-label="Fingerprint device status">
        <Badge tone={connectionTone}>
          {data.connection.status === 'reported'
            ? (data.connection.lastError ? 'Collector reported an error' : data.connection.collectorPaused ? 'Collector paused' : 'Collector reporting')
            : 'Connection status unavailable'}
        </Badge>
        {data.device && <Badge tone="neutral">Device {data.device}</Badge>}
      </div>
      <TableWrap layout="details"><table>
        <tbody>
          <tr><th>Device identity</th><td>{data.device ?? 'Unverified'}</td></tr>
          <tr><th>Physical connectivity</th><td>{physicalStatus.label}</td></tr>
          <tr><th>Last collector heartbeat</th><td>{data.connection.lastHeartbeat ? new Date(data.connection.lastHeartbeat).toLocaleString() : 'Unverified'}</td></tr>
          <tr><th>Last traffic</th><td>{data.connection.lastTraffic ? new Date(data.connection.lastTraffic).toLocaleString() : 'Unverified'}</td></tr>
          <tr><th>Last received punch</th><td>{data.connection.lastPunch ? new Date(data.connection.lastPunch).toLocaleString() : 'Unverified'}</td></tr>
          <tr><th>Last successful import</th><td>{data.attendance.lastSuccessfulImport ? new Date(data.attendance.lastSuccessfulImport).toLocaleString() : 'Unverified'}</td></tr>
          <tr><th>Pending / failed attendance</th><td>{data.connection.pending ?? 'Unverified'} / {data.connection.failed ?? 'Unverified'}</td></tr>
          <tr><th>Unmapped / identity conflicts</th><td>{data.attendance.unmapped} / {data.attendance.identityConflicts}</td></tr>
          <tr><th>Collector error</th><td>{data.connection.lastError ?? 'None reported'}</td></tr>
          <tr><th>Automatic clock sync</th><td>{data.connection.clockSync == null ? 'Unverified' : data.connection.clockSync ? 'Enabled' : 'Disabled'}{data.connection.clockError && <small className="table-subtext">{data.connection.clockError}</small>}</td></tr>
          <tr><th>Last clock acknowledgement</th><td>{data.connection.lastClockSync ? new Date(data.connection.lastClockSync).toLocaleString() : 'Unverified'}</td></tr>
          <tr><th>Historical recovery</th><td>{data.connection.historicalRecovery == null ? 'Unverified' : data.connection.historicalRecovery ? 'Enabled' : 'Disabled'}{data.connection.recoveryError && <small className="table-subtext">{data.connection.recoveryError}</small>}</td></tr>
          <tr><th>Last recovery / next date</th><td>{data.connection.lastRecovery ? new Date(data.connection.lastRecovery).toLocaleString() : 'Unverified'} / {data.connection.recoveryNextDay ?? 'Unverified'}</td></tr>
        </tbody>
      </table></TableWrap>

      <SectionTitle title="Employee synchronization" />
      <div className="row-actions">
        <Badge tone="neutral">ERP employees {data.employeeSync.erpCount}</Badge>
        <Badge tone="neutral">Device users {data.employeeSync.deviceUserCount ?? 'Unverified'}</Badge>
        <Badge tone="success">Matched mappings {data.employeeSync.matchedCount}</Badge>
        <Badge tone="warning">Missing in device {data.employeeSync.missingDeviceUsers.length}</Badge>
        <Badge tone="danger">Conflicts {data.employeeSync.conflictingMappings.length}</Badge>
      </div>
      {data.employeeSync.unmatchedDeviceUsers?.length ? <div className="row-actions"><Badge tone="warning">Unmapped device UIDs {data.employeeSync.unmatchedDeviceUsers.map(formatFingerprintUid).join(', ')}</Badge></div> : null}
      <SectionTitle title="Machine account lifecycle" description="Deactivate or reactivate employees in the staff directory. For this RS9n firmware, disable, enable or remove the matching UID at the machine, then refresh the inventory."
        actions={groupAdmin ? <Button variant="secondary" size="small" loading={refreshInventory.isPending}
          disabled={!data.device || data.connection.inventorySync === false}
          onClick={() => refreshInventory.mutate()}>Refresh device inventory</Button> : undefined} />
      <div className="row-actions" role="status">
        <Badge tone={requiresRemoval ? 'warning' : 'neutral'}>Removal review {requiresRemoval}</Badge>
        {inventoryPending && <Badge tone="warning">Inventory refresh pending</Badge>}
        {data.connection.inventorySync === false && <Badge tone="warning">Inventory sync disabled</Badge>}
      </div>
      <p className="table-subtext">Last completed inventory {data.employeeSync.inventoryCheckedAt ? new Date(data.employeeSync.inventoryCheckedAt).toLocaleString() : 'Unverified'}{data.connection.inventoryError ? ' · ' + data.connection.inventoryError : ''}</p>
      {manualRemovals.length ? <TableWrap layout="records"><table>
        <thead><tr><th>Inactive employee</th><th>UID</th><th>Machine account</th><th>Next action</th></tr></thead>
        <tbody>{manualRemovals.map(row => {
          const removed = row.present === false
          const disabled = row.present !== false && row.enabled === false
          return <tr key={row.employee_id + ':' + row.uid}>
            <td>{row.name}</td><td className="mono">{formatFingerprintUid(row.uid)}</td>
            <td><Badge tone={removed || disabled ? 'success' : 'warning'}>{removed ? 'Removed from device' : disabled ? 'Disabled on device' : row.enabled === true ? 'Enabled on device' : 'Awaiting verification'}</Badge></td>
            <td>{removed || disabled ? 'No further action' : row.enabled === true ? 'Disable or remove this UID manually' : 'Refresh inventory to confirm'}</td>
          </tr>
        })}</tbody>
      </table></TableWrap> : <p className="table-subtext">No inactive employees with a linked device UID.</p>}
      {admin && <div className="row-actions">
        <Button disabled={!data.device || bulkSync.isPending} onClick={() => setConfirmBulk(true)}>Sync eligible employees</Button>
        <Button variant="secondary" disabled={!failedJobs.length || bulkSync.isPending} onClick={() => bulkSync.mutate(true)}>
          Retry failed synchronization
        </Button>
      </div>}
      {!data.employeeSync.employees.length
        ? <EmptyState title="No active employees" message="Active ERP employees for this company will appear here." />
        : <TableWrap layout="records"><table>
          <thead><tr><th>Employee</th><th>UID</th><th>Sync status</th><th>Enrollment</th><th>Action</th></tr></thead>
          <tbody>{data.employeeSync.employees.map(employee => {
            const job = data.employeeSync.jobs.find(row => row.employee_id === employee.id)
            const uid = employee.device_user_id === undefined ? job?.device_user_id : employee.device_user_id
            const summary = uid == null ? undefined : enrollment.get(uid)
            const missing = data.employeeSync.inventoryCheckedAt && uid != null && data.employeeSync.missingDeviceUsers.includes(employee.id)
            return <tr key={employee.id}>
              <td>{employee.name}{employee.employee_no ? <small className="table-subtext">{employee.employee_no}</small> : null}</td>
              <td className="mono">{uid == null ? 'Unverified' : formatFingerprintUid(uid)}</td>
              <td><Badge tone={missing || summary?.enabled === false ? 'warning' : job?.status === 'verified' ? 'success' : job?.status === 'failed' ? 'danger' : job ? 'warning' : 'neutral'}>
                {missing ? 'Missing on device' : summary?.enabled === false ? 'Disabled on device' : job?.status ?? 'Not queued'}
              </Badge>{job?.detail && <small className="table-subtext">{job.detail}</small>}</td>
              <td>{summary ? <><Badge tone={summary.fingerprints ? 'success' : 'warning'}>{summary.fingerprints} {summary.fingerprints === 1 ? 'fingerprint' : 'fingerprints'}</Badge><small className="table-subtext">{[summary.face && 'Face', summary.card && 'Card', summary.pin && 'PIN'].filter(Boolean).join(' · ') || 'No other enrollment'}</small>{summary.enabled != null && <small className="table-subtext">{summary.enabled ? 'Enabled' : 'Disabled'}{summary.privilege ? ' · ' + summary.privilege : ''}</small>}</> : 'Unverified'}</td>
              <td>{summary?.enabled === false ? <small className="table-subtext">Enable this UID manually on the machine</small> : admin && <Button size="small" variant="secondary" disabled={!data.device || individualSync.isPending}
                onClick={() => individualSync.mutate({ employeeId: employee.id })}>Synchronize</Button>}</td>
            </tr>
          })}</tbody>
        </table></TableWrap>}

      <SectionTitle title="Attendance synchronization" />
      <div className="row-actions">
        <Badge tone="warning">Pending {data.connection.pending ?? 'Unverified'}</Badge>
        <Badge tone="danger">Failed {data.connection.failed ?? 'Unverified'}</Badge>
        <Badge tone="warning">Unmapped {data.attendance.unmapped}</Badge>
        <Badge tone="danger">Identity conflicts {data.attendance.identityConflicts}</Badge>
        <Badge tone="neutral">Duplicate deliveries {data.attendance.duplicate}</Badge>
      </div>
      {groupAdmin && <div className="row-actions">
        <Button variant="secondary" disabled={!data.device || retryDelivery.isPending} onClick={() => setConfirmRetry(true)}>
          Resume attendance delivery
        </Button>
      </div>}
      {!data.attendance.recent.length
        ? <EmptyState title="No recent fingerprint scans" message="Retained scans for this company will appear here." />
        : <TableWrap layout="records"><table>
          <thead><tr><th>Device UID</th><th>Employee</th><th>Device time</th><th>Import status</th></tr></thead>
          <tbody>{data.attendance.recent.map(punch => {
            const local = localPunchTime(punch.punch_at)
            return <tr key={punch.id}>
              <td className="mono">{formatFingerprintUid(punch.device_user_id)}</td>
              <td>{punch.employee?.name ?? employeeNames.get(punch.employee_id ?? '') ?? (punch.employee_id ? 'Assigned' : 'Unmapped')}</td>
              <td>{local.date} {local.time}</td>
              <td><Badge tone={punch.employee_id ? 'success' : 'warning'}>{punch.employee_id ? 'Mapped' : 'Unmapped'}</Badge></td>
            </tr>
          })}</tbody>
        </table></TableWrap>}

      {supervisor && <SectionTitle title="Reconciliation preview" />}
      {supervisor && <div className="form-stack">
        <div className="form-grid">
          <Field label="From date"><Input type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} /></Field>
          <Field label="To date"><Input type="date" value={toDate} onChange={event => setToDate(event.target.value)} /></Field>
          <Button variant="secondary" loading={previewMutation.isPending} onClick={() => previewMutation.mutate()}>
            Preview reconciliation
          </Button>
        </div>
        <Badge tone="warning">{data.connection.historicalRecovery ? 'Automatic historical recovery is enabled on the collector.' : 'Historical GET_LOG_DATA recovery is disabled or unverified.'}</Badge>
        {preview && <TableWrap layout="details"><table>
          <tbody>
            <tr><th>Existing records</th><td>{preview.existingRecords}</td></tr>
            <tr><th>Missing records</th><td>{preview.missingRecords} (historical source unavailable)</td></tr>
            <tr><th>Eligible / pending</th><td>{preview.eligibleRecords} / {preview.pendingRecords}</td></tr>
            <tr><th>Invalid / unmapped</th><td>{preview.invalidRecords} / {preview.unmappedRecords}</td></tr>
            <tr><th>Conflicting / finalized payroll</th><td>{preview.conflictingRecords} / {preview.finalizedPayrollWarnings}</td></tr>
          </tbody>
        </table></TableWrap>}
        <Button variant="secondary" disabled title="Replay is disabled until migration and device mapping verification">
          Replay previously rejected records
        </Button>
      </div>}

      <Dialog open={confirmBulk} title="Synchronize eligible employees?" description="This queues ERP profile synchronization for eligible active employees. It does not delete or replace enrolled fingerprint data."
        onClose={() => setConfirmBulk(false)} footer={<><Button variant="secondary" onClick={() => setConfirmBulk(false)}>Cancel</Button>
          <Button loading={bulkSync.isPending} onClick={() => bulkSync.mutate(false)}>Queue synchronization</Button></>}>
        <p>Only active employees in the selected company will be queued for the configured terminal.</p>
      </Dialog>
      <Dialog open={confirmRetry} title="Resume attendance delivery?" description="This resumes the existing collector synchronization cycle. It does not replay previously rejected records or change the device."
        onClose={() => setConfirmRetry(false)} footer={<><Button variant="secondary" onClick={() => setConfirmRetry(false)}>Cancel</Button>
          <Button loading={retryDelivery.isPending} onClick={() => retryDelivery.mutate()}>Resume delivery</Button></>}>
        <p>Transient pending deliveries may retry. Permanent timestamp, unmapped and identity-conflict records remain for review.</p>
      </Dialog>
    </div>
  )
}

function PunchTime({ direction, time, date, pending = false }: { direction: 'in' | 'out'; time?: string | null | undefined; date?: string | undefined; pending?: boolean }) {
  return <span className={'attendance-punch-chip attendance-punch-chip--' + (pending ? 'pending' : time ? direction : 'missing')}>
    <small>{direction === 'in' ? 'IN' : 'OUT'}</small><strong>{time ?? '—'}</strong>
    {date && <small>{shortDate(date)}</small>}
  </span>
}

function FingerprintScanDetails({ row }: { row: Pick<AttendancePunchPair, 'scan_sequence' | 'worked_minutes' | 'work_date'> }) {
  const sequence = row.scan_sequence ?? []
  const intermediate = sequence.filter(scan => scan.direction !== 'in' && scan.direction !== 'out')
  return <>
    {intermediate.length > 0 && <details className="attendance-extra-scans">
      <summary>{intermediate.length} additional scan{intermediate.length === 1 ? '' : 's'}</summary>
      {intermediate.map(scan => {
        const local = localPunchTime(scan.at)
        return <small className="table-subtext" key={scan.id}>Scan {local.time}{local.date !== row.work_date ? ' · ' + shortDate(local.date) : ''}</small>
      })}
    </details>}
    {row.worked_minutes != null && <small className="table-subtext">{row.worked_minutes} min elapsed</small>}
  </>
}

function AttendanceDeductionRegister({ company, year, supervisor, canWrite, onEdit, onCreate }: {
  company: string
  year: number
  supervisor: boolean
  canWrite: boolean
  onEdit: (day: AttendanceDay) => void
  onCreate: () => void
}) {
  const [employee, setEmployee] = useState('')
  const [month, setMonth] = useState(year === Number(localIsoDate().slice(0,4)) ? localIsoDate().slice(0,7) : year+'-01')
  const monthEnd = new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).toISOString().slice(0,10)
  const balance = useQuery({
    queryKey: ['attendance-days',company,employee,month,'monthly-allowance'],
    queryFn: ({signal}) => api.list<AttendanceDay>('/attendance/days',{
      employee_id:employee,from_date:month+'-01',to_date:monthEnd,page_size:100,
    },signal),
    enabled:!!employee,
  })
  const presentRows = (balance.data?.items??[]).filter(row=>row.choice==='present')
  const used = presentRows.reduce((sum,row)=>sum+(row.late_allowance_used??0),0)
  const monthRules = useAttendanceRules(company,!!employee,month+'-01')
  const limit = attendanceRuleForDate(monthRules.data?.items,month+'-01').monthly_late_allowance ?? 0
  const remaining = [...presentRows].sort((a,b)=>b.work_date.localeCompare(a.work_date))[0]?.late_allowance_remaining ?? limit
  const [kind, setKind] = useState('register')
  const [page, setPage] = useState(1)
  const [reviewing, setReviewing] = useState<AttendanceDay | null>(null)
  const query = useQuery({
    queryKey: ['attendance-days', company, year, 'deductions', kind, page, employee, month],
    queryFn: ({ signal }) => api.list<AttendanceDay>('/attendance/days', {
      from_date: employee ? month+'-01' : year+'-01-01', to_date: employee ? monthEnd : year+'-12-31', employee_id: employee || undefined, kind, page, page_size: 25,
    }, signal),
  })
  return <>
    <SectionTitle title="Late & No Pay register"
      description="Review dated automatic deductions and supervisor adjustments."
      actions={supervisor && canWrite ? <Button onClick={onCreate}>Add manual attendance</Button> : undefined} />
    <div className="row-actions">
      <RemoteSelect<Employee> label="Employee" endpoint="/employees" queryKey="deduction-employee" query={{status:'active'}}
        value={employee} onChange={value=>{setEmployee(value);setPage(1)}} optionValue={row=>row.id} optionLabel={row=>row.name} />
      {employee && <Field label="Month"><Input type="month" value={month} onChange={event=>{if(event.target.value){setMonth(event.target.value);setPage(1)}}} /></Field>}
      {employee && <Button variant="secondary" onClick={()=>{setEmployee('');setPage(1)}}>All employees</Button>}
    </div>
    {employee && balance.isSuccess && monthRules.isSuccess && <div className="daily-target-summary">
      <Card><span>Monthly allowance</span><strong>{used+remaining} min</strong></Card>
      <Card><span>Used</span><strong>{used} min</strong></Card>
      <Card><span>Remaining</span><strong>{remaining} min</strong></Card>
    </div>}
    <Field label="Deduction type">
      <select className="input" value={kind} onChange={(event) => { setKind(event.target.value); setPage(1) }}>
        <option value="register">All deductions and pending decisions</option>
        <option value="late">Late arrivals</option><option value="no_pay">No Pay</option>
        <option value="pending">Pending review</option><option value="manual">Manual overrides</option>
        <option value="waived">Waived deductions</option>
      </select>
    </Field>
    {query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      : !query.data?.items.length ? <EmptyState title="No matching deductions" message="Recorded attendance deductions will appear here." />
      : <div className="attendance-records"><table aria-label="Attendance deductions">
        <thead><tr><th>Date</th><th>Employee</th><th>Outcome</th><th>Late / deductible hours</th><th>Calculated</th><th>Final deduction</th><th>Source</th><th>Payroll</th><th>Actions</th></tr></thead>
        <tbody>{query.data.items.map((row) => <tr key={row.id}>
          <td data-label="Date">{shortDate(row.work_date)}</td><td data-label="Employee"><strong>{row.employee_name}</strong></td>
          <td data-label="Outcome"><Badge tone={row.outcome === 'no_pay' || attendanceLabel(row) === 'Late' ? 'danger' : 'warning'}>{attendanceLabel(row)}</Badge></td>
          <td data-label="Late / deductible hours"><span className={row.late_minutes > 0 ? 'attendance-deduction-value' : undefined}>{row.late_minutes} min · {deductibleHours(row)} h</span>{row.late_allowance_used != null && <small className="table-subtext">{row.late_allowance_used} min covered · {row.late_allowance_remaining} min remaining</small>}</td>
          <td data-label="Calculated"><span className={numberValue(row.calculated_deduction) > 0 ? 'attendance-deduction-value' : undefined}>{money(row.calculated_deduction)}</span></td>
          <td data-label="Final deduction"><strong className={numberValue(row.deduction) > 0 ? 'attendance-deduction-value' : undefined}>{money(row.deduction)}</strong><small className="table-subtext">{row.override_deduction != null ? 'Manual override' : 'Automatic'}</small>
            {row.reason && <small className="table-subtext">{row.reason}</small>}</td>
          <td data-label="Source">{row.punch_ids?.length ? 'Fingerprint' : 'Manual attendance'}</td>
          <td data-label="Payroll">{row.claimed_payroll_id ? 'Posted' : 'Unclaimed'}</td>
          <td data-label="Actions">{row.claimed_payroll_id ? 'Locked' : !supervisor ? 'View only' : <div className="record-actions">
            {canWrite && supervisor && <Button size="small" icon={Pencil} onClick={() => onEdit(row)}>Edit</Button>}
            {supervisor && <Button size="small" icon={ClipboardCheck} className="review-action" onClick={() => setReviewing(row)}>Review</Button>}
          </div>}</td>
        </tr>)}</tbody>
      </table></div>}
    {query.data && <Pagination page={page} pages={query.data.pages} total={query.data.total} onChange={setPage} />}
    {reviewing && <AttendanceReview key={reviewing.id} row={reviewing} onClose={() => setReviewing(null)} />}
  </>
}

export function FingerprintPunchSuggestions({ company, year, canWrite, onOpen, unrecordedOnly = false, canPrepare = false, autoPrepare = false }: {
  company: string
  year: number
  canWrite: boolean
  onOpen: (prefill: AttendancePrefill) => void
  unrecordedOnly?: boolean
  canPrepare?: boolean
  autoPrepare?: boolean
}) {
  const [page, setPage] = useState(1)
  const pairs = useQuery({
    queryKey: ['attendance-punch-pairs', company, year, page, unrecordedOnly],
    queryFn: ({ signal }) => api.list<AttendancePunchPair>('/attendance/punch-pairs', {
      from_date: `${year}-01-01`, to_date: `${year}-12-31`, page, page_size: 25, unrecorded: unrecordedOnly || undefined,
    }, signal),
    refetchInterval: 15_000,
  })

  const client = useQueryClient()
  const lastPrepared = useRef('')
  const prepare = useMutation({
    mutationFn: () => api.post<MutationReceipt, { from_date: string; to_date: string }>('/attendance/prepare', {
      from_date: year + '-01-01', to_date: year + '-12-31',
    }),
    onSuccess: async () => {
      await Promise.all(['attendance-punch-pairs','attendance-days','attendance-history','daily-work','employee-daily-log','open-earnings'].map(key => client.invalidateQueries({ queryKey: [key] })))

    },
  })
  const ready = (pairs.data?.items ?? []).filter(row => row.status === 'ready' && row.work_date <= localIsoDate())
  useEffect(() => {
    const signature = company + ':' + ready.map(row => row.id).join(',')
    if (canPrepare && autoPrepare && ready.length && !prepare.isPending && lastPrepared.current !== signature) {
      lastPrepared.current = signature
      prepare.mutate()
    }
  }, [company, canPrepare, autoPrepare, ready, prepare])
  return <>
    <SectionTitle title="Fingerprint attendance drafts" description="Prepare completed shifts, then confirm daily target performance and overtime."
      actions={canPrepare ? <Button size="small" loading={prepare.isPending} onClick={() => prepare.mutate()}>Prepare completed shifts</Button> : undefined} />
    {prepare.isSuccess && <p role="status">{numberValue(prepare.data.prepared)} shifts prepared for daily target review.</p>}
    {prepare.isError && <ErrorState error={prepare.error} onRetry={() => prepare.mutate()} />}
    {pairs.isLoading ? <LoadingState /> : pairs.isError ? <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} />
      : !pairs.data?.items.length ? <EmptyState title="No fingerprint shifts" message="Assigned scans appear here when the collector delivers them." />
      : <TableWrap layout="records"><table>
        <thead><tr><th>Shift date</th><th>Employee</th><th>IN</th><th>OUT</th><th>Late / OT</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>{pairs.data.items.map((row) => {
          const arrival = row.in_at ? localPunchTime(row.in_at) : null
          const departure = row.out_at ? localPunchTime(row.out_at) : null
          const punchIds = row.pair_ids
          return <tr key={row.id}>
            <td>{shortDate(row.work_date)}</td>
            <td>{row.employee_name}<small className="table-subtext">{row.scheduled_shift ? row.scheduled_shift === 'day' ? 'Day shift' : 'Night shift' : 'Shift required'}{row.shift_start && row.shift_end ? ' · ' + row.shift_start.slice(0,5) + '–' + row.shift_end.slice(0,5) : ''}</small></td>
            <td><PunchTime direction="in" time={arrival?.time} /></td>
            <td><PunchTime direction="out" time={departure?.time} pending={row.status !== 'ready' && row.status !== 'recorded'} date={departure && departure.date !== row.work_date ? departure.date : undefined} /></td>
            <td>{row.late_minutes != null && <Badge tone={row.late_minutes > 0 ? 'danger' : 'success'}>{row.late_minutes ? row.late_minutes + ' min late' : 'On time'}</Badge>}
              {row.ot_minutes != null && <small className="table-subtext">OT {row.ot_minutes} min</small>}</td>
            <td><Badge tone={row.status === 'ready' ? 'success' : row.status === 'recorded' ? 'neutral' : 'warning'}>{row.departure_status === 'half_day' ? 'Half Day · Review' : row.departure_status === 'early_out' ? 'Early Out · Review' : row.status==='waiting_out' && row.out_at ? 'Waiting for OT close' : punchPairLabels[row.status]}</Badge>
              <FingerprintScanDetails row={row} />
              {!arrival && !departure && !row.scan_sequence?.length && row.first_scan_at && <small className="table-subtext">
                Scan: {localPunchTime(row.first_scan_at).time}{row.last_scan_at ? ` / ${localPunchTime(row.last_scan_at).time}` : ''}
              </small>}
            </td>
            <td>{canWrite && (row.status === 'ready' || row.status === 'review') && arrival && departure && punchIds &&
              <Button size="small" icon={Pencil} onClick={() => onOpen({
                employeeId: row.employee_id, date: row.work_date, inTime: arrival.time, outDate: departure.date,
                outTime: departure.time, punchIds, scheduledShift: row.scheduled_shift ?? undefined,
              })}>Open Daily Work</Button>}</td>
          </tr>
        })}</tbody>
      </table></TableWrap>}
    {pairs.data && <Pagination page={page} pages={pairs.data.pages} total={pairs.data.total} onChange={setPage} />}
  </>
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
      if (url === 'fingerprint/settings') {
        setDevice('')
        setAutoSync(undefined)
        await Promise.all(['fingerprint-settings', 'fingerprint-jobs', 'fingerprint-device-management', 'attendance-assignments'].map((key) =>
          client.invalidateQueries({ queryKey: [key] })))
      }
      await Promise.all(['attendance-settings', 'attendance-days', 'attendance-punch-pairs', 'attendance-assignments', 'fingerprint-jobs'].map((key) =>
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
    if (url === 'settings') save.mutate({ url, body: { mode: data.get('mode'), effective_date: data.get('effective_date'), auto_prepare: data.get('auto_prepare') === 'on' } })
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
      <label><input type="checkbox" name="auto_prepare" defaultChecked={settings?.auto_prepare === true} /> Automatically prepare completed fingerprint shifts</label>
      <Button type="submit" loading={save.isPending}>Save attendance settings</Button>
    </form>}
    <AttendanceRulesEditor company={company} admin={admin} />
    {admin && <SectionTitle title="Shared fingerprint configuration (CK & AR)" />}
    {admin && <Field label="Terminal identifier"><Input readOnly={!groupAdmin} value={selectedDevice} onChange={(event) => {
      setDevice(event.target.value); setToken(''); setUidDraft(null); setEndAssignment(false)
    }} placeholder="Device ID from the terminal" /></Field>}
    {groupAdmin && <div className="row-actions">
      <Button disabled={!selectedDevice.trim()} loading={save.isPending} onClick={() => save.mutate({ url: 'devices', body: { device_id: selectedDevice.trim() } })}>Register / rotate token</Button>
      <Button variant="secondary" disabled={!selectedDevice.trim()} loading={save.isPending} onClick={() => save.mutate({ url: 'devices', body: { device_id: selectedDevice.trim(), revoke: true } })}>Revoke token</Button>
    </div>}
    {token && <Field label="Collector token"><Input readOnly value={token} onFocus={(event) => event.target.select()} /></Field>}
    {groupAdmin && <form className="form-grid" onSubmit={(event) => {
      event.preventDefault()
      save.mutate({ url: 'fingerprint/settings', body: { device_id: selectedDevice.trim(), auto_sync: syncNewEmployees } })
    }}>
      <label><input type="checkbox" checked={syncNewEmployees} onChange={(event) => setAutoSync(event.target.checked)} />
        Automatically sync CK and AR employee profiles</label>
      <Button type="submit" disabled={!selectedDevice.trim() || syncSettings.isPending || syncSettings.isError} loading={save.isPending}>Save shared fingerprint settings</Button>
    </form>}
    {admin && !groupAdmin && <Badge tone={syncNewEmployees ? 'success' : 'neutral'}>Automatic sync {syncNewEmployees ? 'enabled' : 'disabled'}</Badge>}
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
      <Field label={'Leave already used in ' + year}><Input type="number" name="days_used" min="0" max="366" required /></Field>
      <Button type="submit" disabled={!employee} loading={save.isPending}>Save opening leave usage</Button>
    </form>}
    {save.error && <ErrorState error={save.error} />}
  </div>
}

function ResolvePunch({punch,onClose}:{punch:AttendancePunch;onClose:()=>void}) {
  const [employee,setEmployee]=useState('')
  const [reason,setReason]=useState('')
  const client=useQueryClient()
  const toast=useToast()
  const save=useMutation({
    mutationFn:()=>api.post('/attendance/punches/'+punch.id+'/resolve',{employee_id:employee,reason}),
    onSuccess:async()=>{
      await Promise.all(['attendance-punches','attendance-punch-pairs','attendance-history','attendance-overview','fingerprint-device-management'].map(key=>client.invalidateQueries({queryKey:[key]})))
      toast.success('Fingerprint scan assigned')
      onClose()
    },
  })
  return <Dialog open title="Resolve fingerprint scan" description={'UID '+formatFingerprintUid(punch.device_user_id)+' · '+new Date(punch.punch_at).toLocaleString()} onClose={onClose} closeDisabled={save.isPending}>
    <form className="form-stack" onSubmit={event=>{event.preventDefault();save.mutate()}}>
      <RemoteSelect<Employee> label="Employee" endpoint="/employees" queryKey="resolve-fingerprint-employee" value={employee} onChange={setEmployee} optionValue={row=>row.id} optionLabel={row=>row.name} />
      <Field label="Reason" required><Input value={reason} onChange={event=>setReason(event.target.value)} maxLength={500} required /></Field>
      {save.isError&&<ErrorState error={save.error}/>}
      <Button type="submit" disabled={!employee||!reason.trim()} loading={save.isPending}>Assign scan</Button>
    </form>
  </Dialog>
}
