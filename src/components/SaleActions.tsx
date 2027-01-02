import { SearchSelect as Select } from './SearchSelect'
import { ReceiptDownload } from './ReceiptDownload'
import { CustomerFunds } from './CustomerFunds'
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'
import { Banknote, RotateCcw } from 'lucide-react'
import { z } from 'zod/v3'
import { api, makeRequestId } from '../lib/api'
import { localIsoDate, money, numberValue, shortDate, titleCase } from '../lib/format'
import type { Sale, Payment, MutationReceipt } from '../types/api'
import { statusTone, paymentMethods } from '../lib/salesInvoice'
import { useToast } from './Toast'
import { ConfirmDialog, TransactionDialog as Dialog, Review } from './TransactionDialog'
import { Badge, Button, EmptyState, Field, Input, SectionTitle, TableWrap, Textarea } from './UI'

const paymentSchema = z.object({
  payment_date: z.string().min(1, 'Select a payment date.'),
  amount: z.coerce.number().positive('Amount must be greater than zero.'),
  method: z.enum(paymentMethods),
  notes: z.string().max(1000),
})

function salePayments(sale: Sale) {
  return sale.sale_payments ?? []
}

type PaymentValues = z.infer<typeof paymentSchema>

export function SaleActions({
  canWrite,
  paymentSale,
  reverseSale,
  setPaymentSale,
  setReverseSale,
  invalidate,
}: {
  canWrite: boolean
  paymentSale: Sale | null
  reverseSale: Sale | null
  setPaymentSale: (sale: Sale | null) => void
  setReverseSale: (sale: Sale | null) => void
  invalidate: () => Promise<unknown>
}) {
  const toast = useToast()
  const [reversePayment, setReversePayment] = useState<{ sale: Sale; payment: Payment } | null>(null)
  const paymentMutation = useMutation({
    mutationFn: ({ saleId, body, requestId }: { saleId: string; body: PaymentValues; requestId: string }) =>
      api.post<MutationReceipt, PaymentValues>(`/sales/${saleId}/payments`, body, requestId),
    onSuccess: async () => {
      setPaymentSale(null)
      await invalidate()
      toast.success('Receipt posted', 'The invoice balance and accounting ledger are current.')
    },
    onError: (error) =>
      toast.error('Receipt was not posted', error instanceof Error ? error.message : 'Try again.'),
  })
  const reverseSaleMutation = useMutation({
    mutationFn: (sale: Sale) =>
      api.delete<MutationReceipt, { reason: string }>(`/sales/${sale.id}`, {
        reason: 'Reversed from sales workspace',
      }),
    onSuccess: async () => {
      setReverseSale(null)
      await invalidate()
      toast.success('Invoice reversed', 'All stock and accounting effects were offset.')
    },
    onError: (error) =>
      toast.error('Unable to reverse invoice', error instanceof Error ? error.message : 'Try again.'),
  })
  const reversePaymentMutation = useMutation({
    mutationFn: ({ sale, payment }: { sale: Sale; payment: Payment }) =>
      api.delete<MutationReceipt, { reason: string }>(`/sales/${sale.id}/payments/${payment.id}`, {
        reason: 'Receipt reversed from sales workspace',
      }),
    onSuccess: async () => {
      setReversePayment(null)
      setPaymentSale(null)
      await invalidate()
      toast.success('Receipt reversed', 'The invoice balance was restored.')
    },
    onError: (error) =>
      toast.error('Unable to reverse receipt', error instanceof Error ? error.message : 'Try again.'),
  })

  return (
    <>
      <PaymentDialog
        key={paymentSale?.id ?? 'no-sale'}
        canWrite={canWrite}
        sale={paymentSale}
        mutation={paymentMutation}
        onReverse={(payment) => {
          if (paymentSale) setReversePayment({ sale: paymentSale, payment })
        }}
        onClose={() => setPaymentSale(null)}
      />

      <ConfirmDialog
        open={Boolean(reverseSale)}
        title="Reverse this invoice?"
        message={`${reverseSale?.invoice_no ?? 'This invoice'} (${money(reverseSale?.total_amount)}) will remain in the audit trail. Only this invoice's stock, revenue, COGS, and receipts will be offset atomically; other invoices remain unchanged.`}
        destructive
        confirmLabel="Post reversal"
        busy={reverseSaleMutation.isPending}
        onCancel={() => setReverseSale(null)}
        onConfirm={() => {
          if (reverseSale) reverseSaleMutation.mutate(reverseSale)
        }}
      />
      <ConfirmDialog
        open={Boolean(reversePayment)}
        title="Reverse this receipt?"
        message={`${reversePayment?.payment.reference_no ?? 'This receipt'} will remain visible. Only this receipt's accounting effect and its parent invoice balance will be updated; other receipts and invoices remain unchanged.`}
        destructive
        confirmLabel="Reverse receipt"
        busy={reversePaymentMutation.isPending}
        onCancel={() => setReversePayment(null)}
        onConfirm={() => {
          if (reversePayment) reversePaymentMutation.mutate(reversePayment)
        }}
      />
    </>
  )
}

function PaymentDialog({
  canWrite,
  sale,
  mutation,
  onReverse,
  onClose,
}: {
  canWrite: boolean
  sale: Sale | null
  mutation: ReturnType<
    typeof useMutation<MutationReceipt, Error, { saleId: string; body: PaymentValues; requestId: string }>
  >
  onReverse: (payment: Payment) => void
  onClose: () => void
}) {
  const [requestId] = useState(makeRequestId)
  const form = useForm<PaymentValues>({
    resolver: zodResolver(paymentSchema),
    values: {
      payment_date: localIsoDate(),
      amount: numberValue(sale?.balance_due),
      method: 'cash',
      notes: '',
    },
  })
  const amount = useWatch({ control: form.control, name: 'amount' })
  const balance = numberValue(sale?.balance_due)
  const projected = balance - numberValue(amount)
  const method = useWatch({ control: form.control, name: 'method' })
  const submit = form.handleSubmit((body) => {
    if (sale && body.amount > numberValue(sale.balance_due)) {
      form.setError('amount', { message: 'Amount exceeds the outstanding balance.' })
      return
    }
    if (sale) mutation.mutate({ saleId: sale.id, body, requestId })
  })
  return (
    <Dialog
      summary={
        sale && (
          <Review
            label={canWrite ? 'Balance after receipt' : 'Balance due'}
            value={money(canWrite ? projected : balance)}
            rows={[
              ['Customer', sale.customer_name],
              ['Invoice', money(sale.total_amount)],
              ['Already paid', money(sale.paid_amount)],
              ['Current balance', money(balance)],
              ...(canWrite ? ([[titleCase(method), money(amount)]] as [string, string][]) : []),
            ]}
            progressLabel="Invoice paid"
            progress={
              (numberValue(sale.paid_amount) + (canWrite ? numberValue(amount) : 0)) /
              (numberValue(sale.total_amount) || 1)
            }
            warning={canWrite && projected < 0 ? 'Amount exceeds the outstanding balance.' : undefined}
          />
        )
      }
      open={Boolean(sale)}
      title={`Receipts · ${sale?.invoice_no ?? ''}`}
      description={`Current balance: ${money(sale?.balance_due)}`}
      size="large"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
            Close
          </Button>
          {canWrite && (
            <>
              <Button
                icon={Banknote}
                loading={mutation.isPending}
                disabled={!sale || balance <= 0 || projected < 0}
                onClick={() => void submit()}
              >
                Post receipt
              </Button>
            </>
          )}
        </>
      }
    >
      {canWrite && (
        <form className="form-grid form-grid--two" onSubmit={(event) => void submit(event)}>
          <Field label="Payment date" required error={form.formState.errors.payment_date?.message}>
            <Input type="date" {...form.register('payment_date')} />
          </Field>
          <Field
            label="Amount"
            required
            hint={'Remaining after receipt · ' + money(numberValue(sale?.balance_due) - numberValue(amount))}
            error={form.formState.errors.amount?.message}
          >
            <Input
              type="number"
              min="0.01"
              max={numberValue(sale?.balance_due) || undefined}
              step="0.01"
              {...form.register('amount')}
            />
          </Field>
          <Field label="Method" required>
            <Select {...form.register('method')}>
              {paymentMethods
                .filter(
                  (method) => method !== 'cheque' && method !== 'credit' && method !== 'accounts_receivable',
                )
                .map((method) => (
                  <option value={method} key={method}>
                    {titleCase(method)}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Notes">
            <Textarea rows={2} {...form.register('notes')} />
          </Field>
        </form>
      )}
      {sale && (
        <CustomerFunds
          key={sale.id}
          sale={sale}
          company={String(sale.company_id ?? '')}
          write={canWrite}
          onChange={onClose}
        />
      )}
      <SectionTitle title="Receipt history" />
      {sale && salePayments(sale).length ? (
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Date / reference</th>
                <th>Method</th>
                <th className="numeric">Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {salePayments(sale).map((payment) => (
                <tr key={payment.id}>
                  <td>
                    <strong className="mono">{payment.reference_no}</strong>
                    <span className="table-subtext">{shortDate(payment.payment_date)}</span>
                  </td>
                  <td>{titleCase(payment.method)}</td>
                  <td className="numeric">{money(payment.amount)}</td>
                  <td>
                    <Badge tone={statusTone(payment.status)}>{titleCase(payment.status ?? 'posted')}</Badge>
                  </td>
                  <td>
                    <ReceiptDownload
                      receipt={payment}
                      date={payment.payment_date}
                      customer={sale.customer_name}
                      documentNo={sale.invoice_no}
                    />
                    {canWrite && (
                      <Button
                        size="small"
                        variant="ghost"
                        icon={RotateCcw}
                        disabled={payment.status === 'reversed' || !!payment.fund_id}
                        onClick={() => onReverse(payment)}
                      >
                        Reverse
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <EmptyState message="No receipts have been posted for this invoice." />
      )}
    </Dialog>
  )
}
