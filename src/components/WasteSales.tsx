import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Banknote, ReceiptText, RotateCcw } from 'lucide-react'
import { api } from '../lib/api'
import { money, quantity, shortDate, titleCase } from '../lib/format'
import type { Sale } from '../types/api'
import { ActionMenu } from './ActionMenu'
import { statusTone } from '../lib/salesInvoice'
import { InvoiceActionsDialog } from './InvoiceActionsDialog'
import { SaleActions } from './SaleActions'
import { Badge, Button, EmptyState, ErrorState, LoadingState, Pagination, SearchBox, Select, TableWrap } from './UI'

export function WasteSales({ company, stock, write, invoices }: {
  company: string
  stock: { id: string; rm_type: string; detail: string }[]
  write: boolean
  invoices: boolean
}) {
  const cache = useQueryClient()
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [invoice, setInvoice] = useState<string | null>(null)
  const [payment, setPayment] = useState<Sale | null>(null)
  const [reverse, setReverse] = useState<Sale | null>(null)
  const query = useQuery({
    queryKey: ['sales', company, 'waste', page, search, status],
    queryFn: ({ signal }) => api.list<Sale>('/factory/waste-sales', {
      page, page_size: 20, q: search, status: status || undefined,
    }, signal),
  })
  const invalidate = () => Promise.all([
    'master', 'sales', 'sales-outstanding', 'inventory', 'production', 'report', 'dashboard',
    'ledger', 'lookup', 'journals', 'account-balances', 'fulfilment',
  ].map((key) => cache.invalidateQueries({ queryKey: [key] })))
  const bins = new Map(stock.map((s) => [s.id, s]))
  return <>
    <div className="toolbar">
      <SearchBox placeholder="Search invoice number" value={search} onChange={(value) => { setSearch(value); setPage(1) }} />
      <Select aria-label="Invoice status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }}>
        <option value="">All invoices</option>
        <option value="posted">Posted</option>
        <option value="reversed">Reversed</option>
      </Select>
    </div>
    {query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> :
      !query.data ? <LoadingState /> : !query.data.items.length ? <EmptyState message="No matching waste sales." /> : <>
        <TableWrap layout="records">
          <table aria-label={invoices ? 'Waste invoices' : 'Waste sales'}>
            <thead><tr>
              <th>Invoice / Date</th><th>Customer</th>
              {invoices ? <><th>Method</th><th>Receipts</th></> : <><th>Waste / RM type</th><th>Weight</th><th>Rate / kg</th></>}
              <th>Total</th><th>Paid</th><th>Balance</th><th>Status</th><th>Actions</th>
            </tr></thead>
            <tbody>{query.data.items.map((sale) => {
              const reversed = sale.status === 'reversed'
              const lines = sale.sale_items
              return <tr key={sale.id}>
                <td><strong className="mono">{sale.invoice_no}</strong>
                  <small className="table-subtext">{shortDate(sale.sale_date)} · {sale.reference_no}</small></td>
                <td>{sale.customer_name}<small className="table-subtext">{sale.customer_phone}</small></td>
                {invoices ? <>
                  <td>{titleCase(sale.payment_method)}</td>
                  <td>{sale.sale_payments?.filter((p) => p.status !== 'reversed').length ?? 0}</td>
                </> : <>
                  <td>{lines.map((line) => {
                    const bin = bins.get(line.item_id)
                    return <div key={line.id}>{bin?.detail || line.item?.name}
                      <small className="table-subtext">{bin?.rm_type}</small></div>
                  })}</td>
                  <td>{lines.map((l) => <div key={l.id}>{quantity(l.quantity, 6)} kg</div>)}</td>
                  <td>{lines.map((l) => <div key={l.id}>{money(l.unit_price)}</div>)}</td>
                </>}
                <td>{money(sale.total_amount)}</td>
                <td>{reversed ? '—' : money(sale.paid_amount)}</td>
                <td><strong>{reversed ? '—' : money(sale.balance_due)}</strong></td>
                <td><Badge tone={statusTone(sale.status)}>{titleCase(sale.status)}</Badge>
                  {!reversed && <Badge tone={statusTone(sale.payment_status)}>{titleCase(sale.payment_status ?? 'unpaid')}</Badge>}</td>
                <td><ActionMenu>
                  <Button size="small" variant="ghost" icon={ReceiptText} onClick={() => setInvoice(sale.id)}>Invoice</Button>
                  <Button size="small" variant="ghost" icon={Banknote} disabled={reversed} onClick={() => setPayment(sale)}>
                    {write ? 'Update payment' : 'Receipts'}
                  </Button>
                  {write && <Button size="small" variant="ghost" icon={RotateCcw} disabled={reversed} onClick={() => setReverse(sale)}>Reverse</Button>}
                </ActionMenu></td>
              </tr>
            })}</tbody>
          </table>
        </TableWrap>
        <Pagination page={page} pages={query.data.pages} total={query.data.total} onChange={setPage} />
      </>}
    <InvoiceActionsDialog saleId={invoice} onClose={() => setInvoice(null)} />
    <SaleActions canWrite={write} paymentSale={payment} reverseSale={reverse} setPaymentSale={setPayment}
      setReverseSale={setReverse} invalidate={invalidate} />
  </>
}
