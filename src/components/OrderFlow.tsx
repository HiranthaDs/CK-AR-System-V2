import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Change, type Line as Progress } from './Fulfilment'
import { Plus, Trash2, Truck, ReceiptText, ClipboardList, Printer } from 'lucide-react'
import { api, makeRequestId } from '../lib/api'
import { fetchStaffRows } from '../lib/staffRows'
import { useMaster } from '../lib/productionMaster'
import { localIsoDate, money, quantity, shortDate } from '../lib/format'
import type { CustomerOrder, Sale } from '../types/api'
import { CustomerInput, DocumentChoice } from './CustomerInput'
import { Dialog } from './Dialog'
import { useToast } from './Toast'
import {
  Button,
  ErrorState,
  Field,
  InlineNotice,
  Input,
  LoadingState,
  Select,
  TableWrap,
  Textarea,
} from './UI'
import './orderFlow.css'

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
const blank = () => ({ item_id: '', qty: '', price: '', unpacked: '0' })
const packed = (p: Progress) => Number(p.ready) + Number(p.reserved)

function useOrderPost(path: string, done: (r: Result) => void) {
  const [key, setKey] = useState(makeRequestId)
  const cache = useQueryClient(),
    toast = useToast()
  return useMutation({
    mutationFn: (body: object) => api.post<Result>(path, body, key),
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
        New order
      </Button>
      {open && <OrderForm company={company} close={() => setOpen(false)} />}
    </>
  )
}
function OrderForm({ company, close }: { company: string; close: () => void }) {
  const products = useMaster<Product>(company, '/order-products')
  const [date, setDate] = useState(localIsoDate())
  const [lines, setLines] = useState([blank()])
  const post = useOrderPost('/customer-orders', close)
  const [customer, setCustomer] = useState({ name: '', phone: '', address: '', picked: false })
  const total = lines.reduce((sum, l) => sum + Math.round(+l.qty * +l.price * 100), 0) / 100
  return (
    <Dialog
      open
      title="New customer order"
      description="Confirm the quantities requested. Stock moves only when you release a delivery."
      size="wide"
      onClose={close}
      closeDisabled={post.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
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
            <Input type="date" name="due" min={date} />
          </Field>
          <Field label="Customer PO">
            <Input name="po" maxLength={100} />
          </Field>
          <Field label="Payment terms">
            <DocumentChoice company={company} name="terms" kind="terms" />
          </Field>
          <Field label="Delivery address">
            <Textarea
              name="address"
              maxLength={500}
              rows={2}
              value={customer.address}
              onChange={(e) => setCustomer({ ...customer, address: e.target.value })}
            />
          </Field>
          <Field label="Notes">
            <Textarea name="notes" maxLength={2000} rows={2} />
          </Field>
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
                      .filter((p) => p.id === line.item_id || !lines.some((l) => l.item_id === p.id))
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.sku}
                        </option>
                      ))}
                  </Select>
                </Field>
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
        <div className="form-total">
          <Button
            type="button"
            variant="secondary"
            icon={Plus}
            disabled={lines.length >= Math.min(100, products.data?.length ?? 0)}
            onClick={() => setLines([...lines, blank()])}
          >
            Add product
          </Button>
          <strong>{money(total)}</strong>
        </div>
        {post.error && <ErrorState error={post.error} />}
      </form>
    </Dialog>
  )
}

export type ProfileSection = 'Overview' | 'Deliver & invoice' | 'Invoices & payments' | 'Order details'
type Props = {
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
export function OrderProfile({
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
  const [section, show] = useState<ProfileSection>(initial)
  const [choice, choose] = useState<{
    row: Progress
    action: 'reserve' | 'release' | 'review' | 'schedule'
  }>()

  const progress = useQuery({
    queryKey: ['fulfilment', company, 'order', order.id],
    queryFn: ({ signal }) =>
      fetchStaffRows<Progress>('/customer-order-shortages', { order_no: order.order_no }, signal, true),
  })
  const history = useQuery({
    queryKey: ['fulfilment', company, 'deliveries', order.id],
    queryFn: ({ signal }) =>
      fetchStaffRows<Delivery>('/order-deliveries', { order_id: order.id }, signal, true),
  })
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
  const bills = [...new Map(history.data.map((d) => [d.sale_id, d])).values()]
  const sum = (k: 'total_amount' | 'paid_amount' | 'balance_due') =>
    money(bills.reduce((s, b) => s + (b.reversed ? 0 : Number(b[k])), 0))
  const ordered = rows.reduce((s, p) => s + Number(p.ordered), 0)
  const delivered = rows.reduce((s, p) => s + Number(p.fulfilled), 0)
  const reviewed = rows.length > 0 && rows.every((p) => p.reviewed)
  const pending = rows.filter((p) => p.outstanding > 0)
  const eligible = pending.filter((p) => p.reviewed && p.verified && (packed(p) > 0 || p.unpacked > 0))
  const status = rows[0]?.status ?? order.status
  const open = ['confirmed', 'in_progress', 'ready'].includes(status)
  const tabs: ProfileSection[] = ['Overview', 'Deliver & invoice', 'Invoices & payments', 'Order details']
  const summary = section === 'Overview'
  const delivery = section === 'Deliver & invoice'
  const canDeliver = canWrite && open && eligible.length > 0
  return (
    <div className="people-interactive order-flow">
      <div className="people-actions">
        {canWrite && status === 'pending' && confirm && (
          <Button icon={ClipboardList} loading={busy} onClick={confirm}>
            Confirm order
          </Button>
        )}
        {canWrite && open && (
          <Button icon={Truck} onClick={() => show('Deliver & invoice')}>
            Sell available stock
          </Button>
        )}
        <Button variant="secondary" icon={ReceiptText} onClick={() => show('Invoices & payments')}>
          Invoices & payments
        </Button>
        {print && (
          <Button variant="secondary" icon={Printer} loading={printing} onClick={print}>
            Print shipping PDF
          </Button>
        )}
      </div>
      <nav className="people-tabs" aria-label="Order profile sections">
        {tabs
          .filter((t) => t !== 'Deliver & invoice' || (canWrite && open))
          .map((t) => (
            <button
              type="button"
              key={t}
              aria-current={section === t ? 'page' : undefined}
              onClick={() => show(t)}
            >
              {t}
            </button>
          ))}
      </nav>
      {section === 'Order details' && details}
      {(summary || delivery) && (
        <>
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
          {canWrite &&
            open &&
            (canDeliver ? (
              <DeliveryForm
                key={section}
                expanded={delivery}
                rows={eligible}
                order={order}
                invoice={(id) => {
                  show('Invoices & payments')
                  invoice(id)
                }}
              />
            ) : pending.length > 0 ? (
              <small>No verified stock available for release.</small>
            ) : null)}
          {status === 'pending' && <small>Confirm the order before releasing stock.</small>}
        </>
      )}
      {(summary || section === 'Invoices & payments') && (
        <>
          <div className="order-review__summary">
            <section>
              <span>Invoiced</span>
              <strong>{sum('total_amount')}</strong>
            </section>
            <section>
              <span>Received</span>
              <strong>{sum('paid_amount')}</strong>
            </section>
            <section>
              <span>Invoice balance</span>
              <strong>{sum('balance_due')}</strong>
            </section>
          </div>
          <strong>Delivery timeline</strong>
          <div className="order-timeline">
            <div className="order-flow__bill">
              <strong>Order received · {shortDate(order.order_date ?? order.created_at)}</strong>
              <small>{quantity(ordered)} units ordered</small>
            </div>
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
                    {!b.reversed && (
                      <Button disabled={receipts.isPending} onClick={() => receipts.mutate(b.sale_id)}>
                        {canWrite && b.balance_due > 0 ? 'Record payment' : 'Receipts'}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
          </div>
          {receipts.error && <ErrorState error={receipts.error} />}
        </>
      )}
      {choice && <Change choice={choice} close={() => choose(undefined)} />}
    </div>
  )
}
function DeliveryForm({
  expanded,
  rows,
  order,
  invoice,
}: {
  expanded: boolean
  rows: Progress[]
  order: CustomerOrder
  invoice: Props['invoice']
}) {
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
  const direct = lines.some((l) => +l.unpacked > 0)
  const product = (id: string) => rows.find((p) => p.item_id === id)
  const total =
    lines.reduce((s, l) => s + Math.round(+l.qty * Number(product(l.item_id)?.unit_price ?? 0) * 100), 0) /
    100
  return (
    <details className="order-flow__release" open={expanded}>
      <summary>Release stock & create invoice</summary>
      <form
        className="order-flow"
        onSubmit={(e) => {
          e.preventDefault()
          if (post.isPending) return
          post.mutate({
            order_id: order.id,
            date: new FormData(e.currentTarget).get('date'),
            confirm: true,
            direct_confirmed: direct,
            items: lines.map((l) => ({
              item_id: l.item_id,
              qty: +l.qty,
              unpacked: +l.unpacked,
              revision: product(l.item_id)?.revision,
            })),
          })
        }}
      >
        <div className="form-total">
          <strong>
            Order #{order.order_no} · {order.customer_name}
          </strong>
          <Button type="button" variant="secondary" onClick={() => setLines(available())}>
            Use all available stock
          </Button>
        </div>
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
              <Field label="Order product">
                <Select
                  required
                  value={p?.item_id ?? ''}
                  onChange={(e) => {
                    const row = product(e.target.value)
                    update({
                      item_id: e.target.value,
                      qty: row && packed(row) ? String(Math.min(row.outstanding, packed(row))) : '',
                      unpacked: '0',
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
                </Select>
              </Field>
              <Field label="Deliver units">
                <Input
                  required
                  type="number"
                  min={1}
                  max={limit}
                  value={l.qty}
                  onChange={(e) => update({ qty: e.target.value })}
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
                  · {quantity(Math.max(0, p.outstanding - Number(l.qty)))} left after delivery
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
        {direct && (
          <label>
            <input required type="checkbox" /> I confirm delivery of the selected units without packing.
          </label>
        )}
        <div className="form-total">
          <strong>{money(total)}</strong>
          <Button icon={Truck} loading={post.isPending} type="submit">
            Release & invoice
          </Button>
        </div>
        {post.error && <ErrorState error={post.error} />}
      </form>
    </details>
  )
}
