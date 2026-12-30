import {ShortLeave} from './ShortLeave'
import { activityLabel, type EmployeeActivity } from '../lib/workInterval'
import {api} from '../lib/api'
import {EmployeePeriod,LateRegister,profileSections,type ProfileRights,type ProfileSection,type AttendanceSummary} from './Employee360'
import {MetricBar,OTBreakdown} from './Metrics'
import { exportDailyLog } from '../lib/dailyLogPdf'
import { fetchStaffRows } from '../lib/staffRows'
import type { UseMutationResult, UseQueryResult } from '@tanstack/react-query'
import { useQuery } from '@tanstack/react-query'
import {
  CalendarCheck, ClipboardCheck, Pencil,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  Plus,
  Printer,
  RotateCcw,
  Settings2,
  UserRound,
  WalletCards,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod/v3'
import { supabase } from '../lib/supabase'
import { downloadEmployeeProfilePdf } from '../lib/employeeProfilePdf'
import { dateForFiscalYear, monthForFiscalYear } from '../lib/fiscalYear'
import {
  localIsoDate,
  localIsoMonth,
  money,
  monthLabel,
  numberValue,
  quantity,
  shortDate,
  titleCase,
  formatDuration,
} from '../lib/format'
import type {
  AttendanceDay,
  AttendanceHistoryEntry,
  DailyWork,
  Employee,
  MutationReceipt,
  OvertimeRecord,
  Page,
  SalaryAdvance,
  ShiftSettings,
} from '../types/api'
import { ActionMenu } from './ActionMenu'
import { AttendanceReview } from './AttendanceWorkspace'
import { punchPairLabels } from './attendance/AttendanceOperations'
import { attendanceLabel, deductibleHours } from '../lib/attendance'
import { Dialog } from './Dialog'
import { RemoteSelect } from './RemoteSelect'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  FormActions,
  Input,
  LoadingState,
  Pagination,
  SearchBox,
  SectionTitle,
  TableWrap,
  Textarea,
} from './UI'

export interface SalaryAdvanceValues {
  employee_id: string
  advance_date: string
  amount: number
  notes: string
}

export interface ShiftSettingsValues {
  ot_holidays: string[]
  weekday_cover_hours: number
  saturday_cover_hours: number
  saturday_end: string
  day_start: string
  day_end: string
  night_start: string
  night_end: string
}

const advanceSchema = z.object({
  employee_id: z.string().uuid('Select an employee.'),
  advance_date: z.string().min(1, 'Select the date the advance was taken.'),
  amount: z.coerce.number().positive('Advance amount must be greater than zero.'),
  notes: z.string().max(1000),
})

const shiftSchema = z
  .object({
    ot_holidays: z.array(z.string().date()),
    weekday_cover_hours: z.number().int().min(1).max(8),
    saturday_cover_hours: z.number().int().min(1).max(8),
    saturday_end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    day_start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    day_end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    night_start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    night_end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  })
  .superRefine((value, context) => {
    if (value.day_end !== value.night_start)
      context.addIssue({
        code: 'custom',
        path: ['night_start'],
        message: 'Night Shift must start when Day Shift ends.',
      })
    if (value.night_end !== value.day_start)
      context.addIssue({
        code: 'custom',
        path: ['night_end'],
        message: 'Night Shift must end when the next Day Shift starts.',
      })
  })

function statusTone(status: string | null | undefined) {
  if (status === 'active' || status === 'posted' || status === 'paid') return 'success' as const
  if (status === 'partial' || status === 'payable') return 'warning' as const
  if (status === 'reversed' || status === 'inactive') return 'danger' as const
  return 'neutral' as const
}

function rangeForMonth(month: string) {
  const year = Number(month.slice(0, 4))
  const monthNumber = Number(month.slice(5, 7))
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return {
    from_date: `${month}-01`,
    to_date: `${month}-${String(lastDay).padStart(2, '0')}`,
  }
}

function adjacentMonth(month: string, offset: number) {
  const date = new Date(`${month}-01T00:00:00`)
  date.setMonth(date.getMonth() + offset)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function timeValue(value: string | null | undefined, fallback = '') {
  return value ? value.slice(0, 5) : fallback
}

function clockLabel(value: string | null | undefined) {
  if (!value) return '—'
  const [hours = Number.NaN, minutes = Number.NaN] = value.slice(0, 5).split(':').map(Number)
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return value
  return `${String(hours % 12 || 12).padStart(2, '0')}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`
}

function clockMinutes(value: string) {
  const [hours = Number.NaN, minutes = Number.NaN] = value.split(':').map(Number)
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : 0
}

function previewOtHours(start: string, out: string, dayEnd: string) {
  const workStart = clockMinutes(start)
  let workEnd = clockMinutes(out)
  if (workEnd < workStart) workEnd += 1440
  return Math.max(0, workEnd - Math.max(workStart, clockMinutes(dayEnd))) / 60
}

async function signedEmployeePhoto(path: string | null | undefined) {
  if (!path) return ''
  const { data, error } = await supabase.storage.from('employee-profile-images').createSignedUrl(path, 3600)
  if (error) throw new Error(error.message)
  return data.signedUrl
}

type DailyLogFilter = 'all' | 'present' | 'absent' | 'late' | 'ot' | 'advance' | 'no_pay'

export function EmployeeDailyLogDialog({
  embeddedMonth,
  employee,
  year,
  company,
  companyName,
  canViewProduction = false,
  canViewAdvances = false,
  attendanceUnavailable = false,
  attendanceEnabled,
  canViewOtPay,
  supervisor,
  onEdit,
  onClose,
}: {
  employee: Employee | null
  embeddedMonth?: string
  year: number
  company: string
  companyName?: string
  canViewProduction?: boolean | undefined
  canViewAdvances?: boolean
  attendanceUnavailable?: boolean
  attendanceEnabled: boolean
  canViewOtPay: boolean
  supervisor: boolean
  onEdit?: ((work: DailyWork, attendance: AttendanceDay | null) => void) | undefined
  onClose: () => void
}) {
  const [logMonth, setMonth] = useState(() => monthForFiscalYear(year, localIsoMonth()))
  const month=embeddedMonth||logMonth
  const [filter, setFilter] = useState<DailyLogFilter>('all')
  const [calendar, setCalendar] = useState(false)
  const [selectedDate, setSelectedDate] = useState('')
  const range = rangeForMonth(month)
  const [reviewing, setReviewing] = useState<AttendanceDay | null>(null)
  const [exportError,setExportError] = useState('')
  const production = useQuery({
    queryKey: ['employee-360',company,employee?.id,'daily-production',month,canViewProduction],
    queryFn: ({signal}) => fetchStaffRows<EmployeeActivity>('/employees/'+employee!.id+'/production-activity',range,signal,true),
    enabled: !!employee && canViewProduction && !!month,
  })
  const attendanceQuery = useQuery({
    queryKey: ['attendance-days', company, employee?.id, month, 'log',canViewOtPay],
    queryFn: ({ signal }) => fetchStaffRows<AttendanceDay>('/attendance/days', {
      ...range, employee_id: employee!.id, page_size: 100,
    }, signal, true),
    enabled: !!employee && attendanceEnabled,
  })
  const scanQuery = useQuery({
    queryKey: ['attendance-history', company, employee?.id, month, 'log',canViewOtPay],
    queryFn: ({signal}) => fetchStaffRows<AttendanceHistoryEntry>('/attendance/history',{...range,employee_id:employee!.id,page_size:100},signal,true),
    enabled: !!employee && attendanceEnabled,
  })
  const workQuery = useQuery({
    queryKey: ['employee-daily-log', 'work', company, employee?.id, month,canViewOtPay],
    queryFn: ({ signal }) =>
      fetchStaffRows<DailyWork>(
        '/daily-work',
        {
          employee_id: employee!.id,
          ...range,
          page: 1,
          page_size: 100,
          descending: false,
        },
        signal, true,
      ),
    enabled: Boolean(employee),
  })
  const overtimeQuery = useQuery({
    queryKey: ['employee-daily-log', 'ot', company, employee?.id, month,canViewOtPay],
    queryFn: ({ signal }) =>
      fetchStaffRows<OvertimeRecord>(
        '/overtime',
        {
          employee_id: employee!.id,
          ...range,
          page: 1,
          page_size: 100,
          descending: false,
        },
        signal, true,
      ),
    enabled: Boolean(employee),
  })
  const advancesQuery = useQuery({
    queryKey: ['salary-advances', company, employee?.id, month, 'log',canViewOtPay],
    queryFn: async ({ signal }) => (await fetchStaffRows<SalaryAdvance>('/salary-advances', {
      ...range, employee_id: employee!.id,
    }, signal, true)).filter(item=>item.status !== 'reversed'),
    enabled: !!employee && canViewAdvances,
  })
  const rows = useMemo(() => {
    const workByDate = new Map(
      (workQuery.data ?? []).filter((item) => item.status !== 'reversed').map((item) => [item.work_date, item]),
    )
    const otByDate = new Map(
      (overtimeQuery.data ?? [])
        .filter((item) => item.status !== 'reversed')
        .map((item) => [item.work_date, item]),
    )
    const attendanceByDate = new Map((attendanceQuery.data ?? []).map((item) => [item.work_date, item]))
    const days = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate()
    return Array.from({ length: days }, (_, index) => {
      const date = `${month}-${String(index + 1).padStart(2, '0')}`
      const work = workByDate.get(date)
      const overtime = otByDate.get(date)
      const attendance = attendanceByDate.get(date) ?? null
      const absent = Boolean(work?.is_absent || attendance?.choice === 'absent' || attendance?.choice === 'no_pay')
      const present = Boolean(work || attendance?.choice === 'present') && !absent
      const late = Boolean(work && !absent && (attendance ? attendance.late_minutes : work.is_late))
      const otHours = overtime ? numberValue(overtime.hours) : numberValue(work?.night_ot_hours)
      const otRate = overtime ? overtime.rate : work?.ot_pay_rate
      const otAmount = overtime ? overtime.amount : work?.ot_pay_amount
      const special = attendance?.template_policy?.special_ot
      // An independently posted rate can differ from the attendance snapshot.
      const otPolicy = !overtime || (work?.ot_pay_rate != null && numberValue(otRate) === numberValue(work.ot_pay_rate))
        ? special : undefined
      const fingerprint = scanQuery.data?.find(item=>item.work_date===date && !!item.fingerprint_status)
      const advances = (advancesQuery.data ?? []).filter((item) => item.advance_date === date)
      const status = work?.leave_date||attendance?.leave_date?'Present':absent?'Absent':attendance ? attendanceLabel(attendance) : fingerprint?.fingerprint_status ? punchPairLabels[fingerprint.fingerprint_status] : absent ? 'Absent' : late ? 'Late' : present ? 'Present' : 'No record'
      const times = absent || !(work || fingerprint) ? '—' : `${clockLabel(work?.in_time ?? fingerprint?.in_time)} / ${clockLabel(work?.out_time ?? fingerprint?.out_time)}`
      const notes = [attendance?.reason, work?.notes, overtime?.notes].filter(Boolean).join(' · ')
      const approvedPay = numberValue(overtime ? overtime.amount : attendance?.overtime_amount)
      return { date, status, times, notes, approvedPay, work, absent, present, late, otHours, otRate, otAmount, otPolicy, attendance, advances, fingerprint }
    })
  }, [month, workQuery.data, overtimeQuery.data, attendanceQuery.data, advancesQuery.data, scanQuery.data])
  const coveredOn = new Map<string, string>()
  for (const row of rows) {
    const leaveDate = row.work?.leave_date ?? row.attendance?.leave_date
    if (leaveDate && row.work?.status!=='reversed') coveredOn.set(leaveDate, row.date)
  }
  // A later month's covering shift won't appear in this month's work records.
  const needsLookup = rows.some(row => row.absent && row.attendance?.covered && !coveredOn.has(row.date))
  const coveringQuery = useQuery({
    queryKey: ['employee-daily-log', 'covering', company, employee?.id, month],
    enabled: !!employee && workQuery.isSuccess && needsLookup,
    queryFn: ({ signal }) => fetchStaffRows<DailyWork>('/daily-work', {
      employee_id: employee!.id, ...range, by_leave_date: true, status: 'posted', page_size: 100,
    }, signal, true),
  })
  if (needsLookup) {
    for (const work of coveringQuery.data ?? []) {
      if (work.leave_date && work.status === 'posted') coveredOn.set(work.leave_date, work.work_date)
    }
  }
  const ready = !!employee && !attendanceUnavailable && !!month && [workQuery, overtimeQuery,
    ...(attendanceEnabled ? [attendanceQuery,scanQuery] : []),
    ...(canViewAdvances ? [advancesQuery] : []), ...(needsLookup ? [coveringQuery] : [])]
    .every(query=>query.isSuccess && !query.isFetching)
  function report(print:boolean) {
    if (!ready || !employee) return
    setExportError('')
    void exportDailyLog({company:companyName || company, employee, month, rows, coveredOn,
      pay:canViewOtPay, advances:canViewAdvances},print)
      .catch(error=>setExportError(error instanceof Error ? error.message : 'Monthly export failed'))
  }
  const visibleRows = rows.filter(
    (row) => (!selectedDate || !selectedDate.startsWith(month) || row.date === selectedDate) && (
      filter === 'all' ||
      (filter === 'present' && row.present) ||
      (filter === 'absent' && row.absent) ||
      (filter === 'late' && row.late) ||
      (filter === 'ot' && row.otHours > 0) ||
      (filter === 'advance' && row.advances.length > 0) ||
      (filter === 'no_pay' && row.attendance?.outcome === 'no_pay')),
  )
  const presentDays = rows.filter((row) => row.present).length
  const absentDays = rows.filter((row) => row.absent).length
  const lateDays = rows.filter((row) => row.late).length
  const totalOt = rows.reduce((sum, row) => sum + row.otHours, 0)

  const Workspace=embeddedMonth?InlineLog:Dialog
  const summary=useQuery({
    queryKey:['employee-period',company,employee?.id,month],
    queryFn:({signal})=>api.get<AttendanceSummary>('/employees/'+employee!.id+'/period',{month},signal),
    enabled:!!employee&&attendanceEnabled&&!!month&&/^\d{4}-(0[1-9]|1[0-2])$/.test(month),staleTime:30000
  })
  return (
    <Workspace
      open={Boolean(employee)}
      title={`${employee?.name ?? 'Employee'} · ${monthLabel(month)} Log`}
      description={production.isError ? 'Machine activity unavailable. Retry the daily log.' : 'Attendance, time, OT, activity and notes from recorded work.'}
      size="workspace"
      onClose={onClose}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {ready&&presentDays+absentDays>0&&<MetricBar label="Recorded attendance" total={presentDays+absentDays} unit="days" segments={[
        {label:'Present',value:presentDays,tone:'regular'},{label:'Absent',value:absentDays,tone:'warning'}
      ]}/>}
      {attendanceEnabled&&summary.isError&&<p role="alert">Allowance unavailable. <Button onClick={()=>void summary.refetch()}>Retry summary</Button></p>}
      {attendanceEnabled&&summary.data&&<details className="people-panel" open={!!embeddedMonth}><summary>Monthly late allowance</summary>
        <LateRegister report={summary.data}/></details>}
      <div className="employee-log-toolbar">
        {!embeddedMonth&&<div className="employee-log-toolbar__month">
          <Button
            variant="secondary"
            size="small"
            onClick={() => setMonth(adjacentMonth(month, -1))}
            disabled={month === `${year}-01`}
            aria-label="Previous month"
          >
            <ChevronLeft size={16} />
          </Button>
          <label>
            <span className="sr-only">Log month</span>
            <Input
              type="month"
              min={`${year}-01`}
              max={`${year}-12`}
              value={month}
              onChange={(event) => setMonth(event.target.value)}
            />
          </label>
          <Button
            variant="secondary"
            size="small"
            onClick={() => setMonth(adjacentMonth(month, 1))}
            disabled={month === `${year}-12`}
            aria-label="Next month"
          >
            <ChevronRight size={16} />
          </Button>
        </div>}
        <Button variant={calendar ? 'primary' : 'secondary'} size="small" onClick={()=>{setCalendar(value=>!value);setSelectedDate('')}}>{calendar ? 'Hide calendar' : 'Show calendar'}</Button>
        <Button icon={Download} size="small" disabled={!ready} onClick={()=>report(false)}>Monthly PDF</Button>
        <Button icon={Printer} variant="secondary" size="small" disabled={!ready} onClick={()=>report(true)}>Print month</Button>
        {attendanceUnavailable && <span role="status">Waiting for attendance settings before export.</span>}
        {exportError && <span role="alert">{exportError}</span>}
        <strong>{monthLabel(month)}</strong>
      </div>
      <div className="employee-log-filters" role="group" aria-label="Daily log filters">
        {(
          [
            ['all', 'All'],
            ['present', 'Present Days'],
            ['absent', 'Absent Days'],
            ['late', 'Late Arrivals'],
            ['ot', 'OT Days'],
            ['no_pay', 'No Pay'],
            ['advance', 'Advances'],
          ] as Array<[DailyLogFilter, string]>
        ).map(([value, label]) => (
          <Button
            type="button"
            size="small"
            variant={filter === value ? 'primary' : 'secondary'}
            key={value}
            onClick={() => setFilter(value)}
            aria-pressed={filter === value}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="employee-log-summary">
        <Card>
          <span>Present days</span>
          <strong>{presentDays}</strong>
        </Card>
        <Card>
          <span>Absent days</span>
          <strong>{absentDays}</strong>
        </Card>
        <Card>
          <span>Late arrivals</span>
          <strong>{lateDays}</strong>
        </Card>
        <Card>
          <span>Total OT hours</span>
          <strong>{quantity(totalOt, 2)}h</strong>
        </Card>
      </div>
      <div className="employee-log-summary">
        {canViewOtPay && <><Card><span>Late deductions</span><strong>{money(rows.reduce((sum, row) => sum + (row.attendance?.outcome === 'present' ? numberValue(row.attendance.deduction) : 0), 0))}</strong></Card>
        <Card><span>No Pay deductions</span><strong>{money(rows.reduce((sum, row) => sum + (row.attendance?.outcome === 'no_pay' ? numberValue(row.attendance.deduction) : 0), 0))}</strong></Card>
        </>}
        {canViewAdvances && <Card><span>Salary advances</span><strong>{money((advancesQuery.data ?? []).reduce((sum, item) => sum + numberValue(item.amount), 0))}</strong></Card>}
      </div>
      {calendar && <div className="staff-calendar">
        {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=><span className="staff-calendar__weekday" key={day}>{day}</span>)}
        {Array.from({length:new Date(month+'-01T00:00:00').getDay()},(_,index)=><span key={'blank-'+index}/>)}
        {rows.map(row=><button type="button" key={row.date} className={'staff-calendar__day '+(row.attendance?.outcome==='no_pay' ? 'staff-calendar__day--danger' : row.late || row.attendance?.outcome==='pending' ? 'staff-calendar__day--warning' : row.present ? 'staff-calendar__day--present' : '')}
          aria-pressed={selectedDate===row.date} onClick={()=>{setSelectedDate(current=>current===row.date?'':row.date);setFilter('all')}}>
          <strong>{Number(row.date.slice(8))}</strong>
          <small>{row.absent?'Absent':row.work?.leave_date?'Present · Covering Day':row.work?.leave_date?'Present · Covering Day':row.absent?'Absent'+(coveredOn.has(row.date)?' · Covered':''):row.attendance ? attendanceLabel(row.attendance) : row.present ? 'Present' : row.absent ? 'Absent' : row.fingerprint ? 'Scan review' : '—'}</small>
          {row.advances.length>0 && <small>{money(row.advances.reduce((sum,advance)=>sum+numberValue(advance.amount),0))}</small>}
        </button>)}
        {selectedDate && <Button variant="secondary" size="small" onClick={()=>setSelectedDate('')}>Show all dates</Button>}
      </div>}
      {workQuery.isLoading || overtimeQuery.isLoading || attendanceQuery.isLoading || advancesQuery.isLoading || scanQuery.isLoading ? (
        <LoadingState label="Loading employee activity…" />
      ) : workQuery.isError || overtimeQuery.isError || attendanceQuery.isError || advancesQuery.isError || scanQuery.isError ? (
        <ErrorState
          error={workQuery.error ?? overtimeQuery.error ?? attendanceQuery.error ?? advancesQuery.error ?? scanQuery.error}
          onRetry={() => {
            void workQuery.refetch()
            void overtimeQuery.refetch()
            void attendanceQuery.refetch()
            void advancesQuery.refetch()
            void scanQuery.refetch()
          }}
        />
      ) : (
        <TableWrap layout="records">
          <table className="employee-log-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Attendance</th>
                <th>Covering date</th>
                <th>In / Out Time</th>
                <th>Working Hours</th>
                {canViewOtPay && <th>OT rate</th>}
                {canViewAdvances && <th>Salary advances</th>}
                {canViewOtPay && <th>Target / OT pay</th>}
                <th>Daily Work / Activity</th>
                <th>Notes</th><th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ date, status, times, notes, approvedPay, work, absent, present, late, otHours, otRate, otAmount, otPolicy, attendance, advances }) => (
                <tr key={date}>
                  <td data-label="Date">
                    <strong>
                      {new Date(`${date}T00:00:00`).toLocaleDateString('en-LK', {
                        month: 'short',
                        day: '2-digit',
                        weekday: 'short',
                      })}
                    </strong>
                  </td>
                  <td data-label="Attendance">
                    <Badge tone={absent || late ? 'danger' : present ? 'success' : 'neutral'}>
                      {status}
                    </Badge>
                    {coveredOn.has(date)&&<small className="table-subtext">Covered</small>}
                    {(work?.leave_date||attendance?.leave_date)&&<small className="table-subtext">Covering Day</small>}
                    {attendance?.outcome==='pending'&&absent&&<small>Pending review</small>}
                    {absent&&attendance?.outcome&&!['pending','covered'].includes(attendance.outcome)&&<small className="table-subtext">{titleCase(attendance.outcome)}</small>}
                    {attendance?.late_minutes ? <small className="table-subtext">{formatDuration(attendance.late_minutes)} late · {formatDuration(deductibleHours(attendance) * 60)} deductible</small> : null}
                    {attendance?.leave_remaining != null && attendance.choice === 'absent' && <small className="table-subtext">{attendance.leave_remaining} days leave left</small>}
                    {attendance && attendance.notice != null && <small className="table-subtext">{attendance.notice ? 'Reported' : 'Unreported'}</small>}
                    {canViewOtPay && attendance && Number(attendance.deduction) > 0 && <small className="table-subtext attendance-deduction-value">{money(attendance.deduction)} deduction</small>}
                  </td>
                  <td data-label="Covering date">
                    {work?.leave_date || attendance?.leave_date ? (
                      <><small className="table-subtext">Covering for</small><strong>{shortDate(work?.leave_date ?? attendance?.leave_date)}</strong></>
                    ) : coveredOn.has(date) ? (
                      <><small className="table-subtext">Covered on</small><strong>{shortDate(coveredOn.get(date))}</strong></>
                    ) : attendance?.covered ? (
                      coveringQuery.isLoading ? 'Loading…' : coveringQuery.isError
                        ? <Button size="small" variant="secondary" onClick={() => void coveringQuery.refetch()}>Retry covering date</Button>
                        : 'Confirmed · date unavailable'
                    ) : attendance?.covered === false ? 'No covering' : '—'}
                  </td>
                  <td data-label="In / Out">{times}<small className="table-subtext">{work?.day_type}</small></td>
                  <td data-label="Working hours">
                    {work && !absent && <><strong>Total {quantity(work.total_hours, 2)}h</strong>
                    <small className="table-subtext">Day {quantity(work.day_hours, 2)}h · OT {quantity(otHours, 2)}h</small>
                    {work.auto_ot_minutes != null && <OTBreakdown automatic={work.auto_ot_minutes} manual={work.manual_ot_minutes} final={otHours*60} label={attendance?.ot_pending?'OT pending review':work.claimed_payroll_id?'Claimed OT':attendance?.ot_approved?'Approved OT':'Recorded OT'}/>}</>}
                  </td>
                  {canViewOtPay && <td data-label="OT rate">
                    {otHours > 0 && otRate != null ? <>
                      <strong>{money(otRate)}/h</strong>
                      {otPolicy && <small className="table-subtext">
                        {otPolicy.factor}× {otPolicy.basis === 'basic' ? 'Basic hourly rate' : 'Employee OT rate'}
                      </small>}
                      <small className="table-subtext">
                        {quantity(otHours, 2)}h · {otAmount == null ? '—' : money(otAmount)}
                      </small>
                    </> : '—'}
                  </td>}
                  {canViewAdvances && <td data-label="Salary advances">{advances.length ? advances.map((advance) =>
                    <div key={advance.id}><strong>{money(advance.amount)}</strong><small className="table-subtext">{advance.reference_no} · {advance.claimed_payroll_id ? 'Deducted' : 'Pending payroll'}</small></div>
                  ) : '—'}</td>}
                  {canViewOtPay && <td data-label="Target / OT pay">
                    {work && !absent && <><strong>{money(work.total_target_amount ?? work.target_amount)}</strong>
                    <small className="table-subtext">Regular {money(work.target_amount)} · OT {money(work.ot_target_amount)} {work.ot_target_status}</small>
                    <small className="table-subtext">Approved or posted OT pay {money(approvedPay)}</small></>}
                  </td>}
                  <td data-label="Activity">{work?.activity || '—'}
                    {canViewProduction && production.data?.filter(item=>item.work_date===date && item.status==='posted').map(item=>
                      <span className="table-subtext" key={item.id}>{item.activity} · {activityLabel(item)}</span>)}
                  </td>
                  <td data-label="Notes">
                    {notes || (work ? '—' : 'No Daily Work record')}
                  </td>
                  <td data-label="Actions"><div className="attendance-actions">
                    {work && onEdit && (!attendance || supervisor) && !work.claimed_payroll_id && !attendance?.claimed_payroll_id
                      && <Button size="small" icon={Pencil} variant="secondary" onClick={() => onEdit(work, attendance)}>Edit</Button>}
                    {attendance && supervisor && !attendance.claimed_payroll_id
                      && <Button size="small" icon={ClipboardCheck} variant="secondary" onClick={() => setReviewing(attendance)}>Review</Button>}
                  </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {reviewing && <AttendanceReview key={reviewing.id} row={reviewing} onClose={() => setReviewing(null)} />}
    </Workspace>
  )
}
function InlineLog({children}:React.ComponentProps<typeof Dialog>){
 return <div className="people-log">{children}</div>
}

export function EmployeeProfileDialog({
  rights,
  employee,
  companyName,
  onClose,
}: {
  rights?: ProfileRights
  employee: Employee | null
  companyName: string
  onClose: () => void
}) {
  const [section,setSection]=useState<ProfileSection>('Overview')
  const [month,setMonth]=useState(()=>monthForFiscalYear(rights?.year??Number(localIsoMonth().slice(0,4)),localIsoMonth()))
  const [adding,setAdding]=useState(false)
  const personal=!rights||section==='Personal Details'
  const showSalary=rights?rights.payroll:!!(employee?.monthly_rate!=null||employee?.daily_rate!=null||employee?.ot_rate!=null)
  const [photo, setPhoto] = useState({ path: '', url: '' })
  const [downloading, setDownloading] = useState(false)
  useEffect(() => {
    const path = employee?.profile_picture_path
    if (!path) return
    let active = true
    void signedEmployeePhoto(path)
      .then((url) => {
        if (active) setPhoto({ path, url })
      })
      .catch(() => {
        if (active) setPhoto({ path, url: '' })
      })
    return () => {
      active = false
    }
  }, [employee?.profile_picture_path])
  const photoUrl = employee?.profile_picture_path === photo.path ? photo.url : ''
  const download = async () => {
    if (!employee) return
    setDownloading(true)
    try {
      await downloadEmployeeProfilePdf(employee, companyName, photoUrl,showSalary)
    } finally {
      setDownloading(false)
    }
  }
  return (
    <Dialog
      open={Boolean(employee)}
      title={`Employee Profile · ${employee?.name ?? ''}`}
      description={rights?companyName:"A complete, print-ready employee master profile."}
      size="workspace"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button variant="secondary" icon={Printer} onClick={() => window.print()}>
            Print profile
          </Button>
          <Button icon={Download} loading={downloading} onClick={() => void download()}>
            Download PDF
          </Button>
        </>
      }
    >
      {employee ? (
        <article className="employee-profile-document profile-print-area">
          <header className="employee-profile-hero">
            <div className="employee-profile-photo">
              {photoUrl ? <img src={photoUrl} alt={employee.name} /> : <UserRound size={54} />}
            </div>
            <div>
              <span>{companyName}</span>
              <h2>{employee.name}</h2>
              <p>
                {employee.employee_no || 'No employee number'} · {employee.job_role || 'No designation'}
              </p>
              <p>{[employee.department,employee.employment_type,employee.joined_date?'Joined '+shortDate(employee.joined_date):''].filter(Boolean).join(' · ')}</p>
              <Badge tone={statusTone(employee.status)}>{titleCase(employee.status)}</Badge>
            </div>
          </header>
          {rights&&<section className="people-interactive">
           <div className="people-actions">
             {rights.edit&&<Button variant="secondary" onClick={()=>rights.edit?.(employee)}>Edit Profile</Button>}
             {rights.leave&&employee.status==='active'&&<Button onClick={()=>{setSection('Leave');setAdding(true)}}>Add Leave</Button>}
             {rights.work&&<Button variant="secondary" onClick={()=>rights.log(employee)}>View Daily Log</Button>}
             {employee.status === 'active' && rights.advance && (
               <Button variant="secondary" onClick={() => rights.advance?.(employee)}>Issue advance</Button>
             )}
             {employee.status === 'active' && rights.preparePayroll && (
               <Button variant="secondary" onClick={() => rights.preparePayroll?.(employee, month)}>Prepare payroll</Button>
             )}
             <label>Month <Input type="month" min={rights.year+'-01'} max={rights.year+'-12'} value={month} onChange={ev=>{if(ev.target.validity.valid && ev.target.value)setMonth(ev.target.value)}}/></label>
           </div>
           <nav className="people-tabs" aria-label="Employee profile sections">
           {profileSections.map(tab=>{
             if((tab==='Payroll'||tab==='Advances')&&!rights.payroll)return null
             if((tab==='Leave'||tab==='Short leave')&&!rights.attendance)return null
             if((tab==='Attendance'||tab==='Work & OT')&&!rights.work)return null
             return <button type="button" aria-current={section===tab?'page':undefined} key={tab} onClick={()=>{setSection(tab);setAdding(false)}}>{tab}</button>
           })}
           </nav>
           {section==='Short leave'&&rights.attendance?<ShortLeave key={employee.id+month+rights.company} company={rights.company}
              employee={employee} month={month} write={rights.leave} supervisor={rights.supervisor}/>:section==='Attendance'?<EmployeeDailyLogDialog employee={employee} company={rights.company} year={rights.year}
             companyName={companyName} attendanceEnabled={rights.attendance} supervisor={rights.supervisor} canViewOtPay={rights.otPay} canViewAdvances={rights.payroll}
             canViewProduction={rights.production} embeddedMonth={month} onClose={onClose}/>:<EmployeePeriod key={section+month} section={section} month={month} employee={employee} rights={rights}
              changeSection={setSection} addLeave={adding} stopAdding={()=>setAdding(false)}/>}
          </section>}
          <div className={'employee-profile-sections'+(personal?'':' people-print-only')}>
            <section className="employee-profile-section">
              <h3>Personal information</h3>
              <dl>
                <dt>NIC</dt>
                <dd>{employee.nic || '—'}</dd>
                <dt>Date of birth</dt>
                <dd>{shortDate(employee.date_of_birth)}</dd>
                <dt>Address</dt>
                <dd>{employee.address || '—'}</dd>
              </dl>
            </section>
            <section className="employee-profile-section">
              <h3>Contact information</h3>
              <dl>
                <dt>Phone</dt>
                <dd>{employee.phone || '—'}</dd>
                <dt>Email</dt>
                <dd>{employee.email || '—'}</dd>
              </dl>
            </section>
            <section className="employee-profile-section">
              <h3>Employment information</h3>
              <dl>
                <dt>Designation</dt>
                <dd>{employee.job_role || '—'}</dd>
                <dt>Department</dt>
                <dd>{employee.department || '—'}</dd>
                <dt>Employment type</dt>
                <dd>{employee.employment_type || '—'}</dd>
                <dt>Shift</dt>
                <dd>{employee.shift || '—'}</dd>
                <dt>Joined</dt>
                <dd>{shortDate(employee.joined_date)}</dd>
              </dl>
            </section>
            {showSalary&&<section className="employee-profile-section">
              <h3>Payroll identifiers</h3>
              <dl>
                <dt>Pay model</dt>
                <dd>{titleCase(employee.pay_model)}</dd>
                <dt>EPF number</dt>
                <dd>{employee.epf_no || '—'}</dd>
                <dt>ETF reference</dt>
                <dd>{employee.etf_ref || '—'}</dd>
                <dt>Tax number</dt>
                <dd>{employee.tax_no || '—'}</dd>
              </dl>
            </section>}
            <section className="employee-profile-section employee-profile-section--wide">
              <h3>Education qualifications</h3>
              <p>{employee.education_qualifications || 'No education qualifications recorded.'}</p>
            </section>
            <section className="employee-profile-section employee-profile-section--wide">
              <h3>Other qualifications</h3>
              <p>{employee.other_qualifications || 'No other qualifications recorded.'}</p>
            </section>
            <section className="employee-profile-section employee-profile-section--wide">
              <h3>Additional information</h3>
              <p>{employee.profile_notes || 'No additional information recorded.'}</p>
            </section>
          </div>
        </article>
      ) : null}
    </Dialog>
  )
}

export function SalaryAdvancesList({
  query,
  page,
  setPage,
  search,
  setSearch,
  canWrite = true,
  onAdd,
  onReverse,
}: {
  query: UseQueryResult<Page<SalaryAdvance>, Error>
  page: number
  setPage: (page: number) => void
  search: string
  setSearch: (value: string) => void
  canWrite?: boolean
  onAdd: () => void
  onReverse: (advance: SalaryAdvance) => void
}) {
  const rows = query.data?.items ?? []
  return (
    <Card>
      <SectionTitle
        title="Salary advances"
        description="Record the exact date and amount once. Payroll automatically deducts every unclaimed advance in that salary month."
        actions={canWrite ?
          <Button icon={Plus} onClick={onAdd}>
            Record advance
          </Button> : undefined
        }
      />
      <div className="toolbar">
        <SearchBox value={search} onChange={setSearch} placeholder="Search employee name" />
      </div>
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <>
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  <th>Date / reference</th>
                  <th>Employee</th>
                  <th className="numeric">Advance amount</th>
                  <th>Notes</th>
                  <th>Payroll / status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const claimed = Boolean(row.claimed_payroll_id)
                  return (
                    <tr key={row.id}>
                      <td data-label="Date / reference">
                        <strong className="mono">{row.reference_no}</strong>
                        <span className="table-subtext">{shortDate(row.advance_date)}</span>
                      </td>
                      <td data-label="Employee">
                        <strong>{row.employee_name || row.employee_id.slice(0, 8)}</strong>
                        <span className="table-subtext">{row.employee_no || 'Employee'}</span>
                      </td>
                      <td className="numeric" data-label="Advance amount">
                        <strong>{money(row.amount)}</strong>
                      </td>
                      <td data-label="Notes">{row.notes || '—'}</td>
                      <td data-label="Payroll / status">
                        {row.claimed_payroll_reference || (claimed ? 'Claimed' : 'Waiting for payroll')}
                        <span className="table-subtext">
                          <Badge
                            tone={statusTone(row.status === 'reversed' ? 'reversed' : claimed ? 'partial' : 'posted')}
                          >
                            {row.status === 'reversed' ? 'Reversed' : claimed ? 'Deducted' : 'Open'}
                          </Badge>
                        </span>
                      </td>
                      <td data-label="Actions">
                        <ActionMenu>
                          <Button
                            size="small"
                            variant="ghost"
                            icon={RotateCcw}
                            disabled={!canWrite || claimed || row.status === 'reversed'}
                            onClick={() => onReverse(row)}
                          >
                            Reverse
                          </Button>
                        </ActionMenu>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={query.data?.page ?? page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={setPage}
          />
        </>
      ) : (
        <EmptyState
          message="No salary advances match this view."
          action={canWrite ?
            <Button icon={Plus} onClick={onAdd}>
              Record first advance
            </Button> : undefined
          }
        />
      )}
    </Card>
  )
}

export function SalaryAdvanceDialog({
  open,
  year,
  initialEmployee,
  initialDate,
  initialAmount,
  mutation,
  onClose,
}: {
  open: boolean
  year: number
  initialEmployee: Employee | null
  initialDate?: string | undefined
  initialAmount?: number | undefined
  mutation: UseMutationResult<MutationReceipt, Error, SalaryAdvanceValues>
  onClose: () => void
}) {
  const form = useForm<SalaryAdvanceValues>({
    resolver: zodResolver(advanceSchema),
    defaultValues: {
      employee_id: '',
      advance_date: initialDate ?? dateForFiscalYear(year, localIsoDate()),
      amount: initialAmount ?? 0,
      notes: '',
    },
  })
  useEffect(() => {
    if (open)
      form.reset({
        employee_id: initialEmployee?.id ?? '',
        advance_date: initialDate ?? dateForFiscalYear(year, localIsoDate()),
        amount: initialAmount ?? 0,
        notes: '',
      })
  }, [open, initialEmployee?.id, initialDate, initialAmount, year])
  const submit = form.handleSubmit((values) => mutation.mutate(values))
  return (
    <Dialog
      open={open}
      title="Record salary advance"
      description="Use the date the employee actually took the advance. The matching salary month will deduct it automatically."
      size="large"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={WalletCards} loading={mutation.isPending} onClick={() => void submit()}>
            Save advance
          </Button>
        </>
      }
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <RemoteSelect<Employee>
          label="Employee"
          endpoint="/employees"
          queryKey="salary-advance-employee"
          query={{ status: 'active' }}
          value={form.watch('employee_id')}
          onChange={(value) => form.setValue('employee_id', value, { shouldValidate: true })}
          optionValue={(item) => item.id}
          optionLabel={(item) => `${item.name} · ${item.employee_no || 'No number'}`}
          required
          disabled={Boolean(initialEmployee)}
          selectedLabel={
            initialEmployee ? `${initialEmployee.name} · ${initialEmployee.employee_no || 'No number'}` : undefined
          }
          error={form.formState.errors.employee_id?.message}
        />
        <div className="form-grid form-grid--two">
          <Field label="Date advance taken" required>
            <Input type="date" min={`${year}-01-01`} max={`${year}-12-31`} {...form.register('advance_date')} />
          </Field>
          <Field label="Advance amount (LKR)" required error={form.formState.errors.amount?.message}>
            <Input type="number" min="0.01" step="0.01" {...form.register('amount')} />
          </Field>
        </div>
        <Field label="Notes">
          <Textarea rows={3} placeholder="Optional reason or reference" {...form.register('notes')} />
        </Field>
      </form>
    </Dialog>
  )
}

const fallbackShift: ShiftSettings = {
  company_id: '',
  day_start: '08:30',
  day_end: '17:30',
  night_start: '17:30',
  night_end: '08:30',
}

export function ShiftSettingsPanel({
  query,
  mutation,
}: {
  query: UseQueryResult<Page<ShiftSettings>, Error>
  mutation: UseMutationResult<MutationReceipt, Error, ShiftSettingsValues>
}) {
  const [holiday, setHoliday] = useState('')
  const current = query.data?.items[0] ?? fallbackShift
  const form = useForm<ShiftSettingsValues>({
    resolver: zodResolver(shiftSchema),
    values: {
      ot_holidays: current.ot_holidays ?? [],
      weekday_cover_hours: current.weekday_cover_hours ?? 8,
      saturday_cover_hours: current.saturday_cover_hours ?? 5,
      saturday_end: timeValue(current.saturday_end ?? '13:00', '13:00'),
      day_start: timeValue(current.day_start, '08:30'),
      day_end: timeValue(current.day_end, '17:30'),
      night_start: timeValue(current.night_start, '17:30'),
      night_end: timeValue(current.night_end, '08:30'),
    },
  })
  const submit = form.handleSubmit((values) => mutation.mutate(values))
  return (
    <Card className="shift-settings-card">
      <SectionTitle
        title="Shift & OT Settings"
        description="These central times drive Daily Work and automatic OT calculations. Night Shift must begin exactly when Day Shift ends."
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <form className="shift-settings-form" onSubmit={(event) => void submit(event)}>
          <section className="shift-settings-section">
            <div>
              <CalendarCheck size={22} />
              <span>
                <strong>Day Shift</strong>
                <small>Regular working period · day hours are capped at 8</small>
              </span>
            </div>
            <div className="shift-settings-fields">
              <Field label="Start Time" required>
                <Input type="time" {...form.register('day_start')} />
              </Field>
              <Field label="Saturday OT starts" required>
                <Input type="time" {...form.register('saturday_end')} />
              </Field>
              <Field label="End Time" required>
                <Input type="time" {...form.register('day_end')} />
              </Field>
            </div>
          </section>
          <section className="shift-settings-section">
            <div>
              <Clock3 size={22} />
              <span>
                <strong>Night Shift</strong>
                <small>Scheduled overnight working period</small>
              </span>
            </div>
            <div className="shift-settings-fields">
              <Field label="Start Time" required error={form.formState.errors.night_start?.message}>
                <Input type="time" {...form.register('night_start')} />
              </Field>
              <Field label="End Time · next day" required>
                <Input type="time" {...form.register('night_end')} />
              </Field>
            </div>
          </section>
          <section className="shift-settings-section">
            <div><CalendarCheck size={22} /><strong>Covering shifts</strong></div>
            <div className="shift-settings-fields">
              <Field label="Weekday hours"><Input type="number" min="1" max="8" required {...form.register('weekday_cover_hours', {valueAsNumber:true})} /></Field>
              <Field label="Saturday hours"><Input type="number" min="1" max="8" required {...form.register('saturday_cover_hours', {valueAsNumber:true})} /></Field>
            </div>
            <small>Regular hours start at the day shift start. Earlier and later work counts as OT.</small>
          </section>
          <section className="shift-settings-section">
            <div><CalendarCheck size={22} /><strong>Poya &amp; mercantile holidays</strong></div>
            <div className="row-actions">
              <Input aria-label="Holiday date" type="date" value={holiday} onChange={event=>setHoliday(event.target.value)} />
              <Button type="button" variant="secondary" disabled={!holiday || form.watch('ot_holidays').includes(holiday)}
                onClick={()=>{form.setValue('ot_holidays',[...form.getValues('ot_holidays'),holiday].sort(),{shouldDirty:true}); setHoliday('')}}>Add date</Button>
            </div>
            <small>Sundays are automatic. Save settings to apply holiday changes.</small>
            {form.watch('ot_holidays').map(date=><div className="row-actions" key={date}>{shortDate(date)}
              <Button type="button" variant="ghost" size="small" onClick={()=>form.setValue('ot_holidays',form.getValues('ot_holidays').filter(d=>d!==date),{shouldDirty:true})}>Remove</Button>
            </div>)}
          </section>
          <div className="shift-settings-preview">
            <span>Current rule</span>
            <strong>OT begins at {clockLabel(form.watch('day_end'))}</strong>
            <small>
              Example: Out Time 09:30 PM gives{' '}
              {quantity(
                previewOtHours(form.watch('day_start'), '21:30', form.watch('day_end')),
                2,
              )}{' '}
              OT hours.
            </small>
          </div>
          <FormActions>
            <Button icon={Settings2} loading={mutation.isPending} onClick={() => void submit()}>
              Save Shift & OT Settings
            </Button>
          </FormActions>
        </form>
      )}
    </Card>
  )
}
