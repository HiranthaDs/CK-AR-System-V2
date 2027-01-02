import { BANK_NAMES } from '../lib/fieldSuggestions'
import { SavedSuggestionInput } from './SavedSuggestionInput'
import { SearchSelect as Select } from './SearchSelect'
import { ReceiptDownload } from './ReceiptDownload'
import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, makeRequestId } from '../lib/api'
import { fetchStaffRows } from '../lib/staffRows'
import { localIsoDate, money, shortDate, titleCase } from '../lib/format'
import type { CustomerOrder, Sale } from '../types/api'
import { Badge, Button, ErrorState, Field, Input, LoadingState } from './UI'
import { useToast } from './Toast'

import { TransactionDialog, Review, ConfirmDialog } from './TransactionDialog'

export type Fund = {
  id: string
  reference_no: string
  received_on: string
  cleared_on?: string
  sale_id?: string
  method: string
  state: 'pending' | 'cleared' | 'bounced' | 'cancelled'
  cheque_no?: string
  bank?: string
  cheque_date?: string
  reason?: string
  amount: number
  remaining: number
  allocations: { invoice: string; amount: number; receipt: string; status: string }[] | null
}

function useSave(path: string, done: () => void) {
  const [key, renew] = useState(makeRequestId)
  const cache = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: (body: object) => api.post<{ reference_no?: string; state?: string }>(path, body, key),
    onSuccess: async (result) => {
      renew(makeRequestId())
      done()
      await Promise.all(
        [
          'field-suggestions',
          'customer-orders',
          'fulfilment',
          'sales',
          'sales-outstanding',
          'ledger',
          'account-balances',
          'journals',
          'report',
          'dashboard',
        ].map((k) => cache.invalidateQueries({ queryKey: [k] })),
      )
      toast.success(
        result.reference_no ?? 'Schedule updated',
        result.state ? titleCase(result.state) : 'Order refreshed',
      )
    },
  })
}

export function Installments({ order, write }: { order: CustomerOrder; write: boolean }) {
  const [amount, setAmount] = useState('')
  const formId = useId()
  const [adding, open] = useState(false)
  const [cancel, setCancel] = useState<string>()
  const save = useSave('/order-installments', () => {
    setAmount('')
    open(false)
    setCancel(undefined)
  })
  const rows = order.installments ?? []
  const scheduled = rows.reduce((n, i) => n + (i.cancelled_at ? 0 : Number(i.amount)), 0)
  const total = Number(order.total_amount)
  const remaining = Number((total - scheduled).toFixed(2))
  const entry = rows.find((i) => i.id === cancel)
  return (
    <section className="order-flow">
      <strong>
        Scheduled {money(scheduled)} of {money(total)}
      </strong>
      <progress aria-label="Scheduled installments" value={scheduled} max={total || 1} />
      <small>These dates are reminders. Record actual receipts under Payments.</small>
      {rows.map((i) => (
        <div key={i.id} className="order-flow__bill">
          {shortDate(i.due_date)} · {money(i.amount)}
          {i.cancelled_at
            ? 'Cancelled'
            : write && (
                <Button variant="secondary" disabled={save.isPending} onClick={() => setCancel(i.id)}>
                  Cancel installment
                </Button>
              )}
        </div>
      ))}
      <ConfirmDialog
        open={!!entry}
        title="Cancel installment?"
        message={`Remove the reminder for ${money(entry?.amount)} due ${entry ? shortDate(entry.due_date) : ''}. Invoice balances will stay unchanged.`}
        busy={save.isPending}
        destructive
        confirmLabel="Cancel installment"
        onCancel={() => setCancel(undefined)}
        onConfirm={() => save.mutate({ order_id: order.id, cancel_id: cancel })}
      />
      {write && order.status !== 'cancelled' && remaining > 0 && (
        <Button
          onClick={() => {
            save.reset()
            open(true)
          }}
        >
          Add installment
        </Button>
      )}
      <TransactionDialog
        open={adding}
        title="Add installment"
        description={order.customer_name + ' · #' + order.order_no}
        closeDisabled={save.isPending}
        onClose={() => open(false)}
        summary={
          <Review
            label="Unscheduled after save"
            value={money(remaining - Number(amount))}
            rows={[
              ['Order value', money(total)],
              ['Scheduled', money(scheduled)],
              ['New installment', money(amount || 0)],
            ]}
            progressLabel="Order value scheduled"
            progress={(scheduled + Number(amount)) / total}
            warning={
              Number(amount) > remaining
                ? 'Amount exceeds the unscheduled balance.'
                : 'Saving a reminder does not record a payment.'
            }
          />
        }
        footer={
          <>
            <Button variant="secondary" disabled={save.isPending} onClick={() => open(false)}>
              Cancel
            </Button>
            <Button type="submit" form={formId} loading={save.isPending}>
              Save installment
            </Button>
          </>
        }
      >
        <form
          id={formId}
          className="form-grid form-grid--two"
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate({
              order_id: order.id,
              amount: Number(amount),
              due_date: new FormData(e.currentTarget).get('due_date'),
            })
          }}
        >
          <Field label="Due date">
            <Input required type="date" name="due_date" />
          </Field>
          <Field label="Planned amount">
            <Input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
              type="number"
              min=".01"
              step=".01"
              max={remaining}
            />
          </Field>
        </form>
        {save.error && <ErrorState error={save.error} />}
      </TransactionDialog>
      {save.error && !adding && <ErrorState error={save.error} />}
    </section>
  )
}

export function CustomerFunds({
  company,
  order,
  sale,
  write,
  onChange,
  triggerOnly,
}: {
  triggerOnly?: boolean
  company: string
  order?: CustomerOrder
  sale?: Sale
  write: boolean
  onChange?: () => void
}) {
  const [method, setMethod] = useState(sale ? 'cheque' : 'cash')
  const [amount, setAmount] = useState('')
  const [action, choose] = useState<{ id: string; action: 'bounce' | 'cancel' | 'clear' }>()
  const [receiving, open] = useState(false)
  const formId = useId()
  const dues = useQuery({
    queryKey: ['customer-orders', company, 'dues', order?.id],
    enabled: !!order && receiving,
    queryFn: ({ signal }) =>
      fetchStaffRows<{ paid_amount: number; balance_due: number }>(
        '/order-dues',
        { order_id: order?.id },
        signal,
        true,
      ),
  })
  const target = sale ? { sale_id: sale.id } : { order_id: order!.id }
  const query = useQuery({
    queryKey: ['fulfilment', company, 'customer-funds', target],
    queryFn: ({ signal }) => fetchStaffRows<Fund>('/customer-funds', target, signal, true),
  })
  const save = useSave('/customer-funds', () => {
    setAmount('')
    choose(undefined)
    open(false)
    onChange?.()
  })
  if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (!query.data) return <LoadingState />
  const credit = query.data.reduce((n, f) => n + Number(f.remaining), 0)
  const pending = query.data.reduce((n, f) => n + (f.state === 'pending' ? Number(f.amount) : 0), 0)
  const selected = query.data.find((f) => f.id === action?.id)
  const title = sale ? 'Register pending cheque' : 'Receive advance'
  const paid = dues.data?.reduce((sum, row) => sum + Number(row.paid_amount), 0) ?? 0
  const hasDebt = dues.data?.some((row) => Number(row.balance_due) > 0)
  const limit = Number(
    ((sale ? Number(sale.balance_due) : Number(order?.total_amount) - paid - credit) - pending).toFixed(2),
  )
  const close = () => {
    choose(undefined)
    open(false)
    setAmount('')
    save.reset()
  }
  return (
    <section className="order-flow">
      {!triggerOnly && (
        <>
          <strong>{sale ? 'Invoice cheques' : 'Customer advances and cheques'}</strong>
          <div className="order-review__summary">
            {!sale && (
              <section>
                <span>Available advance</span>
                <strong>{money(credit)}</strong>
              </section>
            )}
            <section>
              <span>Pending clearance</span>
              <strong>{money(pending)}</strong>
            </section>
          </div>
          {query.data.map((f) => (
            <div key={f.id} className="order-flow__bill">
              <div>
                <strong>
                  {f.reference_no} · {money(f.amount)}
                </strong>
                <p>
                  {shortDate(f.received_on)} · {titleCase(f.method)} {f.bank} {f.cheque_no}{' '}
                  {f.cheque_date && shortDate(f.cheque_date)}
                </p>
                <Badge>{f.state === 'pending' ? 'Pending clearance' : titleCase(f.state)}</Badge> {f.reason}
                {f.state === 'cleared' && order && !f.sale_id && (
                  <ReceiptDownload
                    receipt={{ ...f, status: f.state }}
                    date={f.cleared_on ?? f.received_on}
                    customer={order.customer_name}
                    documentNo={'Order ' + order.order_no}
                  />
                )}
                {f.allocations?.map((a) => (
                  <p key={a.receipt}>
                    {a.invoice} · {a.receipt} · {money(a.amount)} · {titleCase(a.status)}
                  </p>
                ))}
              </div>
              {write && f.method === 'cheque' && (
                <div className="row-actions">
                  {f.state === 'pending' && (
                    <>
                      <Button onClick={() => choose({ id: f.id, action: 'clear' })}>Clear</Button>
                      <Button variant="secondary" onClick={() => choose({ id: f.id, action: 'cancel' })}>
                        Cancel cheque
                      </Button>
                    </>
                  )}
                  {['pending', 'cleared'].includes(f.state) && (
                    <Button variant="secondary" onClick={() => choose({ id: f.id, action: 'bounce' })}>
                      Bounce
                    </Button>
                  )}
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {write && order?.status !== 'cancelled' && (!sale || Number(sale.balance_due) > 0) && (
        <Button type="button" variant="secondary" onClick={() => open(true)}>
          {title}
        </Button>
      )}
      <TransactionDialog
        open={!!action || receiving}
        title={action ? titleCase(action.action) + ' cheque' : title}
        description={sale ? sale.invoice_no : order?.customer_name}
        onClose={close}
        closeDisabled={save.isPending}
        summary={
          selected ? (
            <Review
              label={selected.reference_no}
              value={money(selected.amount)}
              rows={[
                ['Bank', selected.bank],
                ['Cheque', selected.cheque_no],
                ['Current status', titleCase(selected.state)],
              ]}
              warning={
                selected.state === 'cleared'
                  ? 'Bouncing this cheque will reverse its linked receipts.'
                  : undefined
              }
            />
          ) : (
            <Review
              label={method === 'cheque' ? 'Pending after registration' : 'Available advance after receipt'}
              value={money((method === 'cheque' ? pending : credit) + Number(amount))}
              rows={[
                ['Method', titleCase(method)],
                ['Pending clearance', money(pending)],
                ['Available to receive', order && !dues.data ? 'Checking…' : money(limit)],
              ]}
              progressLabel="Available balance used"
              progress={limit > 0 ? Number(amount) / limit : 0}
              warning={
                hasDebt
                  ? 'Settle outstanding invoices before recording another advance.'
                  : Number(amount) > limit
                    ? 'Amount exceeds the remaining balance.'
                    : method === 'cheque'
                      ? 'No settlement until clearance.'
                      : 'Cleared advances apply to subsequent invoices.'
              }
            />
          )
        }
        footer={
          <>
            <Button type="button" variant="secondary" disabled={save.isPending} onClick={close}>
              Back
            </Button>
            <Button
              type="submit"
              form={formId}
              loading={save.isPending}
              disabled={!action && !!order && (!dues.data || hasDebt)}
            >
              {action
                ? 'Confirm ' + action.action
                : (method === 'cheque' ? 'Register cheque' : 'Save advance') + ' · ' + money(amount || 0)}
            </Button>
          </>
        }
      >
        {action ? (
          <form
            id={formId}
            key={action.id + action.action}
            className="form-stack"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate({
                ...action,
                date: localIsoDate(),
                ...Object.fromEntries(new FormData(e.currentTarget)),
              })
            }}
          >
            {action.action === 'clear' ? (
              <Field label="Clearance date">
                <Input type="date" required name="date" defaultValue={localIsoDate()} max={localIsoDate()} />
              </Field>
            ) : (
              <Field label="Reason">
                <Input required maxLength={500} name="reason" />
              </Field>
            )}
          </form>
        ) : (
          <form
            id={formId}
            className="form-grid form-grid--two"
            onSubmit={(e) => {
              e.preventDefault()
              save.mutate({
                ...Object.fromEntries(new FormData(e.currentTarget)),
                ...target,
                action: 'receive',
                method,
                amount: Number(amount),
              })
            }}
          >
            <Field label="Received on">
              <Input name="date" type="date" required defaultValue={localIsoDate()} max={localIsoDate()} />
            </Field>
            {!sale && (
              <Field label="Method">
                <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="cash">Cash</option>
                  <option value="bank_transfer">Bank transfer</option>
                  <option value="cheque">Cheque</option>
                </Select>
              </Field>
            )}
            <Field label="Amount received">
              <Input
                type="number"
                value={amount}
                max={limit}
                onChange={(e) => setAmount(e.target.value)}
                min=".01"
                step=".01"
                required
              />
            </Field>
            {method === 'cheque' && (
              <>
                <Field label="Bank">
                  <SavedSuggestionInput fieldKey="cheque_bank" presets={BANK_NAMES} required name="bank" maxLength={100} />
                </Field>
                <Field label="Cheque number">
                  <Input required name="cheque_no" maxLength={80} />
                </Field>
                <Field label="Cheque date">
                  <Input required name="cheque_date" type="date" />
                </Field>
              </>
            )}
          </form>
        )}
        {receiving && dues.error && <ErrorState error={dues.error} onRetry={() => void dues.refetch()} />}
        {save.error && <ErrorState error={save.error} />}
      </TransactionDialog>
    </section>
  )
}
