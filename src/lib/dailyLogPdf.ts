import type { AttendanceDay, DailyWork, SalaryAdvance, Employee } from '../types/api'
import { monthLabel, numberValue } from './format'

export interface LogRow {
  date: string
  status: string
  times: string
  notes: string
  work: DailyWork | undefined
  attendance: AttendanceDay | null
  advances: SalaryAdvance[]
  otHours: number
  approvedPay: number
  absent: boolean
}

interface Report {
  company: string
  employee: Employee
  month: string
  rows: LogRow[]
  coveredOn: Map<string,string>
  pay: boolean
  advances: boolean
}

export function dailyLogTable({ month, rows, coveredOn, pay, advances }: Report) {
  const days = new Date(Date.UTC(Number(month.slice(0,4)), Number(month.slice(5)), 0)).getUTCDate()
  if (rows.length !== days || rows.some(({date},i) => date !== month+'-'+String(i+1).padStart(2,'0')))
    throw Error('Incomplete month')
  const decimal = (value: unknown) => value == null ? '-' : numberValue(value).toFixed(2)
  const sum = (get: (row: LogRow)=>unknown) =>
    (rows.reduce((total,row)=>total+Math.round(numberValue(get(row))*100),0)/100).toFixed(2)
  const advance = (row:LogRow) => row.advances.reduce((n,a)=>n+Math.round(numberValue(a.amount)*100),0)/100
  const manual = (row:LogRow) => row.work?.manual_ot_minutes ?? row.attendance?.manual_ot_minutes
  const auto = (row:LogRow) => row.work?.auto_ot_minutes
  const minutes = (get: (row: LogRow)=>number|undefined) =>
    (rows.reduce((total,row)=>total+(get(row) ?? 0),0)/60).toFixed(2)
  const duration = (value:number|undefined) => value == null ? '-' : decimal(value/60)
  return {
    head:[['Date','Attendance / leave','Day type / IN - OUT','Total / regular','OT hours\nAuto / manual / final',
      ...(advances ? ['Advances'] : []),...(pay ? ['Target total\nRegular + OT','Approved or posted OT pay','Production / offset','Deductions'] : []),'Activity and notes']],
    body:rows.map(row=>{
      const {date,status,times,work:w,attendance:a,otHours}=row
      const leave = w?.leave_date ?? a?.leave_date
      const link = leave ? 'Covering Day · Covering for '+leave : coveredOn.has(date) ? 'Covered · Covered on '+coveredOn.get(date) : ''
      const primary=leave?'Present':coveredOn.has(date)?'Absent':status
      return [date,[primary,link,a?.notice == null ? '' : a.notice ? 'Reported' : 'Unreported'].filter(Boolean).join('\n'),
        [w?.day_type,times].filter(Boolean).join('\n'),w && !row.absent ? decimal(w.total_hours)+' / '+decimal(w.day_hours) : '-',
        (w && !row.absent) || otHours ? [duration(auto(row)),duration(manual(row)),decimal(otHours)].join(' / ') : '-',
        ...(advances ? [decimal(advance(row))] : []),
        ...(pay ? [w && !row.absent ? [decimal(w.total_target_amount),decimal(w.target_amount)+' + '+decimal(w.ot_target_amount),
          w.claimed_payroll_id ? 'Regular claimed' : w.target_pending ? 'Regular pending' : 'Regular posted',
          w.ot_target_status && 'OT '+w.ot_target_status].filter(Boolean).join('\n') : '-',
          w || a ? decimal(row.approvedPay) : '-',w ? decimal(w.production_total)+' / '+decimal(w.production_cover) : '-',decimal(a?.deduction)] : []),
        [w?.activity,row.notes].filter(Boolean).join('\n')]
    }),
    foot:[['Totals','','',sum(r=>r.work?.total_hours)+' / '+sum(r=>r.work?.day_hours),
      [minutes(auto),minutes(manual),sum(r=>r.otHours)].join(' / '),...(advances ? [sum(advance)] : []),
      ...(pay ? [sum(r=>r.work?.total_target_amount),sum(r=>r.approvedPay),sum(r=>r.work?.production_total)+' / '+sum(r=>r.work?.production_cover),sum(r=>r.attendance?.deduction)] : []),'']],
  }
}

export async function dailyLogPdf(input: Report) {
  const {company,employee,month} = input
  const [{jsPDF}, {autoTable}] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation:'landscape', format:'a4' })
  autoTable(doc,{
    margin:{top:23,bottom:14,left:9,right:9},
    showHead:'everyPage', showFoot:'lastPage', rowPageBreak:'avoid',
    styles:{fontSize:7.5,cellPadding:1.5,overflow:'linebreak',valign:'middle'},
    headStyles:{fillColor:[37,58,91]},footStyles:{fillColor:[37,58,91]},
    columnStyles:{0:{cellWidth:19},1:{cellWidth:33},2:{cellWidth:27},3:{cellWidth:21},4:{cellWidth:24}},
    ...dailyLogTable(input),
  })
  const pages = doc.getNumberOfPages()
  for (let page=1;page<=pages;page++) {
    doc.setPage(page)
    doc.setFontSize(13).text(company+'  |  Employee Daily Log',9,10)
    doc.setFontSize(10).text([employee.employee_no,employee.name,monthLabel(month)].filter(Boolean).join('   /   '),9,17)
    doc.setFontSize(8).text('Hours in decimals. Amounts in LKR. Target totals include projections.',9,203)
    doc.text('Page '+page+' of '+pages,288,203,{align:'right'})
  }
  return doc
}

export async function exportDailyLog(input: Report, print: boolean) {
  if (!print) return (await dailyLogPdf(input)).save('Daily-log-'+input.month+'.pdf')
  const tableData = dailyLogTable(input)
  const popup = window.open('', '_blank')
  if (!popup) throw Error('Allow popups to print the monthly report.')
  popup.opener = null
  const doc = popup.document
  doc.title = 'Daily log '+input.month
  const style = doc.createElement('style')
  style.textContent = `
    @page { size:A4 landscape; margin:12mm 8mm; @bottom-right { content:counter(page) " / " counter(pages) } }
    body { font:9pt system-ui; color:#182c47 }
    table { border-collapse:collapse; width:100%; table-layout:fixed; font-size:8pt }
    thead { display:table-header-group; background:#edf1fa; font-weight:bold }
    td { padding:4px; border:1px solid #bbc4d0; white-space:pre-line; overflow-wrap:anywhere }
    td:first-child { width:18mm } td:last-child { width:40mm }
    tr { break-inside:avoid } tbody tr:last-child { font-weight:bold }
  `
  doc.head.append(style)
  const header = doc.createElement('h2')
  header.textContent = [input.company,input.employee.employee_no,input.employee.name,monthLabel(input.month),'Daily log (hours / LKR)'].filter(Boolean).join(' · ')
  const table = doc.createElement('table')
  const head = table.createTHead()
  const body = table.createTBody()
  for (const values of [...tableData.head,...tableData.body,...tableData.foot]) {
    const row = (values === tableData.head[0] ? head : body).insertRow()
    for (const value of values) row.insertCell().textContent = value
  }
  doc.body.append(header,table)
  popup.focus()
  popup.print()
}
