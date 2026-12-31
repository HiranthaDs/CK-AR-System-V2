import { useRef, useState } from 'react'
import { quantity, shortDate, localIsoDate } from '../lib/format'
import { Button, TableWrap } from './UI'

export type SortRecord = {
  id: string
  rm_id: string
  work_date: string
  input_qty: number
  output_qty: number
  loss: number
  details: { waste?: { category: string; kg: number }[] }
}

const weight = (n: number) => quantity(n, 6) + ' kg'

function amounts(records: SortRecord[]) {
  let bulk = 0, pure = 0, garbage = 0, waste = 0
  const categories = new Map<string, number>()
  for (const record of records) {
    bulk += Number(record.input_qty)
    pure += Number(record.output_qty)
    garbage += Number(record.loss)
    for (const line of record.details.waste ?? []) {
      waste += Number(line.kg)
      categories.set(line.category, (categories.get(line.category) ?? 0) + Number(line.kg))
    }
  }
  return [weight(bulk), weight(pure), weight(waste),
    [...categories].map(([name, value]) => name + ' ' + weight(value)).join(', ') || '—',
    weight(garbage), quantity(100 * pure / bulk) + '%']
}

export function SortingReport({ records, materials, date, rm }: {
  records: SortRecord[]
  materials: Map<string, string>
  date: string
  rm: string
}) {
  const table = useRef<HTMLTableElement>(null)
  const [error, setError] = useState('')
  const title = ['Bulk RM sorting report', date ? shortDate(date) : 'All dates', materials.get(rm) ?? 'All RM types'].join(' · ')
  const headings = ['Work date', 'RM type', 'Bulk input', 'Pure RM', 'Waste', 'Waste by category', 'Garbage', 'Yield']
  const rows = records.map((r) => [shortDate(r.work_date), materials.get(r.rm_id) ?? '—', ...amounts([r])])
  const totals = ['Total', records.length + ' records', ...amounts(records)]

  async function save() {
    setError('')
    try {
      const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
      const pdf = new jsPDF('landscape')
      pdf.setFontSize(13)
      const lines = pdf.splitTextToSize(title, 265) as string[]
      pdf.text(lines, 14, 15)
      autoTable(pdf, {
        startY: 18 + lines.length * 6, head: [headings], body: rows, foot: [totals], showFoot: 'lastPage',
        styles: { fontSize: 9 }, columnStyles: { 5: { cellWidth: 65 } },
      })
      pdf.save('sorting-' + (date || localIsoDate()) + '.pdf')
    } catch {
      setError('Could not save the PDF. Try Print and choose Save as PDF.')
    }
  }

  function print() {
    setError('')
    const popup = window.open('', '_blank')
    if (!popup) return setError('Allow pop-ups to print this report.')
    popup.opener = null
    const doc = popup.document
    doc.title = title
    const style = doc.createElement('style')
    style.textContent = `
      @page { size: A4 landscape; margin: 12mm }
      body { font: 10pt system-ui; color: #163348 }
      table { width: 100%; border-collapse: collapse }
      th, td { border: 1px solid #bdcbd5; padding: 6px; text-align: left; overflow-wrap: anywhere }
      tr { break-inside: avoid } tfoot { display: table-row-group; font-weight: bold }
    `
    doc.head.append(style)
    const header = doc.createElement('h2')
    header.textContent = title
    doc.body.append(header, table.current!.cloneNode(true))
    popup.focus()
    popup.print()
  }

  return <>
    <div className="toolbar">
      <strong>{title}</strong>
      <Button onClick={() => void save()}>Save PDF</Button>
      <Button variant="secondary" onClick={print}>Print</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    <TableWrap layout="records">
      <table ref={table} aria-label="Sorting report">
        <thead><tr>{headings.map((heading) => <th key={heading}>{heading}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={records[index]!.id}>
          {row.map((value, i) => <td key={headings[i]}>{value}</td>)}
        </tr>)}</tbody>
        <tfoot><tr>{totals.map((value, i) => <th key={headings[i]}>{value}</th>)}</tr></tfoot>
      </table>
    </TableWrap>
  </>
}
