import { Ratio } from './ProductionReview'
import { SearchSelect as Select } from './SearchSelect'
import {
  conversionSources as stages,
  productionSources,
  acceptsMaterial,
} from '../../shared/factoryRoutes.js'
import { WasteSales } from './WasteSales'
import { MasterNavigation } from './MasterNavigation'
import { SortingReport, type SortRecord } from './SortingReport'
import { productionHours, splitKilograms } from '../lib/productionInputs'
import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { useMaster, useFactory, useProductionShift, type FactoryLabel as Label } from '../lib/productionMaster'
import {
  BULK_RM_TYPES,
  useSavedFieldOptions,
  useRemoveSuggestion,
  normalizeSuggestion,
  mergeFieldOptions,
} from '../lib/fieldSuggestions'
import { money, quantity, shortDate, localIsoDate, titleCase } from '../lib/format'
import type { ConversionType, PieceworkRate, Employee, InventoryItem } from '../types/api'
import { MachineSelect, ProductPicker } from './MachineMaster'
import { ConversionTypeDialog, PieceworkRateDialog } from './ConversionSetupDialogs'
import { PopupSelect } from './PopupSelect'
import { ProductionSuggestion } from './ProductionSuggestion'
import { Review, TransactionDialog as Dialog } from './TransactionDialog'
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
  TableWrap,
  Textarea,
} from './UI'
import { useToast } from './Toast'
import { CustomerInput, DocumentChoice } from './CustomerInput'
import { MaterialFlow } from './MaterialFlow'
import './factory.css'

export type Store = {
  id: string
  name: string
  store: string
  rm_id: string
  rm_type: string
  detail: string
  qty: number
}
export type Inspection = {
  id: string
  reference_no: string
  production_date: string
  product: string
  product_id: string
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
  details: {
    reason?: string
    destination?: string
    route?: string
    damage_kg?: number
    method?: string
    waste?: { category: string; kg: number }[]
  }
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
  pellet_pack: 'Pack pellets',
  pellet_unpack: 'Unpack pellets',
}
type Action = keyof typeof titles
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
  'Packed pellet',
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
    onError: () => {
      void cache.invalidateQueries({ queryKey: ['master', company] })
    },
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

function WasteCategory({ company, labels, value, change, used = [], manage = false }: {
  company: string
  labels: Label[]
  value: string
  change: (id: string) => void
  used?: string[]
  manage?: boolean
}) {
  const cache = useQueryClient()
  const remove = useRemoveSuggestion()
  const categories = labels.filter(row => row.kind === 'Waste')
  async function create(name: string) {
    const existing = categories.find(row => normalizeSuggestion(row.name) === normalizeSuggestion(name))
    if (existing) {
      if (used.includes(existing.id)) throw new Error('This category is already used in another waste row.')
      return existing.id
    }
    const { id } = await api.post<{ id: string }>('/factory', { action: 'label', kind: 'Waste', name }, makeRequestId())
    if (!id) throw new Error('Could not confirm the saved category. Refresh the list and try again.')
    const queryKey = ['master', company, '/factory/labels']
    await cache.cancelQueries({ queryKey })
    cache.setQueryData<Label[]>(queryKey, (rows = labels) =>
      rows.some(row => row.id === id) ? rows : [...rows, { kind: 'Waste', id, name }],
    )
    void cache.invalidateQueries({ queryKey })
    return id
  }
  return (
    <Field label="Waste category" required={!manage}>
      <PopupSelect
        label="Waste category"
        value={value}
        onChange={change}
        options={categories.filter(row => !used.includes(row.id)).map(row => ({ value: row.id, label: row.name }))}
        placeholder="Choose or add a category"
        searchPlaceholder="Search or type waste category"
        customPlaceholder="Type waste category"
        createValue={create}
        createLabel="Save & use"
        maxLength={80}
        removeOption={manage ? id => () => remove('factory', id) : undefined}
      />
    </Field>
  )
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
  const [switching, setSwitching] = useState(false)
  const switchId = useId()
  const post = usePost(company, () => {
    setName('')
    setSwitching(false)
  })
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
            ? 'Enter the price on each purchase or set an optional fallback rate.'
            : 'Use these categories to separate recoverable waste during sorting.'
        }
      />
      {write && kind === 'Waste' && (
        <WasteCategory company={company} labels={labels.data} value={name} change={setName} manage />
      )}
      {write && kind === 'RM' && (
        <div className="toolbar">
          <ProductionSuggestion
            label="Material type"
            choices={options}
            removeOption={(value) => {
              if (
                BULK_RM_TYPES.some((preset) => normalizeSuggestion(preset) === normalizeSuggestion(value))
              )
                return
              const row = labels.data.find(
                (x) => x.kind === kind && normalizeSuggestion(x.name) === normalizeSuggestion(value),
              )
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
          <section className="form-stack">
            <SectionTitle
              title="Switch to staged production"
              description="Reconcile existing balances and worker rates before enabling this permanent change."
            />
            {admin && (
              <>
                <Button variant="secondary" onClick={() => setSwitching(true)}>
                  Enable staged production
                </Button>
                <Dialog
                  open={switching}
                  title="Enable staged production"
                  onClose={() => setSwitching(false)}
                  closeDisabled={post.isPending}
                  summary={
                    <Review
                      label="Production workflow"
                      value="Staged production"
                      rows={[
                        ['Legacy chips', 'Classify in Stores'],
                        ['New runs', 'QC required'],
                        ['Existing conversions and runs', 'Locked for replacement'],
                      ]}
                      warning="This switch is permanent."
                    />
                  }
                  footer={
                    <>
                      <Button
                        variant="secondary"
                        disabled={post.isPending}
                        onClick={() => setSwitching(false)}
                      >
                        Cancel
                      </Button>
                      <Button type="submit" form={switchId} loading={post.isPending}>
                        Enable staged production
                      </Button>
                    </>
                  }
                >
                  <form
                    id={switchId}
                    className="form-stack"
                    onSubmit={(e) => {
                      e.preventDefault()
                      post.mutate({ action: 'enable', confirm: true })
                    }}
                  >
                    <p>
                      Check opening stock, classify any legacy chips in Stores after switching, and verify
                      that the correct rates are available for each production process.
                    </p>
                    <label className="work-check">
                      <input type="checkbox" required />I confirm this company is ready for the permanent
                      switch.
                    </label>
                  </form>
                  {post.isError && <ErrorState error={post.error} />}
                </Dialog>
              </>
            )}
          </section>
        ))}
      {post.isError && <ErrorState error={post.error} />}
    </Card>
  )
}

export function FactoryPanel({
  company,
  area,
  canProcess = false,
  launch,
  write,
  initialProduct,
  readSales = true,
  canPack = false,
  canSell = false,
}: {
  canPack?: boolean
  canSell?: boolean
  readSales?: boolean
  company: string
  canProcess?: boolean
  launch?: { stage: string; source: string; rm: string } | undefined
  area: Action | 'stores' | 'summary' | 'pellets'
  write: boolean
  initialProduct?: InventoryItem | null
}) {
  const [group, setGroup] = useState(
    area === 'qc' ? 'Pending' : area === 'run' ? 'Final products' : 'All processes',
  )
  const [operation, setOperation] = useState(launch?.stage ?? 'Shredder')
  const [action, setAction] = useState<Action | undefined>(
    write && launch?.stage && (area === 'process' || area === 'run' || area === 'sort') ? area : undefined,
  )
  const [showHistory, setShowHistory] = useState(false)
  const [historyPage, setHistoryPage] = useState(1)
  const views =
    area === 'stores'
      ? (['Material stores', 'Production & packing history'] as const)
      : area === 'waste' && readSales
        ? (['Waste stock', 'Waste sales history'] as const)
        : null
  const historyOpen = !!views && showHistory
  const [wasteTab, setWasteTab] = useState<'Sales' | 'Invoices'>('Sales')
  const [wasteRevision, setWasteRevision] = useState(0)
  const [sortingRevision, setSortingRevision] = useState(0)
  const [inspection, setInspection] = useState('')
  const [search, setSearch] = useState('')
  const [store, setStore] = useState(area === 'stores' ? (launch?.source ?? '') : '')
  const [rm, setRm] = useState(area === 'stores' ? (launch?.rm ?? '') : '')
  const stock = useMaster<Store>(company, '/factory/stores')
  const qc = useMaster<Inspection>(company, '/factory/qc', area === 'qc')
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
  const recycling = area === 'qc' && group === 'Recycling stock'
  const processes =
    area === 'process'
      ? group === 'All processes'
        ? ['Shredder', 'Crusher', 'Washing', 'Dryer', 'Hopper Dryer']
        : group === 'Shredder & Crusher'
          ? ['Shredder', 'Crusher']
          : ['Washing', 'Dryer', 'Hopper Dryer']
      : area === 'run'
        ? group === 'Pellets'
          ? ['Pellet']
          : ['run']
        : []
  const filtered = list.filter(
    (s) =>
      (!recycling || s.store === 'Damaged') &&
      (!processes.length || processes.some((op) => acceptsMaterial(op, s))) &&
      (!store || s.store === store) &&
      (!rm || rm === s.rm_id) &&
      (!material ||
        (area === 'waste' ? s.store === 'Waste' : ['Pellet', 'Packed pellet'].includes(s.store))) &&
      [s.store, s.rm_type, s.detail].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const open = (a: Action, id = '') => {
    setInspection(id)
    setAction(a)
  }
  if (stock.isError || labels.isError) return <ErrorState error={stock.error ?? labels.error} />
  if (!stock.data || !labels.data) return <LoadingState />
  if (area === 'summary') return <MaterialFlow stock={list} active={!!active} />
  const mode = area === 'stores' ? 'opening' : area === 'pellets' ? 'pellet_pack' : area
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
      {area === 'qc' && (
        <MasterNavigation
          secondary
          label="Inspection status"
          items={['Pending', 'Completed', 'Recycling stock']}
          value={group}
          onChange={setGroup}
        />
      )}
      {processes.length > 0 && (
        <>
          <MasterNavigation
            secondary
            label="Operations"
            items={
              area === 'run'
                ? ['Final products', 'Pellets']
                : ['All processes', 'Shredder & Crusher', 'Washing & Drying']
            }
            value={group}
            onChange={setGroup}
          />
          <div className="v2-metrics v2-processes">
            {processes.map((op) => (
              <button
                key={op}
                aria-label={op === 'run' ? 'Record production run' : 'Record ' + op}
                disabled={!active || !write || (op === 'Pellet' && !canProcess)}
                onClick={() => {
                  setOperation(op)
                  open(op === 'run' ? 'run' : 'process')
                }}
              >
                {op === 'Dryer'
                  ? 'Drying'
                  : op === 'Pellet'
                    ? 'Pelletizer'
                    : op === 'run'
                      ? 'Final production'
                      : op}
                <strong>
                  {kg(list.reduce((n, r) => n + (acceptsMaterial(op, r) ? Number(r.qty) : 0), 0))}
                </strong>
                <small>{op === 'run' ? 'Hopper dried · loose pellets' : stages[op]?.join(' · ')}</small>
                <b>{active ? 'Record ' + (op === 'run' ? 'production' : op) : 'Staged workflow off'}</b>
              </button>
            ))}
          </div>
        </>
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
      {!historyOpen && (
        <Card>
          <SectionTitle
            title={
              recycling
                ? 'Recycling stock'
                : processes.length
                  ? 'Eligible material stock'
                  : area === 'stores'
                    ? 'Material stores'
                    : area === 'qc'
                      ? 'Quality control'
                      : area === 'pellets'
                        ? 'Pellet inventory'
                        : area === 'waste'
                          ? 'Waste stock'
                          : titles[mode]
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
              !processes.length &&
              !recycling &&
              (active || material || area === 'pack') && (
                <div className="row-actions">
                  <Button icon={Plus} onClick={() => open(mode)}>
                    {titles[mode]}
                  </Button>
                  {area === 'pellets' && (
                    <Button variant="secondary" onClick={() => open('pellet_unpack')}>
                      Unpack pellets
                    </Button>
                  )}
                </div>
              )
            }
          />
          {area === 'qc' &&
            !recycling &&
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
                    {qc.data
                      .filter((r) => (group === 'Pending' ? r.pending > 0 : r.pending === 0))
                      .map((r) => (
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
          {(area === 'stores' || material || recycling || processes.length > 0) && (
            <>
              <div className="toolbar v2-stock-search">
                <SearchBox placeholder="Material or category" value={search} onChange={setSearch} />
                {!material && !recycling && (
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
                        <th>Available</th>
                        {active && write && processes.length > 0 && <th>Next operation</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((s) => (
                        <tr key={s.id}>
                          <td>
                            <Badge tone="info">{s.store}</Badge>
                          </td>
                          <td>{s.rm_type}</td>
                          <td>{s.detail || '—'}</td>
                          <td>{kg(s.qty)}</td>
                          {active && write && processes.length > 0 && (
                            <td>
                              <div className="row-actions">
                                {processes
                                  .filter((op) => acceptsMaterial(op, s) && (op !== 'Pellet' || canProcess))
                                  .map((op) => (
                                    <Button
                                      key={op}
                                      variant="secondary"
                                      size="small"
                                      disabled={s.qty <= 0}
                                      onClick={() => {
                                        setOperation(op)
                                        open(op === 'run' ? 'run' : 'process', s.id)
                                      }}
                                    >
                                      {op === 'run' ? 'Start run' : op === 'Pellet' ? 'Make pellets' : op}
                                    </Button>
                                  ))}
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </>
          )}
        </Card>
      )}
      {area === 'waste' && historyOpen && (
        <Card>
          <SectionTitle
            title="Waste sales history"
            description="Most recent sales first, including reversed invoices."
            actions={
              write && (
                <Button icon={Plus} onClick={() => open('waste')}>
                  Sell waste
                </Button>
              )
            }
          />
          <MasterNavigation
            label="Waste sales views"
            secondary
            items={['Sales', 'Invoices'] as const}
            value={wasteTab}
            onChange={setWasteTab}
          />
          <WasteSales
            key={wasteRevision}
            company={company}
            stock={list}
            write={write}
            invoices={wasteTab === 'Invoices'}
          />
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
                          r.details.destination,
                          r.details.reason,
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
          {history.data && (
            <Pagination
              page={historyPage}
              pages={history.data.pages}
              total={history.data.total}
              onChange={setHistoryPage}
            />
          )}
        </Card>
      )}
      {action &&
        write &&
        (action !== 'process' || area === 'process' || canProcess) &&
        (active || material || area === 'pack') && (
          <FactoryForm
            company={company}
            canPack={canPack}
            canSell={canSell}
            action={action}
            stock={list}
            labels={labels.data}
            inspections={qc.data ?? []}
            initialStage={action === 'process' ? operation : 'Shredder'}
            preferredSource={launch?.stage === operation ? (launch?.source ?? '') : ''}
            preferredRm={launch?.rm ?? ''}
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
      const fetchPage = (number: number) =>
        api.list<Entry & SortRecord>(
          '/factory/sorting',
          {
            page: number,
            page_size: report ? 100 : 20,
            rm_id: rm || undefined,
            from_date: date || undefined,
            to_date: date || undefined,
          },
          signal,
        )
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
      <MasterNavigation
        label="Sorting views"
        secondary
        items={['Records', 'Report'] as const}
        value={tab}
        onChange={setTab}
      />
      <SectionTitle
        title={report ? 'Sorting report' : 'Sorting history'}
        description="Garbage = Bulk input − Pure RM − Recoverable waste. Yield is the percentage of pure RM."
      />
      <div className="toolbar">
        <Field label="Work date">
          <Input
            type="date"
            value={date}
            max={localIsoDate()}
            onChange={(e) => {
              setDate(e.target.value)
              setPage(1)
            }}
          />
        </Field>
        <Field label="RM type">
          <Select
            value={rm}
            onChange={(e) => {
              setRm(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All RM types</option>
            {[...materials].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        {(date || rm) && (
          <Button
            variant="secondary"
            onClick={() => {
              setDate('')
              setRm('')
              setPage(1)
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      {history.isError ? (
        <ErrorState error={history.error} onRetry={() => void history.refetch()} />
      ) : !history.data ? (
        <LoadingState />
      ) : !history.data.items.length ? (
        <EmptyState message={date || rm ? 'No matching sorting records.' : 'No sorting records yet.'} />
      ) : report ? (
        <SortingReport records={history.data.items} materials={materials} date={date} rm={rm} />
      ) : (
        <>
          <TableWrap layout="records">
            <table aria-label="Sorting history">
              <thead>
                <tr>
                  {[
                    'Work date',
                    'RM type',
                    'Bulk input',
                    'Pure RM',
                    'Yield',
                    'Recoverable waste',
                    'Garbage',
                    'Crew',
                    'Notes',
                  ].map((heading) => (
                    <th key={heading}>{heading}</th>
                  ))}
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
                      <td>{quantity((100 * row.output_qty) / row.input_qty)}%</td>
                      <td>
                        {kg(waste.reduce((sum, line) => sum + Number(line.kg), 0))}
                        {waste.length > 0 && (
                          <small className="table-subtext">
                            {waste.map((line) => line.category + ' ' + kg(line.kg)).join(', ')}
                          </small>
                        )}
                      </td>
                      <td>
                        <Badge tone="warning">{kg(row.loss)}</Badge>
                      </td>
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

export function FactoryForm({
  previewReason,
  initialStage,
  preferredSource,
  preferredRm,
  canPack,
  canSell,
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
  canPack?: boolean
  canSell?: boolean
  previewReason?: string | undefined
  action: Action
  stock: Store[]
  labels: Label[]
  inspections: Inspection[]
  initialStage?: string
  preferredSource?: string
  preferredRm?: string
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
    bag = action === 'pellet_pack' || action === 'pellet_unpack',
    sale = action === 'pellet' || action === 'waste',
    opening = action === 'opening'
  const [date, setDate] = useState(localIsoDate)
  const [shift, setShift] = useState('Day')
  const defaults = useProductionShift(company, process || run, shift)
  const [times, setTimes] = useState<{ start: string; end: string }>()
  const [enteredHours, setHours] = useState<string>()
  const { start, end } = times ?? defaults
  const hours = enteredHours ?? String(defaults.hours)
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
    setTimes({ start: a, end: b })
    if (a && b) setHours(String(productionHours(a, b)))
  }
  const [manual, setManual] = useState(false)
  const [destination, setDestination] = useState('inventory')
  const [stage, setStage] = useState(initialStage ?? 'Shredder')
  const shredder = process && stage === 'Shredder'
  const [source, choose] = useState(() => {
    if (pack || (!qc && selected)) return selected
    if (!preferredSource) return ''
    const options = stock.filter(
      (r) => r.store === preferredSource && r.qty > 0 && (!preferredRm || r.rm_id === preferredRm),
    )
    return options.length === 1 ? options[0]!.id : ''
  })
  const [machine, setMachine] = useState('')
  const [product, pick] = useState<InventoryItem | undefined>(initialProduct ?? undefined)
  const [crew, setCrew] = useState([blank()])
  const [creatingTypeFor, setCreatingTypeFor] = useState<number>()
  const [addingRate, setAddingRate] = useState<{ index: number; type: ConversionType }>()
  const [waste, setWaste] = useState<ReturnType<typeof blank>[]>([])
  const [job, setJob] = useState(selected)
  const formId = useId()
  const [qty, input] = useState(() =>
      sort && source ? String(stock.find((row) => row.id === source)?.qty ?? '') : '',
    ),
    [out, output] = useState('')
  const [customer, setCustomer] = useState('')
  const [enteredPrice, setPrice] = useState<string>(),
    [paid, setPaid] = useState('0')
  const [method, setMethod] = useState('credit')
  const staff = useMaster<Employee>(company, '/factory/crew', !sale && !opening)
  const types = useMaster<ConversionType>(company, '/conversion-types', process)
  const rates = useMaster<PieceworkRate>(company, '/piecework-rates', process)
  const rateMethod = ['Washing', 'Dryer'].includes(stage) ? (manual ? 'Manual' : 'Machine') : undefined
  const methods = useMaster<RateMethod>(
    company,
    '/factory/rate-methods',
    process && !!rateMethod,
  )
  const packing = useMaster<Pack>(company, '/inventory/packing', pack)
  const selectedPack = packing.data?.find((r) => r.item_id === source)
  const savedType = types.data?.find((t) => t.name.toLowerCase() === stage.toLowerCase())
  const type = savedType?.status === 'active' ? savedType : undefined
  const inactiveType = savedType?.status === 'inactive'
  const ratesReady = !!types.data && !!rates.data && (!rateMethod || !!methods.data)
  const options = (rates.data ?? []).filter(
    (r) =>
      !!type &&
      r.conversion_type_id === type.id &&
      (!rateMethod || methods.data?.some((a) => a.enabled && a.rate_id === r.id && a.method === rateMethod)) &&
      r.status === 'active' &&
      date >= r.effective_from &&
      (!r.effective_to || r.effective_to >= date),
  )
  const allowed = sort
    ? ['Bulk RM']
    : opening
      ? ['Legacy chips']
      : sale
        ? [action === 'waste' ? 'Waste' : 'Packed pellet']
        : bag
          ? [action === 'pellet_pack' ? 'Pellet' : 'Packed pellet']
          : run
            ? productionSources
            : (stages[stage] ?? [])
  const sources = stock.filter(
    (s) =>
      s.qty > 0 && (process || run ? acceptsMaterial(run ? 'run' : stage, s) : allowed.includes(s.store)),
  )
  const src = sources.find((r) => r.id === source)
  const check = inspections.find((r) => r.id === job)
  const saleProducts = useMaster<Pick<InventoryItem, 'id' | 'selling_price'>>(
    company, '/order-products', qc && !!canSell && destination === 'sale',
  )
  const masterPrice = qc && check ? saleProducts.data?.find(item => item.id === check.product_id)?.selling_price : undefined
  const price = enteredPrice ?? (Number(masterPrice) > 0 ? String(masterPrice) : '')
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
  const problem = [staff, types, rates, packing, ...(rateMethod ? [methods] : [])].find((q) => q.isError)
  const timeError = (process || run) && (!!start !== !!end || (!!start && start === end))
  const stalePlan =
    run &&
    !!booking &&
    (!selectedJob || machine !== selectedJob.machine_id || product?.id !== selectedJob.product_id)
  const pureTooHigh = sort && !!qty && !!out && Number(out) >= Number(qty)
  const available = qc ? check?.pending : pack ? selectedPack?.unpacked : src?.qty
  const exceeds = available != null && Number(qty) > available
  const invalid =
    !!previewReason ||
    exceeds ||
    (qc && !check) ||
    (pack && (!selectedPack?.verified || !!selectedPack.unclassified)) ||
    (sort && waste.some(row => !labels.some(label => label.kind === 'Waste' && label.id === row.id))) ||
    (sort && (Number(qty) <= 0 || Number(out) <= 0 || pureTooHigh || Number(qty) > Number(src?.qty))) ||
    timeError ||
    stalePlan ||
    (!sale && !run && !opening && loss < 0) ||
    (process && (!type || !options.length || Number(allocated.toFixed(6)) !== Number(qty))) ||
    ((run || process) && !manual && !machine) ||
    (!!src && Number(qty) > src.qty) ||
    (qc && destination !== 'inventory' && !Number(out)) ||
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
  const rows: [string, string | number][] = []
  if (src)
    rows.push(['Source', src.store], ['Available', kg(src.qty)], ['After posting', kg(src.qty - Number(qty))])
  if (process)
    rows.push(
      [stage + ' output', kg(Number(out))],
      ['Unassigned kg', quantity(Number(qty) - allocated, 6)],
      ['Estimated crew pay', money(earnings.reduce((a, b) => a + b, 0))],
    )
  if (run)
    rows.push(
      ['Product', product?.name ?? '—'],
      ['Working hours', hours],
      ['Units / kg', Number(qty) > 0 ? quantity(Number(out) / Number(qty)) : '—'],
    )
  if (sort)
    rows.push(
      ['Pure', kg(Number(out))],
      ['Waste', kg(sumWaste)],
      ['Allocated cost', money(waste.reduce((n, r) => n + Number(r.rate), 0))],
    )
  if (qc && check)
    rows.push(
      ['Passed', quantity(out) + ' units'],
      ['Damaged', quantity(loss) + ' units'],
      ['Still to check', quantity(check.pending - Number(qty)) + ' units'],
      ['Destination', titleCase(destination)],
    )
  if (pack && selectedPack)
    rows.push(
      ['Unpacked before', quantity(selectedPack.unpacked)],
      ['Packed after', quantity(selectedPack.total - selectedPack.unpacked + Number(out))],
      ['Total unpacked after packing', quantity(selectedPack.unpacked - Number(out))],
    )
  if (!sale && !opening && !qc) rows.push(['Crew', crew.filter((r) => !!r.id).length])
  if (sale)
    rows.push(
      ['Received', money(paid)],
      ['Balance', money(total - Number(paid))],
      ['Method', titleCase(method)],
    )
  const warning = exceeds
    ? 'Quantity exceeds the available balance.'
    : pureTooHigh
      ? 'Reduce the pure output to allow for loss or waste.'
      : !run && loss < 0
        ? 'Output and waste cannot exceed input.'
        : process && Number(allocated.toFixed(6)) !== Number(qty)
          ? 'Assign exactly ' + qty + ' kg across the crew.'
          : process && !options.length
            ? 'No effective worker rates for this process.'
            : stalePlan
              ? 'Select a matching plan or use a manual run.'
              : sale && Number(paid) > total
                ? 'Payment exceeds the invoice total.'
                : undefined
  const impact = sale
    ? money(total)
    : run
      ? 'To QC · ' + quantity(out) + ' pieces'
      : opening
        ? kg(Number(qty))
        : qc
          ? destination === 'sale'
            ? money(Number(price) * Number(out))
            : quantity(out) + ' approved'
          : bag
            ? kg(Number(qty)) + ' · Total kg unchanged'
            : pack
              ? quantity(out) + ' packed'
              : sort
                ? 'Garbage · ' + (qty && out && loss >= 0 ? kg(loss) : '—')
                : 'Loss · ' + kg(loss)
  return (
    <Dialog
      open
      title={titles[action]}
      description={
        process
          ? stage + ' · ' + allowed.join(' / ')
          : 'Review quantities and stock movements before posting.'
      }
      onClose={close}
      closeDisabled={post.isPending}
      summary={
        <Review
          label={
            src
              ? [src.rm_type || src.name, src.detail].filter(Boolean).join(' · ')
              : selectedPack?.name || check?.product || titles[action]
          }
          rows={rows}
          value={impact}
          warning={previewReason || warning}
        >
          <Ratio
            label={qc ? 'Pending batch checked' : pack ? 'Loose units taken' : 'Stock used'}
            value={Number(qty)}
            max={Number(available)}
          />
          {(sort || process || qc || pack) && (
            <Ratio
              label={qc ? 'Pass rate' : pack ? 'Packed share' : sort ? 'Pure yield' : 'Output yield'}
              value={Number(out)}
              max={Number(qty)}
            />
          )}
          {process && <Ratio label="Crew allocation" value={allocated} max={Number(qty)} />}
          {run && selectedJob && <Ratio label="Planned output" value={Number(out)} max={selectedJob.units} />}
          {sale && <Ratio label="Payment received" value={Number(paid)} max={total} />}
        </Review>
      }
      footer={
        <>
          <label className="work-check">
            <input form={formId} required type="checkbox" />I verified the quantities and posting details.
          </label>
          <Button type="button" variant="secondary" onClick={close} disabled={post.isPending}>
            Cancel
          </Button>
          <Button form={formId} type="submit" disabled={invalid} loading={post.isPending}>
            {sale ? 'Post invoice' : 'Save record'}
          </Button>
        </>
      }
    >
      {previewReason && <p className="review-warning">{previewReason}</p>}
      <form
        id={formId}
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
            ...(manual ? { method: 'Manual' } : { machine }),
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
                        destination,
                        ...(destination !== 'inventory' ? { confirmed: get('confirmed') === 'on' } : {}),
                        ...(destination !== 'inventory' ? { reason: get('reason') } : {}),
                        ...(destination === 'sale' ? { customer, price: Number(price) } : {}),
                        ...(destination === 'pack' ? { method: get('method') } : {}),
                        ...(loss > 0 ? { route: get('route'), damage_kg: Number(get('weight')) } : {}),
                      }
                    : bag
                      ? { source, crew: ids, method: get('method') }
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
                  setManual(false)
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
                    {local(j.starts_at).slice(11)} · {products.data?.find((i) => i.id === j.product_id)?.name}{' '}
                    · {molds.data?.find((m) => m.id === j.mold_id)?.code} · {j.units} planned
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {qc ? (
            <Field label="Run · product · pending">
              <Select required value={job} onChange={(e) => { setJob(e.target.value); setPrice(undefined) }}>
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
              <Select
                required
                value={source}
                onChange={(e) => {
                  const id = e.target.value
                  choose(id)
                  if (sale) { setPrice(undefined); setPaid('0') }
                  if (sort) {
                    input(String(sources.find((row) => row.id === id)?.qty ?? ''))
                    output('')
                    setWaste([])
                  }
                }}
              >
                <option value="">Choose stock</option>
                {sources.map((r) => (
                  <option key={r.id} value={r.id}>
                    {[r.store, r.detail, r.rm_type, !shredder && kg(r.qty)].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {shredder && (
            <div className="calculated-field" aria-live="polite" aria-atomic="true">
              <span>{src ? 'Available ' + src.store : 'Available stock'}</span>
              <strong>{src ? kg(src.qty) : '—'}</strong>
              {src?.store === 'Pure' && <small>Remaining after sorting and previous Shredder runs</small>}
            </div>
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
              {process && ['Washing', 'Dryer'].includes(stage) && (
                <Field label="Processing method">
                  <Select
                    value={manual ? 'Manual' : 'Machine'}
                    onChange={(e) => {
                      setManual(e.target.value === 'Manual')
                      setMachine('')
                      setCrew(crew.map((w) => ({ ...w, rate: '' })))
                    }}
                  >
                    <option>Machine</option>
                    <option>Manual</option>
                  </Select>
                </Field>
              )}
              {!manual && (
                <MachineSelect
                  company={company}
                  conversion={process}
                  process={process ? stage : ''}
                  value={machine}
                  change={setMachine}
                />
              )}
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
            hint={
              sort ? 'Available stock is filled in automatically. Reduce it for a partial batch.' : undefined
            }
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
          {!opening && !sale && !bag && (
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
          {qc && (canPack || canSell) && (
            <Field label="Approved units">
              <Select value={destination} onChange={(e) => setDestination(e.target.value)}>
                <option value="inventory">Unpacked inventory</option>
                {canPack && <option value="pack">Pack immediately</option>}
                {canSell && <option value="sale">Sell unpacked · credit invoice</option>}
              </Select>
            </Field>
          )}
          {qc && destination !== 'inventory' && (
            <label>
              <input type="checkbox" required name="confirmed" /> I authorize this exceptional release of
              approved units.
            </label>
          )}
          {qc && destination !== 'inventory' && (
            <Field label="Exception reason">
              <Input required name="reason" maxLength={500} />
            </Field>
          )}
          {qc && destination === 'sale' && (
            <>
              <Field label="Customer">
                <CustomerInput company={company} name="customer" value={customer} change={setCustomer} />
              </Field>
              <Field label="Unit price · LKR" hint={masterPrice ? 'Product price ' + money(masterPrice) + ' · editable' : 'Enter the agreed selling price.'}>
                <Input
                  required
                  type="number"
                  min=".01"
                  step=".01"
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
              </Field>
            </>
          )}
          {(pack || bag || (qc && destination === 'pack')) && (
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
                  {['credit', 'cash', 'bank_transfer', 'other'].map((m) => (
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
                <div className="prod-line" key={i}>
                  <WasteCategory
                    company={company}
                    labels={labels}
                    value={w.id}
                    change={id => set('id', id)}
                    used={waste.filter((_, index) => index !== i).map(row => row.id)}
                  />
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
                        const parts = splitKilograms(Number(qty), crew.length)
                        setCrew(crew.map((w, i) => ({ ...w, qty: String(parts[i]) })))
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
            {process && ratesReady && !options.length && (
              <p role="alert">
                {inactiveType ? `The ${stage} conversion type is inactive. Reactivate it before adding a rate.`
                  : rateMethod ? `No approved ${rateMethod} rate for ${stage} on ${date}. An admin can enable it in Master → Rate master.`
                  : `No active worker rate for ${stage} on ${date}.`}
              </p>
            )}
            {crew.map((w, i) => {
              const set = (k: string, v: string) =>
                setCrew(crew.map((x, j) => (i === j ? { ...x, [k]: v } : x)))
              return (
                <div className="prod-line" key={i}>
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
                      <div className="field">
                        <div className="field__label-row">
                          <label className="field__label" htmlFor={formId + '-rate-' + i}>Rate per kg</label>
                          {!previewReason && !inactiveType && (
                            <button
                              type="button"
                              className="text-button"
                              disabled={!date || !ratesReady || post.isPending}
                              onClick={() => type ? setAddingRate({ index: i, type }) : setCreatingTypeFor(i)}
                            >
                              Add rate
                            </button>
                          )}
                        </div>
                        <Select
                          id={formId + '-rate-' + i}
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
                        <span className="field__hint">Estimated pay · {money(earnings[i])}</span>
                      </div>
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
        {timeError && <p role="alert">Enter both start and end times. They must differ.</p>}
        {stalePlan && (
          <p role="alert">Plan no longer matches. Select a valid plan or switch to Manual run.</p>
        )}

        {problem && <ErrorState error={problem.error} />}
        {post.isError && <ErrorState error={post.error} />}
      </form>
      {creatingTypeFor !== undefined && (
        <ConversionTypeDialog
          open
          processName={stage}
          onCreated={(created) => setAddingRate({ index: creatingTypeFor, type: created })}
          onClose={() => setCreatingTypeFor(undefined)}
        />
      )}
      {addingRate && (
        <PieceworkRateDialog
          open
          process={{ type: addingRate.type, date, method: rateMethod }}
          onCreated={(id) => {
            const previous = options.length === 1 ? options[0]!.id : undefined
            setCrew((workers) => workers.map((worker, i) => ({
              ...worker,
              rate: i === addingRate.index ? id : previous ?? worker.rate,
            })))
          }}
          onClose={() => setAddingRate(undefined)}
        />
      )}
    </Dialog>
  )
}

type RateMethod = { rate_id: string; method: string; enabled: boolean }
export function RateMethods({ company, rates }: { company: string; rates: PieceworkRate[] }) {
  const methods = useMaster<RateMethod>(company, '/factory/rate-methods')
  const post = usePost(company, () => {})
  const rows = rates.filter(
    (r) =>
      r.status === 'active' && ['washing', 'dryer'].includes(r.conversion_type?.name?.toLowerCase() ?? ''),
  )
  if (!rows.length) return null
  if (methods.error) return <ErrorState error={methods.error} />
  return (
    <Card>
      <details open={rows.length <= 4}>
        <summary>Approved processing rates ({rows.length})</summary>
        <p>Enable each method separately for this company. Effective dates and worker eligibility still apply.</p>
        {rows.map((r) => (
          <div key={r.id} className="toolbar">
            <strong>
              {r.conversion_type?.name} · {r.work_type} · {money(r.rate_per_kg)}/kg ·{' '}
              {shortDate(r.effective_from)}
            </strong>
            {['Manual', 'Machine'].map((method) => (
              <label key={method}>
                <input
                  type="checkbox"
                  disabled={!methods.data || post.isPending}
                  checked={!!methods.data?.some((m) => m.rate_id === r.id && m.method === method && m.enabled)}
                  onChange={(e) =>
                    post.mutate({ action: 'rate_method', rate_id: r.id, method, enabled: e.target.checked })
                  }
                />{' '}
                {method}
              </label>
            ))}
          </div>
        ))}
      </details>
      {post.error && <ErrorState error={post.error} />}
    </Card>
  )
}
