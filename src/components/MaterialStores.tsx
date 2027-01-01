import { useState } from 'react'
import { acceptsMaterial, conversionSources } from '../../shared/factoryRoutes.js'
import { FactoryForm, type Store } from './Factory'
import { useFactory, useMaster } from '../lib/productionMaster'
import { money, quantity } from '../lib/format'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  Pagination,
  SearchBox,
  SectionTitle,
  TableWrap,
} from './UI'
import { TransactionDialog } from './TransactionDialog'
import { SearchSelect } from './SearchSelect'

type Route = {
  action: 'sort' | 'opening' | 'process' | 'run' | 'pellet_pack' | 'pellet_unpack' | 'pellet' | 'waste'
  label: string
  stage?: string
}

function routes(source: Store, staged: boolean, can: (permission: string) => boolean) {
  const result: Route[] = []
  if (!(source.qty > 0)) return result
  if (staged && can('production.write')) {
    if (source.store === 'Bulk RM') result.push({ action: 'sort', label: 'Sort bulk RM' })
    if (source.store === 'Legacy chips') result.push({ action: 'opening', label: 'Classify legacy chips' })
    if (acceptsMaterial('run', source)) result.push({ action: 'run', label: 'Final production' })
  }
  if (can('inventory.write')) {
    if (staged) {
      for (const stage of Object.keys(conversionSources)) {
        if (acceptsMaterial(stage, source))
          result.push({ action: 'process', label: stage === 'Pellet' ? 'Pelletizer' : stage, stage })
      }
    }
    if (source.store === 'Pellet') result.push({ action: 'pellet_pack', label: 'Pack pellets' })
    if (source.store === 'Packed pellet') result.push({ action: 'pellet_unpack', label: 'Unpack pellets' })
  }
  if (can('sales.write')) {
    if (source.store === 'Waste') result.push({ action: 'waste', label: 'Sell waste' })
    if (source.store === 'Packed pellet') result.push({ action: 'pellet', label: 'Sell pellets' })
  }
  return result
}

const kg = (qty: number) => quantity(qty, 6) + ' kg'
export function MaterialStores({
  company,
  tab,
  can,
  values,
  detail,
}: {
  company: string
  tab: 'overview' | 'bulk' | 'chip' | 'pellets'
  can: (permission: string) => boolean
  values: Map<string, number>
  detail: (id: string) => void
}) {
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState('')
  const [page, setPage] = useState(1)
  const [source, setSource] = useState<Store>()
  const [route, setRoute] = useState<Route>()
  const stock = useMaster<Store>(company, '/factory/stores')
  const labels = useFactory(company)
  if (stock.error || labels.error)
    return (
      <ErrorState
        error={stock.error ?? labels.error}
        onRetry={() => {
          void stock.refetch()
          void labels.refetch()
        }}
      />
    )
  if (!stock.data || !labels.data) return <LoadingState />
  const active = labels.data.some((row) => row.kind === 'Workflow')
  const materials = stock.data.filter((s) => {
    if (tab === 'bulk') return s.store === 'Bulk RM'
    if (tab === 'chip') return !['Bulk RM', 'Waste', 'Pellet', 'Packed pellet'].includes(s.store)
    if (tab === 'pellets') return ['Pellet', 'Packed pellet'].includes(s.store)
    return true
  })
  const filtered = materials.filter(
    (s) =>
      (!stage || stage === s.store) &&
      [s.name, s.rm_type, s.detail, s.store].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / 25)))
  const close = () => {
    setSource(undefined)
    setRoute(undefined)
  }
  const total = filtered.reduce((sum, s) => sum + Number(s.qty), 0)
  return (
    <>
      <Card>
        <SectionTitle
          title={tab === 'pellets' ? 'Pellet inventory' : 'Material stock'}
          description={kg(total) + ' available · Grouped by material and store'}
          actions={
            <div className="stock-filters">
              <SearchSelect
                aria-label="Store"
                value={stage}
                onChange={(e) => {
                  setStage(e.target.value)
                  setPage(1)
                }}
              >
                <option value="">All stores</option>
                {[...new Set(materials.map((s) => s.store))].sort().map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </SearchSelect>
              <SearchBox
                value={search}
                placeholder="Search source or RM"
                onChange={(v) => {
                  setSearch(v)
                  setPage(1)
                }}
              />
            </div>
          }
        />
        {!filtered.length ? (
          <EmptyState message="No matching material stock." />
        ) : (
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  {['Source', 'RM type', 'Store', 'Available', 'Stock value', 'Action'].map((title) => (
                    <th key={title}>{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.slice((current - 1) * 25, current * 25).map((s) => (
                  <tr key={s.id}>
                    <td>
                      {values.has(s.id) ? (
                        <button className="stock-item" onClick={() => detail(s.id)}>
                          {s.name}
                        </button>
                      ) : (
                        s.name
                      )}
                      {s.detail && <small className="table-subtext">{s.detail}</small>}
                    </td>
                    <td>
                      <strong>{s.rm_type}</strong>
                    </td>
                    <td>
                      <Badge tone="info">{s.store}</Badge>
                    </td>
                    <td>
                      <strong>{kg(s.qty)}</strong>
                    </td>
                    <td>{values.has(s.id) ? money(values.get(s.id)) : '—'}</td>
                    <td>
                      {routes(s, active, can).length ? (
                        <Button size="small" variant="secondary" onClick={() => setSource(s)}>
                          Next step →
                        </Button>
                      ) : values.has(s.id) ? (
                        <Button size="small" variant="ghost" onClick={() => detail(s.id)}>
                          History
                        </Button>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pagination
          page={current}
          pages={Math.ceil(filtered.length / 25)}
          total={filtered.length}
          onChange={setPage}
        />
      </Card>
      {source &&
        (route ? (
          <FactoryForm
            company={company}
            stock={stock.data}
            labels={labels.data}
            inspections={[]}
            action={route.action}
            initialStage={route.stage ?? 'Shredder'}
            selected={source.id}
            initialProduct={null}
            close={close}
          />
        ) : (
          <TransactionDialog
            open
            title="Choose next operation"
            description={source.name}
            onClose={close}
            summary={
              <>
                <strong>{kg(source.qty)} available</strong>
                <dl className="metric-list">
                  <div>
                    <dt>RM type</dt>
                    <dd>{source.rm_type}</dd>
                  </div>
                  <div>
                    <dt>Store</dt>
                    <dd>{source.store}</dd>
                  </div>
                  <div>
                    <dt>Stock value</dt>
                    <dd>{values.has(source.id) ? money(values.get(source.id)) : '—'}</dd>
                  </div>
                </dl>
                <p>Stock changes when you confirm the operation.</p>
              </>
            }
            footer={
              <Button variant="secondary" onClick={close}>
                Cancel
              </Button>
            }
          >
            <div className="form-stack">
              {routes(source, active, can).map((option) => (
                <Button variant="secondary" key={option.label} onClick={() => setRoute(option)}>
                  {option.label} →
                </Button>
              ))}
            </div>
          </TransactionDialog>
        ))}
    </>
  )
}
