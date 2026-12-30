// Wall-clock minutes on one Colombo work date. This model never produces a pay input.
export type PreviewInput = {
  start: string
  end: string
  arrival: string
  departure: string
  leaveStart: string
  leaveEnd: string
  breakStart: string
  breakEnd: string
  grace: number
  eligible: boolean
  combine: boolean
  full: boolean
}
export const sampleShift: PreviewInput = {
  start: '08:00',
  end: '17:00',
  arrival: '08:45',
  departure: '17:00',
  leaveStart: '08:00',
  leaveEnd: '08:30',
  breakStart: '',
  breakEnd: '',
  grace: 15,
  eligible: true,
  combine: true,
  full: false,
}
function minute(time: string) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
}
export function previewCoverage(input: PreviewInput) {
  const start = minute(input.start)
  const clock = (s: string) => minute(s) + (minute(s) < start ? 1440 : 0)
  const end = clock(input.end)
  if (!Number.isFinite(end + start) || end <= start || !Number.isInteger(input.grace) || input.grace < 0)
    return null
  // Arrival before start is early if it does not belong to the overnight part.
  const arrival =
    end > 1440 && minute(input.arrival) < end - 1440 ? clock(input.arrival) : minute(input.arrival)
  // An end earlier than a day shift start is ambiguous without a next-day punch date.
  if (end <= 1440 && minute(input.departure) < start) return null
  const out = clock(input.departure)
  if (
    !Number.isFinite(arrival + out) ||
    arrival >= end ||
    out <= arrival ||
    out <= start ||
    out - start > 1440
  )
    return null
  const range = (a: string, b: string) => {
    if (!a && !b) return [end, end] as const
    const from = clock(a),
      to = clock(b)
    return from >= start && to <= end && to > from ? ([from, to] as const) : null
  }
  const leave = range(input.leaveStart, input.leaveEnd),
    pause = range(input.breakStart, input.breakEnd)
  if (!leave || !pause) return null
  const raw = Math.max(0, arrival - start)
  const grace =
    input.eligible && (input.combine || leave[0] >= arrival) && (!input.full || raw <= input.grace)
      ? input.grace
      : 0
  const totals = { regular: 0, extension: 0, leave: 0, grace: 0, late: 0, early: 0, break: 0 }
  const segments: { kind: keyof typeof totals; start: number; end: number }[] = []
  // The explicit leave interval represents verified absence, never inferred from two scans.
  for (let t = start; t < Math.max(out, end); t++) {
    const kind =
      t >= end
        ? 'extension'
        : t >= pause[0] && t < pause[1]
          ? 'break'
          : t >= leave[0] && t < leave[1]
            ? 'leave'
            : t < arrival
              ? t < start + grace
                ? 'grace'
                : 'late'
              : t >= out
                ? 'early'
                : 'regular'
    totals[kind]++
    const last = segments.at(-1)
    if (last?.kind === kind) last.end++
    else segments.push({ kind, start: t, end: t + 1 })
  }
  return { totals, segments, raw, scheduled: end - start, span: Math.max(out, end) - start }
}

export type LeaveEvent = {
  id: string
  employee_id: string
  employee_name: string
  policy_id: string
  request_id: string
  version: number
  work_date: string
  starts_at: string | null
  ends_at: string | null
  minutes: number
  state: 'pending' | 'approved' | 'consumed' | 'adjusted' | 'carried' | 'cancelled' | 'rejected'
  reason: string
  actor_name: string
  created_at: string
}
export function leaveBalance(events: LeaveEvent[], allowance: number) {
  const entries = new Map<string, LeaveEvent>()
  for (const row of events)
    if ((entries.get(row.request_id)?.version ?? 0) < row.version) entries.set(row.request_id, row)
  const current = [...entries.values()]
  const sums = { pending: 0, approved: 0, consumed: 0, adjusted: 0, carried: 0, cancelled: 0, rejected: 0 }
  for (const row of current) sums[row.state] += row.minutes
  const total = allowance + sums.adjusted + sums.carried
  return { ...sums, current, total, remaining: total - sums.pending - sums.approved - sums.consumed }
}
