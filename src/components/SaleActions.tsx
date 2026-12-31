import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm, useWatch } from 'react-hook-form'
import { Banknote, CalendarDays, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { z } from 'zod/v3'
import { api, makeRequestId } from '../lib/api'
import { localIsoDate, money, numberValue, shortDate, titleCase } from '../lib/format'
import type { Sale, Payment, SaleInstallment, MutationReceipt } from '../types/api'
import { statusTone, paymentMethods } from '../lib/salesInvoice'
import { useToast } from './Toast'
import { ConfirmDialog, Dialog } from './Dialog'
import { Badge, Button, EmptyState, ErrorState, Field, Input, LoadingState, SectionTitle, Select, TableWrap, Textarea } from './UI'

const paymentSchema = z.object({
  payment_date: z.string().min(1, 'Select a payment date.'),
  amount: z.coerce.number().positive('Amount must be greater than zero.'),
  method: z.enum(paymentMethods),
  notes: z.string().max(1000),
  installment_id: z.string().optional(),
})

function salePayments(sale: Sale) {
  return sale.sale_payments ?? []
}

type InstallmentPlanValues = { installments: Array<{ due_date: string; amount: number }> }
type InstallmentDraft = { due_date: string; amount: string }

type PaymentValues = z.infer<typeof paymentSchema>
const emptyInstallments: SaleInstallment[] = []

function plusDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function initialInstallments(balance: unknown): InstallmentDraft[] {
  const cents = Math.round(numberValue(balance) * 100)
  const first = Math.floor(cents / 2)
  const due = plusDays(localIsoDate(), 30)
  return [
    { due_date: due, amount: (first / 100).toFixed(2) },
    { due_date: plusDays(due, 30), amount: ((cents - first) / 100).toFixed(2) },
  ]
}


export function SaleActions({ canWrite, paymentSale, reverseSale, setPaymentSale, setReverseSale, invalidate }: {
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
    mutationFn: ({ saleId, body, requestId }: { saleId: string; body: PaymentValues; requestId:string }) => api.post<MutationReceipt, PaymentValues>(`/sales/${saleId}/payments`, body, requestId),
    onSuccess: async () => {
      setPaymentSale(null)
      await invalidate()
      toast.success('Receipt posted', 'The invoice balance and accounting ledger are current.')
    },
    onError: (error) => toast.error('Receipt was not posted', error instanceof Error ? error.message : 'Try again.'),
  })
  const reverseSaleMutation = useMutation({
    mutationFn: (sale: Sale) => api.delete<MutationReceipt, { reason: string }>(`/sales/${sale.id}`, { reason: 'Reversed from sales workspace' }),
    onSuccess: async () => { setReverseSale(null); await invalidate(); toast.success('Invoice reversed', 'All stock and accounting effects were offset.') },
    onError: (error) => toast.error('Unable to reverse invoice', error instanceof Error ? error.message : 'Try again.'),
  })
  const reversePaymentMutation = useMutation({
    mutationFn: ({ sale, payment }: { sale: Sale; payment: Payment }) => api.delete<MutationReceipt, { reason: string }>(`/sales/${sale.id}/payments/${payment.id}`, { reason: 'Receipt reversed from sales workspace' }),
    onSuccess: async () => { setReversePayment(null); setPaymentSale(null); await invalidate(); toast.success('Receipt reversed', 'The invoice balance was restored.') },
    onError: (error) => toast.error('Unable to reverse receipt', error instanceof Error ? error.message : 'Try again.'),
  })

  return <>
      <PaymentDialog key={paymentSale?.id??'no-sale'} canWrite={canWrite} sale={paymentSale} mutation={paymentMutation} invalidate={invalidate} onReverse={(payment) => { if (paymentSale) setReversePayment({ sale: paymentSale, payment }) }} onClose={() => setPaymentSale(null)} />

      <ConfirmDialog open={Boolean(reverseSale)} title="Reverse this invoice?" message={`${reverseSale?.invoice_no ?? 'This invoice'} (${money(reverseSale?.total_amount)}) will remain in the audit trail. Only this invoice's stock, revenue, COGS, and receipts will be offset atomically; other invoices remain unchanged.`} destructive confirmLabel="Post reversal" busy={reverseSaleMutation.isPending} onCancel={() => setReverseSale(null)} onConfirm={() => { if (reverseSale) reverseSaleMutation.mutate(reverseSale) }} />
      <ConfirmDialog open={Boolean(reversePayment)} title="Reverse this receipt?" message={`${reversePayment?.payment.reference_no ?? 'This receipt'} will remain visible. Only this receipt's accounting effect and its parent invoice balance will be updated; other receipts and invoices remain unchanged.`} destructive confirmLabel="Reverse receipt" busy={reversePaymentMutation.isPending} onCancel={() => setReversePayment(null)} onConfirm={() => { if (reversePayment) reversePaymentMutation.mutate(reversePayment) }} />
  </>
}

function PaymentDialog({ canWrite, sale, mutation, invalidate, onReverse, onClose }: {
  canWrite: boolean
  sale: Sale | null
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { saleId: string; body: PaymentValues; requestId:string }>>
  invalidate: () => Promise<unknown>
  onReverse: (payment: Payment) => void
  onClose: () => void
}) {
  const [requestId] = useState(makeRequestId)
  const [planDraft, setPlanDraft] = useState<InstallmentDraft[] | null>(null)
  const [planRequestId, setPlanRequestId] = useState(makeRequestId)
  const toast = useToast()
  const cache = useQueryClient()
  const installmentsQuery = useQuery({
    queryKey: ['sales', 'installments', sale?.id],
    queryFn: ({ signal }) => {
      if (!sale) throw new Error('Select an invoice to load its installment schedule.')
      return api.list<SaleInstallment>(`/sales/${sale.id}/installments`, { page: 1, page_size: 36 }, signal)
    },
    enabled: Boolean(sale),
  })
  const installments = installmentsQuery.data?.items ?? emptyInstallments
  const planMutation = useMutation({
    mutationFn: (body: InstallmentPlanValues) => {
      if (!sale) throw new Error('Select an invoice before creating an installment schedule.')
      return api.post<MutationReceipt, InstallmentPlanValues>(`/sales/${sale.id}/installments`, body, planRequestId)
    },
    onSuccess: async () => {
      setPlanDraft(null)
      setPlanRequestId(makeRequestId())
      await Promise.all([
        invalidate(),
        cache.invalidateQueries({ queryKey: ['sales', 'installments', sale?.id] }),
      ])
      toast.success('Installment schedule saved', 'Receipts will remain linked to the original invoice.')
    },
    onError: (error) => toast.error('Installment schedule was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const form = useForm<PaymentValues>({
    resolver: zodResolver(paymentSchema),
    defaultValues: {
      payment_date: localIsoDate(),
      amount: numberValue(sale?.balance_due),
      method: 'cash',
      notes: '',
      installment_id: '',
    },
  })
  const amount = useWatch({ control: form.control, name: 'amount' })
  const selectedInstallmentId = useWatch({ control: form.control, name: 'installment_id' })
  const selectedInstallment = installments.find((item) => item.id === selectedInstallmentId)
  useEffect(() => {
    if (!installments.length) return
    const next = selectedInstallmentId
      ? installments.find((item) => item.id === selectedInstallmentId)
      : installments.find((item) => numberValue(item.balance_due) > 0)
    if (!next) return
    if (!selectedInstallmentId) form.setValue('installment_id', next.id)
    form.setValue('amount', Math.min(numberValue(form.getValues('amount')), numberValue(next.balance_due), numberValue(sale?.balance_due)))
  }, [form, installments, sale?.balance_due, selectedInstallmentId])
  const receiptLimit = selectedInstallment
    ? Math.min(numberValue(sale?.balance_due), numberValue(selectedInstallment.balance_due))
    : numberValue(sale?.balance_due)
  const submit = form.handleSubmit((body) => {
    if (!sale) return
    if (installments.length && !selectedInstallment) {
      form.setError('installment_id', { message: 'Select an unpaid installment.' })
      return
    }
    if (body.amount > receiptLimit) {
      form.setError('amount', { message: 'Amount exceeds the selected installment balance.' })
      return
    }
    mutation.mutate({
      saleId: sale.id,
      body: { ...body, installment_id: selectedInstallment?.id },
      requestId,
    })
  })
  const planTotalCents = (planDraft ?? []).reduce((sum, row) => {
    const amount = Number(row.amount)
    return sum + (Number.isFinite(amount) ? Math.round(amount * 100) : 0)
  }, 0)
  const expectedCents = Math.round(numberValue(sale?.balance_due) * 100)
  const planAmountsValid = (planDraft ?? []).every((row) => {
    const amount = Number(row.amount)
    return Number.isFinite(amount) && amount > 0 && Math.abs(amount * 100 - Math.round(amount * 100)) < 1e-7
  })
  const planDatesValid = (planDraft ?? []).every((row, index, rows) =>
    Boolean(row.due_date) && row.due_date >= (sale?.sale_date ?? '') &&
    (index === 0 || row.due_date > rows[index - 1]!.due_date),
  )
  const canSavePlan = Boolean(planDraft && planDraft.length >= 2 &&
    planAmountsValid && planDatesValid && planTotalCents === expectedCents && expectedCents > 0)
  return (
    <Dialog open={Boolean(sale)} title={`Receipts · ${sale?.invoice_no ?? ''}`} description={`Current balance: ${money(sale?.balance_due)}`} size="large" onClose={onClose} closeDisabled={mutation.isPending} footer={<><Button variant="secondary" onClick={onClose}>Close</Button>{canWrite && <><Button icon={Banknote} loading={mutation.isPending} disabled={!sale || numberValue(sale.balance_due) <= 0} onClick={() => void submit()}>Post receipt</Button></>}</>}>
      {canWrite && <form className="form-grid form-grid--two" onSubmit={(event) => void submit(event)}>
        <Field label="Payment date" required error={form.formState.errors.payment_date?.message}><Input type="date" {...form.register('payment_date')} /></Field>
        {installments.length > 0 && <Field label="Installment" required error={form.formState.errors.installment_id?.message}>
          <Select {...form.register('installment_id')}>
            <option value="">Select installment</option>
            {installments.filter((item) => numberValue(item.balance_due) > 0).map((item) => (
              <option key={item.id} value={item.id}>#{item.installment_no} · due {shortDate(item.due_date)} · {money(item.balance_due)} due</option>
            ))}
          </Select>
        </Field>}
        <Field label="Amount" required hint={'Remaining after receipt · '+money(numberValue(sale?.balance_due)-numberValue(amount))} error={form.formState.errors.amount?.message}><Input type="number" min="0.01" max={receiptLimit || undefined} step="0.01" {...form.register('amount')} /></Field>
        <Field label="Method" required><Select {...form.register('method')}>{paymentMethods.filter((method) => method !== 'credit' && method !== 'accounts_receivable').map((method) => <option value={method} key={method}>{titleCase(method)}</option>)}</Select></Field>
        <Field label="Notes"><Textarea rows={2} {...form.register('notes')} /></Field>
      </form>}
      <SectionTitle title="Installment schedule" description="One invoice stays open; each receipt is posted against its scheduled installment." actions={canWrite && sale?.status === 'posted' && !installmentsQuery.isLoading && !installmentsQuery.isError && !installments.length && numberValue(sale?.balance_due) >= 0.02 && !planDraft ? <Button size="small" variant="secondary" icon={CalendarDays} onClick={() => setPlanDraft(initialInstallments(sale?.balance_due))}>Create schedule</Button> : undefined} />
      {installmentsQuery.isLoading ? <LoadingState label="Loading installment schedule…" /> : installmentsQuery.isError ? <ErrorState error={installmentsQuery.error} onRetry={() => void installmentsQuery.refetch()} /> : installments.length ? (
        <TableWrap><table><thead><tr><th>Installment</th><th>Due date</th><th className="numeric">Amount</th><th className="numeric">Paid</th><th className="numeric">Outstanding</th><th>Status</th></tr></thead><tbody>{installments.map((item) => <tr key={item.id}>
          <td>#{item.installment_no}</td><td>{shortDate(item.due_date)}</td><td className="numeric">{money(item.amount)}</td><td className="numeric">{money(item.paid_amount)}</td><td className="numeric">{money(item.balance_due)}</td><td><Badge tone={statusTone(item.status)}>{titleCase(item.status)}</Badge></td>
        </tr>)}</tbody></table></TableWrap>
      ) : <EmptyState message="No installment schedule. You can still post individual receipts against this invoice." />}
      {planDraft && sale && <div className="installment-editor">
        <SectionTitle title="New installment schedule" description={`Outstanding balance to schedule · ${money(sale.balance_due)}`} actions={<Button size="small" variant="ghost" onClick={() => setPlanDraft(null)}>Cancel</Button>} />
        {planDraft.map((item, index) => <div className="form-grid form-grid--two" key={index}>
          <Field label={`Installment ${index + 1} due date`} required><Input type="date" min={sale.sale_date} value={item.due_date} onChange={(event) => setPlanDraft((current) => current?.map((row, rowIndex) => rowIndex === index ? { ...row, due_date: event.target.value } : row) ?? null)} /></Field>
          <div className="installment-editor__amount"><Field label={`Installment ${index + 1} amount`} required><Input type="number" min="0.01" step="0.01" value={item.amount} onChange={(event) => setPlanDraft((current) => current?.map((row, rowIndex) => rowIndex === index ? { ...row, amount: event.target.value } : row) ?? null)} /></Field>
            {planDraft.length > 2 && <Button type="button" variant="ghost" icon={Trash2} aria-label={`Remove installment ${index + 1}`} onClick={() => setPlanDraft((current) => current?.filter((_, rowIndex) => rowIndex !== index) ?? null)} />}
          </div>
        </div>)}
        <div className="installment-editor__footer">
          <Button type="button" size="small" variant="secondary" icon={Plus} disabled={planDraft.length >= 36} onClick={() => setPlanDraft((current) => current ? [...current, { due_date: plusDays(current[current.length - 1]!.due_date, 30), amount: '0.00' }] : null)}>Add installment</Button>
          <span>Scheduled {money(planTotalCents / 100)} / {money(sale.balance_due)}</span>
          <Button type="button" icon={CalendarDays} loading={planMutation.isPending} disabled={!canSavePlan || planMutation.isPending} onClick={() => planMutation.mutate({
            installments: planDraft.map((row) => ({ due_date: row.due_date, amount: Number(row.amount) })),
          })}>Save schedule</Button>
        </div>
        {!planAmountsValid && <p className="error show" role="alert">Installment amounts must be positive values with at most two decimal places.</p>}
        {!planDatesValid && <p className="error show" role="alert">Installment due dates must be valid, not before the invoice date, and in ascending order.</p>}
        {planTotalCents !== expectedCents && <p className="error show" role="alert">Installment amounts must exactly match the outstanding invoice balance.</p>}
        {planMutation.error && <p role="alert">{planMutation.error.message}</p>}
      </div>}
      <SectionTitle title="Receipt history" />
      {sale && salePayments(sale).length ? <TableWrap><table><thead><tr><th>Date / reference</th><th>Method</th><th className="numeric">Amount</th><th>Status</th><th /></tr></thead><tbody>{salePayments(sale).map((payment) => <tr key={payment.id}><td><strong className="mono">{payment.reference_no}</strong><span className="table-subtext">{shortDate(payment.payment_date)}{payment.installment_id ? ` · Installment #${installments.find((item) => item.id === payment.installment_id)?.installment_no ?? '—'}` : ''}</span></td><td>{titleCase(payment.method)}</td><td className="numeric">{money(payment.amount)}</td><td><Badge tone={statusTone(payment.status)}>{titleCase(payment.status ?? 'posted')}</Badge></td><td>{canWrite && <Button size="small" variant="ghost" icon={RotateCcw} disabled={payment.status === 'reversed'} onClick={() => onReverse(payment)}>Reverse</Button>}</td></tr>)}</tbody></table></TableWrap> : <EmptyState message="No receipts have been posted for this invoice." />}
    </Dialog>
  )
}
