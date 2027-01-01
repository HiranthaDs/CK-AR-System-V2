import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { SearchSelect } from './SearchSelect'
import { FactoryForm, type Store, type Inspection } from './Factory'
import { Review, TransactionDialog } from './TransactionDialog'
import { useFactory } from '../lib/productionMaster'
import { Button, TableWrap } from './UI'
import { useState } from 'react'
import {
  Boxes,
  Check,
  Package,
  AlertCircle,
  RotateCcw,
  Layers,
  Filter,
  Scissors,
  Cog,
  GitBranch,
  Droplets,
  Wind,
  Flame,
  Factory,
  ClipboardCheck,
  Truck,
  ArrowRight,
  ArrowDown,
  type LucideIcon,
} from 'lucide-react'
import { useMaster } from '../lib/productionMaster'
import { quantity, shortDate, titleCase } from '../lib/format'
import type { Product, Line } from './Fulfilment'
import './productionCenter.css'

type Machine = { status: string; operational_state?: string }
export type CenterTarget =
  | 'Sorting'
  | 'Shredder'
  | 'Crusher'
  | 'Washing'
  | 'Dryer'
  | 'Hopper Dryer'
  | 'Pellet'
  | 'stores'
  | 'qc'
  | 'machines'
  | 'run'
  | 'packing'
  | 'orders'
  | 'shortages'
  | 'Damaged'
  | 'pellets'
export function ProductionCenter({
  company,
  permissions,
  open,
  output,
  staged,
}: {
  company: string
  permissions: string[]
  open: (target: CenterTarget, source?: string, rm?: string) => void
  output: number | undefined
  staged: boolean | undefined
}) {
  const labels = useFactory(company)
  const [quick, setQuick] = useState<{ target: CenterTarget | 'pellet_pack'; source: string }>()
  const launch = (target: CenterTarget | 'pellet_pack', source = '') => setQuick({ target, source })
  const close = () => setQuick(undefined)
  const write = (area: string) =>
    permissions.includes('system.admin') || permissions.includes(area + '.write')
  const [rm, setRm] = useState('')
  const can = (module: string) =>
    permissions.includes('system.admin') || permissions.includes(module + '.read')
  const activity = useQuery({
    queryKey: ['master', company, '/factory/events', 'recent'],
    queryFn: ({ signal }) =>
      api.list<{ id: string; process: string; work_date: string; input_qty: number; output_qty: number }>(
        '/factory/events',
        { page: 1, page_size: 5 },
        signal,
      ),
  })
  const stock = useMaster<Store>(company, '/factory/stores')
  const checks = useMaster<Inspection>(company, '/factory/qc', can('production'))
  const products = useMaster<Product>(company, '/inventory/packing', can('inventory'))
  const lines = useMaster<Line>(company, '/customer-order-shortages', can('sales'))
  const machines = useMaster<Machine>(company, '/machines', can('production'))
  const kg = (stores: string[], filter = '') =>
    stock.data?.reduce(
      (n, s) => n + (stores.includes(s.store) && (!filter || filter === s.rm_id) ? Number(s.qty) : 0),
      0,
    )
  const bulk = kg(['Bulk RM'])
  const pending = checks.data?.reduce((n, r) => n + Number(r.pending), 0)
  const loose = products.data?.reduce((n, r) => n + (r.verified ? Number(r.unpacked) : 0), 0)
  const ready = products.data?.reduce((n, r) => n + (r.verified ? Number(r.ready) : 0), 0)
  const missing = lines.data?.reduce(
    (n, r) =>
      n +
      (r.outstanding > 0 && !['cancelled', 'completed', 'waiting'].includes(r.status)
        ? Number(r.shortage)
        : 0),
    0,
  )
  const all = machines.data
  const operational = all?.filter(
    (m) => m.status === 'Active' && (!m.operational_state || m.operational_state === 'Operational'),
  ).length
  const idle = all?.filter((m) => m.status === 'Active' && m.operational_state === 'Idle').length
  const down =
    all && idle !== undefined && operational !== undefined ? all.length - idle - operational : undefined
  const fmt = (n?: number) => (n == null ? '—' : quantity(n, 3))
  const cards = [
    ['Bulk RM available', bulk, 'kg', 'Awaiting sorting', Layers, 'blue', 'Sorting'],
    [
      'Production-ready material',
      kg(['Hopper dried', 'Pellet']),
      'kg',
      'Ready chips + loose pellets',
      Boxes,
      'green',
      'stores',
    ],
    ['Pending quality control', pending, 'pcs', 'Not saleable until approved', Check, 'amber', 'qc'],
    ['Order shortages', missing, 'pcs', 'After available stock coverage', AlertCircle, 'red', 'shortages'],
  ] as const
  const queue = [
    ['Sort Bulk RM', 'Unprocessed material', bulk, 'kg', Layers, 'blue', 'Sorting'],
    ['Quality checks', 'Items awaiting inspection', pending, 'pcs', Check, 'amber', 'qc'],
    ['Packing backlog', 'Approved loose items', loose, 'pcs', Package, 'green', 'packing'],
    ['Order shortage', 'Outstanding production need', missing, 'pcs', AlertCircle, 'red', 'shortages'],
    ['Damaged recycling', 'Measured reject stock', kg(['Damaged']), 'kg', RotateCcw, 'red', 'Damaged'],
  ] as const
  const allowed = (target: CenterTarget) =>
    target === 'packing' || target === 'pellets'
      ? can('inventory')
      : target === 'orders' || target === 'shortages'
        ? can('sales')
        : true
  const node = (
    title: string,
    source: string,
    action: string,
    target: CenterTarget,
    Icon: LucideIcon,
    tone: string,
    units?: number,
  ) => {
    const count = source ? kg([source], rm) : units
    const available = target !== 'run' && count != null && count > 0
    return (
      <button
        className={'pc-node ' + tone}
        data-stock={available}
        disabled={!allowed(target)}
        onClick={() => launch(target, source)}
      >
        <ArrowRight aria-hidden="true" className="pc-link" size={18} />
        <span className="pc-name">
          <i>
            <Icon size={17} />
          </i>
          {title}
        </span>
        <strong>
          {fmt(count)} <small>{source ? 'kg' : 'pcs'}</small>
        </strong>
        <small>
          {source
            ? source + ' stock'
            : target === 'run'
              ? 'Output today'
              : target === 'qc'
                ? 'Awaiting inspection'
                : target === 'packing'
                  ? 'Ready to pack'
                  : 'Unreserved packed stock'}
        </small>
        <b>
          {action}
          <ArrowRight size={14} />
        </b>
      </button>
    )
  }
  function quickDialog() {
    if (!quick) return null
    const { target, source } = quick
    const choices: [CenterTarget | 'pellet_pack', string][] =
      target === 'stores' && source === 'Crushed'
        ? [
            ['Washing', 'Washing'],
            ['Hopper Dryer', 'Direct Hopper Dryer'],
            ['Pellet', 'Pelletizer'],
          ]
        : target === 'stores'
          ? [
              ['run', 'Final production'],
              ['Pellet', 'Pelletizer'],
            ]
          : target === 'pellets'
            ? [
                ['run', 'Final production'],
                ['pellet_pack', 'Pack pellets'],
              ]
            : target === 'Damaged'
              ? [
                  ['Crusher', 'Crusher'],
                  ['Shredder', 'Shredder'],
                ]
              : []
    if (choices.length || target === 'orders') {
      const bins = stock.data?.filter((b) => b.store === source && (!rm || b.rm_id === rm)) ?? []
      const dispatch = target === 'orders'
      return (
        <TransactionDialog
          open
          title={dispatch ? 'Dispatch ready' : 'Choose next operation'}
          description={source || 'Packed stock available for orders'}
          onClose={close}
          summary={
            <Review
              label={dispatch ? 'Available to dispatch' : source + ' stock'}
              value={dispatch ? fmt(ready) + ' pcs' : fmt(kg([source], rm)) + ' kg'}
              rows={
                dispatch
                  ? [['Order shortage', fmt(missing) + ' pcs']]
                  : bins.map((b) => [b.rm_type + ' ' + b.detail, fmt(b.qty) + ' kg'])
              }
            />
          }
          footer={
            <>
              <Button variant="secondary" onClick={close}>
                Close
              </Button>
              <Button onClick={() => open(dispatch ? 'orders' : 'stores', source, rm)}>
                {dispatch ? 'Open customer orders' : 'Inspect stock'}
              </Button>
            </>
          }
        >
          <div className="form-stack">
            {choices.map(([next, label]) => (
              <Button key={next} variant="secondary" onClick={() => launch(next, source)}>
                {label} →
              </Button>
            ))}
            {dispatch &&
              products.data
                ?.filter((p) => p.verified && p.ready > 0)
                .map((p) => (
                  <p key={p.item_id}>
                    {p.name} · {fmt(p.ready)} pcs
                  </p>
                ))}
            {dispatch && !ready && <p>No verified packed stock available.</p>}
          </div>
        </TransactionDialog>
      )
    }
    const action =
      target === 'Sorting'
        ? 'sort'
        : target === 'packing'
          ? 'pack'
          : target === 'pellet_pack' || target === 'run' || target === 'qc'
            ? target
            : 'process'
    const permission =
      action === 'process' || action === 'pack' || action === 'pellet_pack' ? 'inventory' : 'production'
    const reason = !write(permission)
      ? 'You have read-only access to this operation.'
      : !staged && action !== 'pack'
        ? 'Preview only. Staged production is off. Review stock and rates in Master → RM types before enabling it.'
        : action !== 'pack' && (!stock.data || !labels.data)
          ? 'Waiting for material and workflow data.'
          : undefined
    return (
      <FactoryForm
        key={target + source}
        company={company}
        action={action}
        initialStage={target}
        preferredSource={source}
        preferredRm={rm}
        selected=""
        initialProduct={null}
        stock={(stock.data ?? []).filter((b) => !rm || b.rm_id === rm)}
        labels={labels.data ?? []}
        inspections={checks.data ?? []}
        canPack={write('inventory')}
        canSell={write('sales')}
        previewReason={reason}
        close={close}
      />
    )
  }
  const failed = [stock, checks, products, lines, machines].filter((q) => q.isError)
  return (
    <div className="pc">
      {quickDialog()}
      {failed.length > 0 && (
        <button className="pc-alert" onClick={() => failed.forEach((q) => void q.refetch())}>
          Some production data could not load. Retry
        </button>
      )}
      <div className="pc-kpis">
        {cards.map(([label, n, unit, hint, Icon, color, target]) => (
          <button key={label} className={color} disabled={!allowed(target)} onClick={() => open(target)}>
            <i>
              <Icon size={17} />
            </i>
            <span>
              {label}
              <strong>
                {fmt(n)} <small>{unit}</small>
              </strong>
              <small>{hint}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="pc-grid">
        <section>
          <header>
            <div>
              <h2>Material routing</h2>
              <small>
                Select a card to open its form. A green dot marks available stock or pending work.
              </small>
            </div>
            <SearchSelect
              aria-label="Material flow RM type"
              value={rm}
              onChange={(e) => setRm(e.target.value)}
            >
              <option value="">All</option>
              {Array.from(new Map(stock.data?.filter((s) => s.rm_id).map((s) => [s.rm_id, s.rm_type]))).map(
                ([id, label]) => (
                  <option value={id} key={id}>
                    {label}
                  </option>
                ),
              )}
            </SearchSelect>
          </header>
          <div className="pc-body">
            <div className="pc-row">
              {node('Bulk RM', 'Bulk RM', 'Sort material', 'Sorting', Layers, 'amber')}
              {node('Sorting output', 'Pure', 'Shred', 'Shredder', Filter, 'blue')}
              {node('Shredder', 'Shredded', 'Crush', 'Crusher', Scissors, 'indigo')}
              {node('Crusher', 'Crushed', 'Choose route', 'stores', GitBranch, 'purple')}
            </div>
            <div className="pc-split">Choose a route for crushed material</div>
            <div className="pc-row pc-choices">
              {(
                [
                  ['Washing', 'Wash & dry', 'Wash → Dry → Hopper', 'Start washing', Droplets, 'teal'],
                  [
                    'Hopper Dryer',
                    'Direct Hopper Dryer',
                    'Crushed chips → Hopper',
                    'Start hopper drying',
                    Flame,
                    'blue',
                  ],
                  ['Pellet', 'Direct Pelletizer', 'Crushed chips → Pellets', 'Make pellets', Cog, 'purple'],
                ] as const
              ).map(([target, title, hint, action, Icon, tone], i) => (
                <button key={target} className={'pc-route ' + tone} onClick={() => launch(target, 'Crushed')}>
                  <span>
                    <Icon size={21} /> Route {i + 1}
                  </span>
                  <strong>{title}</strong>
                  <small>{hint}</small>
                  <b>
                    {action}
                    <ArrowRight size={15} />
                  </b>
                </button>
              ))}
            </div>
            <div className="pc-split">Washing &amp; drying stages</div>
            <div className="pc-row">
              {node('Washed', 'Washed', 'Dry material', 'Dryer', Droplets, 'teal')}
              {node('Dried', 'Dried', 'Hopper dry', 'Hopper Dryer', Wind, 'blue')}
              {node('Production-ready', 'Hopper dried', 'Run or pelletize', 'stores', Flame, 'green')}
            </div>
            <div className="pc-split">Production &amp; packing</div>
            <div className="pc-row">
              {node('Pellet inventory', 'Pellet', 'Use or pack', 'pellets', Cog, 'purple')}
              {node('Final product manufacturing', '', 'Record run', 'run', Factory, 'blue', output)}
            </div>
            <div className="pc-arrow"><ArrowDown size={18} /></div>
            <div className="pc-row">
              {node('Quality control', '', 'Inspect', 'qc', ClipboardCheck, 'amber', pending)}
              {node('Approved loose', '', 'Pack', 'packing', Package, 'teal', loose)}
              {node('Dispatch ready', '', 'Deliver', 'orders', Truck, 'green', ready)}
            </div>
            <div className="pc-rework">
              <span>
                ↶ QC rejects · {fmt(kg(['Damaged'], rm))} kg · Crusher default / Shredder alternative
              </span>
              <button onClick={() => launch('Damaged', 'Damaged')}>Rework →</button>
            </div>
          </div>
        </section>
        <div className="pc-side">
          <section>
            <header>
              <div>
                <h2>Work queue</h2>
                <small>Requires operator attention</small>
              </div>
            </header>
            {queue.map(([label, hint, n, unit, Icon, color, target]) => (
              <button
                key={label}
                className={'pc-task ' + color}
                disabled={!allowed(target)}
                onClick={() => open(target)}
              >
                <i>
                  <Icon size={16} />
                </i>
                <span>
                  {label}
                  <small>{hint}</small>
                </span>
                <b>
                  {fmt(n)} {unit} ›
                </b>
              </button>
            ))}
          </section>
          <section>
            <header>
              <div>
                <h2>Machine availability</h2>
                <small>Current operational status</small>
              </div>
            </header>
            <button className="pc-machines" onClick={() => open('machines')}>
              <strong>{fmt(operational)}</strong> / {fmt(all?.length)} operational
              <div className="pc-bar">
                {[operational, idle, down].map((n, i) => (
                  <span key={i} style={{ flex: n ?? 0 }} />
                ))}
              </div>
              {['Operational', 'Idle', 'Unavailable'].map((s, i) => (
                <div key={s}>
                  {s}
                  <b>{fmt([operational, idle, down][i])}</b>
                </div>
              ))}
              <b>Manage machines →</b>
            </button>
          </section>
          {staged === false && (
            <small>
              Staged production is off. Review stock and rates before enabling it in Master → RM types.
            </small>
          )}
        </div>
      </div>
      <section className="pc-activity">
        <header>
          <div>
            <h2>Recent activity</h2>
            <small>Confirmed transactions only</small>
          </div>
        </header>
        {activity.isError ? (
          <button className="pc-alert" onClick={() => void activity.refetch()}>
            Retry activity
          </button>
        ) : activity.data?.items.length ? (
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  <th>Work date</th>
                  <th>Operation</th>
                  <th>Input</th>
                  <th>Output</th>
                </tr>
              </thead>
              <tbody>
                {activity.data.items.map((event) => (
                  <tr key={event.id}>
                    <td>{shortDate(event.work_date)}</td>
                    <td>{titleCase(event.process)}</td>
                    <td>{fmt(event.input_qty)}</td>
                    <td>{fmt(event.output_qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <p>{activity.isLoading ? 'Loading activity…' : 'No confirmed operations yet.'}</p>
        )}
      </section>
    </div>
  )
}
