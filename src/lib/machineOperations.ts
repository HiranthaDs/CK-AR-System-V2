export const transitions: Record<string, string[]> = {
  Unknown: ['Operational', 'Idle', 'Breakdown', 'Maintenance'],
  Operational: ['Breakdown', 'Maintenance', 'Idle'],
  Idle: ['Operational', 'Maintenance'],
  Breakdown: ['Maintenance'],
  Maintenance: ['Testing'],
  Testing: ['Operational', 'Maintenance'],
  Decommissioned: [],
}
export const states = [
  'Operational',
  'Breakdown',
  'Maintenance',
  'Testing',
  'Idle',
  'Unknown',
  'Decommissioned',
]
export const ticketSteps: Record<string, string[]> = {
  Open: ['Assigned', 'Cancelled'],
  Assigned: ['In Progress', 'Cancelled'],
  'In Progress': ['Waiting for Spare Parts', 'Resolved'],
  'Waiting for Spare Parts': ['In Progress'],
  Resolved: ['Closed'],
}
export const colors: Record<string, string> = {
  Operational: '#15966a',
  Breakdown: '#e5484d',
  Maintenance: '#d68a0c',
  Testing: '#3979db',
  Idle: '#8794a8',
  Decommissioned: '#808080',
  Unknown: '#8794a8',
}
export type Machine = {
  id: string
  name: string
  category: string
  kind: string
  status: string
  location: string
  model: string
  capacity: string
  notes: string
  image_url: string
  operational_state?: string | null
}
export type Service = {
  id: string
  machine_id: string
  kind: string
  started: string
  completed: string
  provider: string
  description: string
  cost: number
  status: string
}
export type Activity = {
  id: string
  machine_id: string
  machine_name: string
  revision: number
  actor: string
  recorded_at: string
  state: string | null
  ticket_id: string | null
  ticket_status: string | null
  details: {
    note: string
    title?: string
    kind?: string
    reason?: string
    priority?: string
    technician?: string
    due?: string
    repeat?: number
    requirements?: string
    parts?: string
    inspection?: string
    cost?: number
    document?: string
    expected?: string
  }
}
export const stamp = (time: string | number) =>
  new Date(new Date(time).getTime() + 19800000).toISOString().slice(0, 16).replace('T', ' ')
export const day = (time: string | number) => stamp(time).slice(0, 10)
export function duration(ms: number) {
  const minutes = Math.floor(Math.max(ms, 0) / 60000)
  return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm' : minutes + 'm'
}
export const pending = (a: Activity) => !['Resolved', 'Closed', 'Cancelled'].includes(a.ticket_status ?? '')
type Interval = { start: number; end: number | null; cause: string }
// Attribute overlap to the earliest report, and count each machine-minute once.
export function downtime(intervals: Interval[], now: number) {
  let end = 0,
    total = 0,
    current = 0,
    origin = 0
  const causes = new Map<string, number>()
  for (const span of intervals.sort((a, b) => a.start - b.start)) {
    const stop = Math.min(span.end ?? now, now)
    if (stop < span.start) continue
    if (span.start > end) origin = span.start
    const elapsed = Math.max(0, stop - Math.max(span.start, end))
    total += elapsed
    causes.set(span.cause, (causes.get(span.cause) ?? 0) + elapsed)
    if (span.end === null) current = now - origin
    end = Math.max(end, stop)
  }
  return { total, current, causes }
}
export function summarize(machine: Machine, activity: Activity[], services: Service[], now: number) {
  const log = activity.filter((a) => a.machine_id === machine.id).sort((a, b) => b.revision - a.revision)
  const history = log.filter((a) => a.state)
  const reported = history[0]?.state ?? machine.operational_state ?? 'Unknown'
  const tickets = [
    ...new Map(
      log
        .filter((a) => a.ticket_status)
        .reverse()
        .map((a) => [a.ticket_id, a]),
    ).values(),
  ]
  const tasks = tickets
    .filter(pending)
    .sort((a, b) => (a.details.due || '9999').localeCompare(b.details.due || '9999'))
  const legacy = services.filter((e) => e.machine_id === machine.id)
  const openBreakdown = legacy.find((event) => event.kind === 'Breakdown' && event.status !== 'Fixed')
  // A registry hold takes precedence for display, without creating a second
  // lifecycle interval or changing the underlying inspection workflow.
  const state =
    openBreakdown && ['Operational', 'Idle', 'Unknown'].includes(reported)
      ? 'Breakdown'
      : reported === 'Operational' && machine.status !== 'Active'
        ? 'Unknown'
        : reported
  const repairs: number[] = []
  const spans: Interval[] = []
  for (const event of legacy.filter((e) => e.kind === 'Breakdown')) {
    const start = Date.parse(event.started + '+05:30'),
      end = event.completed ? Date.parse(event.completed + '+05:30') : null
    spans.push({ start, end, cause: event.description })
    if (end !== null) repairs.push(end - start)
  }
  let failure: number | undefined
  for (const [i, a] of history.entries()) {
    if (['Maintenance', 'Testing', 'Breakdown'].includes(a.state!)) {
      spans.push({
        start: Date.parse(a.recorded_at),
        end: i ? Date.parse(history[i - 1]!.recorded_at) : null,
        cause: a.details.reason || a.state!,
      })
    }
  }
  for (const a of [...history].reverse()) {
    if (a.state === 'Breakdown') failure = Date.parse(a.recorded_at)
    if (failure !== undefined && a.state === 'Testing') {
      repairs.push(Date.parse(a.recorded_at) - failure)
      failure = undefined
    }
  }
  const maintenance = legacy
    .filter((e) => e.kind === 'Maintenance')
    .sort((a, b) => b.started.localeCompare(a.started))
  const last = [
    maintenance[0]?.started.slice(0, 10),
    ...history.filter((a) => a.state === 'Testing').map((a) => day(a.recorded_at)),
  ]
    .filter(Boolean)
    .sort()
    .at(-1)
  const scheduled = maintenance[0]?.completed?.slice(0, 10)
  const serviceDue =
    scheduled &&
    history.some(
      (a) =>
        a.state === 'Testing' &&
        day(a.recorded_at) >= scheduled &&
        log.some((v) => v.ticket_id === a.ticket_id && v.details.kind === 'Preventive'),
    )
      ? undefined
      : scheduled
  const next = [tasks[0]?.details.due, serviceDue].filter(Boolean).sort()[0]
  const cost =
    legacy.reduce((n, e) => n + Number(e.cost), 0) +
    history.reduce((n, a) => n + Number(a.details.cost || 0), 0)
  const breakdowns =
    legacy.filter((e) => e.kind === 'Breakdown').length +
    history.filter((a) => a.state === 'Breakdown').length
  const active = history[0]
  const linked = tickets.find((t) => t.ticket_id === active?.ticket_id)
  const down = downtime(spans, now)
  const overdue =
    tasks.filter((t) => t.details.due && t.details.due < day(now)).length +
    Number(!!serviceDue && serviceDue < day(now))
  return {
    ...machine,
    state,
    reported,
    openBreakdown,
    log,
    history,
    tickets,
    tasks,
    last,
    next,
    cost,
    breakdowns,
    repairs,
    active,
    linked,
    down,
    overdue,
    serviceDue,
    legacy,
    isDown:
      ['Breakdown', 'Maintenance', 'Testing'].includes(state) ||
      legacy.some((e) => e.kind === 'Breakdown' && !e.completed),
  }
}
export type Row = ReturnType<typeof summarize>
export const machineRef = (id: string) =>
  id.includes('-') && id.length === 36 ? 'MC-' + id.slice(0, 8).toUpperCase() : id
export function matches(row: Row, filters: Record<string, string>) {
  return Object.entries(filters).every(([key, value]) => {
    if (!value) return true
    switch (key) {
      case 'search':
        return [row.name, row.id, machineRef(row.id), row.kind, row.location, row.category]
          .join(' ')
          .toLowerCase()
          .includes(value.trim().toLowerCase())
      case 'priority':
      case 'technician':
        return row.active?.details[key] === value || row.tasks.some((t) => t.details[key] === value)
      case 'scope':
        return value === 'Pending' ? row.tasks.length > 0 : value === 'Overdue' ? row.overdue > 0 : row.isDown
      case 'category':
      case 'location':
      case 'state':
        return row[key] === value
      default:
        return true
    }
  })
}
export function metrics(rows: Row[]) {
  const count = (s: string) => rows.filter((r) => r.state === s).length
  return {
    count,
    readiness: rows.length ? ((100 * count('Operational')) / rows.length).toFixed(1) + '%' : '—',
    current: rows.reduce((n, r) => n + r.down.current, 0),
    pending: rows.reduce((n, r) => n + r.tasks.length, 0),
    overdue: rows.reduce((n, r) => n + r.overdue, 0),
  }
}
