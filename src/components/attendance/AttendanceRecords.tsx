import { attendancePolling, useAttendanceRefresh } from '../../lib/attendanceRefresh'
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, RefreshCw, Ellipsis, Users, UserCheck, UserX, Clock3, Timer, ClipboardCheck } from 'lucide-react'
import { api } from '../../lib/api'
import { detectMissingAttendance } from '../../lib/absenceDetection'
import { localPunchTime, shiftCalendarDate, deductibleHours } from '../../lib/attendance'
import {
  readAttendanceRows,
  describeRecord,
  describeDetection,
  filters,
  periods,
  recordRange,
  summaryFilters,
  type AttendanceRecord,
  type Period,
  type RecordFilter,
} from '../../lib/attendanceRecords'
import { formatDuration, money, shortDate } from '../../lib/format'
import type {
  AttendanceDay,
  AttendanceRule,
  ShiftSettings,
  AttendanceHistoryEntry,
  AttendancePunchPair,
  Employee,
  EmployeeShiftRoster,
} from '../../types/api'
import type { AttendancePrefill } from '../AttendanceWorkspace'
import { RecordPanel } from './RecordPanel'
import { useRecordDetails } from './useRecordDetails'
import { Badge, Button, EmptyState, ErrorState, Field, Input, LoadingState, Pagination, StatCard } from '../UI'
import { AttendanceReview } from './AttendanceReview'
import { ScanDecision } from './ScanDecision'
import { punchPairLabels } from './AttendanceOperations'
import { BulkAttendance, BulkOvertime } from './BulkAttendance'

const summaryIcons = {
  all: { icon: Users, tone: 'blue' },
  present: { icon: UserCheck, tone: 'green' },
  absent: { icon: UserX, tone: 'red' },
  late: { icon: Clock3, tone: 'amber' },
  ot: { icon: Timer, tone: 'purple' },
  pending: { icon: ClipboardCheck, tone: 'slate' },
} as const

interface Props {
  company: string
  year: number
  supervisor: boolean
  canWrite: boolean
  enabled: boolean
  effectiveDate?: string | undefined
  onEdit: (day: AttendanceDay) => void
  onCreate: (prefill?: AttendancePrefill) => void
}

function punch(time: string | null, date: string, workDate: string) {
  return time ? time.slice(0, 5) + (date !== workDate ? ' · ' + shortDate(date) : '') : '—'
}

async function exportRecords(records: AttendanceRecord[], range: string) {
  const { default: ExcelJS } = await import('exceljs')
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('Attendance')
  sheet.addRow([
    'Shift date',
    'Employee ID',
    'Employee',
    'Shift',
    'IN date',
    'IN',
    'OUT date',
    'OUT',
    'Hours',
    'Status',
    'Needs review',
    'Late (h)',
    'OT (h)',
    'OT decision',
    'Deduction (LKR)',
    'Amount type',
    'Payroll locked',
  ])
  for (const {
    row,
    day,
    employeeNo,
    shift,
    inDate,
    outDate,
    hours,
    status,
    matches,
    late,
    ot,
    amount,
    deductionType,
  } of records) {
    sheet.addRow([
      row.work_date,
      employeeNo,
      row.employee_name,
      shift,
      row.in_time && inDate,
      row.in_time,
      row.out_time && outDate,
      row.out_time,
      hours,
      status,
      matches.pending ? 'Yes' : 'No',
      late == null ? null : late / 60,
      ot == null ? null : ot / 60,
      ot ? otStatus(day) : '',
      amount == null ? null : Number(amount),
      deductionType,
      matches.locked ? 'Yes' : 'No',
    ])
  }
  sheet.getColumn(12).numFmt = sheet.getColumn(13).numFmt = '0.00'
  sheet.getRow(1).font = { bold: true }
  sheet.columns.forEach((col, i) => {
    col.width = i === 2 ? 32 : 20
  })
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  const url = URL.createObjectURL(
    new Blob([await book.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = 'Attendance-' + range + '.xlsx'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function otStatus(day: AttendanceDay | null) {
  return !day ? 'Preview' : day.ot_approved ? 'Approved' : day.ot_reviewed ? 'Rejected' : day.ot_pending ? 'Pending' : ''
}

export function AttendanceRecords({ company, year, ...props }: Props) {
  const [today, setToday] = useState(() => localPunchTime(new Date().toISOString()).date)
  useEffect(() => {
    const timer = setInterval(() => setToday(localPunchTime(new Date().toISOString()).date), 30000)
    return () => clearInterval(timer)
  }, [])
  const min = year + '-01-01'
  const max = year + '-12-31'
  const current = today >= min && today <= max
  const [selectedPeriod, setPeriod] = useState<Period>(current ? 'Today' : 'Custom')
  const period = current ? selectedPeriod : 'Custom'
  const [start, setStart] = useState(current ? today : max)
  const [end, setEnd] = useState(current ? today : max)
  const [rawFrom, to] = period === 'Custom' ? [start, end] : recordRange(period, today)
  const from = period === 'This week' && rawFrom < min ? min : rawFrom
  const valid = !!from && !!to && from >= min && to <= max && from <= to
  const staff = useQuery({
    queryKey: ['employees', company, 'attendance-directory'],
    queryFn: ({ signal }) => readAttendanceRows<Employee>('/employees', { fields: 'attendance' }, signal),
    staleTime: 60000,
    ...attendancePolling(useAttendanceRefresh(company, props.enabled), 60000),
  })
  function choosePeriod(label: Period) {
    if (label === 'Custom') {
      setStart(from)
      setEnd(to)
    }
    setPeriod(label)
  }
  return (
    <section className="attendance-board">
      <div className="attendance-period">
        {current && (
          <select
            className="input attendance-mobile"
            aria-label="Period"
            value={period}
            onChange={(e) => choosePeriod(e.target.value as Period)}
          >
            {periods.map((p) => (
              <option key={p} disabled={p === 'Yesterday' && today === min}>
                {p}
              </option>
            ))}
          </select>
        )}
        {current &&
          periods.map((label) => (
            <Button
              key={label}
              size="small"
              aria-pressed={period === label}
              disabled={label === 'Yesterday' && today === min}
              variant={period === label ? 'primary' : 'secondary'}
              onClick={() => choosePeriod(label)}
            >
              {label}
            </Button>
          ))}
        {period === 'Custom' ? (
          <>
            <Field label="From">
              <Input type="date" value={start} min={min} max={max} onChange={(e) => setStart(e.target.value)} />
            </Field>
            <Field label="To">
              <Input type="date" value={end} min={min} max={max} onChange={(e) => setEnd(e.target.value)} />
            </Field>
          </>
        ) : (
          <small>
            {shortDate(from)}
            {from !== to && ' – ' + shortDate(to)}
          </small>
        )}
      </div>
      {staff.isError && (
        <small role="alert">
          Employee numbers and bulk scheduling unavailable.{' '}
          <Button size="small" onClick={() => void staff.refetch()}>
            Retry directory
          </Button>
        </small>
      )}
      {valid ? (
        <RecordList key={from + to} company={company} from={from} to={to} today={today} directoryReady={staff.isSuccess && !staff.isFetching} staff={staff.data ?? []} {...props} />
      ) : (
        <p role="alert">Choose a valid date range within {year}.</p>
      )}
    </section>
  )
}

interface ListProps extends Omit<Props, 'year'> {
  from: string
  to: string
  today: string
  staff: Employee[]
  directoryReady: boolean
}

function RecordList({
  directoryReady,
  company,
  from,
  to,
  today,
  staff,
  supervisor,
  canWrite,
  enabled,
  effectiveDate,
  onEdit,
  onCreate,
}: ListProps) {
  const [search, setSearch] = useState('')
  const [toolsOpen, setToolsOpen] = useState(false)
  const [filter, setFilter] = useState<RecordFilter>('all')
  const [shift, setShift] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string[]>([])
  const [detailId, setDetailId] = useState('')
  const [review, setReview] = useState<AttendanceDay | null>(null)
  const [scan, setScan] = useState<AttendanceHistoryEntry | null>(null)
  const [bulk, setBulk] = useState<{ mode: 'absence' | 'shift'; employee?: string; date?: string; candidates?: string[] } | null>(
    null,
  )
  const [overtime, setOvertime] = useState<AttendanceDay[]>([])
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState(false)
  const range = { from_date: from, to_date: to }
  const detectFrom = effectiveDate && effectiveDate > from ? effectiveDate : from
  const detecting = enabled && detectFrom <= to && detectFrom <= today
  const live = from === to && (from === today || (detecting && from === shiftCalendarDate(today, -1440)))
  const poll = useAttendanceRefresh(company, live)
  const schedule = useQuery({
    queryKey: ['attendance-rules', company, 'absence', to],
    enabled: detecting,
    queryFn: ({ signal }) => readAttendanceRows<AttendanceRule>('/attendance/rules', { to_date: to }, signal),
  })
  const shifts = useQuery({
    queryKey: ['shift-settings', company, 'absence'],
    enabled: detecting,
    queryFn: ({ signal }) => api.list<ShiftSettings>('/shift-settings', { page_size: 1 }, signal),
  })
  const sync = useQuery({
    queryKey: ['attendance-sync-status', company],
    enabled: detecting,
    queryFn: ({ signal }) => api.get<{ ready: boolean }>('/attendance/sync-status', undefined, signal),
    ...attendancePolling(poll, 30000),
    staleTime: 60000,
    retry: false,
  })
  const history = useQuery({
    queryKey: ['attendance-history', company, 'records', from, to],
    queryFn: ({ signal }) => readAttendanceRows<AttendanceHistoryEntry>('/attendance/history', range, signal),
    ...attendancePolling(poll),
  })
  const roster = useQuery({
    queryKey: ['attendance-roster', company, 'records', from, to],
    queryFn: ({ signal }) => readAttendanceRows<EmployeeShiftRoster>('/attendance/roster', { ...range, effective: 'true' }, signal),
    ...attendancePolling(poll, 60000),
  })
  const ready = sync.isSuccess && !sync.isStale && sync.data?.ready === true && !sync.isPaused && !history.isPaused
  const canDetect = detecting && history.isSuccess && roster.isSuccess && shifts.isSuccess && schedule.isSuccess
  const data = useMemo<AttendanceRecord[]>(() => {
    const directory = new Map(staff.map((e) => [e.id, e]))
    const assignments = new Map(roster.data?.map((r) => [r.employee_id + ':' + r.work_date, r]))
    const rows = history.data ?? []
    const actual = rows.map((row) =>
      describeRecord(row, directory.get(row.employee_id ?? ''), assignments.get(row.employee_id + ':' + row.work_date)),
    )
    if (!canDetect) return actual
    const now = localPunchTime(new Date(history.dataUpdatedAt).toISOString())
    const missing = detectMissingAttendance({
      from: detectFrom,
      to,
      today: now.date,
      time: now.time,
      ready,
      staff,
      assignments,
      rules: schedule.data ?? [],
      shifts: shifts.data?.items[0],
      recorded: new Set(rows.map((row) => row.employee_id + ':' + row.work_date)),
    })
    return [...actual, ...missing.reverse().map(describeDetection)]
  }, [history.data, history.dataUpdatedAt, staff, roster.data, canDetect, detectFrom, to, ready, schedule.data, shifts.data])
  const query = search.trim().toLowerCase()
  const matches = data.filter(
    (r) =>
      (!shift || r.shift.toLowerCase() === shift) &&
      [r.row.employee_name, r.employeeNo, r.row.employee_id].some((value) => value?.toLowerCase().includes(query)),
  )
  const counts = Object.fromEntries(
    summaryFilters.map((key) => [key, history.data ? matches.filter((r) => r.matches[key]).length : '—']),
  )
  const filtered = matches.filter((r) => r.matches[filter])
  const pages = Math.ceil(filtered.length / 25)
  const current = Math.min(page, pages || 1)
  const visible = filtered.slice((current - 1) * 25, current * 25)
  const ids = new Set(selected)
  const chosen = filtered.filter((r) => ids.has(r.row.id))
  const eligible = chosen.flatMap((r) => (r.day?.ot_pending && !r.matches.locked ? [r.day] : []))
  const detail = visible.find((r) => r.row.id === detailId)
  const { panelId, rowProps, closeDetails } = useRecordDetails(detail?.row.id, () => setDetailId(''))
  const recorded = new Set(history.data?.map((r) => r.employee_id))
  const candidates = chosen.flatMap((r) => (r.detection?.state === 'approval' ? [r.detection.employee.id] : []))
  const bulkDate = bulk?.date ?? from
  const approvedCandidates = new Set(
    data.flatMap((r) => (r.detection?.state === 'approval' && r.row.work_date === bulkDate ? [r.detection.employee.id] : [])),
  )
  const saved = new Set(data.filter((r) => r.day).map((r) => r.row.employee_id))
  const active = staff.filter(
    (e) => e.status === 'active' && (!e.joined_date || e.joined_date <= from) && (!e.left_date || e.left_date >= from),
  )
  const single = from === to
  const exportReady = directoryReady && [history, roster, ...(detecting ? [schedule, shifts, sync] : [])]
    .every(source => source.isSuccess && !source.isFetching && !source.isPaused)
  async function download() {
    if (!exportReady) return
    setExporting(true)
    setExportError(false)
    try {
      await exportRecords(chosen.length ? chosen : filtered, from + '-' + to)
    } catch {
      setExportError(true)
    } finally {
      setExporting(false)
    }
  }
  function reset() {
    setDetailId('')
    setSelected([])
    setPage(1)
  }
  function changeFilter(value: RecordFilter) {
    setFilter(value)
    reset()
  }
  function openAction(record: AttendanceRecord, action: 'review' | 'scan' | 'edit' | 'manual') {
    setDetailId('')
    const { day, row } = record
    if (action === 'review') setReview(day)
    if (action === 'scan') setScan(row)
    if (action === 'edit' && day) onEdit(day)
    if (action === 'manual' && row.employee_id)
      onCreate({
        employeeId: row.employee_id,
        date: row.work_date,
        inTime: row.in_time?.slice(0, 5) ?? '',
        outTime: row.out_time?.slice(0, 5) ?? '',
        outDate: record.outDate,
        scheduledShift: row.scan_preview?.shift,
      })
  }
  function actions(r: AttendanceRecord, panel = false) {
    const { day, row, matches } = r
    const editable = canWrite && supervisor && !matches.locked
    const reviewable = supervisor && day && !matches.locked
    const manual = enabled && editable && row.employee_id && matches.missing && !r.canConfirm && !day
    const assign =
      !matches.locked &&
      supervisor &&
      (row.fingerprint_status === 'shift_required' || r.detection?.state === 'unassigned') &&
      row.employee_id &&
      single &&
      active.some((e) => e.id === row.employee_id)
    const primary =
      editable && r.detection?.state === 'approval' ? (
        <Button
          size="small"
          onClick={() => {
            setDetailId('')
            setBulk({ mode: 'absence', date: row.work_date, candidates: [r.detection!.employee.id] })
          }}
        >
          Review absence
        </Button>
      ) : assign ? (
        <Button
          size="small"
          onClick={() => {
            setDetailId('')
            setBulk({ mode: 'shift', employee: row.employee_id! })
          }}
        >
          Set shift
        </Button>
      ) : editable && r.canConfirm ? (
        <Button size="small" onClick={() => openAction(r, 'scan')}>
          {row.out_time ? 'Review scans' : 'Mark OUT'}
        </Button>
      ) : manual ? (
        <Button size="small" onClick={() => openAction(r, 'manual')}>
          {row.in_time ? 'Add OUT' : row.out_time ? 'Add IN' : 'Add times'}
        </Button>
      ) : editable && day?.target_pending && !panel ? (
        <Button size="small" onClick={() => openAction(r, 'edit')}>
          Set target
        </Button>
      ) : reviewable && (panel || matches.pending) ? (
        <Button size="small" onClick={() => openAction(r, 'review')}>
          {day.ot_pending ? 'Review OT' : 'Review'}
        </Button>
      ) : null
    return (
      <div className="record-actions">
        {primary}
        {panel && editable && day && (
          <Button size="small" variant="secondary" onClick={() => openAction(r, 'edit')}>
            Edit
          </Button>
        )}
        {!panel && (
          <Button
            size="small"
            variant="secondary"
            icon={primary ? Ellipsis : undefined}
            aria-label={'Details for ' + row.employee_name}
            onClick={() => setDetailId(row.id)}
          >
            {primary ? null : matches.locked ? 'Locked' : row.fingerprint_status ? 'View scans' : 'View'}
          </Button>
        )}
      </div>
    )
  }
  return (
    <>
      <div className="attendance-sync">
        <Badge tone={history.isError || history.isPaused ? 'danger' : poll ? 'success' : 'neutral'}>
          {history.isPaused
            ? 'Offline'
            : history.isError
              ? 'Update failed'
              : history.isFetching
                ? 'Updating…'
                : poll
                  ? `Live · ${poll / 1000}s`
                  : 'Manual refresh'}
        </Badge>
        {!!history.dataUpdatedAt && (
          <small>Updated {new Date(history.dataUpdatedAt).toLocaleTimeString('en-GB', { timeZone: 'Asia/Colombo' })}</small>
        )}
        <Button
          size="small"
          variant="ghost"
          icon={RefreshCw}
          disabled={history.isFetching}
          onClick={() => {
            void history.refetch()
            void roster.refetch()
            if (detecting) {
              void shifts.refetch()
              void schedule.refetch()
              void sync.refetch()
            }
          }}
        >
          Refresh
        </Button>
        {single && !!active.length && <small>{active.length} active staff</small>}
      </div>
      {roster.isError && <small role="alert">Roster unavailable. Some shifts may show employee defaults.</small>}
      {detecting && (schedule.isError || shifts.isError || roster.isError) && (
        <small role="alert">Automatic absence checks unavailable. Refresh to retry.</small>
      )}
      {canDetect && (
        <div className="attendance-check">
          <Button
            size="small"
            variant={filter === 'detected' ? 'primary' : 'secondary'}
            onClick={() => changeFilter(filter === 'detected' ? 'all' : 'detected')}
          >
            Missing attendance ({matches.filter((r) => r.matches.detected).length})
          </Button>
          <small>
            {!ready
              ? 'Fingerprint sync unverified. Check scans before confirming absences.'
              : 'Automatic checks · Only confirmed absences count toward payroll.'}
          </small>
        </div>
      )}
      <div className="staff-summary attendance-summary">
        {summaryFilters.map(key => (
          <StatCard
            key={key}
            {...summaryIcons[key]}
            label={filters[key]}
            value={counts[key]}
            ariaLabel={filters[key] + ' ' + counts[key]}
            pressed={filter === key}
            onClick={() => changeFilter(key === filter ? 'all' : key)}
          />
        ))}
      </div>
      <div className="card attendance-register">
        <button
          type="button"
          className="button button--secondary attendance-toggle"
          aria-expanded={toolsOpen}
          aria-controls="attendance-tools"
          onClick={() => setToolsOpen(!toolsOpen)}
        >
          {toolsOpen ? 'Hide filters & actions' : 'Search, filters & actions'}
          {!toolsOpen && (search || shift || filter !== 'all') && <small>
            {[search, shift, filter !== 'all' && filters[filter]].filter(Boolean).join(' · ')}
          </small>}
        </button>
        <div id="attendance-tools" className="attendance-tools" data-open={toolsOpen}>
          <Field label="Employee">
            <Input
              type="search"
              placeholder="Search by name or ID"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                reset()
              }}
            />
          </Field>
          <Field label="Shift">
            <select
              className="input"
              value={shift}
              onChange={(e) => {
                setShift(e.target.value)
                reset()
              }}
            >
              <option value="">All shifts</option>
              {[...new Set(['day', 'night', ...data.map((r) => r.shift.toLowerCase()).filter(Boolean)])].map((s) => (
                <option key={s} value={s}>
                  {s[0]?.toUpperCase()}
                  {s.slice(1)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Show entries">
            <select className="input" value={filter} onChange={(e) => changeFilter(e.target.value as RecordFilter)}>
              {Object.entries(filters).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <div className="attendance-commands">
            <Button
              variant="secondary"
              icon={Download}
              loading={exporting}
              disabled={!filtered.length || !exportReady}
              onClick={() => void download()}
            >
              {chosen.length ? 'Export selected (' + chosen.length + ')' : 'Export Excel'}
            </Button>
            {single && active.length > 0 && history.isSuccess && (
              <>
                {canWrite && enabled && from <= today && (
                  <Button variant="secondary" onClick={() => setBulk({ mode: 'absence' })}>
                    Bulk absence
                  </Button>
                )}
                {supervisor && (
                  <Button variant="secondary" onClick={() => setBulk({ mode: 'shift' })}>
                    Assign shifts
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
        {exportError && <p role="alert">Excel export failed. Please retry.</p>}
        {!!chosen.length && (
          <div className="row-actions">
            <strong>{chosen.length} selected</strong>
            {single && supervisor && canWrite && candidates.length > 0 && (
              <Button size="small" disabled={candidates.length > 100} onClick={() => setBulk({ mode: 'absence', candidates })}>
                Review absences ({candidates.length})
              </Button>
            )}
            {supervisor && !!eligible.length && (
              <Button size="small" onClick={() => setOvertime(eligible)}>
                Review OT ({eligible.length})
              </Button>
            )}
            <Button variant="ghost" size="small" onClick={() => setSelected([])}>
              Clear selection
            </Button>
          </div>
        )}
        {history.isLoading ? (
          <LoadingState />
        ) : history.isError ? (
          <ErrorState error={history.error} onRetry={() => void history.refetch()} />
        ) : !visible.length ? (
          <EmptyState title="No matching attendance" message="Try a different date, employee or status." />
        ) : (
          <div className="record-split" onKeyDown={event => {
            if (detail && event.key === 'Escape') closeDetails()
          }}>
            <div className={detail ? 'record-list attendance-compact' : 'attendance-records attendance-grid'}>
              <table aria-label="Attendance records">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Select page"
                        checked={visible.every((r) => ids.has(r.row.id))}
                        onChange={(e) => {
                          const next = new Set(selected)
                          for (const r of visible) {
                            if (e.target.checked) next.add(r.row.id)
                            else next.delete(r.row.id)
                          }
                          setSelected([...next])
                        }}
                      />{' '}
                      Employee
                    </th>
                    <th>IN / OUT</th>
                    <th>Work hours</th>
                    <th>Status</th>
                    <th>Late</th>
                    <th>OT</th>
                    <th>Deduction</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => {
                    const { row, day, matches, late, ot } = r
                    return (
                      <tr
                        key={row.id}
                        className="clickable-row"
                        onClick={(e) => {
                          if (!(e.target as HTMLElement).closest('button,input')) setDetailId(row.id)
                        }}
                      >
                        <td>
                          <div className="attendance-person">
                            <input
                              type="checkbox"
                              aria-label={'Select ' + row.employee_name + ' ' + row.work_date}
                              checked={ids.has(row.id)}
                              onChange={(e) =>
                                setSelected(e.target.checked ? [...selected, row.id] : selected.filter((id) => id !== row.id))
                              }
                            />
                            <div>
                              <button {...rowProps(row.id)} onClick={() => setDetailId(row.id)}>{row.employee_name}</button>
                              <small className="table-subtext">
                                {[r.employeeNo, !single && shortDate(row.work_date), day?.template_label || r.shift]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </small>
                            </div>
                          </div>
                        </td>
                        <td data-label="IN / OUT">
                          <div className="attendance-times">
                            <span>{punch(row.in_time, r.inDate, row.work_date)}</span>
                            <span>{punch(row.out_time, r.outDate, row.work_date)}</span>
                          </div>
                        </td>
                        <td data-label="Work hours">{r.hours}</td>
                        <td data-label="Status">
                          <Badge tone={r.tone}>{r.status}</Badge>
                          {r.detection && <small className="table-subtext">{r.detection.schedule}</small>}
                          {!r.detection && matches.pending && !/review|missing|required/i.test(r.status) && (
                            <small className="table-subtext">Needs review</small>
                          )}
                        </td>
                        <td data-label="Late">{late && !matches.absent ? formatDuration(late) : '—'}</td>
                        <td data-label="OT">
                          {ot && !matches.absent ? (
                            <>
                              {formatDuration(ot)}<small className="table-subtext">{otStatus(day)}</small>
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td data-label="Deduction">
                          {r.amount != null ? (
                            <>
                              <strong className={Number(r.amount) > 0 ? 'attendance-deduction-value' : ''}>{money(r.amount)}</strong>
                              <small className="table-subtext">{r.deductionType}</small>
                            </>
                          ) : (
                            r.deductionType
                          )}
                        </td>
                        <td>{!detail && actions(r)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {detail && (
              <RecordDetails key={detail.row.id} panelId={panelId} company={company} record={detail} onClose={closeDetails}>
                {actions(detail, true)}
              </RecordDetails>
            )}
          </div>
        )}
        <Pagination page={current} pages={pages} total={filtered.length} onChange={next => {
          setDetailId('')
          setPage(next)
        }} />
      </div>
      {review && <AttendanceReview row={review} onClose={() => setReview(null)} />}
      {scan?.scan_preview && <ScanDecision row={scan} preview={scan.scan_preview} onClose={() => setScan(null)} />}
      {bulk && (
        <BulkAttendance
          mode={bulk.mode}
          initialEmployee={bulk.employee}
          initialSelection={bulk.candidates}
          date={bulkDate}
          employees={
            bulk.candidates
              ? staff.filter((e) => bulk.candidates!.includes(e.id) && approvedCandidates.has(e.id))
              : active.filter((e) => !recorded.has(e.id) || (bulk.mode === 'shift' && !saved.has(e.id)))
          }
          onClose={() => setBulk(null)}
        />
      )}
      {!!overtime.length && <BulkOvertime days={overtime} onClose={() => setOvertime([])} onSaved={() => setSelected([])} />}
    </>
  )
}

function RecordDetails({
  panelId,
  company,
  record: r,
  onClose,
  children,
}: {
  company: string
  panelId: string
  record: AttendanceRecord
  onClose: () => void
  children: React.ReactNode
}) {
  const { row, day, matches } = r
  const deductionHours = day ? deductibleHours(day) : null
  const balance = day?.late_allowance_remaining ?? row.scan_preview?.balance
  const pairs = useQuery({
    queryKey: ['attendance-punch-pairs', company, 'detail', row.employee_id, row.work_date],
    queryFn: ({ signal }) =>
      readAttendanceRows<AttendancePunchPair>(
        '/attendance/punch-pairs',
        {
          employee_id: row.employee_id!,
          from_date: row.work_date,
          to_date: row.work_date,
        },
        signal,
      ),
    enabled: !!row.employee_id && !row.scan_sequence?.length,
  })
  const scans = row.scan_sequence?.length ? row.scan_sequence : (pairs.data?.flatMap((pair) => pair.scan_sequence ?? []) ?? [])
  const last = scans.at(-1)
  return (
    <RecordPanel
      id={panelId}
      label="Attendance details"
      name={row.employee_name}
      description={[r.employeeNo, shortDate(row.work_date)].filter(Boolean).join(' · ')}
      onClose={onClose}
    >
      {children}
      <div className="attendance-detail form-stack">
        <div className="row-actions">
          <Badge tone={r.tone}>{r.status}</Badge>
          {matches.locked && <Badge>Locked by payroll</Badge>}
          {row.fingerprint_status && <Badge>{punchPairLabels[row.fingerprint_status]}</Badge>}
        </div>
        {r.detection && (
          <small>
            Schedule · {r.detection.schedule}. No attendance recorded. Check leave, holidays and delayed scans before confirming.
          </small>
        )}
        <dl>
          <dt>Shift</dt>
          <dd>
            {day?.template_label || r.shift} {day?.shift_start?.slice(0, 5)} {day?.shift_end && '– ' + day.shift_end.slice(0, 5)}
          </dd>
          <dt>IN</dt>
          <dd>{punch(row.in_time, r.inDate, row.work_date)}</dd>
          <dt>OUT</dt>
          <dd>{punch(row.out_time, r.outDate, row.work_date)}</dd>
          <dt>Elapsed work hours</dt>
          <dd>{r.hours}</dd>
          <dt>Late</dt>
          <dd>{formatDuration(r.late)}</dd>
          {balance != null && (
            <>
              <dt>Late allowance left</dt>
              <dd>{formatDuration(balance)}</dd>
            </>
          )}
          {day && (
            <>
              <dt>Deductible hours</dt>
              <dd>{deductionHours == null ? "—" : formatDuration(deductionHours * 60)}</dd>
            </>
          )}
          <dt>Overtime</dt>
          <dd>{r.ot != null ? formatDuration(r.ot) + ' ' + otStatus(day) : '—'}</dd>
          {day?.leave_remaining != null && (
            <>
              <dt>Leave remaining</dt>
              <dd>{day.leave_remaining} days</dd>
            </>
          )}
          <dt>Deduction · {r.deductionType}</dt>
          <dd>{r.amount == null ? '—' : money(r.amount)}</dd>
        </dl>
        {r.estimate && (
          <small>{r.canConfirm && last ? 'Estimate if OUT is ' + localPunchTime(last.at).time : 'Late-only estimate'}</small>
        )}
        {day?.target_pending && <strong>Daily target review required</strong>}
        {day?.reason && <p>{day.reason}</p>}
        <strong>Punch history</strong>
        {scans.map((scan) => {
          const time = localPunchTime(scan.at)
          return (
            <div className="attendance-scan" key={scan.id}>
              <span>{(scan.system_direction ?? scan.direction).replace('_', ' ').toUpperCase()} · {scan.source ?? 'Fingerprint'}</span>
              {shortDate(time.date)} · {time.time}
            </div>
          )
        })}
        {pairs.isLoading && <LoadingState />}
        {pairs.isError && <ErrorState error={pairs.error} onRetry={() => void pairs.refetch()} />}
        {!pairs.isLoading && !pairs.isError && !scans.length && (
          <small>
            {row.first_scan_at
              ? [row.first_scan_at, row.last_scan_at]
                  .filter(Boolean)
                  .map((at) => localPunchTime(at!).time)
                  .join(' / ')
              : 'No scan sequence attached to this record.'}
          </small>
        )}
      </div>
    </RecordPanel>
  )
}
