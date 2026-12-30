import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Plus,
  Eye,
  Pencil,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  SlidersHorizontal,
  CircleCheck,
  AlertTriangle,
  Wrench,
  Gauge,
  Factory,
  Clock3,
  ListChecks,
  CalendarClock,
  Ticket,
} from 'lucide-react'
import { useMaster } from '../lib/productionMaster'
import { MasterNavigation } from './MasterNavigation'
import { MachineCalendar } from './MachineCalendar'
import { ActionMenu } from './ActionMenu'
import { money } from '../lib/format'
import {
  machineRef,
  states,
  colors,
  day,
  stamp,
  duration,
  metrics,
  matches,
  summarize,
  pending,
  ticketSteps,
  type Machine,
  type Row,
  type Service,
  type Activity,
} from '../lib/machineOperations'
import {
  Button,
  StatCard,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  SearchBox,
  SectionTitle,
  Select,
  TableWrap,
  Pagination,
  Input,
} from './UI'
import { MachineCommand, type Command } from './MachineCommand'
import './machineOperations.css'

const records = ['Machine List', 'Maintenance', 'Breakdowns'] as const
export type MachineRecordSection = (typeof records)[number]
const views = [
  ...records,
  'Overview',
  'Machine Board',
  'Maintenance Tickets',
  'Maintenance Calendar',
  'Analytics and Reports',
] as const
type MachineView = (typeof views)[number]
function statusDuration(ms: number) {
  return ms < 86400000
    ? duration(ms)
    : Math.floor(ms / 86400000) + 'd ' + Math.floor((ms / 3600000) % 24) + 'h'
}
function Distribution({ rows }: { rows: Row[] }) {
  const { count } = metrics(rows)
  return (
    <div className="mo-distribution">
      {states.map((s) => (
        <div key={s}>
          <span>
            {s} · {count(s)}
          </span>
          <div>
            <i style={{ width: (count(s) * 100) / (rows.length || 1) + '%', background: colors[s] }} />
          </div>
        </div>
      ))}
    </div>
  )
}
function Reports({ rows, now }: { rows: Row[]; now: number }) {
  const repairs = rows.flatMap((r) => r.repairs)
  const causes = new Map<string, number>()
  const months = new Map<string, number>()
  for (const r of rows) {
    for (const [key, value] of r.down.causes) causes.set(key, (causes.get(key) || 0) + value)
    for (const a of r.log)
      if (a.ticket_status === 'Resolved') {
        const month = day(a.recorded_at).slice(0, 7)
        months.set(month, (months.get(month) || 0) + 1)
      }
  }
  const dates = [...new Set(rows.flatMap((r) => r.log.map((a) => day(a.recorded_at).slice(0, 7))))].sort()
  const trend = dates.map((month) => {
    const known = rows.map((r) => r.history.find((a) => day(a.recorded_at).slice(0, 7) <= month)?.state)
    return {
      month,
      rate: known.every(Boolean)
        ? ((100 * known.filter((s) => s === 'Operational').length) / rows.length).toFixed(1) + '%'
        : '—',
    }
  })
  return (
    <>
      <SectionTitle
        title="Status distribution"
        description="Manually reported · All recorded history for the filtered machines"
      />
      <Distribution rows={rows} />
      <TableWrap>
        <table>
          <thead>
            <tr>
              {['Machine', 'Breakdowns', 'Recorded downtime', 'Maintenance expenses'].map((s) => (
                <th key={s}>{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td>{r.breakdowns}</td>
                <td>{duration(r.down.total)}</td>
                <td>{money(r.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <div className="mo-grid">
        <Card>
          <SectionTitle title="Downtime by cause" />
          <p>
            Breakdown, maintenance and testing intervals through {stamp(now)}. Overlap goes to the earliest
            report.
          </p>
          {causes.size
            ? [...causes].map(([key, value]) => (
                <div className="mo-cause" key={key}>
                  <span>
                    {key} · {duration(value)}
                  </span>
                  <progress aria-label={key} value={value} max={Math.max(1, ...causes.values())} />
                </div>
              ))
            : 'No intervals recorded.'}
        </Card>
        <Card>
          <SectionTitle title="Mean time to repair" />
          <strong>
            {repairs.length
              ? duration(repairs.reduce((a, b) => a + b, 0) / repairs.length)
              : 'Insufficient data'}
          </strong>
          <p>
            Average from breakdown to first repair completion (testing or legacy fix). Expenses include
            service records and recorded repair costs.
          </p>
          <p>
            MTBF and time-based availability need operating hours and production schedules. These are
            unavailable.
          </p>
        </Card>
      </div>
      <SectionTitle
        title="Readiness and ticket completions"
        description="Last reported state by month with activity, for the current selection. Readiness requires a baseline for every machine. Completions count tickets resolved."
      />
      {trend.length ? (
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Operational share</th>
                <th>Resolved</th>
              </tr>
            </thead>
            <tbody>
              {trend.map((t) => (
                <tr key={t.month}>
                  <td>{t.month}</td>
                  <td>
                    {t.rate}{' '}
                    {t.rate !== '—' && (
                      <progress value={parseFloat(t.rate)} max={100} aria-label={'Readiness ' + t.month} />
                    )}
                  </td>
                  <td>{months.get(t.month) || 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <p>Insufficient history.</p>
      )}
    </>
  )
}

function groupRecords<T extends { machine_id: string }>(records: T[]) {
  const groups = new Map<string, T[]>()
  for (const record of records) {
    const group = groups.get(record.machine_id)
    if (group) group.push(record)
    else groups.set(record.machine_id, [record])
  }
  return groups
}
type Props = {
  company: string
  machines: Machine[]
  services: Service[]
  write: boolean
  admin: boolean
  profile: (m: Machine) => void
  sample?: Activity[] | undefined
  preview?: ReactNode
  children: ReactNode
  add: () => void
  onRecords?: (section: MachineRecordSection) => void
}
export function MachineOperations({
  company,
  machines,
  services,
  write,
  admin,
  profile,
  children,
  sample,
  preview,
  add,
  onRecords,
}: Props) {
  const activity = useMaster<Activity>(company, '/machine-activity', !sample)
  const [view, setView] = useState<MachineView>(onRecords ? 'Machine List' : 'Overview')
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState(false)
  const [sort, setSort] = useState('Name')
  const [table, setTable] = useState(false)
  const [page, setPage] = useState(1)
  const [command, setCommand] = useState<Command>()
  const [saved, setSaved] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000)
    return () => clearInterval(timer)
  }, [])
  const activityByMachine = groupRecords(sample ?? activity.data ?? [])
  const servicesByMachine = groupRecords(services)
  const all = machines.map((m) =>
    summarize(m, activityByMachine.get(m.id) ?? [], servicesByMachine.get(m.id) ?? [], now),
  )
  const ticketView = view === 'Maintenance Calendar' || view === 'Maintenance Tickets'
  const rows = all
    .filter((r) => matches(r, ticketView ? { ...filters, technician: '', priority: '' } : filters))
    .sort((a, b) =>
      sort === 'Name'
        ? a.name.localeCompare(b.name)
        : sort === 'Downtime'
          ? b.down.current - a.down.current
          : (b.log[0]?.recorded_at || '').localeCompare(a.log[0]?.recorded_at || ''),
    )
  const { count, readiness, current, pending: tasks, overdue } = metrics(rows)
  const overview = view === 'Overview'
  const activeFilters = Object.values(filters).filter(Boolean)
  const calendar = view === 'Maintenance Calendar'
  const registry = records.some((section) => section === view)
  const board = view === 'Machine Board'
  const lanes = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({left:false, right:false})
  useEffect(()=>{
    const panel = lanes.current
    if (!panel) return
    const update = () => {
      const left = panel.scrollLeft > 1
      const right = panel.scrollLeft + panel.clientWidth < panel.scrollWidth - 1
      setEdges(old=>old.left===left && old.right===right ? old : {left,right})
    }
    update()
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    resize?.observe(panel)
    panel.addEventListener('scroll',update)
    return ()=>{resize?.disconnect();panel.removeEventListener('scroll',update)}
  },[board,table,activity.isLoading,filters.state,rows.length])
  const scrollLane = (direction: number) => {
    const panel = lanes.current
    if (!panel) return
    const step = (panel.querySelector('section')?.offsetWidth ?? panel.clientWidth) + 12
    panel.scrollBy({ left: direction * step, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  const filter = (key: string, value: string) => {
    setFilters({ ...filters, [key]: value })
    setPage(1)
  }
  const changeView = (v: MachineView) => {
    const section = records.find((item) => item === v)
    if (section) onRecords?.(section)
    setView(v)
    setPage(1)
    setSaved(false)
  }
  function select(key: string, values: string[], label: string) {
    return (
      <Select aria-label={label} value={filters[key] || ''} onChange={(e) => filter(key, e.target.value)}>
        <option value="">All {label}</option>
        {[...new Set(values.filter(Boolean))].map((v) => (
          <option key={v}>{v}</option>
        ))}
      </Select>
    )
  }
  function actions(r: Row) {
    const viewProfile = (
      <Button size="small" variant="ghost" icon={Eye} onClick={() => profile(r)}>
        Profile
      </Button>
    )
    if (!write || r.state === 'Decommissioned') return viewProfile
    return (
      <div className="row-actions">
        <ActionMenu accessibleLabel={'Actions for ' + r.name}>
          {viewProfile}
          {r.openBreakdown && onRecords ? (
            <Button size="small" variant="ghost" icon={Wrench} onClick={() => changeView('Breakdowns')}>
              Review breakdowns
            </Button>
          ) : (
            r.state === r.reported && (
              <Button
                size="small"
                variant="ghost"
                icon={ArrowRightLeft}
                onClick={() => setCommand({ row: r, mode: 'Change status' })}
              >
                Change status
              </Button>
            )
          )}
          <Button
            size="small"
            variant="ghost"
            icon={Ticket}
            onClick={() => setCommand({ row: r, mode: 'New ticket' })}
          >
            New ticket
          </Button>
        </ActionMenu>
      </div>
    )
  }
  function machineCard(r: Row) {
    const info = r.active?.details
    const work = r.linked ?? r.tasks[0]
    const completed = r.tickets.filter((a) => !pending(a) && a.ticket_status !== 'Cancelled').length
    const critical = r.state === 'Breakdown' && info?.priority === 'Critical'
    return (
      <article className="mo-machine" key={r.id} style={{ borderTopColor: colors[r.state] }}>
        <small>
          {machineRef(r.id)} · {r.location}
        </small>
        <button className="mo-link" onClick={() => profile(r)}>
          {r.name}
        </button>
        <span>{r.category}</span>
        {(r.state === 'Unknown' || r.status !== 'Active') && <span>Registry · {r.status}</span>}
        <b className={'mo-status' + (critical ? ' mo-critical' : '')}>
          <i style={{ background: colors[r.state] }} />
          {r.state}{' '}
          {r.state === r.reported &&
            r.active &&
            '· ' + statusDuration(now - Date.parse(r.active.recorded_at))}
        </b>
        {r.openBreakdown ? (
          <span>{r.openBreakdown.description}</span>
        ) : (
          info?.reason && <span>{info.reason}</span>
        )}
        {r.overdue > 0 && <strong className="mo-overdue">{r.overdue} overdue</strong>}
        {info?.expected && <span>Expected · {stamp(info.expected)}</span>}
        {info?.requirements && <span>Check · {info.requirements}</span>}
        <span>
          {[info?.priority || work?.details.priority, work?.details.technician || info?.technician]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {r.isDown && <span>Down · {duration(r.down.current)}</span>}
        {r.tickets.length > 0 && (
          <>
            <span>
              {completed} completed · {r.tasks.length} pending
            </span>
            <progress
              aria-label="Completed work"
              value={completed}
              max={r.tickets.filter((a) => a.ticket_status !== 'Cancelled').length || 1}
            />
          </>
        )}
        <span>Next service · {r.next || '—'}</span>
        <small>Updated · {r.log[0] ? stamp(r.log[0].recorded_at) : '—'}</small>
        {actions(r)}
      </article>
    )
  }
  const kpis = [
    ['Registered', rows.length, Factory, 'blue', '', ''],
    ['Operational', count('Operational'), CircleCheck, 'green', 'state', 'Operational'],
    ['Breakdown', count('Breakdown'), AlertTriangle, 'red', 'state', 'Breakdown'],
    ['Maintenance', count('Maintenance'), Wrench, 'amber', 'state', 'Maintenance'],
    ['Readiness', readiness, Gauge, 'blue', 'state', 'Operational'],
  ] as const
  const drill = (key: string, value: string) => {
    if (key) filter(key, value)
    changeView('Machine Board')
  }
  const attention = rows
    .filter((r) => r.isDown || r.overdue)
    .sort(
      (a, b) =>
        Number(b.state === 'Breakdown') - Number(a.state === 'Breakdown') ||
        b.overdue - a.overdue ||
        b.down.current - a.down.current,
    )
  const tickets = rows.flatMap((row) =>
    row.tickets
      .filter(
        (t) =>
          (!filters.priority || t.details.priority === filters.priority) &&
          (!filters.technician || t.details.technician === filters.technician) &&
          (!filters.scope ||
            filters.scope === 'Down' ||
            (pending(t) && (filters.scope === 'Pending' || (t.details.due && t.details.due < day(now))))),
      )
      .map((a) => ({ row, a })),
  )
  const jobs = tickets
    .filter(({ a }) => !calendar || (a.details.due && a.details.due >= from && (!to || a.details.due <= to)))
    .sort((x, y) =>
      calendar
        ? (x.a.details.due || '').localeCompare(y.a.details.due || '')
        : y.a.recorded_at.localeCompare(x.a.recorded_at),
    )
  const scheduledServices = rows.filter(
    (r) =>
      !filters.priority &&
      !filters.technician &&
      r.serviceDue &&
      (filters.scope !== 'Overdue' || r.serviceDue < day(now)),
  )
  const legacy = scheduledServices.filter((r) => r.serviceDue! >= from && (!to || r.serviceDue! <= to))
  const total = board ? rows.length : jobs.length
  const start = (page - 1) * 20
  const pager = total > 20 && (
    <Pagination page={page} pages={Math.ceil(total / 20)} total={total} onChange={setPage} />
  )
  const filterButton = (
    <Button
      icon={SlidersHorizontal}
      variant="secondary"
      size="small"
      aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}
    >
      {expanded ? 'Hide filters' : 'Filters'}
      {activeFilters.length ? ' (' + activeFilters.length + ')' : ''}
    </Button>
  )
  return (
    <div className="mo">
      <header className="attendance-heading">
        <h2>Machines</h2>
        {sample && <small>Sample data · 5 machines · Read only</small>}
        <div className="row-actions">
          {preview}
          {write && (
            <Button icon={Plus} onClick={add}>
              Add New Machine
            </Button>
          )}
        </div>
      </header>
      <MasterNavigation secondary label="Machine sections" items={views} value={view} onChange={changeView} />
      {!registry && (
        <SectionTitle
          title={overview ? 'Machine summary' : view}
          description="Manual reports · Asia/Colombo"
          actions={overview && filterButton}
        />
      )}
      {saved && <p role="status">Machine activity saved.</p>}
      {registry ? (
        children
      ) : !sample && activity.isLoading ? (
        <LoadingState />
      ) : !sample && activity.error ? (
        <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />
      ) : (
        <>
          {overview && (
            <div className="mo-kpis">
              {kpis.map(([label, n, icon, tone, key, value]) => (
                <StatCard
                  key={label}
                  label={label}
                  icon={icon}
                  tone={tone}
                  value={n}
                  ariaLabel={label + ' ' + n}
                  onClick={() => drill(key, value)}
                />
              ))}
            </div>
          )}
          {(!overview || expanded || activeFilters.length > 0) && (
            <div className="mo-controls">
              <div className="toolbar">
                {(!overview || expanded) && (
                  <>
                    <SearchBox
                      value={filters.search || ''}
                      placeholder="Machine name or ID"
                      onChange={(v) => filter('search', v)}
                    />
                    {select('state', states, 'statuses')}
                  </>
                )}
                {!overview && filterButton}
                {board && (
                  <>
                    <Button variant="secondary" onClick={() => setTable(!table)}>
                      {table ? 'Board view' : 'Table view'}
                    </Button>
                    <Select
                      aria-label="Sort machines"
                      value={sort}
                      onChange={(e) => {
                        setSort(e.target.value)
                        setPage(1)
                      }}
                    >
                      <option>Name</option>
                      <option>Downtime</option>
                      <option>Recently updated</option>
                    </Select>
                  </>
                )}
                {(activeFilters.length > 0 || from || to) && (
                  <Button
                    variant="ghost"
                    size="small"
                    onClick={() => {
                      setFilters({})
                      setPage(1)
                      setFrom('')
                      setTo('')
                    }}
                  >
                    Clear filters
                  </Button>
                )}
                {activeFilters.length > 0 && <small>{activeFilters.join(' · ')}</small>}
              </div>
              {expanded && (
                <div className="mo-filters">
                  {select(
                    'category',
                    all.map((r) => r.category),
                    'categories',
                  )}
                  {select(
                    'location',
                    all.map((r) => r.location),
                    'locations',
                  )}

                  {select('priority', ['Low', 'Normal', 'High', 'Critical'], 'priorities')}
                  {select(
                    'technician',
                    all.flatMap((r) => [
                      r.active?.details.technician || '',
                      ...(ticketView ? r.tickets : r.tasks).map((t) => t.details.technician || ''),
                    ]),
                    'technicians',
                  )}
                  {select('scope', ['Down', 'Pending', 'Overdue'], 'work')}
                </div>
              )}
            </div>
          )}
          {!rows.length ? (
            <EmptyState
              message={
                all.length
                  ? 'Clear the filters to see all machines.'
                  : 'Register a machine to start tracking maintenance.'
              }
              title={all.length ? 'No matching machines' : 'No machines yet'}
            />
          ) : view === 'Overview' ? (
            <>
              <Card className="mo-summary">
                <SectionTitle
                  title="Status distribution"
                  description="Readiness is the share of selected machines marked Operational."
                />
                <div className="mo-bar" aria-hidden="true">
                  {states.map((state) => (
                    <i
                      key={state}
                      style={{ background: colors[state], width: (100 * count(state)) / rows.length + '%' }}
                    />
                  ))}
                </div>
                <div className="mo-legend">
                  {states
                    .filter((state, i) => i < 5 || count(state) > 0)
                    .map((state) => (
                      <button
                        key={state}
                        aria-label={count(state) + ' machines · ' + state}
                        className="mo-status"
                        onClick={() => drill('state', state)}
                      >
                        <i style={{ background: colors[state] }} />
                        {state} <strong>{count(state)}</strong>
                      </button>
                    ))}
                </div>
                <div className="mo-work">
                  <button onClick={() => drill('scope', 'Down')}>
                    <Clock3 size={17} />
                    Current downtime <strong>{duration(current)}</strong>
                  </button>
                  <button onClick={() => drill('scope', 'Pending')}>
                    <ListChecks size={17} />
                    Pending tasks <strong>{tasks}</strong>
                  </button>
                  <button onClick={() => drill('scope', 'Overdue')}>
                    <CalendarClock size={17} />
                    Overdue <strong>{overdue}</strong>
                  </button>
                </div>
              </Card>
              <SectionTitle
                title={'Needs attention (' + attention.length + ')'}
                actions={
                  <Button variant="secondary" size="small" onClick={() => changeView('Machine Board')}>
                    Open board
                  </Button>
                }
              />
              {attention.length ? (
                <div className="mo-grid">{attention.map(machineCard)}</div>
              ) : (
                <Card>No active outages or overdue maintenance.</Card>
              )}
            </>
          ) : board ? (
            <>
              {table ? (
                <>
                  <TableWrap>
                    <table>
                      <thead>
                        <tr>
                          <th>Machine</th>
                          <th>Location</th>
                          <th>Status</th>
                          <th>Next service</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.slice(start, start + 20).map((r) => (
                          <tr key={r.id}>
                            <td>
                              {r.name}
                              <small className="table-subtext">{machineRef(r.id)}</small>
                            </td>
                            <td>{r.location}</td>
                            <td>
                              <span className="mo-status">
                                <i style={{ background: colors[r.state] }} />
                                {r.state}
                              </span>
                            </td>
                            <td>{r.next || '—'}</td>
                            <td>{actions(r)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  {pager}
                </>
              ) : (
                <div className="mo-board-shell">
                  <div className="mo-board-nav">
                    <strong>{rows.length} machines</strong>
                    <Button size="small" variant="secondary" aria-label="Previous status column" disabled={!edges.left} onClick={()=>scrollLane(-1)}><ChevronLeft size={18}/></Button>
                    <Button size="small" variant="secondary" aria-label="Next status column" disabled={!edges.right} onClick={()=>scrollLane(1)}><ChevronRight size={18}/></Button>
                  </div>
                <div className="mo-board" role="region" aria-label="Machine status columns" ref={lanes} tabIndex={0}>
                  {states
                    .filter((s, i) => (filters.state ? s === filters.state : i < 5 || count(s)))
                    .map((s) => (
                      <section key={s} style={{ borderTopColor: colors[s] }}>
                        <h3>
                          {s === 'Testing' ? 'Testing / Quality Check' : s === 'Idle' ? 'Idle / Standby' : s}{' '}
                          · {count(s)}
                        </h3>
                        {count(s) ? (
                          rows.filter((r) => r.state === s).map(machineCard)
                        ) : (
                          <small>No machines</small>
                        )}
                      </section>
                    ))}
                </div>
                </div>
              )}
            </>
          ) : view === 'Analytics and Reports' ? (
            <Card className="mo-report">
              <Reports rows={rows} now={now} />
            </Card>
          ) : (
            <>
              <div className="toolbar mo-date-range">
                {calendar && (
                  <>
                    <Input
                      aria-label="From date"
                      type="date"
                      value={from}
                      onChange={(e) => {
                        setFrom(e.target.value)
                        setPage(1)
                      }}
                    />
                    <Input
                      aria-label="To date"
                      type="date"
                      value={to}
                      onChange={(e) => {
                        setTo(e.target.value)
                        setPage(1)
                      }}
                    />
                  </>
                )}
                {write && (
                  <Select
                    aria-label="Create ticket for machine"
                    value=""
                    onChange={(e) =>
                      setCommand({ row: rows.find((r) => r.id === e.target.value)!, mode: 'New ticket' })
                    }
                  >
                    <option disabled value="">
                      New ticket for…
                    </option>
                    {rows
                      .filter((r) => r.state !== 'Decommissioned')
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                  </Select>
                )}
              </div>
              {calendar && (
                <MachineCalendar
                  dates={[
                    ...tickets.map((t) => t.a.details.due),
                    ...scheduledServices.map((r) => r.serviceDue),
                  ]}
                  today={day(now)}
                  from={from}
                  to={to}
                  select={(d) => {
                    setPage(1)
                    setFrom(d)
                    setTo(d)
                  }}
                />
              )}
              <Card className="mo-jobs">
                {jobs.length ? (
                  <TableWrap>
                    <table>
                      <thead>
                        <tr>
                          <th>Schedule</th>
                          <th>Machine / work</th>
                          <th>Priority / technician</th>
                          <th>Workflow</th>
                          <th>Last update</th>
                        </tr>
                      </thead>
                      <tbody>
                        {jobs.slice(start, start + 20).map(({ row, a }) => (
                          <tr key={a.id}>
                            <td>
                              {a.details.due || 'Unscheduled'}
                              <span className="table-subtext">
                                {!pending(a)
                                  ? a.ticket_status === 'Cancelled'
                                    ? 'Cancelled'
                                    : 'Completed'
                                  : a.details.due
                                    ? a.details.due < day(now)
                                      ? 'Overdue'
                                      : 'Upcoming'
                                    : ''}
                                {a.details.repeat ? ' · Every ' + a.details.repeat + ' days' : ''}
                              </span>
                            </td>
                            <td>
                              <Button size="small" variant="ghost" icon={Eye} onClick={() => profile(row)}>
                                {row.name}
                              </Button>
                              <span className="table-subtext">
                                {a.details.kind} · {a.details.title}
                              </span>
                            </td>
                            <td>
                              {a.details.priority} · {a.details.technician || 'Unassigned'}
                            </td>
                            <td>
                              {a.ticket_status}{' '}
                              {write && ticketSteps[a.ticket_status!] && row.state !== 'Decommissioned' && (
                                <Button
                                  size="small"
                                  variant="ghost"
                                  icon={Pencil}
                                  onClick={() => setCommand({ row, ticket: a, mode: 'Update ticket' })}
                                >
                                  Update ticket
                                </Button>
                              )}
                            </td>
                            <td>
                              {stamp(a.recorded_at)}
                              <span className="table-subtext">{a.details.note}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                ) : calendar && legacy.length ? null : (
                  <EmptyState
                    message={
                      calendar
                        ? 'Choose another date range or schedule a ticket.'
                        : 'Create a ticket using the machine selector.'
                    }
                  />
                )}
                {pager}
                {calendar &&
                  legacy.map((r) => (
                    <p key={r.id}>
                      {r.serviceDue} · {r.name} · Registry service ·{' '}
                      {r.serviceDue! < day(now) ? 'Overdue' : 'Upcoming'}
                    </p>
                  ))}
              </Card>
            </>
          )}
        </>
      )}
      {command && (
        <MachineCommand
          command={command}
          admin={admin}
          company={company}
          close={(success) => {
            setCommand(undefined)
            setSaved(success)
            setNow(Date.now())
          }}
        />
      )}
    </div>
  )
}
