import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import {
  Clock3,
  CheckCircle2,
  Hourglass,
  CalendarClock,
  Plus,
  Copy,
  ShieldCheck,
  CalendarDays,
} from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { attendancePolling, useAttendanceRefresh } from '../lib/attendanceRefresh'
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
  treatment: ['Pay treatment', 'pending', 'paid', 'unpaid'],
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
  payroll_from?: string | null
  payroll_approval?: string | null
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
  'Requests hold minutes. Confirm actual use after attendance is recorded. Only payroll-enabled dates affect deductions.'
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
      await Promise.all(
        ['short-leave', 'attendance-days', 'employee-period', 'payroll-run', 'payroll'].map((name) =>
          client.invalidateQueries({ queryKey: [name, company] }),
        ),
      )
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
function Coverage({
  grace,
  method,
  interaction,
  frequency,
}: {
  grace: number
  method: string
  interaction: string
  frequency: string
}) {
  const [values, set] = useState(sampleShift)
  const preview = previewCoverage({
    ...values,
    grace,
    full: method === 'full',
    combine: interaction === 'combine',
    eligible: frequency !== 'never' && values.eligible,
  })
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
      {frequency === 'period' && (
        <label className="work-check">
          <input
            type="checkbox"
            checked={values.eligible}
            onChange={(e) => set({ ...values, eligible: e.target.checked })}
          />
          First late arrival in this policy period
        </label>
      )}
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
            Regular work {formatDuration(preview.totals.regular)} · Break {formatDuration(preview.totals.break)}{' '}
            · Scheduled {formatDuration(preview.scheduled)} · Late {preview.raw} min · Grace limit {grace} min ·
            Uncovered {preview.totals.late + preview.totals.early} min before monthly allowance and rounding.
          </p>
        </div>
      )}
    </Card>
  )
}

const options: Record<string, string> = {
  pending: 'Choose a rule',
  all: 'All shifts',
  day: 'Each day',
  shift: 'Each shift',
  period: 'First late arrival in period',
  never: 'No grace',
  full: 'Charge full uncovered time',
  excess: 'Charge excess only',
  combine: 'Combine overlapping intervals once',
  leave_only: 'Skip grace when leave covers lateness',
  automatic: 'Automatic approval',
  supervisor: 'Supervisor review',
  none: 'No carry forward',
  manual: 'Manual adjustment',
}
const optionText = (key: string, value: string) =>
  key === 'shift' && value !== 'all' ? titleCase(value) + ' shift' : (options[value] ?? titleCase(value))
const windows = [
  ['allow_late', 'Late arrival'],
  ['allow_mid', 'Mid-shift'],
  ['allow_early', 'Early departure'],
] as const
function policyStatus(p: Policy, today: string) {
  if (!p.tracking) return 'Draft'
  if (p.effective_to < today) return 'Ended'
  if (p.effective_from > today) return 'Scheduled'
  return 'Active'
}
function PolicyDetails({ policy: p }: { policy: Policy }) {
  return (
    <div className="leave-details">
      <div>
        <small>Allowance</small>
        <strong>
          {p.allowance} min · {titleCase(p.treatment)}
        </strong>
        <small>
          Minimum {p.minimum} · Steps of {p.step} min
        </small>
      </div>
      <div>
        <small>Eligibility</small>
        <strong>
          {p.category === 'all' ? 'All employees' : p.category} · {optionText('shift', p.shift)}
        </strong>
        <small>
          {windows
            .filter(([k]) => p[k])
            .map(([, label]) => label)
            .join(', ') || 'Intervals pending'}
        </small>
      </div>
      <div>
        <small>Late grace</small>
        <strong>
          {p.frequency === 'never' ? 'No grace' : p.grace + ' min · ' + optionText('frequency', p.frequency)}
        </strong>
        <small>{optionText('late_method', p.late_method)}</small>
      </div>
    </div>
  )
}
function ActivatePay({ company, policy: p, close }: { company: string; policy: Policy; close: () => void }) {
  const save = useSave(company, close)
  return (
    <Dialog
      open
      title="Enable payroll rules"
      size="large"
      description={period(p)}
      closeDisabled={save.isPending}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="approve-leave" loading={save.isPending}>
            Enable payroll
          </Button>
        </>
      }
    >
      <form
        className="form-stack leave-policy"
        id="approve-leave"
        onSubmit={(event) => {
          event.preventDefault()
          event.stopPropagation()
          const fields = new FormData(event.currentTarget)
          if (!save.isPending)
            save.mutate({
              path: 'payroll',
              payload: {
                policy_id: p.id,
                from_date: fields.get('from_date'),
                reference: fields.get('reference'),
                confirmed: fields.has('confirmed'),
              },
            })
        }}
      >
        <PolicyDetails policy={p} />
        <p>
          {optionText('interaction', p.interaction)}. This replaces shift late grace. The existing monthly
          allowance and rounding apply to the remaining late time. OT and punch times stay unchanged.
        </p>
        <p>
          {p.treatment === 'paid'
            ? 'Confirmed paid leave covers matching late or early minutes.'
            : 'Confirmed unpaid leave is charged once at the attendance hourly rate for the actual minutes used.'}{' '}
          Pending or unconfirmed requests must be resolved before posting.
        </p>
        <Field
          label="Apply payroll from"
          required
          hint="Open attendance will be recalculated from this date through the period end. Posted salary months are locked."
        >
          <Input type="date" required name="from_date" min={p.effective_from} max={p.effective_to} />
        </Field>
        <Field label="Payroll approval reference" required>
          <Input name="reference" required minLength={3} maxLength={500} />
        </Field>
        <label className="work-check">
          <input type="checkbox" name="confirmed" required />
          The client approved these rules, dates and their effect on pay. This activation cannot be edited.
        </label>
        {save.isError && <p role="alert">{save.error.message}</p>}
      </form>
    </Dialog>
  )
}
function PolicyEditor({
  company,
  source,
  periods,
  close,
}: {
  company: string
  source: Policy | null
  periods: Policy[]
  close: () => void
}) {
  const [tracking, setTracking] = useState(false)
  const [draft, setDraft] = useState({
    effective_from: source && !source.tracking ? source.effective_from : '',
    effective_to: source && !source.tracking ? source.effective_to : '',
    category: source?.category ?? 'all',
    shift: source?.shift ?? 'all',
    allowance: String(source?.allowance ?? 120),
    minimum: String(source?.minimum ?? ''),
    step: String(source?.step ?? ''),
    approval: source?.approval ?? 'pending',
    carry: source?.carry ?? 'pending',
    treatment: source?.treatment ?? 'pending',
    frequency: source?.frequency ?? 'pending',
    late_method: source?.late_method ?? 'pending',
    interaction: source?.interaction ?? 'pending',
    grace: String(source?.grace ?? 15),
    allow_late: source?.allow_late ?? false,
    allow_mid: source?.allow_mid ?? false,
    allow_early: source?.allow_early ?? false,
    reason: '',
  })
  const save = useSave(company, close)
  const field = (key: keyof typeof draft) => ({
    name: key,
    value: String(draft[key]),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setDraft({ ...draft, [key]: event.target.value }),
  })
  const dropdown = (key: keyof typeof choices) => (
    <Field label={choices[key][0]!} key={key}>
      <Select {...field(key)}>
        {choices[key].slice(1).map((v) => (
          <option key={v} value={v}>
            {optionText(key, v)}
          </option>
        ))}
      </Select>
    </Field>
  )
  const allowance = Number(draft.allowance),
    minimum = Number(draft.minimum),
    step = Number(draft.step),
    grace = Number(draft.grace)
  const days = 1 + (Date.parse(draft.effective_to) - Date.parse(draft.effective_from)) / 86400000
  const overlapping = periods.find(
    (p) => p.tracking && p.effective_from <= draft.effective_to && p.effective_to >= draft.effective_from,
  )
  const pending = (Object.keys(choices) as (keyof typeof choices)[]).filter((k) => draft[k] === 'pending')
  const dateIssue =
    days <= 0
      ? 'End date cannot precede the start date.'
      : days > 366
        ? 'Choose a period of up to 366 days.'
        : tracking && overlapping
          ? 'Already tracking ' + period(overlapping)
          : ''
  const durationIssue =
    minimum > allowance
      ? 'Minimum exceeds the allowance.'
      : step && (allowance % step || minimum % step)
        ? 'Minimum and allowance must be multiples of the increment.'
        : ''
  const issue =
    dateIssue ||
    durationIssue ||
    (tracking && pending.length
      ? 'Select ' + pending.map((k) => choices[k][0]).join(', ') + '.'
      : tracking && !windows.some(([k]) => draft[k])
        ? 'Select a permitted leave interval.'
        : '')
  const ready =
    draft.frequency !== 'pending' &&
    draft.interaction !== 'pending' &&
    draft.late_method !== 'pending' &&
    draft.grace !== ''
  const example = previewCoverage({
    ...sampleShift,
    grace,
    full: draft.late_method === 'full',
    combine: draft.interaction === 'combine',
    eligible: draft.frequency !== 'never',
  })
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!issue && !save.isPending)
          save.mutate({
            path: 'policy',
            payload: {
              ...draft,
              minimum,
              allowance,
              step,
              grace,
              tracking,
              category: draft.category.trim(),
              reason: draft.reason.trim(),
            },
          })
      }}
    >
      <SectionTitle
        title={source ? 'Copy policy' : 'New policy period'}
        description="Set one allowance period for this company. Dates are inclusive."
        actions={
          <Button type="button" variant="secondary" disabled={save.isPending} onClick={close}>
            Back to policies
          </Button>
        }
      />
      <div className="leave-editor">
        <div className="form-stack">
          <Card>
            <h3>Period & eligibility</h3>
            <div className="form-grid form-grid--two">
              <Field label="Effective from" required>
                <Input required type="date" {...field('effective_from')} />
              </Field>
              <Field label="Effective through" required error={dateIssue || undefined}>
                <Input required type="date" {...field('effective_to')} />
              </Field>
              <Field label="Employment type" required hint="Select a type, enter an exact type or use all.">
                <Input required list="leave-types" maxLength={80} {...field('category')} />
              </Field>
              <datalist id="leave-types">
                {['all', 'Permanent', 'Contract', 'Temporary', 'Casual', 'Part time', 'Manpower'].map((t) => (
                  <option value={t} key={t} />
                ))}
              </datalist>
              {dropdown('shift')}
            </div>
          </Card>
          <Card>
            <h3>Short leave</h3>
            <div className="form-grid form-grid--three">
              {(['allowance', 'minimum', 'step'] as const).map((k) => (
                <Field
                  label={{ allowance: 'Allowance', minimum: 'Minimum', step: 'Increment' }[k] + ' · min'}
                  key={k}
                  required
                >
                  <Input type="number" required min={1} max={10080} {...field(k)} />
                </Field>
              ))}
            </div>
            {durationIssue && <p role="alert">{durationIssue}</p>}
            <div className="leave-checks">
              {windows.map(([k, label]) => (
                <label className="work-check" key={k}>
                  <input
                    type="checkbox"
                    checked={draft[k]}
                    onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })}
                  />
                  {label}
                </label>
              ))}
            </div>
            <div className="form-grid form-grid--two">
              {dropdown('approval')}
              {dropdown('carry')}
              {dropdown('treatment')}
            </div>
          </Card>
          <Card>
            <h3>Late arrival & deductions</h3>
            <div className="form-grid form-grid--two">
              <Field label="Grace · min" required>
                <Input required min={0} max={180} type="number" {...field('grace')} />
              </Field>
              {dropdown('frequency')}
              {dropdown('late_method')}
              {dropdown('interaction')}
            </div>
            <small>
              Grace starts at shift start. Full time uses raw lateness to check the threshold. Both methods
              exclude confirmed leave from the late charge.
            </small>
          </Card>
        </div>
        <aside className="form-stack">
          <Card className="leave-preview">
            <Badge tone="info">Policy preview</Badge>
            <h3>
              {allowance} min · {formatDuration(allowance)}
            </h3>
            <p>
              {days > 0
                ? days + ' days · ' + shortDate(draft.effective_from) + ' – ' + shortDate(draft.effective_to)
                : 'Choose the effective dates'}
            </p>
            <p>
              {minimum > 0 && !durationIssue
                ? Math.floor(allowance / minimum) + ' requests at the minimum duration'
                : 'Set the minimum and increment'}
            </p>
            {ready && example ? (
              <>
                <strong>45 min late · 30 min leave at shift start</strong>
                <div className="leave-example">
                  <span>
                    Leave <b>30 min</b>
                  </span>
                  <span>
                    Extra grace <b>{example.totals.grace} min</b>
                  </span>
                  <span>
                    Uncovered <b>{example.totals.late} min</b>
                  </span>
                </div>
                <small>
                  Before monthly allowance and rounding.{' '}
                  {draft.treatment === 'unpaid' ? 'Unpaid leave is charged separately once.' : ''}
                </small>
              </>
            ) : (
              <small>Choose the late rules to preview the effect of overlapping leave and grace.</small>
            )}
          </Card>
          <Card>
            <h3>Save policy</h3>
            <div className="leave-mode">
              <Button
                type="button"
                size="small"
                aria-pressed={!tracking}
                variant={tracking ? 'ghost' : 'primary'}
                onClick={() => setTracking(false)}
              >
                Draft
              </Button>
              <Button
                type="button"
                size="small"
                aria-pressed={tracking}
                variant={tracking ? 'primary' : 'ghost'}
                onClick={() => setTracking(true)}
              >
                Tracking only
              </Button>
            </div>
            <Field label={tracking ? 'Client approval reference' : 'Draft notes'} required>
              <Input required minLength={3} maxLength={500} {...field('reason')} />
            </Field>
            {tracking && (
              <label className="work-check">
                <input type="checkbox" required />
                The client confirmed this policy for tracking.
              </label>
            )}
            <small>Payroll needs separate approval. Saving here does not change pay or OT.</small>
            {issue ? <p role="alert">{issue}</p> : save.isError && <p role="alert">{save.error.message}</p>}
            <Button type="submit" disabled={!!issue} loading={save.isPending}>
              {tracking ? 'Start tracking' : 'Save draft'}
            </Button>
          </Card>
        </aside>
      </div>
      {ready && (
        <details className="leave-simulator">
          <summary>Check a custom shift example</summary>
          <Coverage
            grace={grace}
            method={draft.late_method}
            interaction={draft.interaction}
            frequency={draft.frequency}
          />
        </details>
      )}
    </form>
  )
}

export function LeavePolicy({ company, admin }: { company: string; admin: boolean }) {
  const policies = usePolicies(company)
  const [editor, setEditor] = useState<Policy | null | undefined>()
  const [approval, setApproval] = useState<Policy>()
  const [filter, setFilter] = useState('All')
  if (policies.isError) return <ErrorState error={policies.error} onRetry={() => void policies.refetch()} />
  if (!policies.data) return <LoadingState />
  const today = localIsoDate()
  const rows = policies.data
  const active = rows.find((p) => policyStatus(p, today) === 'Active')
  const visible = rows.filter((p) => filter === 'All' || policyStatus(p, today) === filter)
  return (
    <div className="form-stack short-leave leave-policy">
      {admin && editor !== undefined ? (
        <PolicyEditor
          company={company}
          source={editor}
          periods={rows}
          close={() => {
            setEditor(undefined)
            setFilter('All')
          }}
        />
      ) : (
        <>
          <SectionTitle
            title="Short leave & late arrival"
            description="Manage leave minutes, late grace and payroll approval by period."
            actions={
              admin ? (
                <Button icon={Plus} onClick={() => setEditor(null)}>
                  New policy
                </Button>
              ) : undefined
            }
          />
          <div className="staff-summary attendance-summary leave-cards">
            <StatCard
              label="Current allowance"
              icon={Clock3}
              tone="blue"
              value={active ? active.allowance + ' min' : 'Off'}
              hint={active ? period(active) : 'No active period'}
            />
            <StatCard
              label="Late grace"
              icon={CalendarClock}
              tone="amber"
              value={active && active.frequency !== 'never' ? active.grace + ' min' : 'Off'}
              hint={active ? optionText('frequency', active.frequency) : 'No leave policy'}
            />
            <StatCard
              label="Payroll"
              icon={ShieldCheck}
              tone="green"
              value={active?.payroll_from && active.payroll_from <= today ? 'Enabled' : 'Unchanged'}
              hint={active?.payroll_from ? 'From ' + shortDate(active.payroll_from) : 'Existing rules'}
            />
            <StatCard
              label="Scheduled"
              icon={CalendarDays}
              tone="purple"
              value={rows.filter((p) => policyStatus(p, today) === 'Scheduled').length}
            />
          </div>
          <div className="leave-mode">
            {['All', 'Active', 'Scheduled', 'Draft', 'Ended'].map((s) => (
              <Button
                key={s}
                size="small"
                variant={filter === s ? 'primary' : 'ghost'}
                aria-pressed={filter === s}
                onClick={() => setFilter(s)}
              >
                {s}
              </Button>
            ))}
          </div>
          {!visible.length && (
            <EmptyState
              message={
                rows.length ? 'No matching policy periods.' : 'No periods configured. Short leave is off.'
              }
            />
          )}
          {visible.map((p) => (
            <Card key={p.id}>
              <div className="leave-period">
                <div className="row-actions">
                  <strong>{period(p)}</strong>
                  <Badge tone={p.tracking ? 'success' : 'warning'}>{policyStatus(p, today)}</Badge>
                  {p.tracking && (
                    <Badge tone={p.payroll_from ? 'purple' : 'info'}>
                      {p.payroll_from ? 'Payroll from ' + shortDate(p.payroll_from) : 'Tracking only'}
                    </Badge>
                  )}
                </div>
                {admin && (
                  <div className="row-actions">
                    <Button size="small" variant="secondary" icon={Copy} onClick={() => setEditor(p)}>
                      Use as template
                    </Button>
                    {p.tracking && !p.payroll_from && (
                      <Button size="small" icon={ShieldCheck} onClick={() => setApproval(p)}>
                        Enable payroll
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <PolicyDetails policy={p} />
              <details>
                <summary>Rules & approval history</summary>
                <p>
                  {optionText('approval', p.approval)} · {optionText('carry', p.carry)} ·{' '}
                  {optionText('interaction', p.interaction)}
                </p>
                <p>{p.reason}</p>
                {p.payroll_approval && <p>Payroll approval · {p.payroll_approval}</p>}
              </details>
            </Card>
          ))}
          {admin && approval && (
            <ActivatePay company={company} policy={approval} close={() => setApproval(undefined)} />
          )}
        </>
      )}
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
    start && end ? (Date.parse('2000-01-01T' + end + 'Z') - Date.parse('2000-01-01T' + start + 'Z')) / 60000 : 0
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
                Submitting this request holds minutes immediately, even if you close Daily Work without saving.
                Save Daily Work separately.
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
    ...attendancePolling(useAttendanceRefresh(company, !!policyId), 30000),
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
          {issue ||
            (policy?.payroll_from && date >= policy.payroll_from
              ? 'Save Daily Work separately. Confirm used leave before payroll. OT stays unchanged.'
              : 'Saved separately from Daily Work. Tracking only for this date.')}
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
            <Badge tone={policy.payroll_from ? 'purple' : 'info'}>
              {policy.payroll_from
                ? 'Payroll from ' + shortDate(policy.payroll_from) + ' · ' + titleCase(policy.treatment)
                : 'Tracking only'}
            </Badge>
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
                Opening carry {balance.carried} · Adjustments {balance.adjusted} · Cancelled {balance.cancelled}{' '}
                · Rejected {balance.rejected} min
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
              description="Check each attendance day for applied grace and short leave before monthly allowance and rounding."
            />
            <LateRegister report={report.data} />
          </Card>
        )
      )}
    </div>
  )
}
