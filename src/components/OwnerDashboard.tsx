import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import {
  ArrowUpRight,
  Banknote,
  Boxes,
  ClipboardList,
  Factory,
  PackageCheck,
  Printer,
  RefreshCw,
  ShieldCheck,
  Truck,
  Users,
  WalletCards,
  Wrench,
} from 'lucide-react'
import { api } from '../lib/api'
import { localIsoDate, money, quantity, shortDate, titleCase } from '../lib/format'
import { buildPlan, canSeeOwner, sum, type OwnerData } from '../lib/ownerPlan'
import { getCompanyPortal } from '../lib/companyPortal'
import type { DashboardSummary } from '../types/api'
import { useAppContext } from '../layout/AppShell'
import { MaterialFlow } from './MaterialFlow'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  PageHeader,
  SearchBox,
  SectionTitle,
  Select,
  StatCard,
  TableWrap,
  Tabs,
} from './UI'
import './owner.css'

type Panel = 'plan' | 'orders' | 'materials' | 'output' | 'equipment' | 'business'
type Filter = 'active' | 'all' | 'short' | 'qc' | 'pack' | 'review' | 'minimum'
const panels = [
  { value: 'plan' as const, label: 'Work plan', icon: ClipboardList },
  { value: 'orders' as const, label: 'Orders', icon: Truck },
  { value: 'materials' as const, label: 'Materials', icon: Boxes },
  { value: 'output' as const, label: 'Output & QC', icon: Factory },
  { value: 'equipment' as const, label: 'Machines', icon: Wrench },
  { value: 'business' as const, label: 'Finance & staff', icon: WalletCards },
]
const countLabel = (count: number, label: string) => quantity(count) + ' ' + label + (count === 1 ? '' : 's')
const kg = (n: number) => quantity(n, 6) + ' kg'
function dateBack(date: string, days: number) {
  const d = new Date(date + 'T00:00Z')
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}
function Header({ items }: { items: string[] }) {
  return (
    <thead>
      <tr>
        {items.map((h) => (
          <th key={h}>{h}</th>
        ))}
      </tr>
    </thead>
  )
}
function Bar({ value, max }: { value: number; max: number }) {
  return (
    <div className="owner-bar" aria-hidden="true">
      <i style={{ width: (max ? Math.min(value / max, 1) * 100 : 0) + '%' }} />
    </div>
  )
}

export function OwnerDashboard() {
  const { me, basePath, year } = useAppContext()
  const company = me.active_company_id
  const [tab, switchTab] = useState<Panel>('plan')
  const [filter, setFilter] = useState<Filter>('active')
  const [search, setSearch] = useState('')
  const [material, setMaterial] = useState('')
  const [store, setStore] = useState('')
  const [range, setRange] = useState('7')
  const today = localIsoDate()
  const [start, setStart] = useState(dateBack(today, 6))
  const [end, setEnd] = useState(today)
  const from = range === 'custom' ? start : dateBack(today, Number(range) - 1)
  const to = range === 'custom' ? end : today
  const valid = !!from && !!to && from <= to && to <= today && from >= dateBack(to, 365)
  const query = useQuery({
    queryKey: ['dashboard', company, 'owner', from, to],
    enabled: valid,
    staleTime: 30000,
    refetchOnMount: true,
    refetchInterval: 60000,
    queryFn: async ({ signal }) => {
      const snapshot = await api.get<OwnerData>(
        '/dashboard/owner',
        { from_date: from, to_date: to },
        signal,
        company,
      )
      if (snapshot.company !== company) throw new Error('Company changed. Reload the dashboard.')
      return snapshot
    },
  })
  const finance = useQuery({
    queryKey: ['dashboard', company, year],
    queryFn: ({ signal }) => api.get<DashboardSummary>('/dashboard', { year }, signal, company),
    enabled: tab === 'business',
    staleTime: 30000,
    refetchOnMount: true,
    refetchInterval: 60000,
  })
  const data = query.data
  function go(t: Panel, f: Filter = 'active') {
    switchTab(t)
    setFilter(f)
    setSearch('')
    setStore('')
    setMaterial('')
  }
  const link = (path: string, label: string) => (
    <Link className="owner-link no-print" to={basePath + path}>
      {label}
      <ArrowUpRight size={15} />
    </Link>
  )
  const activity = tab === 'output' || tab === 'equipment'
  const controls = (
    <>
      <PageHeader
        eyebrow={me.active_company_name + ' · Operations'}
        title="Owner dashboard"
        description={
          data
            ? 'Snapshot ' +
              shortDate(data.today) +
              ' · ' +
              new Date(data.generated).toLocaleTimeString('en-GB', {
                timeZone: 'Asia/Colombo',
                hour: '2-digit',
                minute: '2-digit',
              }) +
              ' Sri Lanka · Refreshes every minute'
            : 'Current orders, stock and production'
        }
        actions={
          <div className="row-actions no-print">
            {(me.companies ?? [])
              .filter((c) => canSeeOwner(c.permission_codes))
              .map((c) => {
                const portal = getCompanyPortal(c.code)
                return (
                  portal && (
                    <Link
                      reloadDocument
                      className="owner-company"
                      aria-current={company === c.company_id ? 'page' : undefined}
                      key={c.company_id}
                      to={'/' + portal.routeCode + '/dashboard?view=owner'}
                    >
                      {c.code}
                    </Link>
                  )
                )
              })}
            <Button
              variant="secondary"
              icon={RefreshCw}
              loading={query.isFetching || finance.isFetching}
              disabled={!valid}
              onClick={() => {
                void query.refetch()
                if (tab === 'business') void finance.refetch()
              }}
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              icon={Printer}
              disabled={!data || query.isError}
              onClick={() => window.print()}
            >
              Print
            </Button>
          </div>
        }
      />
      {(activity || !valid) && (
        <div className="owner-range">
          <b>Posted activity</b>
          <Select aria-label="Activity period" value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="1">Today</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="custom">Custom dates</option>
          </Select>
          {range === 'custom' && (
            <>
              <Input
                aria-label="From date"
                type="date"
                max={to}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
              <Input
                aria-label="To date"
                type="date"
                min={start}
                max={today}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </>
          )}
          {valid ? (
            <small>
              {shortDate(from)} – {shortDate(to)} · Stock, demand and machine status remain current.
            </small>
          ) : (
            <span role="alert">Select up to 366 days ending today or earlier.</span>
          )}
        </div>
      )}
    </>
  )
  if (!valid || !data || query.isError)
    return (
      <div className="page-stack owner">
        {controls}
        {query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          valid && <LoadingState label="Checking stock and open commitments…" />
        )}
      </div>
    )
  const plan = buildPlan(data)
  const { rows, waiting, short, review, toPack, repairs, low } = plan
  const matches = (...names: string[]) => names.join(' ').toLowerCase().includes(search.trim().toLowerCase())
  const products = rows.filter((p) => matches(p.name, p.sku, ...p.orders.map((o) => o.no + ' ' + o.customer)))
  const view = products.filter(
    (p) =>
      filter === 'all' ||
      (filter === 'active' && (p.demand || p.waiting || p.review || p.replenish)) ||
      (filter === 'short' && p.shortage && !p.review) ||
      (filter === 'pack' && p.pack && !p.review) ||
      (filter === 'qc' && p.waiting) ||
      (filter === 'review' && p.review) ||
      (filter === 'minimum' && p.replenish > 0),
  )
  const searchBox = (
    <SearchBox
      label="Filter dashboard"
      placeholder={
        tab === 'materials'
          ? 'Material or store'
          : tab === 'equipment'
            ? 'Machine or location'
            : 'Product, SKU, customer or order'
      }
      value={search}
      onChange={setSearch}
    />
  )
  const orders = rows
    .flatMap((p) =>
      p.orders
        .filter((o) => matches(o.no, o.customer, p.name, p.sku))
        .map((o) => ({ ...o, name: p.name, id: p.id })),
    )
    .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'))
  const produced = sum(rows, (p) => p.produced),
    passed = sum(rows, (p) => p.passed),
    damaged = sum(rows, (p) => p.damaged)
  const materials = data.materials
    .filter(
      (s) =>
        (!material || s.rm_id === material) &&
        (!store || s.store === store) &&
        matches(s.rm_type, s.store, s.detail ?? ''),
    )
    .sort((a, b) => Number(b.qty < b.minimum) - Number(a.qty < a.minimum))
  const repairIds = new Set(repairs.map((m) => m.id))
  const machines = data.machines
    .filter((m) => matches(m.name, m.location, m.category, m.state ?? '', m.status))
    .sort((a, b) => Number(repairIds.has(b.id)) - Number(repairIds.has(a.id)))
  const peak = Math.max(1, ...data.daily.map((d) => d.output))
  const buffers = rows.filter((p) => p.replenish > 0)
  const titles = {
    plan: 'Production priorities',
    orders: 'Open order lines',
    materials: 'Material balances',
    output: 'Posted output',
    equipment: 'Machine activity',
    business: 'Business position',
  }
  return (
    <div className="page-stack owner print-area">
      {controls}
      {query.isPaused && (
        <div role="alert">Offline · This snapshot may be out of date. Refresh before scheduling work.</div>
      )}
      <div className="stats-grid stats-grid--four">
        <StatCard
          label="Open commitments"
          icon={Truck}
          value={quantity(plan.demand) + ' units'}
          hint={countLabel(plan.confirmed, 'order') + ' · ' + plan.overdue + ' overdue'}
          tone={plan.overdue ? 'red' : 'blue'}
          onClick={() => go('orders')}
        />
        <StatCard
          label="Stock shortfall"
          icon={Factory}
          tone={short || review ? 'amber' : 'green'}
          value={quantity(short) + ' units'}
          hint={review ? 'Verified products only' : quantity(plan.afterQC) + ' if all pending QC passes'}
          onClick={() => go('plan', 'short')}
        />
        <StatCard
          label="Awaiting QC"
          icon={ShieldCheck}
          tone="purple"
          value={quantity(waiting) + ' units'}
          hint={countLabel(rows.filter((p) => p.waiting).length, 'product') + ' to inspect'}
          onClick={() => go('plan', 'qc')}
        />
        <StatCard
          label="Pack for orders"
          icon={PackageCheck}
          tone="green"
          value={quantity(toPack) + ' units'}
          hint={quantity(sum(rows, (p) => p.packed)) + ' packed across all stock'}
          onClick={() => go('plan', 'pack')}
        />
      </div>
      {review +
        waiting +
        toPack +
        plan.pending +
        plan.overdue +
        low.length +
        buffers.length +
        repairs.length >
        0 && (
        <div className="owner-alerts">
          <b>Next actions</b>
          {review > 0 && (
            <button className="attention" onClick={() => go('plan', 'review')}>
              Verify {countLabel(review, 'product')} · excluded from shortfall
            </button>
          )}
          {waiting > 0 && link('/production?tab=qc', 'Inspect ' + quantity(waiting))}
          {toPack > 0 && link('/inventory?tab=packing', 'Pack ' + quantity(toPack))}
          {plan.pending > 0 &&
            link('/sales?tab=orders', 'Review ' + countLabel(plan.pending, 'pending order'))}
          {plan.overdue > 0 && (
            <button className="attention" onClick={() => go('orders')}>
              {countLabel(plan.overdue, 'overdue order')}
            </button>
          )}
          {low.length > 0 && (
            <button onClick={() => go('materials')}>
              {countLabel(low.length, 'material')} below minimum
            </button>
          )}
          {buffers.length > 0 && (
            <button onClick={() => go('plan', 'minimum')}>
              {countLabel(buffers.length, 'stock target')} at risk
            </button>
          )}
          {repairs.length > 0 && (
            <button onClick={() => go('equipment')}>
              {countLabel(repairs.length, 'machine')} under repair
            </button>
          )}
        </div>
      )}
      <Tabs ariaLabel="Owner sections" items={panels} value={tab} onChange={(t) => go(t)} />
      {tab === 'plan' && (
        <>
          <Card className="owner-section">
            <SectionTitle
              title={titles.plan}
              description="Confirmed demand by earliest due date. Reserved stock is included once. Expand a product to see the orders."
              actions={link('/production?tab=runs', 'Production runs')}
            />
            <div className="owner-stock">
              {[
                ['Finished stock', sum(rows, (p) => p.total)],
                ['Packed', sum(rows, (p) => p.packed)],
                ['Reserved within packed', sum(rows, (p) => p.reserved)],
                ['Unpacked', sum(rows, (p) => p.unpacked)],
                ['Unclassified', sum(rows, (p) => p.unclassified)],
              ].map(([k, n]) => (
                <div key={k}>
                  <small>{k}</small>
                  <strong>{quantity(n)}</strong>
                </div>
              ))}
            </div>
            <div className="toolbar no-print">
              {searchBox}
              <Select
                aria-label="Planning filter"
                value={filter}
                onChange={(e) => setFilter(e.target.value as Filter)}
              >
                <option value="active">Needs attention</option>
                <option value="all">All products</option>
                <option value="short">Stock shortfall</option>
                <option value="pack">Pack next</option>
                <option value="qc">Awaiting QC</option>
                <option value="review">Verify first</option>
                <option value="minimum">Stock targets at risk</option>
              </Select>
            </div>
            {view.length ? (
              <div className="plan-list">
                {view.map((p) => (
                  <details key={p.id} className="plan-product">
                    <summary>
                      <div>
                        <b>{p.name}</b>
                        <small>
                          {p.sku} · {countLabel(p.committed.length, 'order')}{' '}
                          {p.due ? '· Due ' + shortDate(p.due) : ''}
                        </small>
                        <Bar value={Math.min(p.total, p.demand)} max={p.demand} />
                      </div>
                      <div>
                        <small>Demand</small>
                        <b>{quantity(p.demand)}</b>
                      </div>
                      <div>
                        <small>Packed</small>
                        <b>{quantity(p.packed)}</b>
                      </div>
                      <div>
                        <small>Unpacked</small>
                        <b>{quantity(p.unpacked)}</b>
                      </div>
                      <div>
                        <small>In QC</small>
                        <b>{quantity(p.waiting)}</b>
                      </div>
                      <div>
                        <small>Short now</small>
                        <b>{p.review ? '—' : quantity(p.shortage)}</b>
                      </div>
                      <div className="owner-next">
                        <Badge tone={p.review || p.overdue ? 'danger' : p.shortage ? 'warning' : 'success'}>
                          {p.review
                            ? 'Verify records'
                            : !p.active
                              ? 'Inactive product'
                              : p.afterQC
                                ? 'Make at least ' + quantity(p.afterQC)
                                : p.shortage
                                  ? 'Check QC first'
                                  : p.pack
                                    ? 'Pack ' + quantity(p.pack)
                                    : p.demand
                                      ? 'Ready to dispatch'
                                      : p.waiting
                                        ? 'Inspect stock'
                                        : p.replenish
                                          ? 'Review target'
                                          : p.total
                                            ? 'In stock'
                                            : 'No stock'}
                        </Badge>
                        <small>{p.overdue ? 'Overdue · ' : ''}Details</small>
                      </div>
                    </summary>
                    <div className="plan-detail">
                      <p>
                        {quantity(p.total)} in stock · {quantity(p.reserved)} reserved ·{' '}
                        {quantity(p.unclassified)} unclassified · Target {quantity(p.minimum)} · Buffer gap
                        after orders {quantity(p.replenish)}
                      </p>
                      {p.review ? (
                        <p>Check opening stock, reservations and previous deliveries before planning.</p>
                      ) : (
                        <p>
                          Pack {quantity(p.pack)} for committed orders. If all {quantity(p.waiting)} pending
                          units pass inspection, the remaining production need is {quantity(p.afterQC)} units.
                          Recheck after QC.
                        </p>
                      )}
                      {p.orders.map((o) => (
                        <div key={o.no}>
                          {link('/sales?tab=orders&order_no=' + encodeURIComponent(o.no), o.no)} {o.customer}{' '}
                          · {quantity(o.units)} units · {titleCase(o.status)} ·{' '}
                          {o.due ? shortDate(o.due) : 'No due date'}
                        </div>
                      ))}
                      <div className="row-actions">
                        {link('/inventory?tab=packing', 'Packing & counts')}
                        {link('/sales?tab=shortages', 'Order shortages')}
                        {p.waiting > 0 && link('/production?tab=qc', 'QC queue')}
                      </div>
                    </div>
                  </details>
                ))}
              </div>
            ) : (
              <EmptyState message="No products match this view." />
            )}
            <small>
              Shortfall covers confirmed, in-progress and ready orders. The production estimate assumes every
              pending QC unit passes. Minimum stock targets are shown separately. No work is posted
              automatically.
            </small>
          </Card>
        </>
      )}
      {tab === 'orders' && (
        <Card className="owner-section">
          <SectionTitle
            title={titles.orders}
            description={
              countLabel(plan.pending, 'pending order') +
              ' excluded from commitments · ' +
              money(sum(plan.orders, (o) => o.units * o.price)) +
              ' remaining order value'
            }
            actions={link('/sales?tab=orders', 'Sales orders')}
          />
          {searchBox}
          <TableWrap>
            <table>
              <Header items={['Due', 'Order', 'Customer', 'Product', 'Remaining', 'Reserved', 'Stage']} />
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id + o.no}>
                    <td>
                      {o.due && o.due < data.today ? (
                        <Badge tone="danger">{shortDate(o.due)}</Badge>
                      ) : (
                        shortDate(o.due)
                      )}
                    </td>
                    <td>{link('/sales?tab=orders&order_no=' + encodeURIComponent(o.no), o.no)}</td>
                    <td>{o.customer}</td>
                    <td>{o.name}</td>
                    <td>{quantity(o.units)}</td>
                    <td>{quantity(o.reserved)}</td>
                    <td>
                      {titleCase(o.status)}
                      {!o.reviewed ? ' · Review' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {!orders.length && <EmptyState message="No open order lines." />}
        </Card>
      )}
      {tab === 'materials' && (
        <>
          <MaterialFlow
            stock={data.materials}
            active={data.staged}
            onSelect={(v) => {
              setStore(v)
              setSearch('')
            }}
            onMaterial={(v) => {
              setMaterial(v)
              setStore('')
            }}
          />
          <Card className="owner-section">
            <SectionTitle
              title={titles.materials}
              description="Owned quantities only. Low stock uses the configured inventory minimum."
              actions={link('/inventory', 'Inventory')}
            />
            <div className="toolbar">
              {searchBox}
              {store && (
                <Button variant="secondary" onClick={() => setStore('')}>
                  {store} ×
                </Button>
              )}
            </div>
            <TableWrap>
              <table>
                <Header
                  items={['Material', 'Store', 'Category / route', 'On hand', 'Minimum', 'Below target']}
                />
                <tbody>
                  {materials.map((s) => (
                    <tr key={s.id}>
                      <td>{s.rm_type}</td>
                      <td>{s.store}</td>
                      <td>{s.detail || '—'}</td>
                      <td>{kg(s.qty)}</td>
                      <td>{s.minimum ? kg(s.minimum) : '—'}</td>
                      <td>
                        {s.minimum > s.qty ? <Badge tone="danger">{kg(s.minimum - s.qty)}</Badge> : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
            {!materials.length && <EmptyState message="No matching materials." />}
            <div className="row-actions">
              {link('/production?tab=purchases', 'Bulk purchases')}
              {link('/production?tab=conversions', 'Conversions')}
              {link('/production?tab=stores', 'Store history')}
            </div>
          </Card>
        </>
      )}
      {tab === 'output' && (
        <>
          <Card className="owner-section">
            <SectionTitle
              title={titles.output}
              description={
                kg(sum(rows, (p) => p.input)) +
                ' used · ' +
                quantity(produced) +
                ' units made · ' +
                quantity(sum(rows, (p) => p.sold)) +
                ' units invoiced · ' +
                (passed + damaged
                  ? quantity((100 * damaged) / (passed + damaged), 1) + '% damaged among inspected units'
                  : 'No inspections')
              }
              actions={link('/production?tab=qc', 'Quality control')}
            />
            {!!data.daily.length && (
              <div className="owner-series">
                {data.daily.map((d) => (
                  <div key={d.day}>
                    <small>{shortDate(d.day)}</small>
                    <Bar value={d.output} max={peak} />
                    <b>{quantity(d.output)} units</b>
                    <small>{kg(d.input)}</small>
                  </div>
                ))}
              </div>
            )}
            {searchBox}
            <TableWrap>
              <table>
                <Header
                  items={['Product', 'Input', 'Made', 'Passed', 'Damaged', 'Invoiced', 'Pending QC now']}
                />
                <tbody>
                  {products
                    .filter((p) => p.input || p.produced || p.passed || p.damaged || p.sold || p.waiting)
                    .map((p) => (
                      <tr key={p.id}>
                        <td>{p.name}</td>
                        <td>{kg(p.input)}</td>
                        <td>{quantity(p.produced)}</td>
                        <td>{quantity(p.passed)}</td>
                        <td>{quantity(p.damaged)}</td>
                        <td>{quantity(p.sold)}</td>
                        <td>
                          {quantity(p.waiting)}
                          {p.oldest_qc && (
                            <small className="table-subtext">Since {shortDate(p.oldest_qc)}</small>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </TableWrap>
            <small>
              QC follows the inspection date and may include earlier runs. The chart shows days with posted
              runs.
            </small>
          </Card>
          <Card className="owner-section">
            <SectionTitle
              title="Conversion yield"
              description="Each stage processes its own input. The same material can pass through several stages."
              actions={link('/production?tab=conversions', 'Conversions')}
            />
            {data.processes.length ? (
              <TableWrap>
                <table>
                  <Header items={['Process', 'Batches', 'Input', 'Output', 'Loss', 'Yield']} />
                  <tbody>
                    {data.processes.map((p) => (
                      <tr key={p.process}>
                        <td>{p.process}</td>
                        <td>{p.batches}</td>
                        <td>{kg(p.input)}</td>
                        <td>{kg(p.output)}</td>
                        <td>{kg(p.loss)}</td>
                        <td>{p.input ? quantity((100 * p.output) / p.input, 1) + '%' : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            ) : (
              <EmptyState message="No posted conversions in this period." />
            )}
          </Card>
        </>
      )}
      {tab === 'equipment' && (
        <Card className="owner-section">
          <SectionTitle
            title={titles.equipment}
            description="Board status is current. Batch totals reflect posted work for the chosen dates."
            actions={link('/production?tab=machines', 'Machine board')}
          />
          {searchBox}
          <TableWrap>
            <table>
              <Header
                items={['Machine', 'Status', 'Category', 'Batches', 'Input', 'Output', 'Last run in period']}
              />
              <tbody>
                {machines.map((m) => (
                  <tr key={m.id + (m.activity ?? '')}>
                    <td>
                      {m.name}
                      <small className="table-subtext">{m.location}</small>
                    </td>
                    <td>
                      <Badge
                        tone={
                          m.status === 'Under Repair'
                            ? 'danger'
                            : m.status === 'Inactive' || m.state === 'Idle'
                              ? 'neutral'
                              : 'success'
                        }
                      >
                        {m.state && m.state !== 'Operational' ? m.state : m.status}
                      </Badge>
                    </td>
                    <td>{m.activity ?? m.category}</td>
                    <td>{m.batches ?? 0}</td>
                    <td>{kg(m.input ?? 0)}</td>
                    <td>
                      {m.activity === 'Conversion'
                        ? kg(m.output ?? 0)
                        : m.activity
                          ? quantity(m.output) + ' units'
                          : '—'}
                    </td>
                    <td>{shortDate(m.last_used)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {!machines.length && <EmptyState message="No matching machines." />}
        </Card>
      )}
      {tab === 'business' &&
        (finance.isError ? (
          <ErrorState error={finance.error} />
        ) : finance.data ? (
          <Business data={finance.data} />
        ) : (
          <LoadingState />
        ))}
    </div>
  )
}

function Business({ data }: { data: DashboardSummary }) {
  const { finance: f, workforce: w } = data
  return (
    <Card className="owner-section">
      <SectionTitle
        title="Finance & staff"
        description={
          'Fiscal ' +
          data.year +
          ' · Revenue and net result use the fiscal year. Balances and unclaimed work are current.'
        }
      />
      <div className="stats-grid stats-grid--four">
        <StatCard label="Revenue" value={money(f.revenue)} icon={Banknote} />
        <StatCard
          label="Net result"
          value={money(Number(f.revenue) - Number(f.cogs) - Number(f.expenses))}
          icon={WalletCards}
          tone="green"
        />
        <StatCard label="Receivables" value={money(f.receivables)} icon={Truck} tone="amber" />
        <StatCard label="Payables" value={money(f.payables)} icon={WalletCards} tone="purple" />
      </div>
      <dl className="metric-list">
        <div>
          <dt>Cash & bank</dt>
          <dd>{money(f.cash_bank)}</dd>
        </div>
        <div>
          <dt>
            <Users size={15} />
            Active employees
          </dt>
          <dd>{quantity(w.active_employees)}</dd>
        </div>
        <div>
          <dt>Open daily wages</dt>
          <dd>{money(w.open_daily_wages)}</dd>
        </div>
        <div>
          <dt>Open piecework</dt>
          <dd>{money(w.open_piecework)}</dd>
        </div>
      </dl>
    </Card>
  )
}
