import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, MessageCircle, Printer } from 'lucide-react'
import { api } from '../lib/api'
import { money, numberValue, quantity, shortDate, titleCase } from '../lib/format'
import {
  saleLines,
  statusTone,
  invoiceWhatsAppMessage,
  normalizeWhatsAppPhone,
  saleLineName,
} from '../lib/salesInvoice'
import type { Sale, CompanyProfile } from '../types/api'
import { TransactionDialog as Dialog, Review } from './TransactionDialog'
import { useToast } from './Toast'
import { Badge, Button, ErrorState, InlineNotice, LoadingState, TableWrap } from './UI'
import { PaymentProgress } from './Metrics'
import { downloadSalesInvoicePdf, printSalesInvoicePdf, shareSalesInvoicePdf } from '../lib/salesInvoicePdf'

function escapeInvoiceHtml(value: unknown) {
  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? `${value}`
        : ''
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

function printInvoice(sale: Sale) {
  const popup = window.open('', '_blank')
  if (!popup) return false
  popup.opener = null
  const rows = saleLines(sale)
    .map((line) => {
      const lineTotal =
        numberValue(line.line_total) ||
        numberValue(line.quantity) * numberValue(line.unit_price) - numberValue(line.discount)
      return `<tr>
      <td>${escapeInvoiceHtml(saleLineName(line))}</td>
      <td class="number">${escapeInvoiceHtml(quantity(line.quantity, 3))}</td>
      <td class="number">${escapeInvoiceHtml(money(line.unit_price))}</td>
      <td class="number">${escapeInvoiceHtml(money(line.discount))}</td>
      <td class="number"><strong>${escapeInvoiceHtml(money(lineTotal))}</strong></td>
    </tr>`
    })
    .join('')
  popup.document
    .write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Invoice ${escapeInvoiceHtml(sale.invoice_no)}</title><style>
    *{box-sizing:border-box}body{margin:0;padding:36px;color:#172033;font:14px Arial,sans-serif}.sheet{max-width:900px;margin:0 auto}.head{display:flex;justify-content:space-between;gap:24px;border-bottom:3px solid #2457d6;padding-bottom:20px}.brand{font-size:25px;font-weight:800;color:#173e9b}.meta{text-align:right}.meta h1{margin:0 0 8px;font-size:24px}.meta p,.customer p{margin:4px 0;color:#566278}.customer{display:flex;justify-content:space-between;gap:24px;padding:24px 0}.customer strong{display:block;margin-bottom:6px;font-size:16px}table{width:100%;border-collapse:collapse}th,td{padding:11px 10px;border-bottom:1px solid #dde3ec;text-align:left}th{background:#f3f6fb;color:#566278;font-size:11px;text-transform:uppercase}.number{text-align:right}.totals{width:min(100%,360px);margin:22px 0 0 auto}.total-row{display:flex;justify-content:space-between;padding:7px 0}.total-row.grand{margin-top:5px;padding-top:12px;border-top:2px solid #172033;font-size:18px}.footer{margin-top:54px;padding-top:16px;border-top:1px solid #dde3ec;color:#69758a;font-size:12px}@media print{body{padding:0}@page{size:A4;margin:16mm}}
  </style></head><body><main class="sheet"><header class="head"><div><div class="brand">CK SYS</div><p>Sales invoice</p></div><div class="meta"><h1>INVOICE</h1><p><strong>${escapeInvoiceHtml(sale.invoice_no)}</strong></p><p>${escapeInvoiceHtml(shortDate(sale.sale_date))}</p><p>${escapeInvoiceHtml(sale.reference_no)}</p>${sale.order_no ? `<p>Order #${escapeInvoiceHtml(sale.order_no)}</p>` : ''}</div></header><section class="customer"><div><strong>Bill to</strong><p>${escapeInvoiceHtml(sale.customer_name)}</p><p>${escapeInvoiceHtml(sale.customer_phone || 'No phone number')}</p></div><div class="meta"><strong>Status</strong><p>${escapeInvoiceHtml(titleCase(sale.payment_status ?? 'unpaid'))}</p></div></section><table><thead><tr><th>Item</th><th class="number">Quantity</th><th class="number">Unit price</th><th class="number">Discount</th><th class="number">Amount</th></tr></thead><tbody>${rows}</tbody></table><section class="totals"><div class="total-row"><span>Paid</span><strong>${escapeInvoiceHtml(money(sale.paid_amount))}</strong></div><div class="total-row"><span>Balance due</span><strong>${escapeInvoiceHtml(money(sale.balance_due))}</strong></div><div class="total-row grand"><span>Total</span><strong>${escapeInvoiceHtml(money(sale.total_amount))}</strong></div></section><footer class="footer">Thank you for your business.</footer></main></body></html>`)
  popup.document.close()
  popup.focus()
  window.setTimeout(() => popup.print(), 150)
  return true
}

export function InvoiceActionsDialog({ saleId, onClose }: { saleId: string | null; onClose: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState<'share' | 'print' | 'download' | null>(null)
  const invoiceQuery = useQuery({
    queryKey: ['sales', 'invoice', saleId],
    queryFn: ({ signal }) => api.get<Sale>(`/sales/${saleId}`, undefined, signal),
    enabled: Boolean(saleId),
  })
  const companyQuery = useQuery({
    queryKey: ['company-profile'],
    queryFn: ({ signal }) => api.get<CompanyProfile>('/company-profile', undefined, signal),
    enabled: Boolean(saleId),
    staleTime: 60_000,
  })
  const sale = invoiceQuery.data
  const whatsappPhone = normalizeWhatsAppPhone(sale?.customer_phone)
  const input = sale && companyQuery.data ? { sale, company: companyQuery.data } : null
  const sendWhatsApp = async () => {
    if (!input) return
    setBusy('share')
    try {
      const result = await shareSalesInvoicePdf(input, invoiceWhatsAppMessage(input.sale))
      if (result === 'downloaded') {
        if (whatsappPhone)
          window.open(
            `https://wa.me/${whatsappPhone}?text=${encodeURIComponent(invoiceWhatsAppMessage(input.sale))}`,
            '_blank',
            'noopener,noreferrer',
          )
        toast.success(
          'Invoice PDF downloaded',
          whatsappPhone
            ? 'WhatsApp opened. Attach the downloaded invoice PDF.'
            : 'Attach the downloaded PDF in WhatsApp.',
        )
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        toast.error('Invoice could not be shared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const print = async () => {
    if (!input) return
    setBusy('print')
    try {
      if (!(await printSalesInvoicePdf(input)) && !printInvoice(input.sale))
        toast.error('Print preview did not open', 'Allow pop-ups for this site and try again.')
    } catch (error) {
      toast.error('Invoice could not be prepared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const download = async () => {
    if (!input) return
    setBusy('download')
    try {
      await downloadSalesInvoicePdf(input)
      toast.success('Invoice downloaded', `${input.sale.invoice_no} was saved as a PDF.`)
    } catch (error) {
      toast.error('Invoice could not be downloaded', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Dialog
      summary={
        sale && (
          <Review
            label="Invoice total"
            value={money(sale.total_amount)}
            rows={[
              ['Customer', sale.customer_name],
              ['Paid', money(sale.paid_amount)],
              ['Balance', money(sale.balance_due)],
            ]}
            progressLabel="Invoice paid"
            progress={numberValue(sale.paid_amount) / (numberValue(sale.total_amount) || 1)}
            warning={sale.status === 'reversed' ? 'Invoice reversed' : undefined}
          />
        )
      }
      open={Boolean(saleId)}
      title={sale ? `Invoice ${sale.invoice_no}` : 'Saved invoice'}
      description="Review, print, download, or send the saved invoice as a PDF."
      size="large"
      onClose={onClose}
      closeDisabled={Boolean(busy)}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={Boolean(busy)}>
            Close
          </Button>
          <Button
            variant="secondary"
            icon={MessageCircle}
            loading={busy === 'share'}
            disabled={!input || Boolean(busy && busy !== 'share')}
            onClick={() => void sendWhatsApp()}
          >
            WhatsApp
          </Button>
          <Button
            variant="secondary"
            icon={Printer}
            loading={busy === 'print'}
            disabled={!input || Boolean(busy && busy !== 'print')}
            onClick={() => void print()}
          >
            Print
          </Button>
          <Button
            icon={Download}
            loading={busy === 'download'}
            disabled={!input || Boolean(busy && busy !== 'download')}
            onClick={() => void download()}
          >
            Save PDF / Download
          </Button>
        </>
      }
    >
      {invoiceQuery.isLoading || companyQuery.isLoading ? (
        <LoadingState label="Preparing invoice…" />
      ) : invoiceQuery.isError || companyQuery.isError ? (
        <ErrorState
          error={invoiceQuery.error ?? companyQuery.error}
          onRetry={() => {
            void invoiceQuery.refetch()
            void companyQuery.refetch()
          }}
        />
      ) : sale ? (
        <div className="invoice-preview">
          <div className="invoice-preview__header">
            <div>
              <span className="eyebrow">Sales invoice{sale.order_no && ` · Order #${sale.order_no}`}</span>
              <h3>{sale.customer_name}</h3>
              <p>{sale.customer_phone || 'No customer phone number saved'}</p>
              <p>{titleCase(sale.payment_method || 'accounts_receivable')}</p>
            </div>
            <div>
              <strong className="mono">{sale.invoice_no}</strong>
              <span>{shortDate(sale.sale_date)}</span>
              <Badge
                tone={
                  sale.status === 'reversed'
                    ? 'danger'
                    : sale.document_status === 'completed'
                      ? 'success'
                      : 'info'
                }
              >
                {titleCase(sale.status === 'reversed' ? 'reversed' : (sale.document_status ?? 'issued'))}
              </Badge>
              <Badge tone={statusTone(sale.payment_status)}>
                {titleCase(sale.payment_status ?? 'unpaid')}
              </Badge>
            </div>
          </div>
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="numeric">Qty</th>
                  <th className="numeric">Unit price</th>
                  <th className="numeric">Discount</th>
                  <th className="numeric">Amount</th>
                </tr>
              </thead>
              <tbody>
                {saleLines(sale).map((line) => (
                  <tr key={line.id}>
                    <td>
                      <strong>{saleLineName(line)}</strong>
                      <span className="table-subtext">{line.item?.sku || line.item_id.slice(0, 8)}</span>
                    </td>
                    <td className="numeric">{quantity(line.quantity, 3)}</td>
                    <td className="numeric">{money(line.unit_price)}</td>
                    <td className="numeric">{money(line.discount)}</td>
                    <td className="numeric">
                      <strong>{money(line.line_total)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <PaymentProgress
            net={sale.total_amount}
            paid={sale.paid_amount}
            due={sale.balance_due}
            reversed={sale.status === 'reversed'}
          />
          <div className="invoice-preview__totals">
            <span>
              Paid <strong>{money(sale.paid_amount)}</strong>
            </span>
            <span>
              Balance <strong>{money(sale.balance_due)}</strong>
            </span>
            <span>
              Total <strong>{money(sale.total_amount)}</strong>
            </span>
          </div>
          {!whatsappPhone ? (
            <InlineNotice tone="warning" title="WhatsApp needs a phone number">
              Add a valid customer phone number to this invoice to enable WhatsApp.
            </InlineNotice>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}
