import { WasteSales } from './WasteSales'
import { MasterNavigation } from './MasterNavigation'
import { SortingReport, type SortRecord } from './SortingReport'
import { productionHours, splitKilograms } from '../lib/productionInputs'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, ClipboardCheck, Cog, PackageSearch, Plus } from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { useMaster, useFactory, type FactoryLabel as Label } from '../lib/productionMaster'
import { BULK_RM_TYPES, useSavedFieldOptions, useRemoveSuggestion, normalizeSuggestion, mergeFieldOptions } from '../lib/fieldSuggestions'
import { money, quantity, shortDate, localIsoDate, titleCase } from '../lib/format'
import type { ConversionType, PieceworkRate, Employee, InventoryItem } from '../types/api'
import { MachineSelect, ProductPicker } from './MachineMaster'
import { ProductionSuggestion } from './ProductionSuggestion'
import { Dialog } from './Dialog'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  Pagination,
  SearchBox,
  SectionTitle,
  Select,
  TableWrap,
  Textarea,
} from './UI'
import { useToast } from './Toast'
import { CustomerInput, DocumentChoice } from './CustomerInput'
import { MaterialFlow } from './MaterialFlow'
import type { Machine } from '../lib/machineOperations'
import './factory.css'

type Store = {
  id: string
  name: string
  store: string
  rm_id: string
  rm_type: string
  detail: string
  qty: number
}
type Inspection = {
  id: string
  reference_no: string
  production_date: string
  product: string
  produced: number
  pending: number
  passed: number
  damaged: number
}
type Entry = {
  id: string
  process: string
  work_date: string
  input_qty: number
  output_qty: number
  loss: number
  crew: string[]
  notes: string
  details: { route?: string; damage_kg?: number; method?: string; waste?: { category: string; kg: number }[] }
}
type Pack = {
  item_id: string
  name: string
  unpacked: number
  total: number
  revision: number
  verified: boolean
  unclassified: number
}
const titles = {
  sort: 'Sort bulk RM',
  opening: 'Classify legacy chips',
  process: 'Record conversion',
  run: 'Record production run',
  qc: 'Quality check',
  pack: 'Record packing',
  waste: 'Sell waste',
  pellet: 'Sell pellets',
}
type Action = keyof typeof titles
const ready = ['Crushed', 'Dried', 'Hopper dried']
const stages: Record<string, string[]> = {
  Shredder: ['Pure'],
  Crusher: ['Shredded'],
  Washing: ['Crushed'],
  Dryer: ['Washed'],
  'Hopper Dryer': ['Dried'],
  Pellet: ready,
}
const stores = [
  'Bulk RM',
  'Pure',
  'Waste',
  'Shredded',
  'Crushed',
  'Washed',
  'Dried',
  'Hopper dried',
  'Damaged',
  'Pellet',
  'Legacy chips',
]
const kg = (n: number) => quantity(n, 6) + ' kg'
const blank = () => ({ id: '', qty: '', rate: '' })
function usePost(company: string, done: () => void) {
  const toast = useToast(),
    cache = useQueryClient()
  const [key, setKey] = useState(makeRequestId)
  return useMutation({
    mutationFn: (body: object) =>
      api.post<{ result?: { invoice_no?: string; reference_no?: string } }>('/factory', body, key),
    onSuccess: async (res) => {
      setKey(makeRequestId())
      await Promise.all(
        [
          'master',
          'production',
          'inventory',
          'conversions',
          'sales',
          'sales-outstanding',
          'customer-orders',
          'fulfilment',
          'employee-360',
          'field-suggestions',
          'report',
          'dashboard',
          'ledger',
          'lookup',
          'open-earnings',
          'employee-period',
          'payroll-run',
          'journals',
          'account-balances',
        ].map((k) => cache.invalidateQueries({ queryKey: k === 'master' ? [k, company] : [k] })),
      )
      toast.success('Saved', res.result?.invoice_no ?? res.result?.reference_no ?? 'Records refreshed')
      done()
    },
  })
}

export function FactoryMaster({
  company,
  kind,
  write,
  admin,
}: {
  company: string
  kind: 'RM' | 'Waste'
  write: boolean
  admin: boolean
}) {
  const labels = useFactory(company)
  const saved = useSavedFieldOptions('bulk_rm_type', { enabled: kind === 'RM' })
  const [name, setName] = useState('')
  const post = usePost(company, () => setName(''))
  const entries = labels.data?.filter((x) => x.kind === kind).map((x) => x.name) ?? []
  const remove = useRemoveSuggestion()
  const options = mergeFieldOptions(entries, kind === 'RM' ? saved.options : [])
  if (labels.isError) return <ErrorState error={labels.error} />
  if (!labels.data) return <LoadingState />
  return (
    <Card>
      <SectionTitle
        title={kind === 'RM' ? 'RM types' : 'Waste categories'}
        description={
          kind === 'RM'
            ? 'Set the purchase rate under Bulk RM rates after adding a type.'
            : 'Use these categories to separate recoverable waste during sorting.'
        }
      />
      {write && (
        <div className="toolbar">
          <ProductionSuggestion
            label={kind === 'RM' ? 'Material type' : 'Waste category'}
            choices={options}
            removeOption={(value) => {
              if (kind === 'RM' && BULK_RM_TYPES.some(preset => normalizeSuggestion(preset) === normalizeSuggestion(value))) return
              const row = labels.data.find(x => x.kind === kind && normalizeSuggestion(x.name) === normalizeSuggestion(value))
              return row ? () => remove('factory', row.id) : saved.removeOption(value)
            }}
            value={name}
            maxLength={80}
            change={setName}
          />
          <Button
            disabled={!name.trim() || options.some((x) => x.toLowerCase() === name.trim().toLowerCase())}
            loading={post.isPending}
            onClick={() => post.mutate({ action: 'label', kind, name })}
          >
            Add to master
          </Button>
        </div>
      )}
      <div className="toolbar">
        {options.map((x) => (
          <Badge key={x}>{x}</Badge>
        ))}
      </div>
      {kind === 'RM' &&
        (labels.data.some((l) => l.kind === 'Workflow') ? (
          <Badge tone="success">Staged production active</Badge>
        ) : (
          <form
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault()
              post.mutate({ action: 'enable', confirm: true })
            }}
          >
            <SectionTitle
              title="Switch to staged production"
              description="Reconcile existing balances first. Classify legacy chips in Stores after switching. New runs will require QC. Existing conversion and run replacements will be locked."
            />
            {admin && (
              <>
                <label className="work-check">
                  <input type="checkbox" required />I confirm this company is ready for the permanent switch.
                </label>
                <Button type="submit" loading={post.isPending}>
                  Enable staged production
                </Button>
              </>
            )}
          </form>
        ))}
      {post.isError && <ErrorState error={post.error} />}
    </Card>
  )
}

export function FactoryPanel({
  company,
  area,
  write,
  initialProduct,
  readSales = true,
  onNavigate,
}: {
  readSales?: boolean
  company: string
  area: Action | 'stores' | 'summary' | 'pellets'
  write: boolean
  initialProduct?: InventoryItem | null
  onNavigate?: (section: 'sort' | 'qc' | 'machines') => void
}) {
  const [action, setAction] = useState<Action>()
  const [showHistory, setShowHistory] = useState(false)
  const [historyPage, setHistoryPage] = useState(1)
  const views = area === 'stores' ? ['Material stores', 'Production & packing history'] as const
    : area === 'waste' && readSales ? ['Waste stock', 'Waste sales history'] as const : null
  const historyOpen = !!views && showHistory
  const [wasteTab, setWasteTab] = useState<'Sales' | 'Invoices'>('Sales')
  const [wasteRevision, setWasteRevision] = useState(0)
  const [sortingRevision, setSortingRevision] = useState(0)
  const [inspection, setInspection] = useState('')
  const [search, setSearch] = useState('')
  const [store, setStore] = useState('')
  const [rm, setRm] = useState('')
  const stock = useMaster<Store>(company, '/factory/stores')
  const qc = useMaster<Inspection>(company, '/factory/qc', area === 'qc' || area === 'summary')
  const machines = useMaster<Machine>(company, '/machines', area === 'summary')
  const labels = useFactory(company)
  const active = labels.data?.some((x) => x.kind === 'Workflow')
  const material = area === 'pellets' || area === 'pellet' || area === 'waste'
  const history = useQuery({
    queryKey: ['master', company, '/factory/events', historyPage],
    queryFn: ({ signal }) => api.list<Entry>('/factory/events', { page: historyPage, page_size: 20 }, signal),
    enabled: area === 'stores' && historyOpen,
  })
  const employees = useMaster<Employee>(company, '/factory/crew', area === 'stores' && historyOpen)
  const list = stock.data ?? []
  const filtered = list.filter(
    (s) =>
      (!store || s.store === store) &&
      (!rm || rm === s.rm_id) &&
      (!material || s.store === (area === 'waste' ? 'Waste' : 'Pellet')) &&
      [s.store, s.rm_type, s.detail].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const open = (a: Action, id = '') => {
    setInspection(id)
    setAction(a)
  }
  if (stock.isError || labels.isError) return <ErrorState error={stock.error ?? labels.error} />
  if (!stock.data || !labels.data) return <LoadingState />
  if (area === 'summary') {
    const bulkKg = list.filter((row) => row.store === 'Bulk RM').reduce((sum, row) => sum + Number(row.qty), 0)
    const pendingQc = qc.data?.reduce((sum, row) => sum + Number(row.pending), 0) ?? 0
    const machineRows = machines.data ?? []
    const operational = machineRows.filter((machine) =>
      machine.status === 'Active' && (!machine.operational_state || ['Operational', 'Unknown'].includes(machine.operational_state)),
    ).length
    const idle = machineRows.filter((machine) => machine.status === 'Active' && machine.operational_state === 'Idle').length
    const unavailable = machineRows.length - operational - idle
    return (
      <div className="factory-command-grid">
        <MaterialFlow stock={list} active={!!active} />
        <aside className="factory-command-rail">
          <Card>
            <SectionTitle title="Work queue" description="Live stock and inspections requiring attention." />
            <div className="factory-work-queue">
              {bulkKg > 0 && (
                <button type="button" className="factory-queue-item" onClick={() => onNavigate?.('sort')}>
                  <PackageSearch size={18} />
                  <span><strong>Sort Bulk RM</strong><small>Unprocessed material</small></span>
                  <b>{kg(bulkKg)} <span aria-hidden="true">›</span></b>
                </button>
              )}
              {qc.isLoading && <LoadingState label="Loading quality checks…" />}
              {qc.isError && <ErrorState error={qc.error} />}
              {qc.isSuccess && pendingQc > 0 && (
                <button type="button" className="factory-queue-item" onClick={() => onNavigate?.('qc')}>
                  <ClipboardCheck size={18} />
                  <span><strong>Quality checks</strong><small>Items awaiting inspection</small></span>
                  <b>{quantity(pendingQc, 0)} pcs <span aria-hidden="true">›</span></b>
                </button>
              )}
              {qc.isSuccess && bulkKg <= 0 && pendingQc <= 0 && (
                <p className="factory-queue-empty"><CheckCircle2 size={17} /> No open production queues.</p>
              )}
            </div>
          </Card>
          <Card>
            <SectionTitle
              title="Machine availability"
              description={machines.isError ? 'Machine status could not be loaded.' : machines.isLoading ? 'Loading current status…' : `${operational} / ${machineRows.length} operational`}
            />
            {machines.isError ? <ErrorState error={machines.error} /> : machines.isLoading ? <LoadingState label="Loading machines…" /> : machineRows.length ? (
              <div className="factory-machine-status">
                <div><span><i className="factory-status-dot factory-status-dot--operational" /> Operational</span><strong>{operational}</strong></div>
                <div><span><i className="factory-status-dot factory-status-dot--idle" /> Idle</span><strong>{idle}</strong></div>
                <div><span><i className="factory-status-dot factory-status-dot--unavailable" /> Unavailable</span><strong>{unavailable}</strong></div>
                <Button size="small" variant="secondary" icon={Cog} onClick={() => onNavigate?.('machines')}>Manage machines</Button>
              </div>
            ) : <p className="factory-queue-empty"><AlertTriangle size={17} /> No machines are registered.</p>}
          </Card>
        </aside>
      </div>
    )
  }
  const mode = area === 'stores' ? 'opening' : area === 'pellets' ? 'pellet' : area
  return (
    <div className="page-stack">
      {views && (
        <MasterNavigation
          label={area === 'waste' ? 'Waste sales sections' : 'Store sections'}
          items={views}
          value={views[historyOpen ? 1 : 0]}
          onChange={(next) => setShowHistory(next === views[1])}
        />
      )}
      {area === 'stores' && !historyOpen && (
        <MaterialFlow
          initialMaterial={rm}
          stock={list}
          active={!!active}
          onMaterial={(v) => {
            setRm(v)
            setStore('')
          }}
          onSelect={(v) => {
            setStore(v)
            setSearch('')
          }}
        />
      )}
      {!historyOpen && <Card>
        <SectionTitle
          title={
            area === 'stores'
              ? 'Material stores'
              : area === 'qc'
                ? 'Quality control'
                : area === 'pellets'
                  ? 'Pellet inventory'
                  : area === 'waste' ? 'Waste stock' : titles[mode]
          }
          description={
            active || material || area === 'pack'
              ? area === 'run'
                ? 'Finished units stay pending until QC releases them.'
                : area === 'process'
                  ? 'Choose a process, its source store and a matching machine.'
                  : area === 'pack'
                    ? 'Record the method and crew. Unpacked remainders stay in stock.'
                    : 'Only posted transactions change the balance.'
              : 'Staged workflow is off. Configure RM types in Production → Master.'
          }
          actions={
            write &&
            (active || material || area === 'pack') && (
              <Button icon={Plus} onClick={() => open(mode)}>
                {titles[mode]}
              </Button>
            )
          }
        />
        {area === 'qc' &&
          (qc.isError ? (
            <ErrorState error={qc.error} />
          ) : !qc.data ? (
            <LoadingState />
          ) : (
            <TableWrap layout="records">
              <table>
                <thead>
                  <tr>
                    {['Run', 'Product', 'Made', 'Passed', 'Damaged', 'Pending', 'Review'].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {qc.data.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {r.reference_no}
                        <small className="table-subtext">{shortDate(r.production_date)}</small>
                      </td>
                      <td>{r.product}</td>
                      <td>{r.produced}</td>
                      <td>{r.passed}</td>
                      <td>{r.damaged}</td>
                      <td>
                        <Badge tone={r.pending ? 'warning' : 'success'}>{r.pending}</Badge>
                      </td>
                      <td>
                        {r.pending > 0 && write ? (
                          <Button size="small" onClick={() => open('qc', r.id)}>
                            Check
                          </Button>
                        ) : r.pending ? (
                          'Open'
                        ) : (
                          'Checked'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ))}
        {(area === 'stores' || material) && (
          <>
            <div className="toolbar">
              <SearchBox placeholder="Material or category" value={search} onChange={setSearch} />
              {!material && (
                <Select aria-label="Store" value={store} onChange={(e) => setStore(e.target.value)}>
                  <option value="">All stores</option>
                  {stores.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </Select>
              )}
            </div>
            {!filtered.length ? (
              <EmptyState message="No matching stock." />
            ) : (
              <TableWrap layout="records">
                <table>
                  <thead>
                    <tr>
                      <th>Store</th>
                      <th>RM type</th>
                      <th>Category / route</th>
                      <th>Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((s) => (
                      <tr key={s.id}>
                        <td>{s.store}</td>
                        <td>{s.rm_type}</td>
                        <td>{s.detail || '—'}</td>
                        <td>{kg(s.qty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </>
        )}
      </Card>}
      {area === 'waste' && historyOpen && (
        <Card>
          <SectionTitle title="Waste sales history" description="Most recent sales first, including reversed invoices."
            actions={write && <Button icon={Plus} onClick={() => open('waste')}>Sell waste</Button>} />
          <MasterNavigation label="Waste sales views" secondary items={['Sales', 'Invoices'] as const}
            value={wasteTab} onChange={setWasteTab} />
          <WasteSales key={wasteRevision} company={company} stock={list} write={write} invoices={wasteTab === 'Invoices'} />
        </Card>
      )}
      {area === 'sort' && <SortingHistory key={sortingRevision} company={company} stock={list} />}
      {area === 'stores' && historyOpen && (
        <Card>
          <SectionTitle
            title="Production & packing history"
            description="Input and output are kg for material processes and pieces for QC and packing. Runs convert kg into pieces."
          />
          {history.isError ? (
            <ErrorState error={history.error} onRetry={() => void history.refetch()} />
          ) : !history.data ? (
            <LoadingState />
          ) : !history.data.items.length ? (
            <EmptyState message="No production or packing records yet." />
          ) : (
            <TableWrap layout="records">
              <table>
                <thead>
                  <tr>
                    {['Date', 'Process', 'Input → output', 'Loss (kg)', 'Crew', 'Details'].map((x) => (
                      <th key={x}>{x}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {history.data.items.map((r) => (
                    <tr key={r.id}>
                      <td>{shortDate(r.work_date)}</td>
                      <td>{titleCase(r.process)}</td>
                      <td>
                        {r.input_qty} → {r.output_qty}
                      </td>
                      <td>{r.loss || '—'}</td>
                      <td>
                        {r.crew
                          .map((id) => employees.data?.find((e) => e.id === id)?.name ?? 'Staff')
                          .join(', ')}
                      </td>
                      <td>
                        {[
                          r.details.method,
                          r.details.route && r.details.route + ' · ' + r.details.damage_kg + ' kg',
                          r.details.waste?.map((w) => w.category + ' ' + w.kg + ' kg').join(', '),
                          r.notes,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
          {history.data && <Pagination page={historyPage} pages={history.data.pages}
            total={history.data.total} onChange={setHistoryPage} />}
        </Card>
      )}
      {action && (
        <FactoryForm
          company={company}
          action={action}
          stock={list}
          labels={labels.data}
          inspections={qc.data ?? []}
          selected={inspection}
          initialProduct={initialProduct ?? null}
          close={() => setAction(undefined)}
          onSaved={() => {
            if (action === 'waste') {
              setShowHistory(true)
              setWasteTab('Sales')
              setWasteRevision((value) => value + 1)
            }
            if (action === 'sort') setSortingRevision((value) => value + 1)
            setAction(undefined)
          }}
        />
      )}
    </div>
  )
}

function SortingHistory({ company, stock }: { company: string; stock: Store[] }) {
  const [date, setDate] = useState('')
  const [rm, setRm] = useState('')
  const [page, setPage] = useState(1)
  const crew = useMaster<Employee>(company, '/factory/crew')
  const [tab, setTab] = useState<'Records' | 'Report'>('Records')
  const report = tab === 'Report'
  const firstPage = report ? 1 : page
  const history = useQuery({
    queryKey: ['master', company, '/factory/sorting', date, rm, firstPage, tab],
    queryFn: async ({ signal }) => {
      const fetchPage = (number: number) => api.list<Entry & SortRecord>('/factory/sorting', {
        page: number, page_size: report ? 100 : 20, rm_id: rm || undefined,
        from_date: date || undefined, to_date: date || undefined,
      }, signal)
      const result = await fetchPage(firstPage)
      if (!report) return result
      const items = [...result.items]
      for (let next = 2; next <= result.pages; next++) {
        items.push(...(await fetchPage(next)).items)
      }
      if (new Set(items.map((row) => row.id)).size !== result.total || items.length !== result.total) {
        throw new Error('Sorting records changed. Refresh the report.')
      }
      return { ...result, items }
    },
  })
  const materials = new Map(stock.filter((s) => s.store === 'Bulk RM').map((s) => [s.rm_id, s.rm_type]))
  const names = new Map(crew.data?.map((employee) => [employee.id, employee.name]))
  return (
    <Card>
      <MasterNavigation label="Sorting views" secondary items={['Records', 'Report'] as const} value={tab} onChange={setTab} />
      <SectionTitle title={report ? 'Sorting report' : 'Sorting history'}
        description="Garbage = Bulk input − Pure RM − Recoverable waste. Yield is the percentage of pure RM." />
      <div className="toolbar">
        <Field label="Work date">
          <Input type="date" value={date} max={localIsoDate()} onChange={(e) => {
            setDate(e.target.value)
            setPage(1)
          }} />
        </Field>
        <Field label="RM type">
          <Select value={rm} onChange={(e) => {
            setRm(e.target.value)
            setPage(1)
          }}>
            <option value="">All RM types</option>
            {[...materials].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </Select>
        </Field>
        {(date || rm) && <Button variant="secondary" onClick={() => {
          setDate('')
          setRm('')
          setPage(1)
        }}>Clear filters</Button>}
      </div>
      {history.isError ? (
        <ErrorState error={history.error} onRetry={() => void history.refetch()} />
      ) : !history.data ? (
        <LoadingState />
      ) : !history.data.items.length ? (
        <EmptyState message={date || rm ? 'No matching sorting records.' : 'No sorting records yet.'} />
      ) : (
        report ? <SortingReport records={history.data.items} materials={materials} date={date} rm={rm} /> :
        <>
          <TableWrap layout="records">
            <table aria-label="Sorting history">
              <thead>
                <tr>
                  {['Work date', 'RM type', 'Bulk input', 'Pure RM', 'Yield', 'Recoverable waste', 'Garbage', 'Crew', 'Notes'].map(
                    (heading) => <th key={heading}>{heading}</th>,
                  )}
                </tr>
              </thead>
              <tbody>
                {history.data.items.map((row) => {
                  const waste = row.details.waste ?? []
                  return (
                    <tr key={row.id}>
                      <td>{shortDate(row.work_date)}</td>
                      <td>{materials.get(row.rm_id) ?? '—'}</td>
                      <td>{kg(row.input_qty)}</td>
                      <td>{kg(row.output_qty)}</td>
                      <td>{quantity(100 * row.output_qty / row.input_qty)}%</td>
                      <td>
                        {kg(waste.reduce((sum, line) => sum + Number(line.kg), 0))}
                        {waste.length > 0 && (
                          <small className="table-subtext">
                            {waste.map((line) => line.category + ' ' + kg(line.kg)).join(', ')}
                          </small>
                        )}
                      </td>
                      <td><Badge tone="warning">{kg(row.loss)}</Badge></td>
                      <td>{row.crew.map((id) => names.get(id) ?? 'Staff').join(', ')}</td>
                      <td>{row.notes || '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination page={page} pages={history.data.pages} total={history.data.total} onChange={setPage} />
        </>
      )}
    </Card>
  )
}

export function PackingEntry({ company, item, close }: { company: string; item: string; close: () => void }) {
  return (
    <FactoryForm
      company={company}
      action="pack"
      selected={item}
      close={close}
      labels={[]}
      stock={[]}
      inspections={[]}
      initialProduct={null}
    />
  )
}

function FactoryForm({
  company,
  action,
  stock,
  labels,
  inspections,
  selected,
  initialProduct,
  close,
  onSaved,
}: {
  company: string
  action: Action
  stock: Store[]
  labels: Label[]
  inspections: Inspection[]
  selected: string
  initialProduct: InventoryItem | null
  close: () => void
  onSaved?: () => void
}) {
  const process = action === 'process',
    run = action === 'run',
    sort = action === 'sort',
    qc = action === 'qc',
    pack = action === 'pack',
    sale = action === 'pellet' || action === 'waste',
    opening = action === 'opening'
  const [date, setDate] = useState(localIsoDate)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [hours, setHours] = useState('8')
  const [shift, setShift] = useState('Day')
  const [booking, setBooking] = useState('')
  const plans = useMaster<{
    id: string
    cancelled: boolean
    machine_id: string
    mold_id: string
    product_id: string
    starts_at: string
    ends_at: string
    units: number
  }>(company, '/production-plans', run)
  const molds = useMaster<{ id: string; code: string; status: string; product_id: string }>(
    company,
    '/molds',
    run,
  )
  const products = useMaster<InventoryItem>(company, '/products', run)
  const local = (time: string) => new Date(Date.parse(time) + 330 * 60000).toISOString().slice(0, 16)
  const jobs =
    plans.data?.filter(
      (p) =>
        !p.cancelled &&
        p.mold_id &&
        local(p.starts_at).startsWith(date) &&
        products.data?.some((i) => i.is_active && i.id === p.product_id) &&
        molds.data?.some((m) => m.id === p.mold_id && m.status === 'Active' && m.product_id === p.product_id),
    ) ?? []
  const selectedJob = jobs.find((p) => p.id === booking)
  function clockChange(a: string, b: string) {
    setStart(a)
    setEnd(b)
    if (a && b) setHours(String(productionHours(a,b)))
  }
  const [stage, setStage] = useState('Shredder')
  const [source, choose] = useState(pack ? selected : '')
  const [machine, setMachine] = useState('')
  const [product, pick] = useState<InventoryItem | undefined>(initialProduct ?? undefined)
  const [crew, setCrew] = useState([blank()])
  const [waste, setWaste] = useState<ReturnType<typeof blank>[]>([])
  const [job, setJob] = useState(selected)
  const [qty, input] = useState(''),
    [out, output] = useState('')
  const [customer, setCustomer] = useState('')
  const [price, setPrice] = useState(''),
    [paid, setPaid] = useState('0')
  const [method, setMethod] = useState('credit')
  const staff = useMaster<Employee>(company, '/factory/crew', !sale && !opening)
  const types = useMaster<ConversionType>(company, '/conversion-types', process)
  const rates = useMaster<PieceworkRate>(company, '/piecework-rates', process)
  const packing = useMaster<Pack>(company, '/inventory/packing', pack)
  const selectedPack = packing.data?.find((r) => r.item_id === source)
  const type = types.data?.find((t) => t.status === 'active' && t.name.toLowerCase() === stage.toLowerCase())
  const options = (rates.data ?? []).filter(
    (r) =>
      !!type &&
      r.conversion_type_id === type.id &&
      r.status === 'active' &&
      date >= r.effective_from &&
      (!r.effective_to || r.effective_to >= date),
  )
  const allowed = sort
    ? ['Bulk RM']
    : opening
      ? ['Legacy chips']
      : sale
        ? [action === 'waste' ? 'Waste' : 'Pellet']
        : run
          ? ready
          : (stages[stage] ?? [])
  const sources = stock.filter(
    (s) =>
      s.qty > 0 && (allowed.includes(s.store) || (process && s.store === 'Damaged' && s.detail === stage)),
  )
  const src = sources.find((r) => r.id === source)
  const check = inspections.find((r) => r.id === job)
  const sumWaste = waste.reduce((n, r) => n + Number(r.qty), 0)
  const loss = Number((Number(qty) - Number(out) - sumWaste).toFixed(6))
  const total = Math.round(Number(price) * Number(qty) * 100) / 100
  const earnings = crew.map(
    (w) =>
      Math.round(
        Number(w.qty) *
          Number(
            (options.length === 1 ? options[0] : options.find((x) => x.id === w.rate))?.rate_per_kg ?? 0,
          ) *
          100,
      ) / 100,
  )
  const allocated = crew.reduce((n, r) => n + Number(r.qty), 0)
  const post = usePost(company, onSaved ?? close)
  const problem = [staff, types, rates, packing].find((q) => q.isError)
  const timeError = (process || run) && (!!start !== !!end || (!!start && start === end))
  const stalePlan =
    run &&
    !!booking &&
    (!selectedJob || machine !== selectedJob.machine_id || product?.id !== selectedJob.product_id)
  const pureTooHigh = sort && !!qty && !!out && Number(out) >= Number(qty)
  const invalid =
    (sort && (Number(qty) <= 0 || Number(out) <= 0 || pureTooHigh || Number(qty) > Number(src?.qty))) ||
    timeError ||
    stalePlan ||
    (!sale && !run && !opening && loss < 0) ||
    (process && (!type || !options.length || Number(allocated.toFixed(6)) !== Number(qty))) ||
    ((run || process) && !machine) ||
    (run && !product) ||
    (!pack && !qc && !src)
  const staffOptions = (id: string) => (
    <>
      <option value="">Select employee</option>
      {staff.data
        ?.filter((s) => s.status === 'active' && (!crew.some((r) => r.id === s.id) || s.id === id))
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} · {s.employee_no}
          </option>
        ))}
    </>
  )
  return (
    <Dialog open title={titles[action]} size="wide" onClose={close} closeDisabled={post.isPending}>
      <div className="factory-review">
        <form
          className="form-stack"
          onSubmit={(e) => {
            e.preventDefault()
            if (post.isPending || invalid) return
            const data = new FormData(e.currentTarget)
            const get = (name: string) => data.get(name) as string
            const workers = crew.map((r) => ({
              employee_id: r.id,
              quantity_kg: Number(r.qty),
              rate_id: options.length === 1 ? options[0]!.id : r.rate,
              rate_per_kg: Number(
                (options.length === 1 ? options[0] : options.find((x) => x.id === r.rate))?.rate_per_kg,
              ),
              task: stage,
            }))
            const common = { date, qty: Number(qty), notes: get('notes') }
            const clock = {
              source,
              machine,
              output: Number(out),
              overhead: Number(get('overhead')),
              ...(get('start') ? { start: get('start') } : {}),
              ...(get('end') ? { end: get('end') } : {}),
            }
            const ids = crew.map((r) => r.id)
            const extra = sort
              ? {
                  crew: ids,
                  source,
                  output: Number(out),
                  confirm: true,
                  waste: waste.map((w) => ({ category: w.id, kg: Number(w.qty), value: Number(w.rate) })),
                }
              : opening
                ? { source, rm_id: get('rm'), store: get('store'), confirm: true }
                : process
                  ? { ...clock, process: stage, type_id: type?.id, workers }
                  : run
                    ? {
                        ...clock,
                        product: product?.id,
                        crew: ids,
                        hours: Number(get('hours')),
                        shift: get('shift'),
                      }
                    : qc
                      ? {
                          run: job,
                          output: Number(out),
                          checker: get('checker'),
                          ...(loss > 0 ? { route: get('route'), damage_kg: Number(get('weight')) } : {}),
                        }
                      : pack
                        ? {
                            product: source,
                            output: Number(out),
                            method: get('method'),
                            crew: ids,
                            total: selectedPack?.total,
                            revision: selectedPack?.revision,
                          }
                        : {
                            source,
                            price: Number(price),
                            paid: Number(paid),
                            customer: get('customer'),
                            method,
                          }
            post.mutate({ ...common, ...extra, action: sale ? 'material_sale' : action })
          }}
        >
          <div className="form-grid form-grid--two">
            {process && (
              <Field label="Process">
                <Select
                  value={stage}
                  onChange={(e) => {
                    input('')
                    output('')
                    setStage(e.target.value)
                    choose('')
                    setMachine('')
                    setCrew([blank()])
                  }}
                >
                  {Object.keys(stages).map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Date" required>
              <Input
                type="date"
                required
                max={localIsoDate()}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value)
                  setCrew(crew.map((w) => ({ ...w, rate: '' })))
                }}
              />
            </Field>
            {run && (
              <Field
                label="Production plan"
                hint="Select a plan for this date. Confirm actual shift, time and output."
              >
                <Select
                  value={booking}
                  onChange={(e) => {
                    setBooking(e.target.value)
                    const job = jobs.find((j) => j.id === e.target.value)
                    if (!job) return
                    setMachine(job.machine_id)
                    pick(products.data?.find((i) => i.id === job.product_id))
                    clockChange(local(job.starts_at).slice(11), local(job.ends_at).slice(11))
                  }}
                >
                  <option value="">Manual run</option>
                  {jobs.map((j) => (
                    <option key={j.id} value={j.id}>
                      {local(j.starts_at).slice(11)} ·{' '}
                      {products.data?.find((i) => i.id === j.product_id)?.name} ·{' '}
                      {molds.data?.find((m) => m.id === j.mold_id)?.code} · {j.units} planned
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {qc ? (
              <Field label="Run · product · pending">
                <Select required value={job} onChange={(e) => setJob(e.target.value)}>
                  <option value="">Select run</option>
                  {inspections
                    .filter((r) => r.pending > 0)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.reference_no} · {r.product} · {r.pending}
                      </option>
                    ))}
                </Select>
              </Field>
            ) : pack ? (
              <Field label="Unpacked product" hint="Verify opening counts in Inventory → Packing first.">
                <Select required value={source} onChange={(e) => choose(e.target.value)}>
                  <option value="">Select stock</option>
                  {packing.data
                    ?.filter((p) => p.verified && !p.unclassified && p.unpacked > 0)
                    .map((p) => (
                      <option key={p.item_id} value={p.item_id}>
                        {p.name} · {p.unpacked} units
                      </option>
                    ))}
                </Select>
              </Field>
            ) : (
              <Field
                required={sort}
                label="Source store · RM type"
                hint={!sources.length ? 'No eligible stock in ' + allowed.join(' / ') : undefined}
              >
                <Select required value={source} onChange={(e) => {
                  const id = e.target.value
                  choose(id)
                  if (sort) {
                    input(String(sources.find((row) => row.id === id)?.qty ?? ''))
                    output('')
                    setWaste([])
                  }
                }}>
                  <option value="">Choose stock</option>
                  {sources.map((r) => (
                    <option key={r.id} value={r.id}>
                      {[r.store, r.detail, r.rm_type, kg(r.qty)].filter(Boolean).join(' · ')}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {opening && (
              <>
                <Field label="Verified RM type">
                  <Select name="rm" required>
                    <option value="">Select material</option>
                    {stock
                      .filter((s) => s.store === 'Bulk RM')
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.rm_type}
                        </option>
                      ))}
                  </Select>
                </Field>
                <Field label="Verified store">
                  <Select name="store">
                    <option>Crushed</option>
                    <option>Dried</option>
                  </Select>
                </Field>
              </>
            )}
            {run && <ProductPicker company={company} id={product?.id ?? ''} select={pick} />}
            {(process || run) && (
              <>
                <MachineSelect
                  company={company}
                  conversion={process}
                  process={process ? stage : ''}
                  value={machine}
                  change={setMachine}
                />
                <Field label="Start time">
                  <Input
                    type="time"
                    name="start"
                    value={start}
                    onChange={(e) => clockChange(e.target.value, end)}
                  />
                </Field>
                <Field label="End time" hint="Earlier time ends next day">
                  <Input
                    type="time"
                    name="end"
                    value={end}
                    onChange={(e) => clockChange(start, e.target.value)}
                  />
                </Field>
                <Field label="Overhead · LKR">
                  <Input type="number" name="overhead" min={0} step=".01" defaultValue="0" />
                </Field>
              </>
            )}
            {run && (
              <>
                <Field label="Shift">
                  <Select name="shift" value={shift} onChange={(e) => setShift(e.target.value)}>
                    <option>Day</option>
                    <option>Night</option>
                  </Select>
                </Field>
                <Field label="Working hours">
                  <Input
                    type="number"
                    name="hours"
                    required
                    min=".01"
                    max={24}
                    step=".01"
                    value={hours}
                    onChange={(e) => setHours(e.target.value)}
                  />
                </Field>
              </>
            )}
            <Field
              required={sort}
              hint={sort ? 'Available stock is filled in automatically. Reduce it for a partial batch.' : undefined}
              label={
                qc
                  ? 'Checked pieces'
                  : pack
                    ? 'Taken for packing'
                    : sale || opening
                      ? 'Quantity · kg'
                      : 'Input · kg'
              }
            >
              <Input
                required
                type="number"
                min={qc || pack ? 1 : 0.000001}
                step={qc || pack ? 1 : 0.000001}
                max={qc ? check?.pending : pack ? selectedPack?.unpacked : src?.qty}
                value={qty}
                onChange={(e) => {
                  const next = e.target.value
                  if ((qc || pack) && (!out || out === qty)) output(next)
                  if (process && crew.length === 1) setCrew([{ ...crew[0]!, qty: next }])
                  input(next)
                }}
              />
            </Field>
            {!opening && !sale && (
              <Field
                required={sort}
                error={pureTooHigh ? 'Pure RM must be less than input.' : undefined}
                label={
                  qc
                    ? 'Passed pieces'
                    : pack
                      ? 'Packed pieces'
                      : run
                        ? 'Produced pieces'
                        : sort
                          ? 'Pure · kg'
                          : 'Output · kg'
                }
              >
                <Input
                  type="number"
                  required
                  min={qc ? 0 : run || pack ? 1 : 0.000001}
                  max={sort && qty ? (Number(qty) - 0.000001).toFixed(6) : undefined}
                  step={qc || pack || run ? 1 : 0.000001}
                  value={out}
                  onChange={(e) => output(e.target.value)}
                />
              </Field>
            )}
            {qc && (
              <>
                <Field label="Checked by">
                  <Select name="checker" required>
                    {staffOptions('')}
                  </Select>
                </Field>
                {loss > 0 && (
                  <>
                    <Field label="Measured damage · kg">
                      <Input type="number" name="weight" step=".000001" required min=".000001" />
                    </Field>
                    <Field label="Recycle via">
                      <Select name="route">
                        <option>Crusher</option>
                        <option>Shredder</option>
                      </Select>
                    </Field>
                  </>
                )}
              </>
            )}
            {pack && (
              <Field label="Packing method">
                <DocumentChoice company={company} kind="packing" name="method" />
              </Field>
            )}
            {sale && (
              <>
                <Field label="Customer">
                  <CustomerInput company={company} name="customer" value={customer} change={setCustomer} />
                </Field>
                <Field label="Price per kg · LKR">
                  <Input
                    type="number"
                    required
                    min=".01"
                    step=".01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                </Field>
                <Field label="Payment method">
                  <Select
                    value={method}
                    onChange={(e) => {
                      setMethod(e.target.value)
                      setPaid('0')
                    }}
                  >
                    {['credit', 'cash', 'bank_transfer', 'cheque', 'other'].map((m) => (
                      <option key={m} value={m}>
                        {titleCase(m)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Received now">
                  <Input
                    required
                    type="number"
                    disabled={method === 'credit'}
                    min={0}
                    max={total}
                    step=".01"
                    value={paid}
                    onChange={(e) => setPaid(e.target.value)}
                  />
                </Field>
              </>
            )}
          </div>
          {sort && (
            <>
              <SectionTitle
                title="Recoverable waste"
                description="Use approved inventory values in LKR. Remaining input cost goes to pure RM."
                actions={
                  <Button type="button" variant="secondary" onClick={() => setWaste([...waste, blank()])}>
                    Add waste
                  </Button>
                }
              />
              {waste.map((w, i) => {
                const set = (k: string, v: string) =>
                  setWaste(waste.map((x, j) => (i === j ? { ...x, [k]: v } : x)))
                return (
                  <div className="factory-line" key={i}>
                    <Field label="Waste category">
                      <Select required value={w.id} onChange={(e) => set('id', e.target.value)}>
                        <option value="">Select category</option>
                        {labels
                          .filter((l) => l.kind === 'Waste')
                          .map((l) => (
                            <option value={l.id} key={l.id}>
                              {l.name}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    <Field label="Waste kg">
                      <Input
                        required
                        type="number"
                        min=".000001"
                        step=".000001"
                        value={w.qty}
                        onChange={(e) => set('qty', e.target.value)}
                      />
                    </Field>
                    <Field label="Allocated cost · LKR">
                      <Input
                        required
                        type="number"
                        min=".01"
                        step=".01"
                        value={w.rate}
                        onChange={(e) => set('rate', e.target.value)}
                      />
                    </Field>
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => setWaste(waste.filter((_, j) => i !== j))}
                    >
                      Remove
                    </Button>
                  </div>
                )
              })}
              <div className="sorting-garbage" aria-live="polite">
                <strong>Auto garbage · {qty && out && loss >= 0 ? kg(loss) : '—'}</strong>
                <small>Bulk input − Pure RM − Recoverable waste</small>
              </div>
            </>
          )}
          {!sale && !opening && !qc && (
            <>
              <SectionTitle
                title="Workers"
                description={
                  process
                    ? 'Split input kg across workers once. Rates use the process and work date.'
                    : 'Activity log only. No additional wage is generated.'
                }
                actions={
                  <>
                    {process && crew.length > 1 && Number(qty) > 0 && (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          const parts = splitKilograms(Number(qty),crew.length)
                          setCrew(crew.map((w,i)=>({...w,qty:String(parts[i])})))
                        }}
                      >
                        Split kg equally
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        setCrew([
                          ...crew,
                          {
                            ...blank(),
                            qty:
                              process && allocated < Number(qty)
                                ? String(Number((Number(qty) - allocated).toFixed(6)))
                                : '',
                          },
                        ])
                      }
                    >
                      Add worker
                    </Button>
                  </>
                }
              />
              {process && !options.length && (
                <p role="alert">
                  Add conversion type “{stage}” and an effective rate in Master → Rate master.
                </p>
              )}
              {crew.map((w, i) => {
                const set = (k: string, v: string) =>
                  setCrew(crew.map((x, j) => (i === j ? { ...x, [k]: v } : x)))
                return (
                  <div className="factory-line" key={i}>
                    <Field label={run && !i ? 'Operator' : 'Employee'}>
                      <Select required value={w.id} onChange={(e) => set('id', e.target.value)}>
                        {staffOptions(w.id)}
                      </Select>
                    </Field>
                    {process && (
                      <>
                        <Field label="Assigned kg">
                          <Input
                            type="number"
                            step=".000001"
                            required
                            min=".000001"
                            value={w.qty}
                            onChange={(e) => set('qty', e.target.value)}
                          />
                        </Field>
                        <Field label="Rate per kg" hint={'Estimated pay · ' + money(earnings[i])}>
                          <Select
                            required
                            value={options.length === 1 ? options[0]?.id : w.rate}
                            onChange={(e) => set('rate', e.target.value)}
                          >
                            <option value="">Select rate</option>
                            {options.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.work_type} · {money(r.rate_per_kg)}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      </>
                    )}
                    {i > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setCrew(crew.filter((_, j) => i !== j))}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                )
              })}
            </>
          )}
          <Field label="Notes">
            <Textarea name="notes" maxLength={1000} />
          </Field>
          <label className="work-check">
            <input required type="checkbox" />I verified the quantities and posting details.
          </label>
          {timeError && <p role="alert">Enter both start and end times. They must differ.</p>}
          {stalePlan && (
            <p role="alert">Plan no longer matches. Select a valid plan or switch to Manual run.</p>
          )}
          {invalid && !pureTooHigh && loss < 0 && !run && <p role="alert">Output and waste cannot exceed input.</p>}
          {process && Number(allocated.toFixed(6)) !== Number(qty) && (
            <p role="alert">Assign exactly {qty} kg across the crew.</p>
          )}
          {problem && <ErrorState error={problem.error} />}
          {post.isError && <ErrorState error={post.error} />}
          <div className="row-actions">
            <Button type="button" variant="secondary" onClick={close} disabled={post.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={invalid} loading={post.isPending}>
              {sale ? 'Post invoice' : 'Save record'}
            </Button>
          </div>
        </form>
        <aside className="factory-preview">
          <small>LIVE PREVIEW</small>
          <b>
            {src
              ? [src.rm_type, src.detail].filter(Boolean).join(' · ')
              : pack
                ? selectedPack?.name
                : check?.product}
          </b>
          <dl className="metric-list">
            {process && (
              <>
                <div>
                  <dt>Unassigned kg</dt>
                  <dd>{quantity(Number(qty) - allocated, 6)}</dd>
                </div>
                <div>
                  <dt>Estimated crew pay</dt>
                  <dd>{money(earnings.reduce((sum, n) => sum + n, 0))}</dd>
                </div>
              </>
            )}
            {run && (
              <>
                <div>
                  <dt>Working hours</dt>
                  <dd>{hours}</dd>
                </div>
                <div>
                  <dt>Units / kg</dt>
                  <dd>{Number(qty) > 0 ? quantity(Number(out) / Number(qty)) : '—'}</dd>
                </div>
              </>
            )}
            {src && (
              <>
                <div>
                  <dt>Available</dt>
                  <dd>{kg(src.qty)}</dd>
                </div>
                <div>
                  <dt>After posting</dt>
                  <dd>{kg(src.qty - Number(qty))}</dd>
                </div>
              </>
            )}
            {sort && (
              <>
                <div>
                  <dt>Pure</dt>
                  <dd>{kg(Number(out))}</dd>
                </div>
                <div>
                  <dt>Waste</dt>
                  <dd>{kg(sumWaste)}</dd>
                </div>
              </>
            )}
            {run && (
              <div>
                <dt>Product</dt>
                <dd>{product?.name ?? '—'}</dd>
              </div>
            )}
            {process && (
              <>
                <div>
                  <dt>{stage} output</dt>
                  <dd>{kg(Number(out))}</dd>
                </div>
              </>
            )}
            {qc && check && (
              <>
                <div>
                  <dt>Passed</dt>
                  <dd>{quantity(out)} units</dd>
                </div>
                <div>
                  <dt>Still to check</dt>
                  <dd>{quantity(check.pending - Number(qty))} units</dd>
                </div>
              </>
            )}
            {pack && selectedPack && (
              <div>
                <dt>Unpacked before</dt>
                <dd>{quantity(selectedPack.unpacked)} units</dd>
                <dt>Packed after</dt>
                <dd>{quantity(selectedPack.total - selectedPack.unpacked + Number(out))} units</dd>
                <dt>Total unpacked after packing</dt>
                <dd>{quantity(selectedPack.unpacked - Number(out))} units</dd>
              </div>
            )}
            {!sale && !opening && !qc && (
              <div>
                <dt>Crew</dt>
                <dd>{crew.filter((r) => !!r.id).length}</dd>
              </div>
            )}
          </dl>
          <strong aria-live="polite">
            {sale
              ? money(total) +
                ' · ' +
                (Number(paid) === total ? 'Paid' : Number(paid) ? 'Partial' : 'Unpaid') +
                ' · Balance ' +
                money(total - Number(paid))
              : run
                ? 'To QC · ' + out + ' pieces'
                : opening
                  ? 'Verify physical stock before posting'
                  : qc
                    ? 'Damage · ' + loss + ' pieces'
                    : pack
                      ? 'Unpacked from this batch · ' + loss
                      : sort
                        ? 'Garbage · ' + (qty && out && loss >= 0 ? kg(loss) : '—')
                        : 'Loss · ' + kg(loss) + (process ? ' · Allocated ' + kg(allocated) : '')}
          </strong>
        </aside>
      </div>
    </Dialog>
  )
}
