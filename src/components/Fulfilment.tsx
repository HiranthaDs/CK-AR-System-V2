import { PackingEntry } from './Factory'
import { useFactory } from '../lib/productionMaster'
import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Boxes, PackageCheck, PackageOpen, LockKeyhole, CircleCheck, CircleHelp, AlertTriangle, Clock3, RefreshCw } from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { fetchStaffRows } from '../lib/staffRows'
import { money, quantity, shortDate, titleCase } from '../lib/format'
import {
  Button,
  Card,
  StatCard,
  Field,
  Input,
  SearchBox,
  SectionTitle,
  ErrorState,
  EmptyState,
  LoadingState,
  Pagination,
  TableWrap,
  Badge,
} from './UI'
import { TransactionDialog, Review } from './TransactionDialog'
import { SearchSelect } from './SearchSelect'
import { useToast } from './Toast'

type Stock = {
  company_id: string
  item_id: string
  revision: number
  verified: boolean
  sku: string
  packed: number
  unpacked: number
  reserved: number
  unclassified: number
  ready: number
}
export type Product = Stock & { name: string; total: number }
export type Line = Stock & {
  id: number
  product_name: string
  order_no: string
  customer_name: string
  ordered: number
  fulfilled: number
  outstanding: number
  shortage: number
  packed_cover: number
  packing_pending: number
  review_qty: number
  available: number
  item_reserved: number
  reviewed: boolean
  status: string
  unit_price: number
  due_date: string | null
}
type History = {
  id: string
  action: string
  created_at: string
  packed_change: number
  unpacked_change: number
  reserved_change: number
  reason: string
}
const qty = (n: number) => quantity(n, 6)
const actions = {
  classify: 'Verify opening count',
  pack: 'Pack units',
  review: 'Review previous deliveries',
  schedule: 'Set delivery date',
  reserve: 'Reserve packed stock',
  release: 'Release reservation',
  dispatch: 'Dispatch & invoice',
}
type Choice = { action: keyof typeof actions; row: Line | Product }
export function Change({ choice: { action, row }, close }: { choice: Choice; close: () => void }) {
  const form = useId()
  const [key] = useState(makeRequestId)
  const [units, setUnits] = useState('')
  const line = 'order_no' in row ? row : null
  const item = 'order_no' in row ? null : row
  const [due, setDue] = useState(line?.due_date ?? '')
  const cache = useQueryClient()
  const toast = useToast()
  const max = item
    ? action === 'pack'
      ? item.unpacked
      : item.unclassified
    : line
      ? action === 'review'
        ? line.ordered
        : action === 'reserve'
          ? Math.min(line.ready, line.outstanding - line.reserved)
          : line.reserved
      : 0
  const save = useMutation({
    mutationFn: () =>
      api.post<{ invoice?: { invoice_no?: string } }>(
        item ? '/inventory/packing' : '/customer-order-fulfilment',
        {
          action,
          revision: Number(row.revision),
          quantity: Number(units),
          ...(item ? { item_id: item.item_id, total: Number(item.total) } : { line_id: Number(line!.id) }),
          ...(['review', 'schedule'].includes(action) ? { due_date: due || null } : {}),
          ...(action === 'reserve' ? { manual_confirmation: true } : {}),
          ...(action === 'dispatch' ? { invoice_confirmation: true } : {}),
        },
        key,
      ),
    onSuccess: async (res) => {
      await Promise.all(
        [
          'master',
          'fulfilment',
          'inventory',
          'customer-orders',
          'sales',
          'sales-outstanding',
          'report',
          'account-balances',
          'journals',
          'ledger',
          'dashboard',
          'lookup',
          'production',
        ].map((k) => cache.invalidateQueries({ queryKey: [k] })),
      )
      toast.success(actions[action] + ' saved', res.invoice?.invoice_no ?? row.sku)
      close()
    },
  })
  const amount = Number(units)
  const changing = action !== 'schedule'
  const valid =
    !changing ||
    (units !== '' &&
      amount <= max &&
      (action === 'review' || action === 'classify' ? amount >= 0 : amount > 0))
  const delta = valid ? amount : 0
  const reserved =
    Number(row.reserved) +
    (action === 'reserve' ? delta : ['release', 'dispatch'].includes(action) ? -delta : 0)
  const free = Number(row.ready) + (action === 'reserve' ? -delta : action === 'release' ? delta : 0)
  const packed = Number(row.packed) + (item ? delta : action === 'dispatch' ? -delta : 0)
  const delivered = line
    ? action === 'review'
      ? delta
      : Number(line.fulfilled) + (action === 'dispatch' ? delta : 0)
    : 0
  const warning = !valid
    ? amount > max
      ? 'Quantity exceeds the maximum of ' + qty(max) + ' units.'
      : 'Enter a valid quantity.'
    : action === 'dispatch'
      ? 'This posts a credit invoice and deducts packed stock.'
      : action === 'review'
        ? 'This one-time review does not move stock.'
        : action === 'reserve'
          ? 'These units will be held for this order.'
          : undefined
  return (
    <TransactionDialog
      open
      title={actions[action]}
      description={line ? line.order_no + ' · ' + line.customer_name + ' · ' + line.product_name : item!.name}
      onClose={close}
      closeDisabled={save.isPending}
      summary={
        item ? (
          <Review
            label="Packed after saving"
            value={qty(packed)}
            progress={item.total ? packed / item.total : 0}
            rows={[
              ['Packed now', qty(item.packed)],
              ['Unpacked now', qty(item.unpacked)],
              ['Unpacked after', qty(item.total - packed)],
              ['Reserved', qty(item.reserved)],
              ['Total units', qty(item.total)],
            ]}
            warning={warning}
          />
        ) : (
          line && (
            <Review
              label={
                action === 'dispatch'
                  ? 'Invoice amount'
                  : action === 'schedule'
                    ? 'Required delivery'
                    : 'Outstanding after saving'
              }
              value={
                action === 'dispatch'
                  ? money(delta * line.unit_price)
                  : action === 'schedule'
                    ? due
                      ? shortDate(due)
                      : 'No date'
                    : qty(line.ordered - delivered)
              }
              progress={line.ordered ? (delivered + reserved) / line.ordered : 0}
              rows={[
                ['Ordered', qty(line.ordered)],
                ['Delivered after', qty(delivered)],
                ['Order reservation', qty(row.reserved) + ' → ' + qty(reserved)],
                ['Free packed units', qty(row.ready) + ' → ' + qty(free)],
                ['Packed after', qty(packed)],
                ['Delivered or reserved', qty(delivered + reserved) + ' / ' + qty(line.ordered)],
              ]}
              warning={warning}
            />
          )
        )
      }
      footer={
        <>
          <Button type="button" variant="secondary" disabled={save.isPending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={form} loading={save.isPending} disabled={!valid}>
            {actions[action]}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="form-stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid && !save.isPending) save.mutate()
        }}
      >
        <section className="stock-source">
          <strong>
            {row.sku} · {line?.product_name ?? item?.name}
          </strong>
          <p>
            {line
              ? line.customer_name + ' · ' + line.order_no
              : qty(row.unclassified) + ' unclassified units'}
          </p>
          {changing && (
            <Button type="button" size="small" variant="secondary" onClick={() => setUnits(String(max))}>
              Use maximum · {qty(max)}
            </Button>
          )}
        </section>
        {action === 'classify' && (
          <p>
            Count the {qty(row.unclassified)} unclassified units only. The rest of that count will be
            unpacked. Verification restricts future sales of this item to unreserved packed stock.
          </p>
        )}
        {action === 'review' && (
          <p>
            Check existing invoices and delivery records first. Enter zero only if nothing has been sent. This
            one-time opening entry does not move stock.
          </p>
        )}
        {action !== 'schedule' && (
          <Field
            label={
              action === 'classify'
                ? 'Packed in opening count'
                : action === 'review'
                  ? 'Already fulfilled'
                  : 'Quantity'
            }
            required
            hint={'Maximum ' + qty(max)}
          >
            <Input
              type="number"
              required
              step="0.000001"
              min={action === 'classify' || action === 'review' ? 0 : 0.000001}
              max={max}
              value={units}
              onChange={(e) => setUnits(e.target.value)}
            />
          </Field>
        )}
        {['review', 'schedule'].includes(action) && (
          <Field label="Required delivery date">
            <Input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
        )}
        {action === 'dispatch' && line && (
          <p>
            Creates one unpaid credit invoice today for {money(Number(units) * line.unit_price)}. Stock leaves
            once. Record payment in Sales → Invoices. Never use this for a delivery already invoiced.
          </p>
        )}
        <label className="work-check">
          <input type="checkbox" required />
          {action === 'reserve'
            ? 'I have approval to reserve these units manually.'
            : action === 'dispatch'
              ? 'I confirm dispatch now and the new credit invoice.'
              : 'I have verified these details.'}
        </label>
        {save.isError && <p role="alert">{save.error.message}</p>}
      </form>
    </TransactionDialog>
  )
}
function HistoryPanel({ item, close }: { item: Product; close: () => void }) {
  const [page, setPage] = useState(1)
  const history = useQuery({
    queryKey: ['fulfilment', 'history', item.company_id, item.item_id, page],
    queryFn: ({ signal }) =>
      api.list<History>(
        '/inventory/packing-history',
        { item_id: item.item_id, page, descending: true },
        signal,
        item.company_id,
      ),
  })
  return (
    <TransactionDialog
      open
      title={item.name + ' · Packing history'}
      description={item.sku}
      onClose={close}
      summary={
        <Review
          label="Ready for dispatch"
          value={qty(item.ready)}
          progress={item.total ? item.packed / item.total : 0}
          rows={[
            ['Total units', qty(item.total)],
            ['Packed', qty(item.packed)],
            ['Unpacked', qty(item.unpacked)],
            ['Reserved', qty(item.reserved)],
            ['Unclassified', qty(item.unclassified)],
          ]}
        />
      }
      footer={
        <Button variant="secondary" onClick={close}>
          Done
        </Button>
      }
    >
      {history.isError ? (
        <ErrorState error={history.error} />
      ) : !history.data ? (
        <LoadingState />
      ) : !history.data.items.length ? (
        <EmptyState message="No packing events." />
      ) : (
        <>
          {history.data.items.map((h) => (
            <article className="packing-event" key={h.id}>
              <strong>
                {titleCase(h.action)} ·{' '}
                {new Date(h.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Colombo' })}
              </strong>
              <p>{h.reason}</p>
              <div className="row-actions">
                <Badge tone="success">Packed {qty(h.packed_change)}</Badge>
                <Badge tone="info">Unpacked {qty(h.unpacked_change)}</Badge>
                <Badge tone="warning">Reserved {qty(h.reserved_change)}</Badge>
              </div>
            </article>
          ))}
          <Pagination page={page} pages={history.data.pages} total={history.data.total} onChange={setPage} />
        </>
      )}
    </TransactionDialog>
  )
}
type Owner = { company_id: string; code: string }
export function Packing({
  companies,
  active,
  write,
}: {
  companies: Owner[]
  active: string
  write: boolean
}) {
  const [search, setSearch] = useState('')
  const [choice, setChoice] = useState<Choice>()
  const factory = useFactory(active)
  const [newEntry, setNewEntry] = useState(false)
  const [view, setView] = useState<'total' | 'packed' | 'unpacked' | 'reserved' | 'ready' | 'unclassified'>(
    'total',
  )
  const [history, setHistory] = useState<Product>()
  const [page, setPage] = useState(1)
  const query = useQuery({
    queryKey: ['fulfilment', 'packing', companies.map((c) => c.company_id)],
    refetchInterval: 30000,
    queryFn: async ({ signal }) =>
      (
        await Promise.all(
          companies.map(async (c) => {
            const items: Product[] = []
            for (let p = 1; ; p++) {
              const data = await api.list<Product>(
                '/inventory/packing',
                { page: p, page_size: 100 },
                signal,
                c.company_id,
              )
              items.push(...data.items)
              if (p >= data.pages || !data.items.length) return items
            }
          }),
        )
      ).flat(),
  })
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (!query.data) return <LoadingState />
  const matching = query.data.filter((i) =>
    [i.name, i.sku].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const sum = (field: 'packed' | 'unpacked' | 'unclassified' | 'ready' | 'reserved' | 'total') =>
    qty(matching.reduce((s, r) => s + Number(r[field]), 0))
  const items = view === 'total' ? matching : matching.filter((i) => i[view] > 0)
  const current = Math.min(page, Math.max(1, Math.ceil(items.length / 25)))
  return (
    <>
      {factory.error && <ErrorState error={factory.error} onRetry={() => void factory.refetch()} />}
      <div className="v2-metrics packing-metrics">
        {(
          [
            ['total', 'All finished units', Boxes],
            ['packed', 'Packed', PackageCheck],
            ['unpacked', 'Unpacked', PackageOpen],
            ['reserved', 'Reserved', LockKeyhole],
            ['ready', 'Ready & free', CircleCheck],
            ['unclassified', 'Unclassified', CircleHelp],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            aria-pressed={key === view}
            onClick={() => {
              setView(key)
              setPage(1)
            }}
          >
            <span><Icon size={16} aria-hidden="true" />{label}</span>
            <strong>{sum(key)}</strong>
          </button>
        ))}
      </div>
      <Card>
        <SectionTitle
          title="Finished stock · packing"
          description="Filter products by stock balance above. Reserved units are included in packed stock."
          actions={
            write &&
            companies.some((c) => c.company_id === active) &&
            factory.data?.some((r) => r.kind === 'Workflow') && (
              <Button onClick={() => setNewEntry(true)}>Record packing</Button>
            )
          }
        />
        <div className="toolbar">
          <SearchBox
            value={search}
            onChange={(v) => {
              setSearch(v)
              setPage(1)
            }}
            placeholder="Product or SKU"
          />
        </div>
        {!items.length ? (
          <EmptyState message="No matching finished stock." />
        ) : (
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  {[
                    'Product / owner',
                    'Total',
                    'Packed',
                    'Unpacked',
                    'Reserved',
                    'Ready & free',
                    'Unclassified',
                    'Actions',
                  ].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.slice((current - 1) * 25, current * 25).map((i) => {
                  const verify = !i.verified || i.unclassified > 0
                  return (
                    <tr key={i.company_id + i.item_id}>
                      <td>
                        <strong>{i.name}</strong>
                        <span className="table-subtext">
                          {i.sku} · {companies.find((c) => c.company_id === i.company_id)?.code}
                        </span>
                        {verify && <Badge tone="warning">Count required</Badge>}
                      </td>
                      {[i.total, i.packed, i.unpacked, i.reserved, i.ready, i.unclassified].map((v, k) => (
                        <td key={k}>{qty(v)}</td>
                      ))}
                      <td>
                        <div className="row-actions">
                          {write && i.company_id === active && (
                            <Button
                              size="small"
                              disabled={!verify && (!Number(i.unpacked) || !factory.data)}
                              onClick={() => setChoice({ row: i, action: verify ? 'classify' : 'pack' })}
                            >
                              {verify ? 'Verify count' : 'Pack'}
                            </Button>
                          )}
                          <Button size="small" variant="ghost" onClick={() => setHistory(i)}>
                            History
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pagination
          page={current}
          pages={Math.ceil(items.length / 25)}
          total={items.length}
          onChange={setPage}
        />
      </Card>
      {newEntry && <PackingEntry company={active} item="" close={() => setNewEntry(false)} />}
      {choice?.action === 'pack' && factory.data?.some((row) => row.kind === 'Workflow') ? (
        <PackingEntry company={active} item={choice.row.item_id} close={() => setChoice(undefined)} />
      ) : (
        choice && <Change choice={choice} close={() => setChoice(undefined)} />
      )}
      {history && <HistoryPanel item={history} close={() => setHistory(undefined)} />}
    </>
  )
}
function state(r: Line) {
  if (r.status === 'waiting') return 'On hold'
  if (['cancelled', 'completed'].includes(r.status)) return 'Closed'
  if (!r.outstanding) return 'Fulfilled'
  if (r.shortage > 0) return 'Shortage'
  if (r.review_qty > 0) return 'Check stock'
  if (r.packing_pending > 0) return 'Packing pending'
  return 'Available'
}
export function Shortages({ company, write }: { company: string; write: boolean }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('Open')
  const [detail, setDetail] = useState<number>()
  const [choice, setChoice] = useState<Choice>()
  const [page, setPage] = useState(1)
  const query = useQuery({
    queryKey: ['fulfilment', 'orders', company],
    queryFn: ({ signal }) => fetchStaffRows<Line>('/customer-order-shortages', {}, signal, true),
    refetchInterval: 30000,
  })
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (!query.data) return <LoadingState />
  const matching = query.data.filter((r) =>
    [r.order_no, r.customer_name, r.sku, r.product_name]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const open = matching.filter((r) => state(r) !== 'Closed' && r.outstanding > 0)
  const filtered =
    filter === 'Open'
      ? open
      : filter === 'All'
        ? matching
        : matching.filter((r) => (filter === 'Packing pending' ? r.packing_pending > 0 : state(r) === filter))
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / 20)))
  const select = (v: string) => {
    setFilter(v)
    setPage(1)
  }
  const total = (field: 'shortage' | 'packing_pending' | 'reserved') =>
    qty(open.reduce((s, r) => s + Number(r[field]), 0))
  return (
    <>
      <div className="stats-grid stats-grid--four">
        <StatCard
          icon={Boxes}
          label="Open lines"
          value={open.length}
          onClick={() => select('Open')}
          pressed={filter === 'Open'}
        />
        <StatCard
          icon={AlertTriangle}
          label="Shortage · units"
          value={total('shortage')}
          tone="red"
          onClick={() => select('Shortage')}
          pressed={filter === 'Shortage'}
        />
        <StatCard
          icon={Clock3}
          label="Packing pending"
          value={total('packing_pending')}
          tone="amber"
          onClick={() => select('Packing pending')}
          pressed={filter === 'Packing pending'}
        />
        <StatCard icon={PackageCheck} label="Reserved units" value={total('reserved')} tone="green" />
      </div>
      <Card>
        <SectionTitle
          title="Order shortages"
          description="All dates · open demand across the backlog. Oldest-first estimates use each unit once. Only manual reservations hold stock. Verify prior deliveries before relying on estimates."
          actions={
            <Button variant="secondary" icon={RefreshCw} onClick={() => void query.refetch()}>
              Refresh
            </Button>
          }
        />
        <div className="toolbar">
          <SearchBox
            value={search}
            onChange={(v) => {
              setSearch(v)
              setPage(1)
            }}
            placeholder="Customer, order, product or SKU"
          />
          <SearchSelect
            aria-label="Fulfilment status"
            value={filter}
            onChange={(e) => select(e.target.value)}
          >
            {[
              'Open',
              'Shortage',
              'Packing pending',
              'On hold',
              'Check stock',
              'Available',
              'Fulfilled',
              'Closed',
              'All',
            ].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </SearchSelect>
        </div>
        {!filtered.length ? (
          <EmptyState message="No matching order lines." />
        ) : (
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  {[
                    'Order / customer',
                    'Product',
                    'Fulfilled / ordered',
                    'Outstanding',
                    'Reserved',
                    'Forecast cover',
                    'To pack',
                    'Shortage',
                    'Status',
                  ].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.slice((current - 1) * 20, current * 20).map((r) => {
                  const closed = state(r) === 'Closed' || r.status === 'waiting'
                  const action = (op: keyof typeof actions) => (
                    <Button
                      size="small"
                      variant="secondary"
                      onClick={() => {
                        setDetail(undefined)
                        setChoice({ row: r, action: op })
                      }}
                    >
                      {actions[op]}
                    </Button>
                  )
                  return (
                    <tr key={r.id}>
                      <td>
                        <strong>{r.order_no}</strong>
                        <span className="table-subtext">
                          {r.customer_name} · {titleCase(r.status)}
                        </span>
                        <small>{r.due_date ? 'Due ' + shortDate(r.due_date) : 'No delivery date'}</small>
                      </td>
                      <td>
                        <Button size="small" variant="ghost" onClick={() => setDetail(r.id)}>
                          {r.product_name} · {r.sku} {write && !closed && ' · Actions'}
                        </Button>
                        {detail === r.id && (
                          <TransactionDialog
                            open
                            title={r.product_name}
                            description={'#' + r.order_no + ' · ' + r.customer_name}
                            onClose={() => setDetail(undefined)}
                            summary={
                              <Review
                                label="Production shortage"
                                value={closed ? '—' : qty(r.shortage)}
                                rows={[
                                  ['Ordered', qty(r.ordered)],
                                  ['Fulfilled', r.reviewed ? qty(r.fulfilled) : 'Unverified'],
                                  ['To pack', qty(r.packing_pending)],
                                  ['Reserved for order', qty(r.reserved)],
                                ]}
                                progress={r.reviewed ? r.fulfilled / r.ordered : undefined}
                                warning={
                                  !r.reviewed
                                    ? 'Verify earlier deliveries before reserving stock.'
                                    : !r.verified
                                      ? 'Verify opening stock in Inventory → Packing.'
                                      : undefined
                                }
                              />
                            }
                            footer={
                              <Button variant="secondary" onClick={() => setDetail(undefined)}>
                                Close
                              </Button>
                            }
                          >
                            <SectionTitle title="Stock availability" description={state(r)} />
                            <p>
                              {!r.reviewed && 'Previous deliveries have not been verified. '}
                              Packed {qty(r.packed)} · Unpacked {qty(r.unpacked)} · SKU reserved{' '}
                              {qty(r.item_reserved)} · Ready & free {qty(r.ready)} · Unclassified{' '}
                              {qty(r.unclassified)}
                            </p>
                            {write && !closed && (
                              <div className="row-actions fulfil-actions">
                                {!r.reviewed ? (
                                  action('review')
                                ) : (
                                  <>
                                    {action('schedule')}
                                    {r.status === 'pending' ? (
                                      <small>Confirm in Orders first.</small>
                                    ) : (
                                      <>
                                        {r.verified &&
                                          r.ready > 0 &&
                                          r.outstanding > r.reserved &&
                                          action('reserve')}
                                        {!r.verified && (
                                          <small>Verify the count in Inventory → Packing.</small>
                                        )}
                                        {r.reserved > 0 && (
                                          <>
                                            {action('release')}
                                            {action('dispatch')}
                                          </>
                                        )}
                                      </>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </TransactionDialog>
                        )}
                      </td>
                      <td>
                        {r.reviewed ? (
                          <>
                            {qty(r.fulfilled)} / {qty(r.ordered)}
                            <br />
                            <progress max={r.ordered} value={r.fulfilled} aria-label="Fulfilled units" />
                          </>
                        ) : (
                          <>
                            — / {qty(r.ordered)}
                            <small className="table-subtext">Review deliveries</small>
                          </>
                        )}
                      </td>
                      {[r.outstanding, r.reserved, r.available, r.packing_pending, r.shortage].map((v, k) => (
                        <td key={k}>{closed && k !== 1 ? '—' : qty(v)}</td>
                      ))}
                      <td>
                        <Badge
                          tone={
                            closed
                              ? 'neutral'
                              : r.shortage > 0
                                ? 'danger'
                                : r.packing_pending > 0 || r.review_qty > 0 || !r.reviewed
                                  ? 'warning'
                                  : 'success'
                          }
                        >
                          {state(r)}
                        </Badge>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Pagination
          page={current}
          pages={Math.ceil(filtered.length / 20)}
          total={filtered.length}
          onChange={setPage}
        />
      </Card>
      {choice && <Change choice={choice} close={() => setChoice(undefined)} />}
    </>
  )
}
