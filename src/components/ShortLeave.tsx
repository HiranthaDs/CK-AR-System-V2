import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Clock3, CheckCircle2, Hourglass, CalendarClock } from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { fetchStaffRows, salaryMonthRange } from '../lib/staffRows'
import { formatDuration, shortDate, titleCase, localIsoDate } from '../lib/format'
import { sampleShift, leaveBalance, previewCoverage, type LeaveEvent } from '../lib/leavePreview'
import type { Employee } from '../types/api'
import { LateRegister, type AttendanceSummary } from './Employee360'
import {
  Button,
  Card,
  StatCard,
  Field,
  Input,
  Select,
  SectionTitle,
  ErrorState,
  EmptyState,
  LoadingState,
  TableWrap,
  Badge,
  SearchBox,
  Pagination,
} from './UI'
import { Dialog } from './Dialog'
import { useToast } from './Toast'
import './shortLeave.css'

const choices = {
  shift: ['Shift', 'all', 'day', 'night'],
  approval: ['Request approval', 'pending', 'supervisor', 'automatic'],
  carry: ['Carry forward', 'pending', 'none', 'manual'],
  treatment: ['Proposed pay treatment', 'pending', 'paid', 'unpaid'],
  frequency: ['Grace frequency', 'pending', 'day', 'shift', 'period', 'never'],
  late_method: ['When grace is exceeded', 'pending', 'excess', 'full'],
  interaction: ['Grace with short leave', 'pending', 'combine', 'leave_only'],
}
type Policy = Record<keyof typeof choices, string> & {
  id: string
  allowance: number
  minimum: number
  step: number
  effective_from: string
  effective_to: string
  category: string
  tracking: boolean
  reason: string
  grace: number
  allow_mid: boolean
  allow_late: boolean
  allow_early: boolean
}
const period = (p: Policy) => shortDate(p.effective_from) + ' – ' + shortDate(p.effective_to)
const summary = (p: Policy) =>
  [
    period(p),
    p.category + ' · ' + p.shift,
    p.allowance + ' min · minimum ' + p.minimum + ' · steps of ' + p.step,
    p.approval + ' approval',
  ].join(' · ')
const notice =
  'Tracking only. No change to punches, current late allowance, deductions, overtime or paysheets.'
function usePolicies(company: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['short-leave', company, 'policies'],
    queryFn: ({ signal }) =>
      fetchStaffRows<Policy>('/attendance/short-policies', { descending: true }, signal, true),
  })
}
function useSave(company: string, done: () => void) {
  const client = useQueryClient(),
    toast = useToast()
  const [key, setKey] = useState(makeRequestId)
  return useMutation({
    mutationFn: ({ path, payload }: { path: string; payload: object }) =>
      api.post('/attendance/short-' + path, payload, key),
    onSuccess: async () => {
      setKey(makeRequestId())
      await client.invalidateQueries({ queryKey: ['short-leave', company] })
      toast.success('Short leave saved')
      done()
    },
  })
}
const times = {
  start: 'Shift start',
  end: 'Shift end',
  arrival: 'Arrival',
  departure: 'Departure',
  leaveStart: 'Leave from',
  leaveEnd: 'Leave until',
  breakStart: 'Break from',
  breakEnd: 'Break until',
}
const labels = {
  regular: 'Regular',
  extension: 'Extra · OT review',
  leave: 'Approved leave',
  grace: 'Grace',
  late: 'Uncovered late',
  early: 'Early departure',
  break: 'Break',
}
function Coverage({ grace }: { grace: number }) {
  const [values, set] = useState(sampleShift)
  const preview = previewCoverage({ ...values, grace })
  const time = (n: number) =>
    String(Math.floor(n / 60) % 24).padStart(2, '0') +
    ':' +
    String(n % 60).padStart(2, '0') +
    (n >= 1440 ? ' +1' : '')
  return (
    <Card>
      <SectionTitle
        title="Check an example shift"
        description="Preview only · Colombo time. Enter verified absence and unpaid break intervals. Leave both ends blank to exclude a period."
      />
      <div className="form-grid">
        {(Object.keys(times) as (keyof typeof times)[]).map((k) => (
          <Field key={k} label={times[k]}>
            <Input type="time" value={values[k]} onChange={(e) => set({ ...values, [k]: e.target.value })} />
          </Field>
        ))}
      </div>
      <div className="toolbar">
        {(
          [
            ['eligible', 'Grace available'],
            ['combine', 'Combine with leave'],
            ['full', 'Full late time if exceeded'],
          ] as const
        ).map(([k, label]) => (
          <label className="work-check" key={k}>
            <input
              type="checkbox"
              checked={values[k]}
              onChange={(e) => set({ ...values, [k]: e.target.checked })}
            />
            {label}
          </label>
        ))}
      </div>
      {!preview ? (
        <p role="alert">Check shift times, both punches and interval boundaries.</p>
      ) : (
        <div aria-live="polite">
          <div className="leave-segments">
            {preview.segments.map((s) => (
              <span
                key={s.start}
                data-kind={s.kind}
                style={{ flexGrow: s.end - s.start }}
                title={labels[s.kind] + ' · ' + time(s.start) + ' – ' + time(s.end)}
              />
            ))}
          </div>
          <div className="leave-key">
            {(Object.keys(labels) as (keyof typeof labels)[]).map((k) => (
              <span key={k}>
                <i data-kind={k} />
                {labels[k]} · {preview.totals[k]} min
              </span>
            ))}
          </div>
          <p>
            Regular work {formatDuration(preview.totals.regular)} · Break{' '}
            {formatDuration(preview.totals.break)} · Scheduled {formatDuration(preview.scheduled)} · Late{' '}
            {preview.raw} min · Grace limit {grace} min · Uncovered{' '}
            {preview.totals.late + preview.totals.early} min before monthly allowance and rounding.
          </p>
        </div>
      )}
    </Card>
  )
}

export function LeavePolicy({ company, admin }: { company: string; admin: boolean }) {
  const policies = usePolicies(company)
  const [validation, setValidation] = useState('')
  const [draft, setDraft] = useState<Policy>()
  const [tracking, setTracking] = useState(false)
  const [grace, setGrace] = useState(15)
  const save = useSave(company, () => {
    setValidation('')
    setGrace(15)
    setDraft(undefined)
    setTracking(false)
  })
  return (
    <div className="form-stack short-leave">
      <SectionTitle title="Short leave & late arrival" description={notice} />
      {policies.isError ? (
        <ErrorState error={policies.error} />
      ) : !policies.data ? (
        <LoadingState />
      ) : policies.data.length === 0 ? (
        <EmptyState message="No configured periods. Short leave is off." />
      ) : (
        policies.data.map((p) => (
          <Card key={p.id}>
            <Badge tone={p.tracking ? 'success' : 'warning'}>{p.tracking ? 'Tracking' : 'Draft'}</Badge>{' '}
            <strong>{summary(p)}</strong>
            <p>
              {[
                p.allow_late && 'Late arrival',
                p.allow_mid && 'Mid-shift',
                p.allow_early && 'Early departure',
              ]
                .filter(Boolean)
                .join(' / ') || 'Intervals pending'}{' '}
              · Grace {p.grace} min · {p.frequency} · {p.late_method} · {titleCase(p.interaction)} · Carry{' '}
              {p.carry} · {p.treatment}
            </p>
            <p>{p.reason}</p>
            {admin && (
              <Button
                variant="secondary"
                size="small"
                onClick={() => {
                  setDraft(p)
                  setGrace(p.grace)
                  setTracking(false)
                }}
              >
                Use as template
              </Button>
            )}
          </Card>
        ))
      )}
      {admin && (
        <Card>
          <form
            key={draft?.id ?? 'new'}
            className="form-stack"
            onChange={() => setValidation('')}
            onSubmit={(e) => {
              e.preventDefault()
              const form = e.currentTarget
              const f = new FormData(form)
              const payload = {
                ...Object.fromEntries(f),
                tracking,
                grace,
                allowance: Number(f.get('allowance')),
                minimum: Number(f.get('minimum')),
                step: Number(f.get('step')),
                allow_late: f.has('allow_late'),
                allow_mid: f.has('allow_mid'),
                allow_early: f.has('allow_early'),
              }
              const from = f.get('effective_from'),
                to = f.get('effective_to')
              if (typeof from !== 'string' || typeof to !== 'string' || from > to)
                return setValidation('End date must follow the start date.')
              if (
                payload.minimum > payload.allowance ||
                payload.minimum % payload.step ||
                payload.allowance % payload.step
              )
                return setValidation(
                  'Check allowance, minimum and increment. Both durations must be multiples of the increment.',
                )
              if (tracking && Object.keys(choices).some((k) => !f.get(k) || f.get(k) === 'pending'))
                return setValidation('Choose a value for each pending policy before starting tracking.')
              if (tracking && !payload.allow_mid && !payload.allow_late && !payload.allow_early)
                return setValidation('Choose at least one permitted leave interval.')
              if (!save.isPending) save.mutate({ path: 'policy', payload }, { onSuccess: () => form.reset() })
            }}
          >
            <SectionTitle
              title="New policy period"
              description="Specify each period explicitly. Tracking periods cannot overlap or be edited. Minimum and allowance must be multiples of the step."
            />
            <div className="form-grid">
              <Field label="Effective from" required>
                <Input type="date" name="effective_from" required defaultValue={draft?.effective_from} />
              </Field>
              <Field label="Effective through" required>
                <Input type="date" name="effective_to" required defaultValue={draft?.effective_to} />
              </Field>
              <Field label="Employment type" hint="Exact type or all">
                <Input name="category" required defaultValue={draft?.category ?? 'all'} />
              </Field>
              {(
                [
                  ['allowance', 'Allowance · min'],
                  ['minimum', 'Minimum · min'],
                  ['step', 'Increment · min'],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={label} required>
                  <Input
                    type="number"
                    name={k}
                    min={1}
                    max={10080}
                    required
                    defaultValue={draft?.[k] ?? (k === 'allowance' ? 120 : undefined)}
                  />
                </Field>
              ))}
              <Field label="Grace · min" required>
                <Input
                  type="number"
                  min={0}
                  max={180}
                  required
                  value={Number.isNaN(grace) ? '' : grace}
                  onChange={(e) => setGrace(e.target.valueAsNumber)}
                />
              </Field>
              {(Object.keys(choices) as (keyof typeof choices)[]).map((k) => (
                <Field key={k} label={choices[k][0]!}>
                  <Select name={k} defaultValue={draft?.[k]}>
                    {choices[k].slice(1).map((v) => (
                      <option disabled={tracking && v === 'pending'} key={v} value={v}>
                        {titleCase(v)}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            <div className="toolbar">
              {(
                [
                  ['allow_late', 'Late arrival'],
                  ['allow_mid', 'Mid-shift'],
                  ['allow_early', 'Early departure'],
                ] as const
              ).map(([k, label]) => (
                <label className="work-check" key={k}>
                  <input type="checkbox" name={k} defaultChecked={draft?.[k]} />
                  {label}
                </label>
              ))}
            </div>
            <Field label={tracking ? 'Client approval reference' : 'Draft notes'} required>
              <Input name="reason" required minLength={3} maxLength={500} />
            </Field>
            <label className="work-check">
              <input type="checkbox" checked={tracking} onChange={(e) => setTracking(e.target.checked)} />
              Client confirmed all selections. Enable tracking only for these dates.
            </label>
            {validation ? (
              <p role="alert">{validation}</p>
            ) : (
              save.isError && <p role="alert">{save.error.message}</p>
            )}
            <Button type="submit" loading={save.isPending}>
              {tracking ? 'Start tracking' : 'Save draft'}
            </Button>
          </form>
        </Card>
      )}
      <Coverage grace={grace} />
    </div>
  )
}

const actions = {
  request: 'Request short leave',
  approved: 'Approve',
  rejected: 'Reject',
  cancelled: 'Cancel leave',
  consumed: 'Confirm used',
  adjust: 'Adjust minutes',
}
type Action = { kind: keyof typeof actions; row?: LeaveEvent }
function ChangeLeave({
  company,
  employee,
  action: { kind, row },
  policy,
  remaining,
  workDate,
  close,
}: {
  company: string
  employee: Employee | undefined
  action: Action
  policy: Policy
  remaining: number
  workDate?: string
  close: () => void
}) {
  const save = useSave(company, close)
  const [start, setStart] = useState(''),
    [end, setEnd] = useState('')
  const duration =
    start && end
      ? (Date.parse('2000-01-01T' + end + 'Z') - Date.parse('2000-01-01T' + start + 'Z')) / 60000
      : 0
  const minutes = duration < 0 ? duration + 1440 : duration
  const invalid =
    kind === 'request' && (minutes > remaining || minutes < policy.minimum || minutes % policy.step !== 0)
  const today = localIsoDate()
  return (
    <Dialog
      open
      title={actions[kind] + ' · ' + (row?.employee_name ?? employee?.name)}
      description={summary(policy)}
      closeDisabled={save.isPending}
      onClose={close}
    >
      <form
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          const extra = row
            ? { request_id: row.request_id, version: row.version, state: kind, verified: f.has('verified') }
            : kind === 'adjust'
              ? { minutes: Number(f.get('minutes')), carry: f.has('carry'), work_date: f.get('date') }
              : { start, end, verified: f.has('verified'), work_date: workDate ?? f.get('date') }
          save.mutate({
            path: row ? 'review' : kind,
            payload: {
              ...extra,
              ...(kind === 'adjust' ? { remaining } : {}),
              employee_id: row?.employee_id ?? employee?.id,
              policy_id: policy.id,
              reason: f.get('reason'),
            },
          })
        }}
      >
        {row ? (
          <p>
            {shortDate(row.work_date)} · {range(row)} · {row.minutes} min · {row.reason}
          </p>
        ) : (
          <>
            <strong>{remaining} minutes available</strong>
            {workDate && (
              <small>
                Submitting this request holds minutes immediately, even if you close Daily Work without
                saving. Save Daily Work separately.
              </small>
            )}
            <Field label="Shift start date" required>
              <Input
                type="date"
                name="date"
                min={policy.effective_from}
                max={policy.effective_to}
                required
                readOnly={!!workDate}
                defaultValue={
                  workDate ?? (today >= policy.effective_from && today <= policy.effective_to ? today : '')
                }
              />
            </Field>
          </>
        )}
        {kind === 'request' && (
          <>
            <div className="form-grid form-grid--two">
              <Field label="From" required>
                <Input type="time" required value={start} onChange={(e) => setStart(e.target.value)} />
              </Field>
              <Field label="Until" required>
                <Input type="time" required value={end} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            </div>
            {start && end && (
              <p aria-live="polite">
                {minutes} min {duration < 0 ? ' · ends next day' : ''} ·{' '}
                {invalid ? 'Check balance, minimum and increment' : remaining - minutes + ' min left'}
              </p>
            )}
          </>
        )}
        {kind === 'adjust' && (
          <>
            <Field label="Signed adjustment" hint="Use a negative number to remove minutes">
              <Input type="number" required name="minutes" min={-remaining} max={10080} />
            </Field>
            {policy.carry === 'manual' && (
              <label className="work-check">
                <input type="checkbox" name="carry" />
                Verified opening carry from prior period
              </label>
            )}
          </>
        )}
        <Field label="Reason" required>
          <Input name="reason" required minLength={3} maxLength={500} />
        </Field>
        {(kind === 'request' || kind === 'consumed') && (
          <label className="work-check">
            <input type="checkbox" required name="verified" />
            {kind === 'request'
              ? 'I excluded breaks and checked the roster.'
              : 'I verified actual absence against attendance, including breaks and any corrections.'}
          </label>
        )}
        {save.isError && <p role="alert">{save.error.message}</p>}
        <Button type="submit" disabled={invalid} loading={save.isPending}>
          {actions[kind]}
        </Button>
      </form>
    </Dialog>
  )
}
function range(r: LeaveEvent) {
  return r.starts_at && r.ends_at
    ? r.starts_at.slice(11, 16) +
        '–' +
        r.ends_at.slice(11, 16) +
        (r.ends_at.slice(0, 10) !== r.work_date ? ' (+1 day)' : '')
    : '—'
}
function useLeaveEvents(company: string, policyId?: string, employeeId?: string) {
  return useQuery({
    queryKey: ['short-leave', company, policyId, employeeId],
    enabled: !!policyId,
    refetchInterval: 30000,
    queryFn: ({ signal }) =>
      fetchStaffRows<LeaveEvent>(
        '/attendance/short-events',
        { policy_id: policyId, employee_id: employeeId, descending: true },
        signal,
        true,
      ),
  })
}

type DailyLeaveContext = {
  open: boolean
  company: string
  employee: Employee | null
  date: string
  admin: boolean
  attendanceEnabled: boolean
  present: boolean
  shift: 'day' | 'night' | undefined
  restrictedDay: boolean
  locked: boolean
  loadingShift: boolean
  shiftError: boolean
}

// Render the dialog beside the work editor. Submitting leave must never submit or reset Daily Work.
export function useDailyShortLeave({
  open,
  company,
  employee,
  date,
  admin,
  attendanceEnabled,
  present,
  shift,
  restrictedDay,
  locked,
  loadingShift,
  shiftError,
}: DailyLeaveContext) {
  const [dialog, setDialog] = useState<'request' | 'policy' | null>(null)
  const enabled = open && !!employee && !!date && attendanceEnabled
  const policies = usePolicies(company, enabled)
  const policy = enabled
    ? policies.data?.find((p) => p.tracking && p.effective_from <= date && date <= p.effective_to)
    : undefined
  const events = useLeaveEvents(company, policy?.id, employee?.id)
  const balance = leaveBalance(events.data ?? [], policy?.allowance ?? 0)
  const today = balance.current.filter(
    (r) => r.work_date === date && ['pending', 'approved', 'consumed'].includes(r.state),
  )
  const failed = policies.isError || (!!policy && events.isError)
  function unavailable() {
    if (!employee || !date) return 'Select an employee and work date.'
    if (!attendanceEnabled) return 'Attendance is not enabled for this date.'
    if (locked) return 'This work day is linked to payroll.'
    if (!present) return 'Short leave requires a present work day.'
    if (failed) return 'Could not check short leave.'
    if (policies.isPending) return 'Checking leave policy…'
    if (!policy)
      return 'No active short leave policy for this date. Check Attendance → Settings → Leave policy.'
    if (
      employee.status !== 'active' ||
      (policy.category !== 'all' && policy.category.toLowerCase() !== employee.employment_type?.toLowerCase())
    )
      return 'Employee is not eligible for this policy.'
    if (shiftError) return 'Check the shift and roster before requesting leave.'
    if (loadingShift || events.isPending) return 'Checking shift and available minutes…'
    if (restrictedDay) return 'Check the roster. Short leave requires a regular working day.'
    if (!shift) return 'Select the scheduled shift first.'
    if (policy.shift !== 'all' && policy.shift !== shift) return 'This shift is outside the leave policy.'
    if (balance.remaining < policy.minimum) return 'Insufficient minutes for another request.'
    return ''
  }
  const issue = unavailable()
  const setup = admin && enabled && present && !locked && policies.isSuccess && !policy
  const close = () => setDialog(null)
  return {
    panel: open && (
      <div className="daily-short-leave">
        <div className="daily-short-leave__header">
          <strong>Short leave</strong>
          {setup ? (
            <Button type="button" variant="secondary" size="small" onClick={() => setDialog('policy')}>
              Set up leave policy
            </Button>
          ) : (
            <Button
              type="button"
              size="small"
              icon={Clock3}
              variant="secondary"
              disabled={!!issue}
              onClick={() => setDialog('request')}
            >
              Request short leave
            </Button>
          )}
        </div>
        {policy && events.isSuccess && (
          <span>
            {balance.remaining} min available · {balance.pending} pending · {balance.approved} approved ·{' '}
            {balance.consumed} used this period
          </span>
        )}
        {today.map((r) => (
          <div key={r.id}>
            <Badge tone={r.state === 'pending' ? 'warning' : r.state === 'approved' ? 'purple' : 'success'}>
              {titleCase(r.state)}
            </Badge>{' '}
            {range(r)} · {r.minutes} min · {r.reason}
          </div>
        ))}
        <small aria-live="polite">
          {issue || 'Saved separately from Daily Work. Leave tracking does not change pay or OT.'}
        </small>
        {failed && enabled && (
          <Button
            type="button"
            size="small"
            variant="ghost"
            onClick={() => void (policies.isError ? policies : events).refetch()}
          >
            Retry leave check
          </Button>
        )}
      </div>
    ),
    dialog:
      open &&
      (dialog === 'policy' && admin ? (
        <Dialog open title="Leave policy" size="workspace" onClose={close}>
          <LeavePolicy company={company} admin={admin} />
        </Dialog>
      ) : (
        dialog === 'request' &&
        employee &&
        policy && (
          <ChangeLeave
            key={company + employee.id + date + policy.id}
            company={company}
            employee={employee}
            action={{ kind: 'request' }}
            workDate={date}
            policy={policy}
            remaining={balance.remaining}
            close={close}
          />
        )
      )),
  }
}

export function ShortLeave({
  company,
  employee,
  month,
  supervisor,
  write,
}: {
  company: string
  employee?: Employee
  month?: string
  supervisor: boolean
  write?: boolean
}) {
  const policies = usePolicies(company)
  const [policyId, pick] = useState('')
  const [action, change] = useState<Action>()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [history, setHistory] = useState(false)
  const periods =
    policies.data?.filter(
      (p) =>
        p.tracking &&
        (!month || (p.effective_from <= salaryMonthRange(month).to_date! && p.effective_to >= month + '-01')),
    ) ?? []
  const date = localIsoDate()
  const policy =
    periods.find((p) => p.id === policyId) ??
    periods.find((p) => p.effective_from <= date && p.effective_to >= date) ??
    periods[0]
  const events = useLeaveEvents(company, policy?.id, employee?.id)
  const report = useQuery({
    queryKey: ['short-leave', company, employee?.id, month, 'late'],
    enabled: !!employee && !!month,
    queryFn: ({ signal }) =>
      api.get<AttendanceSummary>('/employees/' + employee!.id + '/period', { month }, signal),
  })
  if (policies.isError || events.isError) return <ErrorState error={policies.error ?? events.error} />
  if (!policies.data || (policy && !events.data)) return <LoadingState />
  const balance = leaveBalance(events.data ?? [], employee ? (policy?.allowance ?? 0) : 0)
  const rows = (
    history ? (events.data ?? []) : balance.current.filter((r) => ['pending', 'approved'].includes(r.state))
  ).filter((r) =>
    (r.employee_name + ' ' + r.state + ' ' + r.work_date).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const eligible =
    employee?.status === 'active' &&
    (policy?.category === 'all' || policy?.category.toLowerCase() === employee.employment_type?.toLowerCase())
  const pages = Math.max(1, Math.ceil(rows.length / 12))
  const current = Math.min(page, pages)
  return (
    <div className="form-stack short-leave">
      <SectionTitle
        title="Short leave"
        description={notice}
        actions={
          policy && eligible ? (
            <div className="row-actions">
              {write && (
                <Button
                  disabled={balance.remaining < policy.minimum}
                  onClick={() => change({ kind: 'request' })}
                >
                  Request short leave
                </Button>
              )}
              {supervisor && (
                <Button variant="secondary" onClick={() => change({ kind: 'adjust' })}>
                  Adjust
                </Button>
              )}
            </div>
          ) : undefined
        }
      />
      {!policy ? (
        <EmptyState message="No tracking period for these dates. Review Attendance → Settings → Leave policy." />
      ) : (
        <>
          <div className="toolbar">
            <Select
              aria-label="Tracking period"
              value={policy.id}
              onChange={(e) => {
                pick(e.target.value)
                setPage(1)
              }}
            >
              {periods.map((p) => (
                <option key={p.id} value={p.id}>
                  {period(p)}
                </option>
              ))}
            </Select>
            <span>{summary(policy)}</span>
          </div>
          {employee && !eligible && <Badge tone="warning">Check employee status and eligibility</Badge>}
          <div className="stats-grid stats-grid--four">
            {employee && (
              <StatCard
                label={'Available of ' + balance.total + ' min'}
                value={balance.remaining + ' min'}
                icon={Clock3}
                tone="green"
              />
            )}
            <StatCard label="Pending · held" value={balance.pending + ' min'} icon={Hourglass} tone="amber" />
            <StatCard label="Approved · held" value={balance.approved + ' min'} icon={CalendarClock} />
            <StatCard label="Used" value={balance.consumed + ' min'} icon={CheckCircle2} tone="green" />
          </div>
          {employee && (
            <>
              <progress
                className="leave-progress"
                max={Math.max(1, balance.total)}
                value={balance.pending + balance.approved + balance.consumed}
                aria-label="Held and used minutes"
              />
              <small>
                Opening carry {balance.carried} · Adjustments {balance.adjusted} · Cancelled{' '}
                {balance.cancelled} · Rejected {balance.rejected} min
              </small>
            </>
          )}
          <div className="toolbar">
            <Select
              aria-label="Leave records"
              value={history ? 'history' : 'queue'}
              onChange={(e) => {
                setHistory(e.target.value === 'history')
                setPage(1)
              }}
            >
              <option value="queue">Needs review or confirmation</option>
              <option value="history">All transactions</option>
            </Select>
            <SearchBox
              value={search}
              onChange={(s) => {
                setSearch(s)
                setPage(1)
              }}
              placeholder="Employee, date or status"
            />
          </div>
          {!rows.length ? (
            <EmptyState message="No matching leave entries." />
          ) : (
            <TableWrap layout="records">
              <table>
                <thead>
                  <tr>
                    {[
                      'Employee',
                      'Shift date',
                      'Time',
                      'Minutes',
                      'Status',
                      'Reason',
                      history ? 'Recorded by' : 'Review',
                    ].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice((current - 1) * 12, current * 12).map((r) => (
                    <tr key={r.id}>
                      <td data-label="Employee">{r.employee_name}</td>
                      <td data-label="Shift date">{shortDate(r.work_date)}</td>
                      <td data-label="Time">{range(r)}</td>
                      <td data-label="Minutes">{r.minutes}</td>
                      <td data-label="Status">
                        <Badge
                          tone={
                            r.state === 'pending' ? 'warning' : r.state === 'approved' ? 'purple' : 'neutral'
                          }
                        >
                          {titleCase(r.state)}
                        </Badge>
                      </td>
                      <td data-label="Reason">{r.reason}</td>
                      <td data-label={history ? 'Recorded by' : 'Review'}>
                        {history ? (
                          <>
                            {r.actor_name}
                            <small className="table-subtext">
                              {new Date(r.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Colombo' })}
                            </small>
                          </>
                        ) : !supervisor ? (
                          'View only'
                        ) : (
                          <div className="row-actions">
                            {(r.state === 'pending'
                              ? (['approved', 'rejected'] as const)
                              : (['consumed', 'cancelled'] as const)
                            ).map((kind) => (
                              <Button
                                key={kind}
                                size="small"
                                variant="secondary"
                                onClick={() => change({ kind, row: r })}
                              >
                                {actions[kind]}
                              </Button>
                            ))}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          {pages > 1 && <Pagination page={current} pages={pages} total={rows.length} onChange={setPage} />}
          {action && (
            <ChangeLeave
              action={action}
              employee={employee}
              company={company}
              policy={policy}
              remaining={balance.remaining}
              close={() => change(undefined)}
            />
          )}
        </>
      )}
      {report.isError ? (
        <ErrorState error={report.error} />
      ) : (
        report.data && (
          <Card>
            <SectionTitle
              title={'Current late history · ' + month}
              description="Existing allowance used and deductible time. Proposed grace is inactive."
            />
            <LateRegister report={report.data} />
          </Card>
        )
      )}
    </div>
  )
}
