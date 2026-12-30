import {FactoryPanel} from '../components/Factory'
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { Fragment, useState } from 'react'
import {
  AlertTriangle,
  Boxes,
  ClipboardList,
  History,
  PackageSearch,
  Scale,
  Warehouse,
  PackageX,
  LayoutDashboard,
  RefreshCw,
  ChevronRight,
} from 'lucide-react'
import { Packing } from '../components/Fulfilment'
import { Dialog } from '../components/Dialog'
import { api } from '../lib/api'
import { money, numberValue as n, quantity, shortDate, titleCase } from '../lib/format'
import type { InventoryPosition, Numeric } from '../types/api'
import { useAppContext } from '../layout/AppShell'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Pagination,
  SearchBox,
  SectionTitle,
  Select,
  StatCard,
  TableWrap,
  Tabs,
} from '../components/UI'
import './inventory.css'

type Stage = InventoryPosition['stage']
type Tab = Stage | 'pellets' | 'packing' | 'overview' | 'movements' | 'report'
type Stock = InventoryPosition & { minimum?: Numeric; catalogue_company?: string | null }
type Company = { company_id: string; code: string; permission_codes: string[] }
type Row = { item: Stock; owners: Map<string, Stock> }
type Movement = {
  id: number
  company_id: string
  item_id: string
  item_name: string
  unit: string
  movement_date: string
  reason: string
  quantity_delta: Numeric
  balance: Numeric
  value_delta: Numeric
  source_type: string
  source_id: string
  reference_no: string | null
  machine: string | null
  actor: string | null
  operator_name: string | null
}
const stages: Stage[] = ['bulk', 'chip', 'finished']
const labels = { bulk: 'Bulk materials', chip: 'Chips', finished: 'Finished products' }
const qty = (value: unknown) => quantity(value, 6)
const pageSize = 25
const allowed = (c: Company, permission: string) =>
  c.permission_codes.some((p) => p === permission || p === 'system.admin')
const low = (s: Stock) => n(s.quantity_on_hand) > 0 && n(s.quantity_on_hand) < n(s.minimum)

async function all<T>(
  path: string,
  company: string,
  signal: AbortSignal,
  query: Record<string, string | undefined> = {},
) {
  const items: T[] = []
  for (let page = 1; ; page++) {
    const result = await api.list<T>(
      path,
      { ...query, page, page_size: 100, descending: path.endsWith('ledger') },
      signal,
      company,
    )
    items.push(...result.items)
    if (!result.items.length || page >= result.pages) return items
  }
}

function Exports({
  title,
  columns,
  rows,
}: {
  title: string
  columns: string[]
  rows: (string | number)[][]
}) {
  const save = useMutation({
    mutationFn: async (format: 'Excel' | 'PDF' | 'Print') => {
      if (format === 'Excel') {
        const library = await import('exceljs')
        const book = new library.Workbook()
        const sheet = book.addWorksheet('Inventory')
        sheet.addRow(columns).font = { bold: true }
        sheet.addRows(rows)
        sheet.columns.forEach((c) => {
          c.width = 22
        })
        const blob = new Blob([new Uint8Array(await book.xlsx.writeBuffer())])
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = title + '.xlsx'
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
        return
      }
      const win = format === 'Print' ? window.open('about:blank', '_blank') : null
      if (format === 'Print' && !win) throw new Error('Allow pop-ups to print.')
      const { jsPDF } = await import('jspdf')
      const { autoTable } = await import('jspdf-autotable')
      const doc = new jsPDF({ orientation: 'landscape' })
      doc.setFontSize(12)
      doc.text(title, 12, 12)
      autoTable(doc, { head: [columns], body: rows, startY: 17, styles: { fontSize: 8 } })
      if (win) {
        doc.autoPrint()
        win.location.replace(doc.output('bloburl'))
      } else doc.save(title + '.pdf')
    },
  })
  return (
    <div className="row-actions">
      {(['Excel', 'PDF', 'Print'] as const).map((format) => (
        <Button
          key={format}
          size="small"
          variant="secondary"
          disabled={!rows.length || save.isPending}
          onClick={() => save.mutate(format)}
        >
          {format}
        </Button>
      ))}
      {save.error && <small role="alert">{save.error.message}</small>}
    </div>
  )
}

function Minimum({ item, company }: { item: Stock; company: Company }) {
  const cache = useQueryClient()
  const [value, setValue] = useState(String(item.minimum ?? 0))
  const save = useMutation({
    mutationFn: () => api.post('/inventory/minimum', { item_id: item.item_id, minimum: Number(value) }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ['inventory'] }),
  })
  return (
    <form
      className="toolbar"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <Field
        label={company.code + ' minimum (' + item.unit + ')'}
        hint="0 disables low-stock alerts for this item."
      >
        <Input
          type="number"
          min="0"
          max="99999999999999"
          step="0.000001"
          required
          value={value}
          onChange={(e) => {
            save.reset()
            setValue(e.target.value)
          }}
        />
      </Field>
      <Button type="submit" loading={save.isPending} disabled={Number(value) === n(item.minimum)}>
        Save minimum
      </Button>
      {save.isSuccess && <small role="status">Minimum saved</small>}
      {save.error && <small role="alert">{save.error.message}</small>}
    </form>
  )
}

function Ledger({ companies, item }: { companies: Company[]; item?: Stock }) {
  const [from, setFrom] = useState(() =>
    item ? '' : new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10),
  )
  const [to, setTo] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [sourceId, setSourceId] = useState<number | null>(null)
  const queries = useQueries({
    queries: companies.map((c) => ({
      queryKey: ['inventory', 'ledger', c.company_id, item?.item_id, from, to],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        all<Movement>('/inventory/ledger', c.company_id, signal, {
          item_id: item?.item_id,
          from_date: from || undefined,
          to_date: to || undefined,
        }),
      enabled: !to || to >= from,
      refetchInterval: 60000,
    })),
  })
  const code = (m: Movement) => companies.find((c) => c.company_id === m.company_id)?.code ?? ''
  const rows = queries
    .flatMap((q) => q.data ?? [])
    .filter((m) =>
      [m.item_name, m.reason, m.machine, m.reference_no, m.source_type, code(m)]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
    )
    .sort((a, b) => b.id - a.id)
  const columns = [
    'Date',
    'Company',
    'Item',
    'Activity',
    'Reference',
    'Machine',
    'Unit',
    'In',
    'Out',
    'Balance',
    'Value change (LKR)',
    'Operator',
    'Recorded by',
  ]
  const exportRows = rows.map((m) => [
    m.movement_date,
    code(m),
    m.item_name,
    m.reason,
    m.reference_no || m.source_id,
    m.machine || '',
    m.unit,
    Math.max(n(m.quantity_delta), 0),
    Math.max(-n(m.quantity_delta), 0),
    n(m.balance),
    n(m.value_delta),
    m.operator_name || '',
    m.actor || '',
  ])
  const error = queries.find((q) => q.error)?.error
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)))
  return (
    <>
      <SectionTitle
        title="Stock movements"
        description="Balances follow posting order and belong to the company on each row."
        actions={
          !error &&
          companies.every((c) => allowed(c, 'reports.read')) &&
          !queries.some((q) => q.isLoading) && (
            <Exports
              title={'Stock movements ' + companies.map((c) => c.code).join(' + ')}
              columns={columns}
              rows={exportRows}
            />
          )
        }
      />
      <div className="toolbar">
        <SearchBox
          value={search}
          placeholder="Item, reference or machine"
          onChange={(v) => {
            setSearch(v)
            setPage(1)
          }}
        />
        <Field label="From">
          <Input
            type="date"
            value={from}
            onChange={(e) => {
              setFrom(e.target.value)
              setPage(1)
            }}
          />
        </Field>
        <Field label="To">
          <Input
            type="date"
            value={to}
            onChange={(e) => {
              setTo(e.target.value)
              setPage(1)
            }}
          />
        </Field>
      </div>
      {to && from > to ? (
        <p role="alert">Check the date range.</p>
      ) : error ? (
        <ErrorState error={error} onRetry={() => queries.forEach((q) => void q.refetch())} />
      ) : queries.some((q) => q.isLoading) ? (
        <LoadingState />
      ) : !rows.length ? (
        <EmptyState message="No matching movements." />
      ) : (
        <>
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Date / owner</th>
                  <th>Item / activity</th>
                  <th>Reference</th>
                  <th>In</th>
                  <th>Out</th>
                  <th>Balance</th>
                  <th>Value change</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice((current - 1) * pageSize, current * pageSize).map((m) => (
                  <Fragment key={m.id}>
                    <tr>
                      <td>
                        {shortDate(m.movement_date)}
                        <small className="table-subtext">{code(m)}</small>
                      </td>
                      <td>
                        <strong>{m.item_name}</strong>
                        <span className="table-subtext">
                          {m.reason} · {m.unit}
                        </span>
                      </td>
                      <td>
                        <Button
                          size="small"
                          variant="ghost"
                          aria-expanded={sourceId === m.id}
                          onClick={() => setSourceId(sourceId === m.id ? null : m.id)}
                        >
                          {m.reference_no || 'View entry'}
                        </Button>
                        <span className="table-subtext">{m.machine}</span>
                      </td>
                      <td>{n(m.quantity_delta) > 0 ? qty(m.quantity_delta) : '—'}</td>
                      <td>{n(m.quantity_delta) < 0 ? qty(-n(m.quantity_delta)) : '—'}</td>
                      <td>
                        <strong>{qty(m.balance)}</strong>
                      </td>
                      <td>{money(m.value_delta)}</td>
                    </tr>
                    {sourceId === m.id && (
                      <tr>
                        <td colSpan={7}>
                          <div className="stock-source" role="status">
                            <strong>
                              {m.reference_no || m.source_type} · {code(m)} · {m.reason}
                            </strong>
                            <p>
                              Source · {m.source_type} · {m.source_id}
                            </p>
                            <p>
                              Machine · {m.machine || '—'} · Operator · {m.operator_name || '—'} · Recorded by
                              · {m.actor || '—'}
                            </p>
                            <Button size="small" variant="secondary" onClick={() => setSourceId(null)}>
                              Close entry
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={current}
            pages={Math.ceil(rows.length / pageSize)}
            total={rows.length}
            onChange={setPage}
          />
        </>
      )}
    </>
  )
}

export function InventoryPage({initial}: {initial?:string|null}) {
  const { me } = useAppContext()
  const active = {
    company_id: me.active_company_id,
    code: me.active_company_code,
    permission_codes: me.permission_codes ?? [],
  }
  const companies = [
    active,
    ...(me.companies ?? []).filter((c) => c.company_id !== active.company_id && allowed(c, 'inventory.read')),
  ]
  const [scope, setScope] = useState(active.company_id)
  const [tab, setTab] = useState<Tab>(initial==='packing'||initial==='finished'||initial==='bulk'||initial==='chip'||initial==='pellets'?initial:'overview')
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState('')
  const shared = scope === 'shared'
  const owner = companies.find((c) => c.company_id === scope) ?? active
  const visible = shared ? companies : [owner]
  const report = visible.every((c) => allowed(c, 'reports.read'))
  const queries = useQueries({
    queries: visible.map((c) => ({
      queryKey: ['inventory', 'watch', c.company_id],
      queryFn: ({ signal }: { signal: AbortSignal }) => all<Stock>('/inventory/watch', c.company_id, signal),
      refetchInterval: 60000,
    })),
  })
  const byId = new Map<string, Row>()
  queries.forEach((q, i) =>
    q.data?.forEach((item) => {
      const row = byId.get(item.item_id) ?? { item, owners: new Map<string, Stock>() }
      row.owners.set(visible[i]!.company_id, item)
      byId.set(item.item_id, row)
    }),
  )
  const rows = Array.from(byId.values()).sort((a, b) => a.item.item_name.localeCompare(b.item.item_name))
  const amounts = (row: Row) => Array.from(row.owners.values())
  const balance = (r: Row) => n(shared ? r.item.shared_quantity_on_hand : r.item.quantity_on_hand)
  const value = (r: Row) => amounts(r).reduce((sum, i) => sum + n(i.inventory_value), 0)
  const out = (r: Row) => balance(r) <= 0
  const warning = (r: Row) => amounts(r).some(low)
  const status = (r: Row) => (out(r) ? 'Out of stock' : warning(r) ? 'Low stock' : 'Available')
  const group = (stage: Stage) => rows.filter((r) => r.item.stage === stage)
  const change = (next: Tab, stock = '') => {
    setTab(next)
    setFilter(stock)
    setSearch('')
    setPage(1)
  }
  const results = rows.filter(
    (r) =>
      (tab === 'overview' || tab === 'report' || r.item.stage === tab) &&
      (!filter || (filter === 'in' ? !out(r) : filter === 'out' ? out(r) : warning(r))) &&
      [r.item.item_name, r.item.sku, r.item.product_type]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  const current = Math.min(page, Math.max(1, Math.ceil(results.length / pageSize)))
  const selected = byId.get(detail)
  const error = queries.find((q) => q.error)?.error
  const companyLabel = shared ? 'Shared warehouse' : owner.code
  const cache = useQueryClient()
  const refresh = () => void Promise.all(['inventory','fulfilment'].map(key => cache.invalidateQueries({queryKey:[key]})))
  const columns = [
    'SKU',
    'Item',
    'Stage',
    'Unit',
    ...visible.flatMap((c) => [c.code, c.code + ' minimum', c.code + ' value (LKR)']),
    'Physical stock',
    'Availability',
    'Value (LKR)',
  ]
  const data = results.map((r) => [
    r.item.sku || '',
    r.item.item_name,
    r.item.stage,
    r.item.unit,
    ...visible.flatMap((c) => {
      const stock = r.owners.get(c.company_id)
      return [n(stock?.quantity_on_hand), n(stock?.minimum), n(stock?.inventory_value)]
    }),
    n(r.item.shared_quantity_on_hand),
    status(r),
    value(r),
  ])
  return (
    <div className="page-stack stock-page">
      <PageHeader
        title="Inventory"
        description="Company ownership and physical stock in the shared warehouse."
        actions={
          <Button
            variant="secondary"
            icon={RefreshCw}
            onClick={refresh}
            loading={queries.some((q) => q.isFetching)}
          >
            Refresh
          </Button>
        }
      />
      <nav aria-label="Stock ownership" className="row-actions">
        {[...companies, { company_id: 'shared', code: 'Shared warehouse' }].map((c) => (
          <Button
            key={c.company_id}
            size="small"
            aria-pressed={scope === c.company_id}
            variant={scope === c.company_id ? 'primary' : 'secondary'}
            onClick={() => {
              setScope(c.company_id)
              change(tab === 'report' ? 'overview' : tab)
              setDetail('')
            }}
          >
            {c.code}
          </Button>
        ))}
      </nav>
      <Tabs
        value={tab}
        onChange={(v) => change(v)}
        ariaLabel="Inventory sections"
        items={[
          { value: 'overview', label: 'Overview', icon: LayoutDashboard },
          { value: 'bulk', label: labels.bulk, icon: PackageSearch },
          { value: 'chip', label: labels.chip, icon: Scale },
          { value: 'finished', label: labels.finished, icon: Boxes },
          { value: 'pellets', label: 'Pellets', icon: Boxes },
          { value: 'packing', label: 'Packing', icon: Boxes },
          { value: 'movements', label: 'Stock movements', icon: History },
          ...(report ? [{ value: 'report' as const, label: 'Reports', icon: ClipboardList }] : []),
        ]}
      />
      {tab === 'pellets' ? <>{visible.map(c=><section key={c.company_id}><h3>{c.code}</h3><PelletStock company={c.company_id}/></section>)}</> : tab === 'packing' ? <>
        {visible.some(c=>c.company_id===active.company_id)&&allowed(active,'inventory.write')&&<FactoryPanel key={active.company_id} company={active.company_id} area="pack" write/>}
        <Packing key={scope} companies={visible} active={active.company_id} write={allowed(active,'inventory.write')} /></> : error ? (
        <ErrorState error={error} onRetry={refresh} />
      ) : queries.some((q) => q.isLoading) ? (
        <LoadingState />
      ) : (
        <>
          <div className="staff-summary attendance-summary">
            <StatCard
              icon={Warehouse}
              tone="blue"
              label={shared ? 'Visible stock value' : owner.code + ' stock value'}
              value={money(rows.reduce((sum, r) => sum + value(r), 0))}
              hint={visible.map((c) => c.code).join(' + ')}
              onClick={() => change('overview')}
            />
            {stages.map((stage, i) => (
              <StatCard
                key={stage}
                icon={[PackageSearch, Scale, Boxes][i]!}
                tone={stage === 'bulk' ? 'amber' : stage === 'chip' ? 'purple' : 'green'}
                label={labels[stage]}
                pressed={tab === stage}
                value={
                  qty(group(stage).reduce((sum, r) => sum + balance(r), 0)) +
                  (stage === 'finished' ? ' units' : ' kg')
                }
                hint={group(stage).length + ' items'}
                onClick={() => change(stage)}
              />
            ))}
            <StatCard
              icon={AlertTriangle}
              label="Low stock"
              value={rows.filter(warning).length}
              hint="Below company minimum"
              tone="amber"
              pressed={filter === 'low'}
              onClick={() => change('overview', 'low')}
            />
            <StatCard
              icon={PackageX}
              label="Out of stock"
              value={rows.filter(out).length}
              hint={companyLabel}
              tone="red"
              pressed={filter === 'out'}
              onClick={() => change('overview', 'out')}
            />
          </div>
          {tab === 'overview' && (
            <div className="stock-flow">
              {(['bulk', 'chip', 'finished', 'movements'] as const).map((key, i) => (
                <button key={key} onClick={() => change(key)}>
                  <small>
                    {['01 · Purchase', '02 · Conversion', '03 · Production', '04 · Sales & reversals'][i]}
                  </small>
                  <strong>{key === 'movements' ? 'Stock movements' : labels[key]}</strong>
                  <ChevronRight size={17} />
                </button>
              ))}
            </div>
          )}
          <Card>
            {tab === 'movements' ? (
              <Ledger companies={visible} key={scope} />
            ) : (
              <>
                <SectionTitle
                  title={
                    companyLabel +
                    ' · ' +
                    (tab === 'overview' ? 'All items' : tab === 'report' ? 'Report' : labels[tab])
                  }
                  description={
                    shared
                      ? 'Physical stock is counted once. Low stock is checked per owner.'
                      : 'Select an item for history and minimum stock.'
                  }
                  actions={
                    report && <Exports title={'Inventory ' + companyLabel} columns={columns} rows={data} />
                  }
                />
                <div className="toolbar">
                  <SearchBox
                    value={search}
                    onChange={(v) => {
                      setSearch(v)
                      setPage(1)
                    }}
                    placeholder="Search item, type or SKU"
                  />
                  <Select
                    aria-label="Availability"
                    value={filter}
                    onChange={(e) => {
                      setFilter(e.target.value)
                      setPage(1)
                    }}
                  >
                    <option value="">All quantities</option>
                    <option value="in">In stock</option>
                    <option value="low">Low stock</option>
                    <option value="out">Out of stock</option>
                  </Select>
                  {(search || filter) && <Button size="small" variant="ghost" onClick={() => change(tab)}>Reset filters</Button>}
                  <small aria-live="polite">{results.length} items</small>
                </div>
                {tab === 'report' && results.length > 0 && (
                  <div className="inventory-detail-summary">
                    {stages.map((stage) => {
                      const matching = results.filter((r) => r.item.stage === stage)
                      return (
                        <div key={stage}>
                          <span>{labels[stage]}</span>
                          <strong>{money(matching.reduce((sum, r) => sum + value(r), 0))}</strong>
                          <small>
                            {qty(matching.reduce((sum, r) => sum + balance(r), 0))}{' '}
                            {stage === 'finished' ? 'units' : 'kg'} · {matching.length} items
                          </small>
                        </div>
                      )
                    })}
                  </div>
                )}
                {!results.length ? (
                  <EmptyState message="No matching stock." />
                ) : (
                  <TableWrap>
                    <table>
                      <thead>
                        <tr>
                          <th>Item / SKU</th>
                          <th>Stage</th>
                          {visible.map((c) => (
                            <th key={c.company_id}>{c.code}</th>
                          ))}
                          <th>Physical stock</th>
                          <th>Availability</th>
                          <th>Stock value</th>
                          <th>Last movement</th>
                        </tr>
                      </thead>
                      <tbody>
                        {results.slice((current - 1) * pageSize, current * pageSize).map((r) => (
                          <tr key={r.item.item_id}>
                            <td>
                              <button className="stock-item" onClick={() => setDetail(r.item.item_id)}>
                                {r.item.item_name}
                              </button>
                              <span className="table-subtext">
                                {r.item.sku} · {r.item.unit}
                                {!r.item.is_active ? ' · Inactive' : ''}
                              </span>
                            </td>
                            <td>{titleCase(r.item.stage)}</td>
                            {visible.map((c) => {
                              const item = r.owners.get(c.company_id)
                              return (
                                <td key={c.company_id}>
                                  {item ? qty(item.quantity_on_hand) : '—'}
                                  {item && low(item) && (
                                    <small className="table-subtext">
                                      Short {qty(n(item.minimum) - n(item.quantity_on_hand))}
                                    </small>
                                  )}
                                </td>
                              )
                            })}
                            <td>
                              <strong>{qty(r.item.shared_quantity_on_hand)}</strong>
                            </td>
                            <td>
                              <Badge tone={out(r) ? 'danger' : warning(r) ? 'warning' : 'success'}>
                                {status(r)}
                              </Badge>
                            </td>
                            <td>{money(value(r))}</td>
                            <td>
                              {shortDate(shared ? r.item.shared_last_movement_at : r.item.last_movement_at)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableWrap>
                )}
                <Pagination
                  page={current}
                  pages={Math.ceil(results.length / pageSize)}
                  total={results.length}
                  onChange={setPage}
                />
              </>
            )}
          </Card>
          {selected && (
            <Dialog
              open
              title={selected.item.item_name}
              description={selected.item.sku + ' · ' + selected.item.unit}
              size="wide"
              onClose={() => setDetail('')}
            >
              <div className="inventory-detail-summary">
                <div>
                  <span>Physical stock</span>
                  <strong>{qty(selected.item.shared_quantity_on_hand)}</strong>
                </div>
                {visible.map((c) => {
                  const item = selected.owners.get(c.company_id)
                  return (
                    item && (
                      <div key={c.company_id}>
                        <span>{c.code} stock</span>
                        <strong>{qty(item.quantity_on_hand)}</strong>
                        <small>
                          Avg. {money(item.average_unit_cost)} · Min. {qty(item.minimum)}
                        </small>
                      </div>
                    )
                  )
                })}
                <div>
                  <span>Stock value</span>
                  <strong>{money(value(selected))}</strong>
                </div>
                {selected.item.stage === 'finished' && (
                  <div>
                    <span>Selling price</span>
                    <strong>{money(selected.item.selling_price)}</strong>
                  </div>
                )}
              </div>
              {!shared &&
                owner.company_id === active.company_id &&
                (!selected.item.catalogue_company || selected.item.catalogue_company === active.company_id) &&
                allowed(active, 'inventory.write') && <Minimum company={active} item={selected.item} />}
              <Ledger companies={visible} item={selected.item} />
            </Dialog>
          )}
        </>
      )}
    </div>
  )
}

function PelletStock({company}:{company:string}){
 const [stock]=useQueries({queries:[{queryKey:['inventory','pellets',company],queryFn:({signal}:{signal:AbortSignal})=>all<{id:string;rm_type:string;store:string;qty:number}>('/factory/stores',company,signal)}]})
 if(stock.isError)return <ErrorState error={stock.error}/>
 if(!stock.data)return <LoadingState/>
 const rows=stock.data.filter(r=>r.store==='Pellet')
 return <Card>{rows.length?rows.map(r=><p key={r.id}>{r.rm_type} · {r.qty} kg</p>):'No pellets in stock.'}</Card>
}
