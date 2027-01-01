import { MasterNavigation } from './MasterNavigation'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Change, type Product as PackingProduct, type Line as Progress } from './Fulfilment'
import { Plus, Trash2, Truck, ReceiptText, ClipboardList, Printer } from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { fetchStaffRows } from '../lib/staffRows'
import { useMaster } from '../lib/productionMaster'
import { localIsoDate, money, quantity, shortDate, titleCase } from '../lib/format'
import type { CustomerOrder, Sale } from '../types/api'
import { CustomerInput, DocumentChoice } from './CustomerInput'
import { TransactionDialog } from './TransactionDialog'
import { SearchSelect } from './SearchSelect'
import { useToast } from './Toast'
import {
  Button,
  ErrorState,
  Field,
  InlineNotice,
  Input,
  LoadingState,
  Pagination,
  Select,
  TableWrap,
  Textarea,
} from './UI'
import './orderFlow.css'
import { CustomerFunds, Installments, type Fund } from './CustomerFunds'

type Product = {
  id: string
  name: string
  sku: string
  selling_price: number
  ready: number
  verified: boolean
  unpacked: number
}
type Delivery = {
  sale_id: string
  invoice_no: string
  sale_date: string
  total_amount: number
  paid_amount: number
  balance_due: number
  reversed: boolean
  quantity: number
  product_name: string
  unpacked: number
}
type Result = { order_no?: string; invoice?: { id: string; invoice_no?: string } }
const blank = () => ({ search: '', item_id: '', qty: '', price: '', unpacked: '0' })
const packed = (p: Progress) => Number(p.ready) + Number(p.reserved)

function useOrderFunds(company: string, order: CustomerOrder) {
  const target = { order_id: order.id }
  const query = useQuery({
    queryKey: ['fulfilment', company, 'customer-funds', target],
    queryFn: ({ signal }) => fetchStaffRows<Fund>('/customer-funds', target, signal, true),
  })
  return {
    ...query,
    credit: query.data?.reduce((n, f) => n + Number(f.remaining), 0),
    pending: query.data?.reduce((n, f) => n + (f.state === 'pending' ? Number(f.amount) : 0), 0),
  }
}

function useDeliveries(company: string, order: CustomerOrder) {
  const query = useQuery({
    queryKey: ['fulfilment', company, 'deliveries', order.id],
    queryFn: ({ signal }) =>
      fetchStaffRows<Delivery>('/order-deliveries', { order_id: order.id }, signal, true),
  })
  const bills = [...new Map(query.data?.map((d) => [d.sale_id, d])).values()]
  const posted = bills.filter((b) => !b.reversed)
  const sum = (k: 'total_amount' | 'paid_amount' | 'balance_due') =>
    posted.reduce((s, b) => s + Number(b[k]), 0)
  return {
    ...query,
    bills,
    posted,
    invoiced: sum('total_amount'),
    received: sum('paid_amount'),
    due: sum('balance_due'),
  }
}

function useOrderPost(path: string, done: (r: Result) => void) {
  const [key, setKey] = useState(makeRequestId)
  const cache = useQueryClient(),
    toast = useToast()
  return useMutation({
    mutationFn: (body: object) => api.post<Result>(path, body, key),
    onError: () => {
      void cache.invalidateQueries({ queryKey: ['fulfilment'] })
      void cache.invalidateQueries({ queryKey: ['master'] })
    },
    onSuccess: async (r) => {
      setKey(makeRequestId())
      await Promise.all(
        [
          'fulfilment',
          'customer-orders',
          'master',
          'inventory',
          'sales',
          'sales-outstanding',
          'report',
          'dashboard',
          'lookup',
          'ledger',
          'account-balances',
          'journals',
        ].map((k) => cache.invalidateQueries({ queryKey: [k] })),
      )
      toast.success(
        r.order_no ? 'Order confirmed' : 'Stock released',
        r.order_no ?? r.invoice?.invoice_no ?? 'Invoice created',
      )
      done(r)
    },
  })
}

export function NewOrder({ company }: { company: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button icon={Plus} onClick={() => setOpen(true)}>
        Create customer order
      </Button>
      {open && <OrderForm company={company} close={() => setOpen(false)} />}
    </>
  )
}
function OrderForm({ company, close }: { company: string; close: () => void }) {
  const products = useMaster<Product>(company, '/order-products')
  const demand = useMaster<Progress>(company, '/customer-order-shortages')
  const queue = new Map<string, number>()
  for (const line of demand.data ?? []) {
    const needed = Math.max(0, Number(line.outstanding) - Number(line.reserved))
    queue.set(line.item_id, (queue.get(line.item_id) ?? 0) + needed)
  }
  const [terms, setTerms] = useState('')
  const [date, setDate] = useState(localIsoDate())
  const [lines, setLines] = useState([blank()])
  const post = useOrderPost('/customer-orders', close)
  const [customer, setCustomer] = useState({ name: '', phone: '', address: '', picked: false })
  const [due, setDue] = useState('')
  const units = lines.reduce((sum, line) => sum + Math.max(0, Number(line.qty)), 0)
  const coverage = lines.map((line) => {
    const product = products.data?.find((p) => p.id === line.item_id)
    const ahead = queue.get(line.item_id) ?? 0
    const ready = Number(product?.ready ?? 0)
    const requested = Math.max(0, Number(line.qty))
    const verified = product?.verified && demand.data
    const packed = verified ? Math.min(requested, Math.max(0, ready - ahead)) : 0
    const loose = verified
      ? Math.min(requested - packed, Math.max(0, Number(product.unpacked) - Math.max(0, ahead - ready)))
      : 0
    return { product, packed, loose, short: verified ? requested - packed - loose : 0 }
  })
  const ready = coverage.reduce((sum, c) => sum + c.packed, 0)
  const loose = coverage.reduce((sum, c) => sum + c.loose, 0)
  const short = coverage.reduce((sum, c) => sum + c.short, 0)
  const total = lines.reduce((sum, l) => sum + Math.round(+l.qty * +l.price * 100), 0) / 100
  return (
    <TransactionDialog
      open
      title="Create customer order"
      summary={
        <>
          <section className="review-primary">
            <small>Estimated order value</small>
            <strong>{money(total)}</strong>
            <small>
              {quantity(units)} units across {lines.length} product {lines.length === 1 ? 'line' : 'lines'}
            </small>
          </section>
          {lines.some((line) => line.item_id) && (
            <section className="review-card">
              <strong>Products</strong>
              {lines.map(
                (line, i) =>
                  coverage[i]?.product && (
                    <div key={i}>
                      <span>{coverage[i]?.product?.name}</span>
                      <b>
                        {quantity(line.qty)} pcs · {money(Number(line.qty) * Number(line.price))}
                      </b>
                    </div>
                  ),
              )}
            </section>
          )}
          <section className="review-card">
            <strong>Stock coverage forecast</strong>
            {demand.isError ? (
              <ErrorState error={demand.error} onRetry={() => void demand.refetch()} />
            ) : demand.isPending ? (
              <p role="status">Checking outstanding demand…</p>
            ) : (
              <>
                <div className="order-projection" aria-label="Stock coverage">
                  <i style={{ width: (100 * ready) / (units || 1) + '%' }} />
                  <i style={{ width: (100 * loose) / (units || 1) + '%' }} />
                  <i style={{ width: (100 * short) / (units || 1) + '%' }} />
                </div>
                <div>
                  <span>Packed ready</span>
                  <b>{quantity(ready)} pcs</b>
                </div>
                <div>
                  <span>Requires packing</span>
                  <b>{quantity(loose)} pcs</b>
                </div>
                <div>
                  <span>Shortage</span>
                  <b>{quantity(short)} pcs</b>
                </div>
              </>
            )}
          </section>
          <section className="review-card">
            <strong>Customer order</strong>
            <div>
              <span>Customer</span>
              <b>{customer.name || '—'}</b>
            </div>
            <div>
              <span>Due date</span>
              <b>{shortDate(due)}</b>
            </div>
            <div>
              <span>Payment terms</span>
              <b>{terms || '—'}</b>
            </div>
          </section>
          {short > 0 && (
            <p className="review-warning" role="status">
              {quantity(short)} units require additional stock after existing orders. You can still confirm
              this order.
            </p>
          )}
          {coverage.some((c) => c.product && !c.product.verified) && (
            <p className="review-warning">Verify unclassified stock before delivery.</p>
          )}
          {due && due < date && (
            <p className="review-warning" role="alert">
              The due date precedes the order date.
            </p>
          )}
          <small>Confirmation does not reserve or deduct stock.</small>
        </>
      }
      description="Confirm the quantities requested. Stock moves only when you release a delivery."
      size="wide"
      onClose={close}
      closeDisabled={post.isPending}
      footer={
        <>
          <Button variant="secondary" disabled={post.isPending} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="new-customer-order"
            loading={post.isPending}
            disabled={!products.data?.length}
          >
            Confirm order
          </Button>
        </>
      }
    >
      <form
        id="new-customer-order"
        className="order-flow"
        onSubmit={(e) => {
          e.preventDefault()
          const data = Object.fromEntries(new FormData(e.currentTarget))
          if (!data.due) delete data.due
          post.mutate({
            ...data,
            items: lines.map((l) => ({ item_id: l.item_id, qty: +l.qty, price: +l.price })),
          })
        }}
      >
        <div className="form-grid form-grid--two">
          <Field label="Customer">
            <CustomerInput
              company={company}
              name="customer"
              value={customer.name}
              change={(name, c) =>
                setCustomer(
                  c
                    ? { name, phone: c.phone ?? '', address: c.address ?? '', picked: true }
                    : customer.picked
                      ? { name, phone: '', address: '', picked: false }
                      : { ...customer, name },
                )
              }
            />
          </Field>
          <Field label="Phone">
            <Input
              required
              type="tel"
              name="phone"
              maxLength={40}
              value={customer.phone}
              onChange={(e) => setCustomer({ ...customer, phone: e.target.value })}
            />
          </Field>
          <Field label="Order date">
            <Input
              required
              type="date"
              name="date"
              max={localIsoDate()}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field label="Due date">
            <Input type="date" name="due" min={date} value={due} onChange={(e) => setDue(e.target.value)} />
          </Field>
          <Field label="Customer PO">
            <Input name="po" maxLength={100} />
          </Field>
          <Field label="Payment terms">
            <div onChange={(e) => setTerms((e.target as HTMLInputElement).value)}>
              <DocumentChoice company={company} name="terms" kind="terms" />
            </div>
          </Field>
          <Field label="Delivery address" className="order-wide-field">
            <Textarea
              name="address"
              maxLength={500}
              rows={2}
              value={customer.address}
              onChange={(e) => setCustomer({ ...customer, address: e.target.value })}
            />
          </Field>
          <Field label="Notes" className="order-wide-field">
            <Textarea name="notes" maxLength={2000} rows={2} />
          </Field>
        </div>
        <div className="order-flow__bill">
          <strong>Order products</strong>
          <Button
            type="button"
            variant="secondary"
            icon={Plus}
            disabled={lines.length >= Math.min(100, products.data?.length ?? 0)}
            onClick={() => setLines([...lines, blank()])}
          >
            Add product
          </Button>
        </div>
        {products.error ? (
          <ErrorState error={products.error} onRetry={() => void products.refetch()} />
        ) : products.isPending ? (
          <LoadingState />
        ) : !products.data?.length ? (
          <InlineNotice title="No products">Add active, priced products in Production → Master.</InlineNotice>
        ) : (
          lines.map((line, i) => {
            const selected = products.data.find((p) => p.id === line.item_id)
            const update = (v: Partial<typeof line>) =>
              setLines(lines.map((l, j) => (i === j ? { ...l, ...v } : l)))
            return (
              <section key={i} className="order-flow__line">
                <strong>Product {i + 1}</strong>
                <div>
                  <Input
                    type="search"
                    placeholder="Find product or SKU"
                    aria-label={`Find product ${i + 1}`}
                    value={line.search}
                    onChange={(e) => update({ search: e.target.value })}
                  />
                  <Field label="Product">
                    <Select
                      required
                      value={line.item_id}
                      onChange={(e) =>
                        update({
                          item_id: e.target.value,
                          price: String(
                            products.data.find((p) => p.id === e.target.value)?.selling_price ?? '',
                          ),
                        })
                      }
                    >
                      <option value="">Choose product</option>
                      {products.data
                        .filter(
                          (p) =>
                            p.id === line.item_id ||
                            (!lines.some((l) => l.item_id === p.id) &&
                              (p.name + ' ' + p.sku)
                                .toLowerCase()
                                .includes(line.search.trim().toLowerCase())),
                        )
                        .map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} · {p.sku}
                          </option>
                        ))}
                    </Select>
                  </Field>
                </div>
                <Field label="Units">
                  <Input
                    required
                    type="number"
                    min={1}
                    max={10000}
                    value={line.qty}
                    onChange={(e) => update({ qty: e.target.value })}
                  />
                </Field>
                <Field label="Unit price (LKR)">
                  <Input
                    required
                    type="number"
                    min=".01"
                    step=".01"
                    value={line.price}
                    onChange={(e) => update({ price: e.target.value })}
                  />
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Remove product"
                  icon={Trash2}
                  disabled={lines.length === 1}
                  onClick={() => setLines(lines.filter((_, j) => i !== j))}
                />
                {selected && (
                  <small>
                    {money(+line.price * +line.qty)} ·{' '}
                    {selected.verified
                      ? quantity(selected.ready) +
                        ' ready · ' +
                        quantity(selected.unpacked) +
                        ' unpacked · ' +
                        quantity(Math.max(0, +line.qty - selected.ready - selected.unpacked)) +
                        ' beyond available stock'
                      : 'Verify stock in Inventory → Packing before delivery'}
                  </small>
                )}
              </section>
            )
          })
        )}
        {products.data?.length ? (
          <label className="order-check">
            <input required type="checkbox" />I verified the product quantities and unit prices.
          </label>
        ) : null}
        {post.error && <ErrorState error={post.error} />}
      </form>
    </TransactionDialog>
  )
}

export type ProfileSection =
  | 'Overview'
  | 'Deliver & invoice'
  | 'Invoices & payments'
  | 'Order details'
  | 'Payments'
  | 'Installments'
  | 'Activity'
  | 'Releases'
type Props = {
  canVerify?: boolean
  initial?: ProfileSection
  details?: React.ReactNode
  print?: () => void
  printing?: boolean
  confirm?: () => void
  busy?: boolean
  company: string
  order: CustomerOrder
  canWrite: boolean
  invoice: (id: string) => void
  payment: (sale: Sale) => void
}
const canInvoice = (status: string) => ['confirmed', 'in_progress', 'ready'].includes(status)
const canRelease = (p: Progress) =>
  p.outstanding > 0 && p.reviewed && p.verified && (packed(p) > 0 || p.unpacked > 0)

function useOrderProgress(company: string, order: CustomerOrder) {
  return useQuery({
    queryKey: ['fulfilment', company, 'order', order.id],
    queryFn: ({ signal }) =>
      fetchStaffRows<Progress>('/customer-order-shortages', { order_no: order.order_no }, signal, true),
  })
}

export function NewInvoice({
  company,
  canVerify,
  close,
  direct,
  invoice,
}: Pick<Props, 'company' | 'invoice'> & { canVerify?: boolean; close: () => void; direct: () => void }) {
  const [selected, select] = useState<CustomerOrder>()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)

  const term = search.trim()
  const number = /^#?\d+$/.test(term)
    ? term.replace(/^#/, '').padStart(4, '0')
    : /^#?ORD-/i.test(term)
      ? term.replace(/^#/, '').toUpperCase()
      : ''
  const orders = useQuery({
    queryKey: ['customer-orders', company, 'invoice', term, page],
    queryFn: ({ signal }) =>
      api.list<CustomerOrder>(
        '/customer-orders',
        {
          invoice_only: true,
          page,
          page_size: 8,
          descending: true,
          ...(number ? { order_no: number } : { q: term }),
        },
        signal,
      ),
    enabled: !selected,
  })
  const rows = orders.data?.items.filter((o) => canInvoice(o.status)) ?? []
  if (selected)
    return (
      <InvoiceDelivery
        key={selected.id}
        company={company}
        canVerify={!!canVerify}
        order={selected}
        invoice={invoice}
        close={close}
        change={() => select(undefined)}
      />
    )
  return (
    <TransactionDialog
      open
      title="New invoice"
      description="Select an open customer order."
      onClose={close}
      summary={
        <div className="order-summary">
          <strong>Invoice from an order</strong>
          <div>
            <span>Matching open orders</span>
            <b>{orders.data?.total ?? '—'}</b>
          </div>
          <small>
            Choose an order to check stock and release quantities. Only the delivered units will be invoiced,
            using the order prices.
          </small>
          <strong>Without an order</strong>
          <small>Choose Direct sale to issue an independent invoice.</small>
        </div>
      }
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button icon={ReceiptText} onClick={direct}>
            Direct sale
          </Button>
        </>
      }
    >
      <div className="order-flow">
        <Field label="Find an order">
          <Input
            type="search"
            autoComplete="off"
            maxLength={100}
            placeholder="Order number or customer name"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(1)
            }}
          />
        </Field>
        {orders.isError ? (
          <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />
        ) : orders.isPending ? (
          <LoadingState label="Finding open orders…" />
        ) : !rows.length ? (
          <InlineNotice title="No matching open orders">
            Check the number or name. Pending orders must be confirmed in Sales → Orders first.
          </InlineNotice>
        ) : (
          <div className="invoice-orders">
            {rows.map((o) => (
              <button key={o.id} type="button" onClick={() => select(o)}>
                <span>
                  <b>#{o.order_no}</b>
                  <small>{shortDate(o.order_date || o.created_at)}</small>
                </span>
                <span>
                  <b>{o.customer_name}</b>
                  <small>
                    {[o.customer_phone, o.customer_po && 'PO ' + o.customer_po].filter(Boolean).join(' · ')}
                  </small>
                </span>
                <span>
                  <b>{money(o.total_amount)}</b>
                  <small>Order total · {titleCase(o.status)}</small>
                </span>
                <span>Choose →</span>
              </button>
            ))}
            <Pagination page={page} pages={orders.data.pages} total={orders.data.total} onChange={setPage} />
          </div>
        )}
      </div>
    </TransactionDialog>
  )
}

function VerifyStock({ company, id }: { company: string; id: string }) {
  const stock = useMaster<PackingProduct>(company, '/inventory/packing')
  const [show, setShow] = useState(false)
  const row = stock.data?.find((r) => r.company_id === company && r.item_id === id)
  if (stock.isError) return <ErrorState error={stock.error} onRetry={() => void stock.refetch()} />
  if (!row || row.verified) return null
  return (
    <div>
      Unclassified {quantity(row.unclassified)} · Packed {quantity(row.packed)} · Reserved{' '}
      {quantity(row.reserved)}
      <Button type="button" variant="secondary" onClick={() => setShow(true)}>
        Verify stock
      </Button>
      {show && <Change choice={{ row, action: 'classify' }} close={() => setShow(false)} />}
    </div>
  )
}

function InvoiceDelivery({
  company,
  canVerify,
  order,
  invoice,
  close,
  change,
}: Pick<Props, 'company' | 'order' | 'invoice'> & {
  canVerify: boolean
  close: () => void
  change: () => void
}) {
  const progress = useOrderProgress(company, order)
  const rows = progress.data ?? []
  const unavailable = !rows.length || rows.some((p) => p.order_no !== order.order_no || !canInvoice(p.status))
  const available = rows.filter(canRelease)
  const blocked = rows.filter((p) => p.outstanding > 0 && !canRelease(p))
  const warnings = (
    <>
      {blocked.length > 0 && (
        <InlineNotice title="Items awaiting release">
          {blocked
            .map(
              (p) =>
                p.product_name +
                ' · ' +
                (!p.reviewed
                  ? 'review earlier deliveries in Orders'
                  : !p.verified
                    ? 'verify stock in Packing'
                    : 'out of stock'),
            )
            .join(' / ')}
        </InlineNotice>
      )}
      {canVerify &&
        blocked
          .filter((p) => p.reviewed && !p.verified)
          .map((p) => (
            <section key={p.item_id}>
              <strong>{p.product_name}</strong>
              <VerifyStock company={company} id={p.item_id} />
            </section>
          ))}
    </>
  )
  if (!progress.error && !unavailable && available.length)
    return (
      <DeliveryForm
        company={company}
        expanded
        rows={available}
        order={order}
        invoice={invoice}
        close={close}
        change={change}
        warnings={warnings}
      />
    )
  return (
    <TransactionDialog
      open
      title={'New invoice · Order #' + order.order_no}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button onClick={change}>Change order</Button>
        </>
      }
      summary={
        <div className="order-summary">
          <strong>{order.customer_name}</strong>
          <div>
            <span>Order value</span>
            <b>{money(order.total_amount)}</b>
          </div>
        </div>
      }
    >
      {progress.isError ? (
        <ErrorState error={progress.error} onRetry={() => void progress.refetch()} />
      ) : !progress.data ? (
        <LoadingState label="Checking delivery quantities…" />
      ) : unavailable ? (
        <InlineNotice title="Order unavailable">Choose an open order to continue.</InlineNotice>
      ) : blocked.length ? (
        warnings
      ) : (
        <InlineNotice title="Nothing to invoice">
          No outstanding items have verified stock ready for release.
        </InlineNotice>
      )}
    </TransactionDialog>
  )
}

export function OrderProfile({
  canVerify,
  company,
  order,
  canWrite,
  invoice,
  payment,
  initial = 'Overview',
  details,
  print,
  printing,
  confirm,
  busy,
}: Props) {
  const paymentSections = ['Advances & cheques', 'Invoice receipts'] as const
  const [paymentSection, setPaymentSection] = useState<typeof paymentSections[number]>('Advances & cheques')
  const [section, show] = useState<ProfileSection>(initial === 'Deliver & invoice' ? 'Overview' : initial)
  const [release, setRelease] = useState<'all' | 'partial' | undefined>(
    initial === 'Deliver & invoice' ? 'all' : undefined,
  )
  const [choice, choose] = useState<{
    row: Progress
    action: 'reserve' | 'release' | 'review' | 'schedule'
  }>()

  const progress = useOrderProgress(company, order)
  const history = useDeliveries(company, order)
  const funds = useOrderFunds(company, order)
  const receipts = useMutation({
    mutationFn: (id: string) => api.get<Sale>('/sales/' + id),
    onSuccess: payment,
  })
  if (progress.error || history.error)
    return (
      <ErrorState
        error={progress.error || history.error}
        onRetry={() => {
          void progress.refetch()
          void history.refetch()
        }}
      />
    )
  if (!progress.data || !history.data) return <LoadingState />
  const rows = progress.data
  const { bills, posted, invoiced, received, due } = history
  const cleared = funds.credit == null ? null : received + funds.credit
  const orderValue = Number(order.total_amount)
  const unpaid = posted.filter((b) => Number(b.balance_due) > 0)
  const ordered = rows.reduce((s, p) => s + Number(p.ordered ?? 0), 0)
  const delivered = rows.reduce((s, p) => s + Number(p.fulfilled ?? 0), 0)
  const reviewed = rows.length > 0 && rows.every((p) => p.reviewed)
  const pending = rows.filter((p) => p.outstanding > 0)
  const eligible = pending.filter(canRelease)
  const status = rows[0]?.status ?? order.status
  const open = canInvoice(status)
  const tabs: ProfileSection[] = [
    'Overview',
    'Order details',
    'Releases',
    'Invoices & payments',
    'Payments',
    'Installments',
    'Activity',
  ]
  const summary = section === 'Overview'
  const canDeliver = canWrite && open && eligible.length > 0
  const triggerPayment = canWrite && status !== 'cancelled'
  const activity = [
    {
      date: order.order_date ?? order.created_at,
      label: 'Order received',
      detail: quantity(ordered) + ' units ordered',
    },
    ...(order.activity ?? []).map((a) => ({
      date: a.recorded_at,
      label: titleCase(a.status),
      detail: a.reason,
    })),
    ...bills.map((b) => ({
      date: b.sale_date,
      label: b.invoice_no,
      detail: b.reversed ? 'Reversed' : money(b.total_amount) + ' invoiced',
    })),
    ...(funds.data ?? []).flatMap((f) => [
      {
        date: f.received_on,
        label: f.reference_no + ' · ' + titleCase(f.method),
        detail: money(f.amount) + ' · ' + titleCase(f.state),
      },
      ...(f.method === 'cheque' && f.cleared_on
        ? [{ date: f.cleared_on, label: f.reference_no, detail: 'Cheque cleared' }]
        : []),
    ]),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)))
  const timeline = (
    <section className="order-panel">
      <h3>Order activity</h3>
      <div className="order-timeline">
        {(summary ? activity.slice(0, 5) : activity).map((a, i) => (
          <div className="order-flow__bill" key={i}>
            <span>
              <strong>{a.label}</strong>
              <small className="table-subtext">{a.detail}</small>
            </span>
            <small>{shortDate(a.date)}</small>
          </div>
        ))}
      </div>
      {summary && activity.length > 5 && (
        <Button size="small" variant="secondary" onClick={() => show('Activity')}>
          View all activity ({activity.length})
        </Button>
      )}
    </section>
  )
  return (
    <div className="order-flow order-workspace">
      <div className="order-flow__actions">
        {canWrite && status === 'pending' && confirm && (
          <Button icon={ClipboardList} loading={busy} onClick={confirm}>
            Confirm order
          </Button>
        )}
        {canDeliver && (
          <Button icon={Truck} onClick={() => setRelease('all')}>
            Sell available stock
          </Button>
        )}
        {triggerPayment &&
          section !== 'Payments' &&
          (unpaid.length ? (
            <Button
              icon={ReceiptText}
              loading={receipts.isPending}
              onClick={() =>
                unpaid.length === 1 ? receipts.mutate(unpaid[0]!.sale_id) : show('Invoices & payments')
              }
            >
              Record payment
            </Button>
          ) : (
            <CustomerFunds company={company} order={order} write triggerOnly />
          ))}
        {print && (
          <Button variant="secondary" icon={Printer} loading={printing} onClick={print}>
            Print shipping PDF
          </Button>
        )}
      </div>
      {receipts.error && <ErrorState error={receipts.error} />}
      {funds.error && <ErrorState error={funds.error} onRetry={() => void funds.refetch()} />}
      <div className="order-kpis">
        <section>
          <span>Order value</span>
          <b>{money(orderValue)}</b>
          <small>All order lines</small>
        </section>
        <section>
          <span>Invoiced value</span>
          <b>{money(invoiced)}</b>
          <small>Confirmed releases only</small>
        </section>
        <section>
          <span>Payments received</span>
          <b>{cleared === null ? '—' : money(cleared)}</b>
          <small>Includes cleared advances</small>
        </section>
        <section>
          <span>Invoice outstanding</span>
          <b>{money(due)}</b>
          <small>Unsettled released goods</small>
        </section>
      </div>
      <nav className="order-nav" aria-label="Order profile sections">
        {tabs.map((t) => (
          <button
            type="button"
            key={t}
            aria-current={section === t ? 'page' : undefined}
            onClick={() => show(t)}
          >
            {t === 'Order details' ? 'Products' : t === 'Invoices & payments' ? 'Invoices' : t}
          </button>
        ))}
      </nav>
      {section === 'Order details' && details}
      {section === 'Payments' && (
        <MasterNavigation secondary label="Order payment views" items={paymentSections}
          value={paymentSection} onChange={setPaymentSection} />
      )}
      {section === 'Payments' && paymentSection === 'Advances & cheques' && <CustomerFunds company={company} order={order} write={canWrite} />}
      {section === 'Installments' && <Installments order={order} write={canWrite} />}
      {section === 'Activity' && timeline}
      {summary && (
        <div className="order-overview">
          <div className="order-flow">
            <section className="order-panel">
              <h3>Order fulfilment</h3>
              <div className="order-meter">
                <strong>Delivery progress</strong>
                <span>
                  {reviewed && ordered
                    ? quantity(delivered) +
                      ' / ' +
                      quantity(ordered) +
                      ' units · ' +
                      quantity((100 * delivered) / ordered, 1) +
                      '%'
                    : 'Review previous deliveries to confirm progress'}
                </span>
                {reviewed && ordered > 0 && (
                  <progress aria-label="Delivered units" max={ordered} value={delivered} />
                )}
              </div>
              <div className="order-mini">
                <div>
                  Outstanding units
                  <b>{reviewed ? quantity(rows.reduce((n, r) => n + Number(r.outstanding), 0)) : '—'}</b>
                </div>
                <div>
                  Releases<b>{posted.length}</b>
                </div>
                <div>
                  Unbilled value<b>{money(orderValue - invoiced)}</b>
                </div>
              </div>
            </section>
            <section className="order-panel">
              <div className="order-flow__bill">
                <h3>Order products</h3>
                {canDeliver && (
                  <Button size="small" onClick={() => setRelease('partial')}>
                    Release stock & create invoice
                  </Button>
                )}
              </div>
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      {[
                        'Product',
                        'Ordered',
                        'Delivered',
                        'Remaining',
                        'Packed available',
                        'Unpacked',
                        'Can sell now',
                        'Due',
                        ...(canWrite && open ? ['Actions'] : []),
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <tr key={p.id}>
                        <td>{p.product_name}</td>
                        <td>{quantity(p.ordered)}</td>
                        <td>{p.reviewed ? quantity(p.fulfilled) : 'Review'}</td>
                        <td>{quantity(p.outstanding)}</td>
                        <td>{p.verified ? quantity(packed(p)) : 'Unverified'}</td>
                        <td>{quantity(p.unpacked)}</td>
                        <td>
                          <b>
                            {p.reviewed && p.verified && open
                              ? quantity(Math.min(p.outstanding, packed(p) + Number(p.unpacked)))
                              : '—'}
                          </b>
                        </td>
                        <td>{shortDate(p.due_date)}</td>
                        {canWrite && open && (
                          <td>
                            <div className="row-actions">
                              {!p.reviewed ? (
                                <Button size="small" onClick={() => choose({ row: p, action: 'review' })}>
                                  Review previous deliveries
                                </Button>
                              ) : (
                                p.outstanding > 0 && (
                                  <>
                                    {canVerify && !p.verified && (
                                      <VerifyStock company={company} id={p.item_id} />
                                    )}
                                    <Button
                                      size="small"
                                      variant="secondary"
                                      onClick={() => choose({ row: p, action: 'schedule' })}
                                    >
                                      Set due date
                                    </Button>
                                    {p.verified && p.ready > 0 && p.outstanding > p.reserved && (
                                      <Button
                                        size="small"
                                        variant="secondary"
                                        onClick={() => choose({ row: p, action: 'reserve' })}
                                      >
                                        Reserve
                                      </Button>
                                    )}
                                    {p.reserved > 0 && (
                                      <Button
                                        size="small"
                                        variant="secondary"
                                        onClick={() => choose({ row: p, action: 'release' })}
                                      >
                                        Release {quantity(p.reserved)}
                                      </Button>
                                    )}
                                  </>
                                )
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              {open && pending.some((p) => !p.verified || !p.reviewed) && (
                <InlineNotice title="Before delivery">
                  Review prior deliveries here and verify opening counts in Inventory → Packing.
                </InlineNotice>
              )}
              {canWrite && open && !canDeliver && pending.length > 0 && (
                <small>No verified stock available for release.</small>
              )}
              {status === 'pending' && <small>Confirm the order before releasing stock.</small>}
            </section>
            {timeline}
          </div>
          <aside className="order-flow">
            <section className="order-panel order-summary">
              <h3>Payment position</h3>
              <div>
                <span>Order value</span>
                <b>{money(orderValue)}</b>
              </div>
              <div>
                <span>Unbilled value</span>
                <b>{money(orderValue - invoiced)}</b>
              </div>
              <div>
                <span>Cleared payments</span>
                <b>{cleared === null ? '—' : money(cleared)}</b>
              </div>
              <div>
                <span>Invoice balance</span>
                <b>{money(due)}</b>
              </div>
              <div>
                <span>Advance credit</span>
                <b>{funds.credit == null ? '—' : money(funds.credit)}</b>
              </div>
              <div>
                <span>Pending cheques</span>
                <b>{funds.pending == null ? '—' : money(funds.pending)}</b>
              </div>
              {status !== 'cancelled' && (
                <div className="order-summary__total">
                  <span>Order payment remaining</span>
                  <b>{cleared === null ? '—' : money(orderValue - cleared)}</b>
                </div>
              )}
              <Button variant="secondary" onClick={() => show('Payments')}>
                View payments →
              </Button>
            </section>
            <section className="order-panel order-summary">
              <h3>Customer details</h3>
              <div>
                <span>Contact</span>
                <b>{order.customer_phone || '—'}</b>
              </div>
              <div>
                <span>Email</span>
                <b>{order.customer_email || '—'}</b>
              </div>
              <div>
                <span>Due dates</span>
                <b>
                  {[...new Set(rows.filter((r) => r.due_date).map((r) => shortDate(r.due_date)))].join(
                    ', ',
                  ) || '—'}
                </b>
              </div>
              <div>
                <span>Customer PO</span>
                <b>{order.customer_po || '—'}</b>
              </div>
              <div>
                <span>Payment terms</span>
                <b>{order.payment_terms || '—'}</b>
              </div>
              <div>
                <span>Address</span>
                <b>{order.customer_address || '—'}</b>
              </div>
              {order.notes && (
                <div>
                  <span>Notes</span>
                  <b>{order.notes}</b>
                </div>
              )}
            </section>
          </aside>
        </div>
      )}
      {canDeliver && release && (
        <DeliveryForm
          company={company}
          expanded={release === 'all'}
          rows={eligible}
          order={order}
          close={() => setRelease(undefined)}
          invoice={(id) => {
            setRelease(undefined)
            show('Invoices & payments')
            invoice(id)
          }}
        />
      )}
      {(section === 'Invoices & payments' || (section === 'Payments' && paymentSection === 'Invoice receipts') || section === 'Releases') && (
        <section className="order-panel">
          <h3>
            {section === 'Releases'
              ? 'Goods release history'
              : section === 'Payments'
                ? 'Invoice receipts'
                : 'Release invoices'}
          </h3>
          {!bills.length && <small>No goods have been released for this order.</small>}
          <div className="order-timeline">
            {bills
              .sort((a, b) => a.sale_date.localeCompare(b.sale_date))
              .map((b) => (
                <div className="order-flow__bill" key={b.sale_id}>
                  <div>
                    <strong>
                      {b.invoice_no} · {shortDate(b.sale_date)}
                    </strong>
                    {history.data
                      .filter((d) => d.sale_id === b.sale_id)
                      .map((d) => (
                        <span key={d.product_name} className="table-subtext">
                          {d.product_name} × {quantity(d.quantity)}{' '}
                          {d.unpacked > 0 ? '(' + quantity(d.unpacked) + ' unpacked)' : ''}
                        </span>
                      ))}
                    <small>
                      {b.reversed
                        ? 'Reversed'
                        : money(b.total_amount) +
                          ' · Received ' +
                          money(b.paid_amount) +
                          ' · Due ' +
                          money(b.balance_due)}
                    </small>
                  </div>
                  <div className="row-actions">
                    <Button variant="secondary" onClick={() => invoice(b.sale_id)}>
                      Invoice
                    </Button>
                    {section !== 'Releases' && !b.reversed && (
                      <Button disabled={receipts.isPending} onClick={() => receipts.mutate(b.sale_id)}>
                        {canWrite && b.balance_due > 0 ? 'Record payment' : 'Receipts'}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
          </div>
        </section>
      )}
      {choice && <Change choice={choice} close={() => choose(undefined)} />}
    </div>
  )
}
function DeliveryForm({
  company,
  close,
  change,
  warnings,
  expanded,
  rows,
  order,
  invoice,
}: {
  company: string
  close: () => void
  change?: () => void
  warnings?: React.ReactNode
  expanded: boolean
  rows: Progress[]
  order: CustomerOrder
  invoice: Props['invoice']
}) {
  const funds = useOrderFunds(company, order)
  const history = useDeliveries(company, order)
  const available = () =>
    rows.slice(0, 100).map((row) => {
      const units = Math.min(row.outstanding, packed(row) + Number(row.unpacked))
      return {
        ...blank(),
        item_id: row.item_id,
        qty: String(units),
        unpacked: String(Math.max(0, units - packed(row))),
      }
    })
  const [lines, setLines] = useState(() => (expanded ? available() : [blank()]))
  const post = useOrderPost('/order-deliveries', (r) => {
    if (r.invoice) invoice(r.invoice.id)
  })
  const [method, setMethod] = useState('cash')
  const [paid, setPaid] = useState('')
  const direct = lines.some((l) => +l.unpacked > 0)
  const product = (id: string) => rows.find((p) => p.item_id === id)
  const total =
    lines.reduce((s, l) => s + Math.round(+l.qty * Number(product(l.item_id)?.unit_price ?? 0) * 100), 0) /
    100
  const units = lines.reduce((n, l) => n + Number(l.qty), 0)
  const loose = lines.reduce((n, l) => n + Number(l.unpacked), 0)
  const remaining = rows.reduce((n, p) => n + Number(p.outstanding), 0)
  const invalid = lines.some((l) => {
    const p = product(l.item_id)
    return (
      l.item_id &&
      (!p ||
        +l.qty > p.outstanding ||
        +l.qty - +l.unpacked > packed(p) ||
        +l.unpacked > +l.qty ||
        +l.unpacked > p.unpacked)
    )
  })
  const credit = funds.credit
  const cash = method === 'cheque' ? 0 : Number(paid)
  const applied = credit == null ? null : Math.min(credit, Math.max(0, total - cash))
  const due = applied == null ? null : Math.max(0, total - cash - applied)
  const maxPayment =
    method === 'cheque'
      ? due
      : credit == null || !history.data || !order.total_amount
        ? null
        : Math.min(total, Math.max(0, Number(order.total_amount) - credit - history.received))
  const excess = Number(paid) > Number((maxPayment ?? total).toFixed(2))
  return (
    <TransactionDialog
      open
      title="Release goods & create invoice"
      description={'Order #' + order.order_no + ' · ' + order.customer_name}
      onClose={close}
      closeDisabled={post.isPending}
      summary={
        <div className="order-summary">
          <strong>Stock impact</strong>
          <div>
            <span>Units to deliver</span>
            <b>{quantity(units)}</b>
          </div>
          <progress
            aria-label="Release against eligible outstanding units"
            value={units}
            max={remaining || 1}
          />
          <div>
            <span>Packed</span>
            <b>−{quantity(units - loose)}</b>
          </div>
          <div>
            <span>Unpacked</span>
            <b>−{quantity(loose)}</b>
          </div>
          {invalid && (
            <p role="alert">Check the release quantities against verified stock and outstanding units.</p>
          )}
          {direct && <p>Unpacked goods require a reason and explicit confirmation.</p>}
          <div className="order-summary__total">
            <span>Invoice total</span>
            <b>{money(total)}</b>
          </div>
          <div>
            <span>Available advance</span>
            <b>{credit == null ? '—' : money(credit)}</b>
          </div>
          <div>
            <span>Advance applied</span>
            <b>{applied == null ? '—' : money(applied)}</b>
          </div>
          <div>
            <span>Received now</span>
            <b>{money(cash)}</b>
          </div>
          {method === 'cheque' && Number(paid) > 0 && (
            <p>{money(paid)} pending cheque clearance. The invoice stays open until clearance.</p>
          )}
          <div className="order-summary__total">
            <span>Invoice balance</span>
            <b>{due === null ? '—' : money(due)}</b>
          </div>
          {excess && <p role="alert">Payment exceeds the available balance after advances.</p>}
          {funds.error && <ErrorState error={funds.error} onRetry={() => void funds.refetch()} />}
          {history.error && <ErrorState error={history.error} onRetry={() => void history.refetch()} />}
        </div>
      }
      footer={
        <>
          <Button variant="secondary" disabled={post.isPending} onClick={close}>
            Cancel
          </Button>
          {change && (
            <Button variant="secondary" disabled={post.isPending} onClick={change}>
              Change order
            </Button>
          )}
          <Button
            icon={Truck}
            loading={post.isPending}
            type="submit"
            form="release-order"
            disabled={invalid || excess}
          >
            Release & invoice
          </Button>
        </>
      }
    >
      <form
        id="release-order"
        className="order-flow"
        onSubmit={(e) => {
          e.preventDefault()
          if (post.isPending || invalid || excess) return
          const form = new FormData(e.currentTarget)
          post.mutate({
            order_id: order.id,
            date: form.get('date'),
            confirm: true,
            direct_confirmed: direct,
            ...(direct ? { reason: form.get('reason') } : {}),
            ...(Number(paid) > 0
              ? method === 'cheque'
                ? {
                    cheque: {
                      amount: Number(paid),
                      bank: form.get('bank'),
                      cheque_no: form.get('cheque_no'),
                      cheque_date: form.get('cheque_date'),
                    },
                  }
                : { paid: Number(paid), method }
              : {}),
            items: lines.map((l) => ({
              item_id: l.item_id,
              qty: +l.qty,
              unpacked: +l.unpacked,
              revision: product(l.item_id)?.revision,
            })),
          })
        }}
      >
        {warnings}
        <div className="order-flow__bill">
          <strong>Release quantities</strong>
          <Button type="button" variant="secondary" onClick={() => setLines(available())}>
            Use all available stock
          </Button>
        </div>
        <small>
          {[order.customer_address, order.customer_po && 'PO ' + order.customer_po, order.payment_terms]
            .filter(Boolean)
            .join(' · ')}
        </small>
        <Field label="Delivery date">
          <Input
            name="date"
            required
            type="date"
            defaultValue={localIsoDate()}
            max={localIsoDate()}
            min={String(order.order_date ?? '')}
          />
        </Field>
        {lines.map((l, i) => {
          const p = product(l.item_id)
          const update = (v: Partial<typeof l>) =>
            setLines(lines.map((line, j) => (j === i ? { ...line, ...v } : line)))
          const limit = p ? Math.min(p.outstanding, packed(p) + Number(p.unpacked)) : 0
          return (
            <section className="order-flow__line" key={i}>
              <strong>Release line {i + 1}</strong>
              <Field label="Order product">
                <SearchSelect
                  required
                  value={p?.item_id ?? ''}
                  onChange={(e) => {
                    const row = product(e.target.value)
                    update({
                      item_id: e.target.value,
                      qty: row ? String(Math.min(row.outstanding, packed(row) || row.unpacked)) : '',
                      unpacked: row && !packed(row) ? String(Math.min(row.outstanding, row.unpacked)) : '0',
                    })
                  }}
                >
                  <option value="">Select pending product</option>
                  {rows
                    .filter((r) => p === r || !lines.some((x) => x.item_id === r.item_id))
                    .map((r) => (
                      <option key={r.id} value={r.item_id}>
                        {r.product_name} · {quantity(r.outstanding)} left
                      </option>
                    ))}
                </SearchSelect>
              </Field>
              <Field label="Deliver units">
                <Input
                  required
                  type="number"
                  min={1}
                  max={limit}
                  value={l.qty}
                  onChange={(e) => {
                    const qty = e.target.value
                    update({ qty, unpacked: String(p ? Math.max(0, Number(qty) - packed(p)) : 0) })
                  }}
                />
              </Field>
              <Field label="Of which unpacked">
                <Input
                  required
                  type="number"
                  min={p ? Math.max(0, +l.qty - packed(p)) : 0}
                  max={Math.min(+l.qty, p?.unpacked ?? 0)}
                  value={l.unpacked}
                  onChange={(e) => update({ unpacked: e.target.value })}
                />
              </Field>
              <Button
                type="button"
                aria-label="Remove delivery line"
                variant="ghost"
                icon={Trash2}
                disabled={lines.length === 1}
                onClick={() => setLines(lines.filter((_, j) => i !== j))}
              />
              {p && (
                <small>
                  {quantity(packed(p))} packed · {quantity(p.unpacked)} unpacked · {money(p.unit_price)} each
                  · {money(Number(l.qty) * Number(p.unit_price))} this line ·{' '}
                  {quantity(Math.max(0, p.outstanding - Number(l.qty)))} left after delivery
                </small>
              )}
            </section>
          )
        })}
        {lines.length < Math.min(rows.length, 100) && (
          <Button type="button" variant="secondary" icon={Plus} onClick={() => setLines([...lines, blank()])}>
            Add order product
          </Button>
        )}
        <div className="form-grid form-grid--two">
          <Field label="Received at release">
            <Input
              type="number"
              step=".01"
              min="0"
              max={(maxPayment ?? total).toFixed(2)}
              value={paid}
              onChange={(e) => setPaid(e.target.value)}
            />
          </Field>
          {Number(paid) > 0 && (
            <Field label="Payment method">
              <SearchSelect name="method" value={method} onChange={(e) => setMethod(e.target.value)}>
                <option value="cash">Cash</option>
                <option value="bank_transfer">Bank transfer</option>
                <option value="cheque">Cheque · pending clearance</option>
              </SearchSelect>
            </Field>
          )}
          {Number(paid) > 0 && method === 'cheque' && (
            <>
              <Field label="Bank">
                <Input name="bank" required maxLength={100} />
              </Field>
              <Field label="Cheque number">
                <Input name="cheque_no" required maxLength={80} />
              </Field>
              <Field label="Cheque date">
                <Input type="date" name="cheque_date" required />
              </Field>
            </>
          )}
          {direct && (
            <Field label="Unpacked delivery reason">
              <Input name="reason" required maxLength={500} />
            </Field>
          )}
        </div>
        <label className="order-check">
          <input key={String(direct)} required type="checkbox" />
          {direct
            ? 'I confirm delivery of the selected units without packing.'
            : 'I verified the release quantities and invoice total.'}
        </label>
        {post.error && <ErrorState error={post.error} />}
      </form>
    </TransactionDialog>
  )
}
