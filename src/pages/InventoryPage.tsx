import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Boxes, ClipboardList, PackageSearch, Scale, Warehouse } from 'lucide-react'
import { Dialog } from '../components/Dialog'
import { api } from '../lib/api'
import { money, numberValue, quantity, shortDate, titleCase } from '../lib/format'
import type { InventoryPosition, InventorySummary } from '../types/api'
import { useAppContext } from '../layout/AppShell'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Select,
  LoadingState,
  PageHeader,
  Pagination,
  SearchBox,
  SectionTitle,
  StatCard,
  TableWrap,
  Tabs,
} from '../components/UI'

type InventoryTab = 'bulk' | 'chip' | 'finished' | 'report'
type Stage = 'bulk' | 'chip' | 'finished'

const pageSize = 30

function stagePath(stage: Stage) {
  return stage === 'chip' ? '/inventory/chips' : `/inventory/${stage}`
}

function PositionTable({
  rows,
  companyName,
  shared,
}: {
  rows: InventoryPosition[]
  companyName: string
  shared: boolean
}) {
  if (!rows.length) return <EmptyState message="No inventory items match this view." />
  return (
    <TableWrap>
      <table>
        <thead>
          <tr>
            <th>SKU</th>
            <th>Item</th>
            <th>Stage</th>
            <th>{shared ? 'Warehouse' : companyName} availability</th>
            <th className="numeric">{companyName} stock</th>
            <th className="numeric">Shared warehouse</th>
            <th className="numeric">Selling price</th>
            <th className="numeric">{companyName} avg. cost</th>
            <th className="numeric">{companyName} value</th>
            <th>Last {companyName} movement</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.item_id}>
              <td className="mono">{row.sku || '—'}</td>
              <td>
                <strong>{row.item_name}</strong>
                <span className="table-subtext">
                  {row.unit}
                  {!row.is_active && ' · Inactive'}
                </span>
              </td>
              <td>
                <Badge tone="info">{titleCase(row.stage)}</Badge>
              </td>
              <td>
                <Badge
                  tone={
                    numberValue(shared ? row.shared_quantity_on_hand : row.quantity_on_hand) > 0
                      ? 'success'
                      : 'danger'
                  }
                >
                  {numberValue(shared ? row.shared_quantity_on_hand : row.quantity_on_hand) > 0
                    ? 'Available'
                    : 'Out of stock'}
                </Badge>
              </td>
              <td className="numeric">
                <strong>{quantity(row.quantity_on_hand, 6)}</strong>
              </td>
              <td className="numeric">{quantity(row.shared_quantity_on_hand, 6)}</td>
              <td className="numeric">
                {row.stage === 'finished' && numberValue(row.selling_price) > 0 ? (
                  <strong>{money(row.selling_price)}</strong>
                ) : (
                  '—'
                )}
              </td>
              <td className="numeric">{money(row.average_unit_cost)}</td>
              <td className="numeric">
                <strong>{money(row.inventory_value)}</strong>
              </td>
              <td>{shortDate(row.last_movement_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  )
}

export function InventoryPage() {
  const { me } = useAppContext()
  const [tab, setTab] = useState<InventoryTab>('finished')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [detailView, setDetailView] = useState<'finished' | 'shared' | null>(null)
  const [detailPage, setDetailPage] = useState(1)

  const [scope, setScope] = useState(me.active_company_id)
  const [availability, setAvailability] = useState('')
  const companies = (me.companies ?? []).filter(
    (c) =>
      c.company_id !== me.active_company_id &&
      c.permission_codes.some((code) => code === 'inventory.read' || code === 'system.admin'),
  )
  const selected = companies.find((c) => c.company_id === scope)
  const owner = selected?.company_id ?? me.active_company_id
  const code = selected?.code ?? me.active_company_code
  const shared = scope === 'shared'
  const label = shared ? 'Shared warehouse' : code
  const permissions = selected?.permission_codes ?? me.permission_codes ?? []
  const canReport = permissions.includes('reports.read') || permissions.includes('system.admin')
  const stage = tab === 'report' ? null : tab
  const stock = availability ? (shared ? 'shared_' : 'owned_') + availability : undefined
  const summaryQuery = useQuery({
    queryKey: ['inventory', 'summary', owner],
    queryFn: ({ signal }) => api.get<InventorySummary>('/inventory/summary', undefined, signal, owner),
  })
  const positionQuery = useQuery({
    queryKey: ['inventory', 'position', owner, tab, page, search, stock],
    queryFn: ({ signal }) =>
      api.list<InventoryPosition>(
        stage ? stagePath(stage) : '/reports/inventory',
        { page, page_size: pageSize, q: search, descending: false, stock },
        signal,
        owner,
      ),
    enabled: !!stage || canReport,
  })
  const detailQuery = useQuery({
    queryKey: ['inventory', 'detail', owner, detailView, detailPage],
    queryFn: ({ signal }) =>
      api.list<InventoryPosition>(
        '/inventory/position',
        {
          page: detailPage,
          page_size: 25,
          descending: false,
          ...(detailView === 'finished' ? { stage: 'finished' } : {}),
        },
        signal,
        owner,
      ),
    enabled: detailView !== null,
  })

  const summary = summaryQuery.data
  const stageCount = (value: Stage) => {
    const row = value === 'chip' ? summary?.chips : summary?.[value]
    return row?.line_count ?? row?.item_count
  }
  const stages = summary ? [summary.bulk, summary.chips, summary.finished] : []
  const lines = stages.reduce((n, r) => n + Number(r.line_count ?? r.item_count), 0)
  const inStock = stages.reduce((n, r) => n + numberValue(shared ? r.shared_in_stock : r.in_stock), 0)
  const amount = (kind: 'bulk' | 'chips' | 'finished', warehouse = shared) =>
    quantity(warehouse ? summary?.[kind].shared_total_quantity : summary?.[kind].total_quantity, 6)
  const totals = (warehouse: boolean) =>
    amount('bulk', warehouse) +
    ' kg bulk · ' +
    amount('chips', warehouse) +
    ' kg chips · ' +
    amount('finished', warehouse) +
    ' units'

  const changeTab = (value: InventoryTab) => {
    setTab(value)
    setPage(1)
    setSearch('')
  }
  const openDetail = (view: 'finished' | 'shared') => {
    setDetailPage(1)
    setDetailView(view)
  }

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Stock & availability"
        title="Inventory"
        description="Bulk → Chips → Finished products. Warehouse quantities include both companies. Costs and values belong to the named company."
      />
      <nav className="row-actions inventory-scopes" aria-label="Stock ownership">
        {[
          { company_id: me.active_company_id, code: me.active_company_code },
          ...companies,
          { company_id: 'shared', code: 'Shared warehouse' },
        ].map((c) => (
          <Button
            key={c.company_id ?? c.code}
            size="small"
            aria-pressed={scope === c.company_id}
            variant={scope === c.company_id ? 'primary' : 'ghost'}
            onClick={() => {
              setScope(c.company_id)
              changeTab(tab === 'report' ? 'finished' : tab)
              setAvailability('')
              setDetailView(null)
            }}
          >
            {c.code}
          </Button>
        ))}
      </nav>
      {summaryQuery.isLoading ? (
        <LoadingState label="Valuing inventory…" />
      ) : summaryQuery.isError ? (
        <ErrorState error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} />
      ) : (
        summary && (
          <div className="staff-summary attendance-summary">
            <StatCard
              label="Bulk material"
              icon={PackageSearch}
              tone="amber"
              value={amount('bulk') + ' kg'}
              hint={label}
              pressed={tab === 'bulk'}
              onClick={() => changeTab('bulk')}
            />
            <StatCard
              label="Chips"
              icon={Scale}
              tone="purple"
              value={amount('chips') + ' kg'}
              hint={label}
              pressed={tab === 'chip'}
              onClick={() => changeTab('chip')}
            />
            <StatCard
              label="Finished products"
              icon={Boxes}
              tone="green"
              value={amount('finished') + ' units'}
              hint="Quantities & prices"
              onClick={() => openDetail('finished')}
            />
            <StatCard
              label="In stock"
              icon={Warehouse}
              tone="green"
              value={inStock + ' / ' + lines}
              hint={label + ' · items'}
              pressed={availability === 'in'}
              onClick={() => {
                setAvailability(availability === 'in' ? '' : 'in')
                setPage(1)
              }}
            />
            <StatCard
              label="Shared warehouse"
              icon={ClipboardList}
              tone="slate"
              value={stages.reduce((n, r) => n + numberValue(r.shared_in_stock), 0)}
              hint="Items in stock · CK + AR"
              onClick={() => openDetail('shared')}
            />
            <StatCard
              label={code + ' stock value'}
              icon={Boxes}
              tone="blue"
              value={money(summary.total_value)}
              hint="All stages · LKR"
            />
          </div>
        )
      )}
      <Tabs
        value={tab}
        onChange={changeTab}
        ariaLabel="Inventory sections"
        items={[
          { value: 'finished', label: 'Finished products', icon: Boxes, count: stageCount('finished') },
          { value: 'bulk', label: 'Bulk', icon: PackageSearch, count: stageCount('bulk') },
          { value: 'chip', label: 'Chips', icon: Scale, count: stageCount('chip') },
          ...(canReport
            ? [{ value: 'report' as const, label: 'Read-only report', icon: ClipboardList }]
            : []),
        ]}
      />

      <Card className={stage ? '' : 'print-area'}>
        <SectionTitle
          title={label + ' · ' + (stage ? titleCase(stage) + ' stock' : 'Inventory report')}
          description={'Read only · ' + code + ' ownership alongside physical warehouse quantities.'}
          actions={
            !stage &&
            canReport && (
              <Button variant="secondary" onClick={() => window.print()}>
                Print page / save PDF
              </Button>
            )
          }
        />
        <div className="toolbar no-print">
          <SearchBox
            value={search}
            onChange={(value) => {
              setSearch(value)
              setPage(1)
            }}
            placeholder="Search item name"
          />
          <Select
            aria-label="Availability"
            value={availability}
            onChange={(e) => {
              setAvailability(e.target.value)
              setPage(1)
            }}
          >
            <option value="">All quantities</option>
            <option value="in">In stock</option>
            <option value="out">Out of stock</option>
          </Select>
        </div>
        {positionQuery.isLoading ? (
          <LoadingState />
        ) : positionQuery.isError ? (
          <ErrorState error={positionQuery.error} onRetry={() => void positionQuery.refetch()} />
        ) : (
          <>
            <PositionTable rows={positionQuery.data?.items ?? []} companyName={code} shared={shared} />
            <Pagination
              page={page}
              pages={positionQuery.data?.pages ?? 0}
              total={positionQuery.data?.total ?? 0}
              onChange={setPage}
            />
          </>
        )}
      </Card>
      <Dialog
        open={detailView !== null}
        title={detailView === 'finished' ? 'Finished products details' : 'Shared warehouse stock details'}
        description={
          detailView === 'finished'
            ? `Finished-product quantities, valuation, and selling prices for ${code}.`
            : `Physical warehouse amounts across CK Plastics and AR Creation, with ${code} ownership and valuation.`
        }
        size="wide"
        onClose={() => setDetailView(null)}
        footer={<Button onClick={() => setDetailView(null)}>Close</Button>}
      >
        {summary && detailView ? (
          <div className="inventory-detail-summary">
            <div>
              <span>Lines</span>
              <strong>{detailView === 'finished' ? stageCount('finished') : lines}</strong>
            </div>
            <div>
              <span>{code} quantity</span>
              <strong>
                {detailView === 'finished' ? amount('finished', false) + ' units' : totals(false)}
              </strong>
            </div>
            <div>
              <span>Shared quantity</span>
              <strong>
                {detailView === 'finished' ? amount('finished', true) + ' units' : totals(true)}
              </strong>
            </div>
            <div>
              <span>{code} value</span>
              <strong>
                {money(detailView === 'finished' ? summary.finished.total_value : summary.total_value)}
              </strong>
            </div>
          </div>
        ) : null}
        {detailQuery.isLoading ? (
          <LoadingState label="Loading inventory details..." />
        ) : detailQuery.isError ? (
          <ErrorState error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />
        ) : (
          <>
            <PositionTable
              rows={detailQuery.data?.items ?? []}
              companyName={code}
              shared={shared || detailView === 'shared'}
            />
            <Pagination
              page={detailQuery.data?.page ?? detailPage}
              pages={detailQuery.data?.pages ?? 0}
              total={detailQuery.data?.total ?? 0}
              onChange={setDetailPage}
            />
          </>
        )}
      </Dialog>
    </div>
  )
}
