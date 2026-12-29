import type { VerifiedPayrollTotals } from '../types/api'

export function isReconciled(totals: VerifiedPayrollTotals | null | undefined): totals is VerifiedPayrollTotals {
  if (
    !totals ||
    ![totals.gross, totals.deductions, totals.contributions, totals.net].every(
      (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0,
    )
  )
    return false
  return Math.round(totals.gross * 100) === Math.round(totals.net * 100) + Math.round(totals.deductions * 100)
}
import { Fragment } from 'react'
import { money } from '../lib/format'
import './metrics.css'

type Measure = string | number | null | undefined
type Tone = 'regular' | 'ot' | 'early' | 'target' | 'available' | 'warning' | 'deduction' | 'neutral'
type Segment = { label: string; value: Measure; tone: Tone }
export function measured(value: Measure) {
  if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) return null
  return Number(value)
}
const readable = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 4 })
function show(value: Measure, unit: string) {
  const n = measured(value)
  return n === null ? '—' : unit === 'LKR' ? money(n) : readable(n) + (unit ? ' ' + unit : '')
}
export function MetricBar({
  label,
  total,
  segments,
  unit = '',
  restricted = false,
  reversed = false,
  loading = false,
  error,
  percentage = false,
}: {
  label: string
  total: Measure
  segments: Segment[]
  unit?: string
  restricted?: boolean
  reversed?: boolean
  loading?: boolean
  error?: string | undefined
  percentage?: boolean
}) {
  if (restricted) return null
  if (loading || error || reversed)
    return (
      <p className="metric-state" role="status">
        {label} · {loading ? 'Loading…' : error || 'Reversed · excluded'}
      </p>
    )
  const amount = measured(total)
  const precision = unit === 'LKR' ? 100 : 1000000
  const ticks = (v: number) => Math.round(v * precision)
  const parts = segments.map((segment) => ({ ...segment, number: measured(segment.value) }))
  const missing = amount === null || !parts.length || parts.some((s) => s.number === null)
  const reconciled =
    !missing &&
    amount !== null &&
    amount >= 0 &&
    parts.every((s) => s.number! >= 0) &&
    parts.reduce((sum, s) => sum + ticks(s.number!), 0) === ticks(amount)
  const drawable = reconciled && amount !== null && amount > 0
  return (
    <figure className="metric" aria-label={label}>
      <figcaption>
        <span>{label}</span>
        <strong>{show(total, unit)}</strong>
      </figcaption>
      {drawable && (
        <div className="metric-track" aria-hidden="true">
          {parts.map((part, index) => (
            <span key={index} data-hue={part.tone} style={{ width: (100 * part.number!) / amount + '%' }} />
          ))}
        </div>
      )}
      <div className="metric-key">
        {parts.map((part, index) => (
          <span key={index}>
            <i data-hue={part.tone} aria-hidden="true" />
            {part.label} <b>{show(part.value, unit)}</b>
            {percentage && drawable ? ' · ' + ((100 * part.number!) / amount).toFixed(2) + '%' : ''}
          </span>
        ))}
      </div>
      {!reconciled && (
        <small>
          {missing
            ? 'Incomplete data · unavailable values shown as —'
            : 'Check the source values · components do not reconcile'}
        </small>
      )}
    </figure>
  )
}
export function BalanceBar({
  label,
  used,
  remaining,
  entitlement,
  unit,
}: {
  label: string
  used: Measure
  remaining: Measure
  entitlement: Measure
  unit: string
}) {
  return (
    <MetricBar
      label={label}
      unit={unit}
      total={entitlement}
      segments={[
        { label: 'Used', value: used, tone: 'warning' },
        { label: 'Remaining', value: remaining, tone: 'available' },
      ]}
    />
  )
}
export function ProgressMetric({
  label,
  actual,
  target,
  unit,
}: {
  label: string
  actual: Measure
  target: Measure
  unit: string
}) {
  const done = measured(actual),
    goal = measured(target)
  if (done == null || goal == null || goal <= 0 || done < 0)
    return (
      <p className="metric-state">
        {label} · {show(actual, unit)} · {goal === 0 ? 'No positive target' : 'Target comparison unavailable'}
      </p>
    )
  return (
    <>
      <MetricBar
        label={label + ' · ' + readable((done / goal) * 100) + '%'}
        unit={unit}
        total={goal}
        segments={[
          {
            label: done > goal ? 'Target reached' : 'Completed',
            value: Math.min(done, goal),
            tone: done >= goal ? 'available' : 'target',
          },
          { label: 'Remaining', value: Math.max(0, goal - done), tone: 'neutral' },
        ]}
      />
      {done > goal && (
        <small>
          Actual {show(done, unit)} · Above target {show(done - goal, unit)}
        </small>
      )}
    </>
  )
}
export function PaymentProgress({
  paid,
  due,
  net,
  reversed = false,
}: {
  paid: Measure
  due: Measure
  net: Measure
  reversed?: boolean
}) {
  return (
    <MetricBar
      label="Payment progress"
      percentage
      reversed={reversed}
      unit="LKR"
      total={net}
      segments={[
        { label: 'Paid', value: paid, tone: 'available' },
        { label: 'Outstanding', value: due, tone: 'warning' },
      ]}
    />
  )
}
export function PayrollComposition({
  gross,
  net,
  deductions,
  contributions,
  cost,
}: {
  gross: Measure
  net: Measure
  deductions: Measure
  contributions?: Measure
  cost?: Measure
}) {
  return (
    <>
      <MetricBar
        label="Gross earnings"
        unit="LKR"
        total={gross}
        segments={[
          { label: 'Net salary', value: net, tone: 'regular' },
          { label: 'Employee deductions', value: deductions, tone: 'deduction' },
        ]}
      />
      <p className="metric-state">
        Employer contributions {show(contributions, 'LKR')}
        {cost != null ? ' · Employer cost ' + show(cost, 'LKR') : ''}
      </p>
    </>
  )
}
export function EarningsBreakdown({
  regular,
  ot,
  target,
  production,
  allowance,
  total,
  label = 'Projected earnings',
}: {
  regular: Measure
  ot: Measure
  target: Measure
  production?: Measure
  allowance?: Measure
  total: Measure
  label?: string
}) {
  const segments: Segment[] = [
    { label: 'Regular target', value: regular, tone: 'target' },
    { label: 'OT earnings', value: ot, tone: 'ot' },
    { label: 'OT target', value: target, tone: 'early' },
  ]
  if (production !== undefined) segments.push({ label: 'Production', value: production, tone: 'regular' })
  if (allowance !== undefined) segments.push({ label: 'Allowances', value: allowance, tone: 'available' })
  return <MetricBar label={label} total={total} unit="LKR" segments={segments} />
}
export function OTBreakdown({
  automatic,
  manual,
  final,
  label = 'OT hours',
}: {
  automatic: Measure
  manual: Measure
  final: Measure
  label?: string
}) {
  const adjustment = measured(manual)
  return (
    <div className="metric-ot">
      <strong>{label}</strong>
      <span>Auto {show(automatic, 'min')}</span>
      <span>
        Manual {adjustment !== null && adjustment > 0 ? '+' : ''}
        {show(manual, 'min')}
      </span>
      <b>Final {show(final, 'min')}</b>
    </div>
  )
}
type Timeline = { arrival: number; departure: number; start: number; end: number }
function clock(value: number) {
  return (
    [Math.floor(value / 60) % 24, value % 60].map((v) => String(v).padStart(2, '0')).join(':') +
    (value >= 1440 ? ' +1d' : '')
  )
}
export function WorkTimeTimeline({
  timeline,
  regular,
  automatic,
  manual,
  final,
  excluded,
  eligible = true,
}: {
  timeline: Timeline
  regular: number
  automatic: number
  manual: number | null
  final: number | null
  excluded?: number
  eligible?: boolean
}) {
  const { arrival, departure, start, end } = timeline
  if (![arrival, departure, start, end].every(Number.isFinite) || departure <= arrival || end <= start)
    return <p>Waiting for valid times</p>
  const elapsed = departure - arrival
  const before = Math.max(0, Math.min(start, departure) - arrival)
  const after = Math.max(0, departure - Math.max(arrival, end))
  const inside = elapsed - before - after
  const rest = elapsed - regular - automatic
  const partition =
    eligible &&
    manual === 0 &&
    regular >= 0 &&
    automatic >= 0 &&
    rest >= 0 &&
    final === automatic &&
    regular <= inside
  const parts: Segment[] = [
    { label: 'Pre-shift', value: before, tone: 'early' },
    { label: 'Shift window', value: inside, tone: 'regular' },
    { label: 'Post-shift', value: after, tone: 'ot' },
  ]
  return (
    <section className="time-visual" aria-label="Work timeline">
      <div className="metric-key">
        {[
          ['IN', arrival],
          ['Shift starts', start],
          ['Shift ends', end],
          ['OUT', departure],
        ].map(([name, time]) => (
          <Fragment key={name}>
            <span>
              {name} <b>{clock(Number(time))}</b>
            </span>
          </Fragment>
        ))}
      </div>
      <MetricBar
        label="Clock time"
        total={elapsed / 60}
        unit="h"
        segments={parts.map((part) => ({ ...part, value: Number(part.value) / 60 }))}
      />
      {partition ? (
        <MetricBar
          label="Elapsed work"
          total={elapsed / 60}
          unit="h"
          segments={[
            { label: 'Regular', value: regular / 60, tone: 'regular' },
            { label: 'Automatic OT', value: automatic / 60, tone: 'ot' },
            { label: 'Excluded', value: rest / 60, tone: 'neutral' },
          ]}
        />
      ) : (
        <small>
          Regular {show(regular / 60, 'h')} · Excluded {show(excluded, 'min')} · Adjustments shown separately
        </small>
      )}
      <OTBreakdown automatic={automatic} manual={manual} final={final} label="Projected OT" />
    </section>
  )
}
