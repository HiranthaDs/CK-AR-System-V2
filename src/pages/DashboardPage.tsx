import { useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Banknote,
  Boxes,
  Factory,
  PackageCheck,
  ReceiptText,
  Scale,
  ShoppingCart,
  TrendingDown,
  TrendingUp,
  Users,
  WalletCards,
} from 'lucide-react'
import { OwnerDashboard } from '../components/OwnerDashboard'
import { canSeeOwner } from '../lib/ownerPlan'
import { Tabs } from '../components/UI'
import { Link, useSearchParams } from 'react-router-dom'
import { useAppContext } from '../layout/AppShell'
import { canUseNavigation, navItems } from '../layout/navigation'
import { api } from '../lib/api'
import { money, numberValue, quantity, shortDate } from '../lib/format'
import type { DashboardSummary, JsonRecord } from '../types/api'
import { Card, ErrorState, LoadingState, PageHeader, SectionTitle, StatCard } from '../components/UI'

function inventoryValue(rows: JsonRecord[]) {
  return rows.reduce((total, row) => total + numberValue(row.inventory_value), 0)
}

function inventoryQuantity(rows: JsonRecord[]) {
  return rows.reduce((total, row) => total + numberValue(row.quantity_on_hand), 0)
}

function inventoryItemCount(rows: JsonRecord[]) {
  const aggregates = rows.filter((row) => row.item_count !== undefined)
  return aggregates.length
    ? aggregates.reduce((total, row) => total + numberValue(row.item_count), 0)
    : rows.length
}

export function DashboardPage() {
  const { me } = useAppContext()
  const [params, setParams] = useSearchParams()
  if (!canSeeOwner(me.permission_codes)) return <Overview />
  const owner = params.get('view') === 'owner'
  return <div className="page-stack">
    <Tabs ariaLabel="Dashboard views" value={owner?'owner':'overview'} items={[
      {value:'overview',label:'Overview',icon:Boxes},
      {value:'owner',label:'Owner dashboard',icon:TrendingUp},
    ]} onChange={value=>setParams(value==='owner'?{view:'owner'}:{})}/>
    {owner?<OwnerDashboard key={me.active_company_id}/>:<Overview/>}
  </div>
}

function Overview() {
  const { year, me, basePath } = useAppContext()
  const query = useQuery({
    queryKey: ['dashboard', me.active_company_id, year],
    staleTime: 30000,
    refetchOnMount: true,
    queryFn: ({ signal }) => api.get<DashboardSummary>('/dashboard', { year }, signal),
  })

  if (query.isLoading) return <LoadingState label="Building the live operations overview…" />
  if (query.isError || !query.data) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />

  const data = query.data
  const finance = data.finance
  const workforce = data.workforce
  const operations = data.operations
  const bulk = data.inventory.bulk ?? []
  const chips = data.inventory.chip ?? []
  const finished = data.inventory.finished ?? []
  const netResult = numberValue(finance.revenue) - numberValue(finance.cogs) - numberValue(finance.expenses)
  const identity = me.display_name || me.email || 'there'
  const firstName = identity.split(/[\s@]/).filter(Boolean)[0] ?? 'there'
  const inventoryStages = [
    { label: 'Bulk material', rows: bulk, icon: Factory },
    { label: 'Converted chips', rows: chips, icon: PackageCheck },
    { label: 'Finished goods', rows: finished, icon: Boxes },
  ]
  const workspaces = [
    { to: '/production', icon: Factory, title: 'Manufacturing', description: 'Purchases, conversions, piecework, and production' },
    { to: '/inventory', icon: PackageCheck, title: 'Inventory', description: 'Stock levels, company ownership and movements' },
    { to: '/sales', icon: ShoppingCart, title: 'Sales', description: 'Invoices, receipts, and outstanding balances' },
    { to: '/employees', icon: Users, title: 'Staff & payroll', description: 'Employees, daily work, earnings, and settlements' },
    { to: '/accounting', icon: Scale, title: 'Accounting', description: 'Journals, account balances, ledger, and statements' },
  ].filter(item => navItems.some(nav => nav.to === item.to && canUseNavigation(me,nav.permissions)))

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow={`${data.year} command centre`}
        title={`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}, ${firstName}`}
        description={`${me.active_company_name} · updated ${shortDate(data.generated_at)}`}
      />

      <section className="stats-grid stats-grid--four" aria-label="Financial summary">
        <StatCard label="Revenue" value={money(finance.revenue)} hint={`Fiscal ${data.year}`} icon={TrendingUp} tone="green" />
        <StatCard label="Net result" value={money(netResult)} hint="Revenue less COGS and expenses" icon={netResult >= 0 ? TrendingUp : TrendingDown} tone={netResult >= 0 ? 'purple' : 'red'} />
        <StatCard label="Receivables" value={money(finance.receivables)} hint="Open customer balances" icon={WalletCards} tone="amber" />
        <StatCard label="Cash & bank" value={money(finance.cash_bank)} hint="Posted ledger balance" icon={Banknote} tone="blue" />
      </section>

      <div className="dashboard-grid">
        <Card>
          <SectionTitle title="Inventory pipeline" description="Current quantity and weighted value by production stage." />
          <div className="pipeline-grid">
            {inventoryStages.map(({ label, rows, icon: StageIcon }) => {
              const values = rows
              return (
                <div className="pipeline-item" key={label}>
                  <StageIcon size={20} aria-hidden="true" />
                  <div><span>{label}</span><strong>{quantity(inventoryQuantity(values))} {label === 'Finished goods' ? 'units' : 'kg'}</strong><small>{money(inventoryValue(values))} · {quantity(inventoryItemCount(values), 0)} items</small></div>
                </div>
              )
            })}
          </div>
        </Card>

        <Card>
          <SectionTitle title="Workforce obligations" description="Unclaimed work available for the next payroll." />
          <dl className="metric-list">
            <div><dt><Users size={16} /> Active employees</dt><dd>{workforce.active_employees}</dd></div>
            <div><dt><ReceiptText size={16} /> Open daily wages</dt><dd>{money(workforce.open_daily_wages)}</dd></div>
            <div><dt><Factory size={16} /> Open piecework</dt><dd>{money(workforce.open_piecework)}</dd></div>
            <div><dt><WalletCards size={16} /> Payables</dt><dd>{money(finance.payables)}</dd></div>
          </dl>
        </Card>
      </div>

      <Card>
        <SectionTitle title={`${data.year} posted activity`} description="Posted transactions for the selected fiscal year." />
        <div className="operation-counts">
          {Object.entries(operations).map(([key, value]) => (
            <div key={key}><span>{key.replaceAll('_', ' ')}</span><strong>{quantity(value, 0)}</strong></div>
          ))}
        </div>
      </Card>

      <section>
        <SectionTitle title="Workspaces" description="Open a workspace available to your account." />
        <div className="workspace-grid">
          {workspaces.map(({ to, icon: Icon, title, description }) => (
            <Link to={`${basePath}${to}`} className="workspace-card" key={to}>
              <Icon size={22} aria-hidden="true" />
              <div><strong>{title}</strong><span>{description}</span></div>
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          ))}
        </div>
      </section>
    </div>
  )
}
