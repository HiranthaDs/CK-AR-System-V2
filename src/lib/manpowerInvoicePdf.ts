import type { ManpowerAgency, ManpowerInvoice, ManpowerInvoiceLine, ManpowerPayment } from './casualWorkers'
import { money, shortDate } from './format'

export async function downloadManpowerInvoicePdf(input: {
  agency: ManpowerAgency
  invoice: ManpowerInvoice
  lines: ManpowerInvoiceLine[]
  payments: ManpowerPayment[]
  workerName: (id: string) => string
}) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true })
  const { agency, invoice, lines, payments, workerName } = input
  pdf.setFontSize(18)
  pdf.text('Manpower invoice summary', 14, 17)
  pdf.setFontSize(10)
  pdf.text(agency.name, 14, 25, { maxWidth: 180 })
  pdf.text('Supplier invoice: ' + invoice.reference_no, 14, 33)
  pdf.text('Date: ' + shortDate(invoice.invoice_date) + '   Status: ' + invoice.status.toUpperCase(), 14, 39)
  pdf.text(`Total ${money(invoice.total)}   Paid ${money(invoice.paid_amount)}   Balance ${money(invoice.balance_due)}`, 14, 46)
  autoTable(pdf, {
    startY: 52, head: [['Date', 'Worker', 'Paid days', 'Daily rate', 'Amount']],
    body: lines.map(row => [shortDate(row.work_date), workerName(row.employee_id), String(row.work_units), money(row.daily_rate), money(row.amount)]),
    styles: { fontSize: 9 },
  })
  autoTable(pdf, {
    head: [['Payment date', 'Method', 'Amount', 'Status']],
    body: payments.map(row => [shortDate(row.payment_date), row.method.replaceAll('_', ' '), money(row.amount), row.status]),
    styles: { fontSize: 9 },
  })
  pdf.save('Manpower_' + invoice.reference_no.replace(/[^a-zA-Z0-9_-]/g, '-') + '.pdf')
}
