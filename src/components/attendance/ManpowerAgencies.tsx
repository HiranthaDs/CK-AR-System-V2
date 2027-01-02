import { SearchSelect } from '../SearchSelect'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BriefcaseBusiness, Download, Plus, ReceiptText, WalletCards } from 'lucide-react'
import { api } from '../../lib/api'
import { money, numberValue, shortDate } from '../../lib/format'
import { shiftHours, type CasualShift, type ManpowerAgency, type ManpowerInvoice, type ManpowerInvoiceLine, type ManpowerPayment, type ManpowerWorker } from '../../lib/casualWorkers'
import type { Employee, MutationReceipt } from '../../types/api'
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, SectionTitle, StatCard, TableWrap } from '../UI'
import { ConfirmDialog, Dialog } from '../Dialog'
import { useToast } from '../Toast'
import { downloadManpowerInvoicePdf } from '../../lib/manpowerInvoicePdf'
import { allRows } from './casualData'

type AgencyDraft = { id?: string; name: string; contact_name: string; phone: string; default_daily_rate: string; status: 'active' | 'inactive' }
type AssignmentDraft = { employee_id: string; agency_id: string; daily_rate: string }
const newAgency = (): AgencyDraft => ({ name: '', contact_name: '', phone: '', default_daily_rate: '', status: 'active' })

export function ManpowerAgencies({ company, today, canManage, canPay }: { company: string; today: string; canManage: boolean; canPay: boolean }) {
  const [agencyDraft, setAgencyDraft] = useState<AgencyDraft | null>(null)
  const [assignment, setAssignment] = useState<AssignmentDraft | null>(null)
  const [selected, setSelected] = useState('')
  const [shiftIds, setShiftIds] = useState<string[]>([])
  const [invoiceOpen, setInvoiceOpen] = useState(false)
  const [reference, setReference] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(today)
  const [paymentInvoice, setPaymentInvoice] = useState<ManpowerInvoice | null>(null)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentDate, setPaymentDate] = useState(today)
  const [method, setMethod] = useState<'cash' | 'bank_transfer' | 'cheque'>('cash')
  const [paymentNotes, setPaymentNotes] = useState('')
  const [history, setHistory] = useState<ManpowerInvoice | null>(null)
  const [reverse, setReverse] = useState<{ path: string; title: string; message: string } | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const client = useQueryClient()
  const toast = useToast()
  const agencies = useQuery({ queryKey: ['manpower-agencies', company], queryFn: ({ signal }) => allRows<ManpowerAgency>('/manpower-agencies', {}, signal) })
  const workers = useQuery({ queryKey: ['manpower-workers', company], queryFn: ({ signal }) => allRows<ManpowerWorker>('/manpower-workers', {}, signal) })
  const employees = useQuery({ queryKey: ['employees', company, 'casual-directory'], queryFn: ({ signal }) => allRows<Employee>('/employees', {}, signal) })
  const shifts = useQuery({ queryKey: ['casual-shifts', company, 'agencies'], queryFn: ({ signal }) => allRows<CasualShift>('/casual-shifts', {}, signal) })
  const invoices = useQuery({ queryKey: ['manpower-invoices', company], queryFn: ({ signal }) => allRows<ManpowerInvoice>('/manpower-invoices', {}, signal) })
  const invoiceLines = useQuery({ queryKey: ['manpower-invoice-lines', company, history?.id], queryFn: ({ signal }) => allRows<ManpowerInvoiceLine>('/manpower-invoice-lines', { invoice_id: history!.id }, signal), enabled: !!history })
  const payments = useQuery({ queryKey: ['manpower-payments', company], queryFn: ({ signal }) => allRows<ManpowerPayment>('/manpower-payments', {}, signal) })

  const refresh = async () => {
    await Promise.all(['manpower-agencies', 'manpower-workers', 'casual-shifts', 'manpower-invoices', 'manpower-invoice-lines', 'manpower-payments', 'dashboard', 'journals', 'reports'].map(key => client.invalidateQueries({ queryKey: [key] })))
  }
  const mutate = useMutation({
    mutationFn: ({ path, body, patch, remove }: { path: string; body: unknown; patch?: boolean; remove?: boolean }) =>
      remove ? api.delete<MutationReceipt>(path, body) : patch ? api.patch<MutationReceipt>(path, body) : api.post<MutationReceipt>(path, body),
    onSuccess: async (receipt, variables) => {
      if (variables.path.startsWith('/manpower-agencies') && receipt.id) setSelected(receipt.id)
      setAgencyDraft(null); setAssignment(null); setInvoiceOpen(false); setPaymentInvoice(null); setReverse(null); setShiftIds([])
      await refresh()
      toast.success('Changes saved')
    },
    onError: error => toast.error('Could not save', error.message),
  })
  const queries = [agencies, workers, employees, shifts, invoices, payments]
  const failure = queries.find(query => query.isError)
  if (failure) return <ErrorState error={failure.error} onRetry={() => void failure.refetch()} />
  if (queries.some(query => query.isPending)) return <LoadingState />
  const agencyRows = agencies.data ?? []
  const assignments = workers.data ?? []
  const directory = employees.data ?? []
  const allShifts = shifts.data ?? []
  const allInvoices = invoices.data ?? []
  const allPayments = payments.data ?? []
  const activeAgency = agencyRows.find(row => row.id === selected) ?? agencyRows[0]
  const unbilled = allShifts.filter(row => row.agency_id && row.checked_out_at && !row.invoice_id && !row.cancelled_at)
  const visibleUnbilled = unbilled.filter(row => row.agency_id === activeAgency?.id && (!from || row.work_date >= from) && (!to || row.work_date <= to))
  const selectedShifts = visibleUnbilled.filter(row => shiftIds.includes(row.id))
  const activeInvoices = allInvoices.filter(row => row.status === 'posted')
  const agencyInvoices = allInvoices.filter(row => row.agency_id === activeAgency?.id)
  const assignedAgency = agencyRows.find(row => row.id === assignment?.agency_id)
  function changeAssignment(employee_id: string, agency_id: string) {
    const saved = assignments.find(row => row.id === employee_id && row.agency_id === agency_id)
    setAssignment({ employee_id, agency_id, daily_rate: saved?.daily_rate == null ? '' : String(saved.daily_rate) })
  }
  const agencyWorkers = assignments.filter(row => row.agency_id === activeAgency?.id)
  const workerName = (id: string) => directory.find(row => row.id === id)?.name ?? 'Worker'
  const currentHistory = history && allInvoices.find(row => row.id === history.id)
  const toggleShift = (id: string) => setShiftIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id])
  const selectAgency = (id: string) => { setSelected(id); setShiftIds([]) }
  const openInvoice = () => { setReference(''); setInvoiceDate(today); setInvoiceOpen(true) }
  const openPayment = (row: ManpowerInvoice) => { setPaymentInvoice(row); setPaymentAmount(String(row.balance_due)); setPaymentDate(today >= row.invoice_date ? today : row.invoice_date); setMethod('cash'); setPaymentNotes('') }
  const saveAgency = () => {
    if (!agencyDraft) return
    const { id, ...draft } = agencyDraft
    mutate.mutate({ path: '/manpower-agencies' + (id ? '/' + id : ''), body: { ...draft, default_daily_rate: Number(draft.default_daily_rate) }, patch: !!id })
  }
  return <div className="page-stack casual-workspace">
    <div className="staff-summary">
      <StatCard label="Active agencies" value={agencyRows.filter(row => row.status === 'active').length} icon={BriefcaseBusiness} />
      <StatCard label="Agency workers" value={assignments.length} icon={BriefcaseBusiness} />
      <StatCard label="Unbilled work" value={money(unbilled.reduce((sum, row) => sum + numberValue(row.amount), 0))} icon={ReceiptText} tone="amber" />
      <StatCard label="Outstanding invoices" value={money(activeInvoices.reduce((sum, row) => sum + numberValue(row.balance_due), 0))} icon={WalletCards} tone="amber" />
    </div>
    <Card>
      <SectionTitle title="Manpower agencies" description="Agreed daily rates, worker assignments and agency payments."
        actions={canManage && <Button icon={Plus} onClick={() => setAgencyDraft(newAgency())}>Add agency</Button>} />
      {agencyRows.length ? <TableWrap><table><thead><tr><th>Agency</th><th>Contact</th><th>Daily rate</th><th>Workers</th><th>Unbilled work</th><th>Balance due</th><th>Actions</th></tr></thead><tbody>
        {agencyRows.map(row => <tr key={row.id} className={activeAgency?.id === row.id ? 'casual-selected-row' : undefined}>
          <td><div><strong>{row.name}</strong><span className="table-subtext"><Badge tone={row.status === 'active' ? 'success' : 'neutral'}>{row.status}</Badge></span></div></td>
          <td><div>{row.contact_name || '—'}<span className="table-subtext">{row.phone || ''}</span></div></td>
          <td><span className="casual-money">{money(row.default_daily_rate)}</span></td>
          <td>{assignments.filter(worker => worker.agency_id === row.id).length}</td>
          <td>{money(unbilled.filter(shift => shift.agency_id === row.id).reduce((sum, shift) => sum + numberValue(shift.amount), 0))}</td>
          <td>{money(activeInvoices.filter(invoice => invoice.agency_id === row.id).reduce((sum, invoice) => sum + numberValue(invoice.balance_due), 0))}</td>
          <td><div className="casual-actions"><Button size="small" variant={activeAgency?.id === row.id ? 'primary' : 'secondary'} onClick={() => selectAgency(row.id)}>View</Button>
            {canManage && <Button size="small" variant="ghost" onClick={() => setAgencyDraft({ ...row, contact_name: row.contact_name ?? '', phone: row.phone ?? '', default_daily_rate: String(row.default_daily_rate) })}>Edit</Button>}</div></td>
        </tr>)}
      </tbody></table></TableWrap> : <EmptyState title="No agencies registered" message="Add an agency and assign existing Manpower workers to it." />}
    </Card>
    {activeAgency && <>
      <Card>
        <SectionTitle title={activeAgency.name + ' · workers'} description="Assigned workers are billed through this agency."
          actions={canManage && activeAgency.status === 'active' && <Button icon={Plus} onClick={() => setAssignment({ agency_id: activeAgency.id, employee_id: '', daily_rate: '' })}>Assign worker</Button>} />
        <TableWrap><table><thead><tr><th>Worker</th><th>Rate</th><th>Action</th></tr></thead><tbody>
          {agencyWorkers.map(row => <tr key={row.id}><td>{workerName(row.id)}</td><td><div>{money(row.daily_rate ?? activeAgency.default_daily_rate)} {row.daily_rate === null && <span className="table-subtext">Agency default</span>}</div></td>
            <td>{canManage && <Button size="small" variant="secondary" onClick={() => setAssignment({ employee_id: row.id, agency_id: row.agency_id, daily_rate: row.daily_rate === null ? '' : String(row.daily_rate) })}>Change assignment</Button>}</td></tr>)}
        </tbody></table></TableWrap>
        {!agencyWorkers.length && <EmptyState title="No assigned workers" message="Register a Manpower worker in the worker directory first." />}
      </Card>
      <Card>
        <SectionTitle title="Verified unbilled work" description="Choose completed shifts to include in an agency invoice."
          actions={canPay && <Button icon={ReceiptText} disabled={!selectedShifts.length || selectedShifts.length > 500} onClick={openInvoice}>Create invoice</Button>} />
        <div className="casual-agency-filter">
          <Field label="From date"><Input type="date" value={from} onChange={event => { setFrom(event.target.value); setShiftIds([]) }} /></Field>
          <Field label="To date"><Input type="date" value={to} onChange={event => { setTo(event.target.value); setShiftIds([]) }} /></Field>
          <strong>{selectedShifts.length} selected · {money(selectedShifts.reduce((sum, row) => sum + numberValue(row.amount), 0))}</strong>
        </div>
        <TableWrap><table><thead><tr><th><input type="checkbox" aria-label="Select all unbilled shifts" disabled={!canPay || !visibleUnbilled.length} checked={visibleUnbilled.length > 0 && selectedShifts.length === visibleUnbilled.length} onChange={event => setShiftIds(event.target.checked ? visibleUnbilled.map(row => row.id) : [])} /></th><th>Date</th><th>Worker</th><th>Hours</th><th>Paid units</th><th>Rate</th><th>Amount</th></tr></thead><tbody>
          {visibleUnbilled.map(row => <tr key={row.id}><td data-label="Select"><input type="checkbox" aria-label={'Select ' + workerName(row.employee_id) + ' ' + row.work_date} disabled={!canPay} checked={shiftIds.includes(row.id)} onChange={() => toggleShift(row.id)} /></td><td>{shortDate(row.work_date)}</td><td>{workerName(row.employee_id)}</td><td>{shiftHours(row).toFixed(2)}</td><td>{row.work_units}</td><td><span className="casual-money">{money(row.daily_rate)}</span></td><td><span className="casual-money">{money(row.amount)}</span></td></tr>)}
        </tbody></table></TableWrap>
        {!visibleUnbilled.length && <EmptyState title="No unbilled completed shifts" message="Checked-out agency shifts appear here automatically." />}
      </Card>
      <Card>
        <SectionTitle title="Invoices and settlements" description="Invoice posting accrues the agency labour expense. Payments reduce the posted balance." />
        <TableWrap><table><thead><tr><th>Invoice</th><th>Date</th><th>Total</th><th>Paid</th><th>Balance</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {agencyInvoices.map(row => <tr key={row.id}><td>{row.reference_no}</td><td>{shortDate(row.invoice_date)}</td><td><span className="casual-money">{money(row.total)}</span></td><td><span className="casual-money">{money(row.paid_amount)}</span></td><td><span className="casual-money">{money(row.balance_due)}</span></td>
            <td><Badge tone={row.status === 'reversed' ? 'danger' : numberValue(row.balance_due) === 0 ? 'success' : 'warning'}>{row.status === 'reversed' ? 'Reversed' : numberValue(row.balance_due) === 0 ? 'Paid' : 'Payable'}</Badge></td>
            <td><div className="casual-actions"><Button size="small" variant="secondary" onClick={() => setHistory(row)}>Details</Button>
              {canPay && row.status === 'posted' && numberValue(row.balance_due) > 0 && <Button size="small" onClick={() => openPayment(row)}>Pay</Button>}
              {canPay && row.status === 'posted' && numberValue(row.paid_amount) === 0 && <Button size="small" variant="ghost" onClick={() => setReverse({ path: '/manpower-invoices/' + row.id, title: 'Reverse invoice?', message: 'The accounting accrual will be reversed and the shifts will become available for invoicing.' })}>Reverse</Button>}</div></td></tr>)}
        </tbody></table></TableWrap>
        {!agencyInvoices.length && <EmptyState title="No invoices" message="Select verified work to create the first invoice." />}
      </Card>
    </>}
    {agencyDraft && <Dialog open title={agencyDraft.id ? 'Edit agency' : 'Add manpower agency'} onClose={() => setAgencyDraft(null)} closeDisabled={mutate.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); saveAgency() }}>
        <Field label="Agency name" required><Input required maxLength={160} value={agencyDraft.name} onChange={event => setAgencyDraft({ ...agencyDraft, name: event.target.value })} /></Field>
        <Field label="Contact person"><Input maxLength={160} value={agencyDraft.contact_name} onChange={event => setAgencyDraft({ ...agencyDraft, contact_name: event.target.value })} /></Field>
        <Field label="Phone"><Input type="tel" maxLength={40} value={agencyDraft.phone} onChange={event => setAgencyDraft({ ...agencyDraft, phone: event.target.value })} /></Field>
        <Field label="Agreed daily rate (LKR)" required><Input type="number" required min="0.01" max="100000000" step="0.01" value={agencyDraft.default_daily_rate} onChange={event => setAgencyDraft({ ...agencyDraft, default_daily_rate: event.target.value })} /></Field>
        {agencyDraft.id && <Field label="Status"><select className="input" value={agencyDraft.status} onChange={event => setAgencyDraft({ ...agencyDraft, status: event.target.value as AgencyDraft['status'] })}><option value="active">Active</option><option value="inactive">Inactive</option></select></Field>}
        <Button type="submit" loading={mutate.isPending}>Save agency</Button>
      </form>
    </Dialog>}
    {assignment && <Dialog open title="Agency worker assignment" onClose={() => setAssignment(null)} closeDisabled={mutate.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); mutate.mutate({ path: '/manpower-workers', body: { employee_id: assignment.employee_id, agency_id: assignment.agency_id || null, daily_rate: assignment.daily_rate ? Number(assignment.daily_rate) : null } }) }}>
        <Field label="Worker" required><SearchSelect required value={assignment.employee_id} onChange={event => changeAssignment(event.target.value, assignment.agency_id)}>
          <option value="">Select Manpower worker</option>{directory.filter(row => row.id === assignment.employee_id || (row.status === 'active' && row.employment_type?.trim().toLowerCase() === 'manpower')).map(row => <option key={row.id} value={row.id}>{row.name} · {row.employee_no || '—'}</option>)}
        </SearchSelect></Field>
        <Field label="Agency"><SearchSelect value={assignment.agency_id} onChange={event => changeAssignment(assignment.employee_id, event.target.value)}><option value="">Individual payment (unassign)</option>{agencyRows.filter(row => row.status === 'active' || row.id === assignment.agency_id).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</SearchSelect></Field>
        {assignment.agency_id && <Field label="Worker-specific daily rate" hint="Leave blank to use the agency rate."><Input placeholder={assignedAgency ? money(assignedAgency.default_daily_rate) : undefined} type="number" min="0.01" max="100000000" step="0.01" value={assignment.daily_rate} onChange={event => setAssignment({ ...assignment, daily_rate: event.target.value })} /></Field>}
        <Button type="submit" loading={mutate.isPending} disabled={!assignment.employee_id}>Save assignment</Button>
      </form>
    </Dialog>}
    {invoiceOpen && activeAgency && <Dialog open title={'Create invoice · ' + activeAgency.name} onClose={() => setInvoiceOpen(false)} closeDisabled={mutate.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); mutate.mutate({ path: '/manpower-invoices', body: { agency_id: activeAgency.id, reference_no: reference, invoice_date: invoiceDate, shift_ids: selectedShifts.map(row => row.id) } }) }}>
        <Field label="Supplier invoice number" required><Input required maxLength={100} value={reference} onChange={event => setReference(event.target.value)} /></Field>
        <Field label="Invoice date" required><Input required type="date" min={selectedShifts.reduce((max, row) => row.work_date > max ? row.work_date : max, '')} value={invoiceDate} onChange={event => setInvoiceDate(event.target.value)} /></Field>
        <p>{selectedShifts.length} verified shifts</p><strong>Total {money(selectedShifts.reduce((sum, row) => sum + numberValue(row.amount), 0))}</strong>
        <Button type="submit" loading={mutate.isPending} disabled={!selectedShifts.length}>Post invoice</Button>
      </form>
    </Dialog>}
    {paymentInvoice && <Dialog open title={'Settle ' + paymentInvoice.reference_no} onClose={() => setPaymentInvoice(null)} closeDisabled={mutate.isPending}>
      <form className="form-stack" onSubmit={event => { event.preventDefault(); mutate.mutate({ path: '/manpower-payments', body: { invoice_id: paymentInvoice.id, payment_date: paymentDate, amount: Number(paymentAmount), method, notes: paymentNotes } }) }}>
        <strong>Outstanding {money(paymentInvoice.balance_due)}</strong>
        <Field label="Payment date" required><Input type="date" required min={paymentInvoice.invoice_date} value={paymentDate} onChange={event => setPaymentDate(event.target.value)} /></Field>
        <Field label="Amount" required><Input type="number" required step="0.01" min="0.01" max={paymentInvoice.balance_due} value={paymentAmount} onChange={event => setPaymentAmount(event.target.value)} /></Field>
        <Field label="Payment method"><select className="input" value={method} onChange={event => setMethod(event.target.value as typeof method)}><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="cheque">Cheque</option></select></Field>
        <Field label="Notes"><Input value={paymentNotes} maxLength={1000} onChange={event => setPaymentNotes(event.target.value)} /></Field>
        <Button type="submit" loading={mutate.isPending}>Post payment</Button>
      </form>
    </Dialog>}
    {currentHistory && <Dialog open={!reverse} title={'Invoice ' + currentHistory.reference_no} onClose={() => setHistory(null)} size="large">
      <div className="page-stack">
        <div className="casual-actions"><strong>Total {money(currentHistory.total)} · Outstanding {money(currentHistory.balance_due)}</strong>
          <Button icon={Download} variant="secondary" disabled={!invoiceLines.isSuccess} onClick={() => {
            const agency = agencyRows.find(row => row.id === currentHistory.agency_id)
            if (agency) void downloadManpowerInvoicePdf({ agency, invoice: currentHistory, lines: invoiceLines.data ?? [],
              payments: allPayments.filter(row => row.invoice_id === currentHistory.id), workerName })
              .catch(error => toast.error('Could not download invoice', error instanceof Error ? error.message : 'Try again.'))
          }}>Download summary</Button>
        </div>
        <h3>Payments</h3>
        <TableWrap><table><thead><tr><th>Date</th><th>Method</th><th>Amount</th><th>Status</th><th /></tr></thead><tbody>
          {allPayments.filter(row => row.invoice_id === currentHistory.id).map(row => <tr key={row.id}><td>{shortDate(row.payment_date)}</td><td>{row.method.replaceAll('_', ' ')}</td><td><span className="casual-money">{money(row.amount)}</span></td><td>{row.status}</td><td>{canPay && row.status === 'posted' && <Button size="small" variant="ghost" onClick={() => setReverse({ path: '/manpower-payments/' + row.id, title: 'Reverse payment?', message: 'The accounting payment will be reversed and the invoice balance restored.' })}>Reverse</Button>}</td></tr>)}
        </tbody></table></TableWrap>
        {!allPayments.some(row => row.invoice_id === currentHistory.id) && <EmptyState title="No payments" message="Payments will appear here after posting." />}
        <h3>Invoiced shifts</h3>
        {invoiceLines.isPending && <LoadingState />}
        {invoiceLines.isError && <ErrorState error={invoiceLines.error} onRetry={() => void invoiceLines.refetch()} />}
        <TableWrap><table><thead><tr><th>Date</th><th>Worker</th><th>Units</th><th>Amount</th></tr></thead><tbody>{(invoiceLines.data ?? []).map(row => <tr key={row.id}><td>{shortDate(row.work_date)}</td><td>{workerName(row.employee_id)}</td><td>{row.work_units}</td><td><span className="casual-money">{money(row.amount)}</span></td></tr>)}</tbody></table></TableWrap>
      </div>
    </Dialog>}
    {reverse && <ConfirmDialog open title={reverse.title} message={reverse.message} destructive busy={mutate.isPending} onCancel={() => setReverse(null)} onConfirm={() => mutate.mutate({ path: reverse.path, body: { reason: 'Corrected from manpower settlements' }, remove: true })} />}
  </div>
}
