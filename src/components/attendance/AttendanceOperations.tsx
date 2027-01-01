import {MetricBar} from '../Metrics'
import { attendancePolling, useAttendanceRefresh } from '../../lib/attendanceRefresh'
import { CalendarPlus, Check, ClipboardCheck, UserCheck, UserX, Clock3, Timer, CalendarDays, Calculator, Fingerprint, Wallet, Banknote } from 'lucide-react'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { templateRateLabel, attendanceLabel, attendanceTone, attendanceRuleForDate, deductibleHours } from '../../lib/attendance'
import { formatDuration, localIsoDate, money, numberValue, shortDate } from '../../lib/format'
import type { AttendanceDay, AttendanceRule, NamedShiftTemplate, SpecialOt, DepartureBand, OvertimeBand, ShiftAttendancePolicy, AttendanceHistoryEntry, AttendancePunchPair, EmployeeShiftRoster, SalaryAdvance, Employee } from '../../types/api'
import { useToast } from '../Toast'
import { BulkAttendance, BulkOvertime } from './BulkAttendance'
import { readAttendanceRows, describeRecord } from '../../lib/attendanceRecords'
import { RemoteSelect } from '../RemoteSelect'
import { Badge, Button, StatCard, EmptyState, ErrorState, Field, Input, LoadingState, Pagination, SectionTitle, TableWrap } from '../UI'
import { AttendanceReview } from './AttendanceReview'

export function useAttendanceRules(company: string, enabled = true, date?: string) {
  return useQuery({
    queryKey: ['attendance-rules', company, date],
    queryFn: ({ signal }) => api.list<AttendanceRule>('/attendance/rules', { to_date: date, page_size: date ? 1 : 100 }, signal),
    enabled,
  })
}

export const punchPairLabels: Record<AttendancePunchPair['status'], string> = {
  ready: 'Ready', incomplete: 'Missing IN or OUT', waiting_out: 'Waiting for OUT', missing_out: 'Missing OUT',
  missing_in: 'Missing IN', break_review: 'Review scans', review: 'Review scans', shift_required: 'Select actual shift', recorded: 'Recorded',
}

function ShiftPayRanges({ shift, policy }: { shift: string; policy: ShiftAttendancePolicy | undefined }) {
  const [departures, setDepartures] = useState<DepartureBand[]>(policy?.departure_bands ?? [])
  const [overtime, setOvertime] = useState<OvertimeBand[]>(policy?.ot_bands ?? [])
  return <div className="form-stack">
    <input type="hidden" name={shift+'_departure_bands'} value={JSON.stringify(departures)} />
    <input type="hidden" name={shift+'_ot_bands'} value={JSON.stringify(overtime)} />
    <details open={departures.length>0} className="setup-ranges">
    <summary>Departure deduction ranges ({departures.length})</summary>
    <small>Minutes elapsed from shift start. Unlisted times use the Half Day or Early Out rule above.</small>
    {departures.map((band,index) => <div className="form-grid" key={index}>
      <Field label="From minute"><Input type="number" min="0" value={band.from_minute} onChange={event=>setDepartures(rows=>rows.map((row,i)=>i===index?{...row,from_minute:Number(event.target.value)}:row))} required /></Field>
      <Field label="To minute"><Input type="number" min="1" value={band.to_minute} onChange={event=>setDepartures(rows=>rows.map((row,i)=>i===index?{...row,to_minute:Number(event.target.value)}:row))} required /></Field>
      <Field label="Deduction"><select className="input" value={band.action} onChange={event=>setDepartures(rows=>rows.map((row,i)=>i===index?{...row,action:event.target.value as DepartureBand['action']}:row))}>
        <option value="paid">No deduction</option><option value="half_pay">Half daily rate</option><option value="no_pay">No Pay rate</option><option value="missing_hours">Missing hours</option><option value="fixed">Fixed amount</option>
      </select></Field>
      {band.action==='fixed' && <Field label="Amount"><Input type="number" min="0" step="0.01" value={band.amount} onChange={event=>setDepartures(rows=>rows.map((row,i)=>i===index?{...row,amount:Number(event.target.value)}:row))} required /></Field>}
      <Button type="button" variant="secondary" onClick={()=>setDepartures(rows=>rows.filter((_,i)=>i!==index))}>Remove range</Button>
    </div>)}
    <Button type="button" variant="secondary" onClick={()=>setDepartures(rows=>[...rows,{from_minute:rows.at(-1)?.to_minute??0,to_minute:(rows.at(-1)?.to_minute??0)+60,action:'paid',amount:0}])}>Add deduction range</Button>
    </details>
    <details open={overtime.length>0} className="setup-ranges">
    <summary>Overtime rate ranges ({overtime.length})</summary>
    <small>Minutes after shift end. Unlisted times use the shift or employee rate.</small>
    {overtime.map((band,index) => <div className="form-grid" key={index}>
      <Field label="From minute"><Input type="number" min="0" value={band.from_minute} onChange={event=>setOvertime(rows=>rows.map((row,i)=>i===index?{...row,from_minute:Number(event.target.value)}:row))} required /></Field>
      <Field label="To minute"><Input type="number" min="1" value={band.to_minute} onChange={event=>setOvertime(rows=>rows.map((row,i)=>i===index?{...row,to_minute:Number(event.target.value)}:row))} required /></Field>
      <Field label="Hourly rate"><Input type="number" min="0" step="0.01" value={band.hourly_rate} onChange={event=>setOvertime(rows=>rows.map((row,i)=>i===index?{...row,hourly_rate:Number(event.target.value)}:row))} required /></Field>
      <Button type="button" variant="secondary" onClick={()=>setOvertime(rows=>rows.filter((_,i)=>i!==index))}>Remove range</Button>
    </div>)}
    <Button type="button" variant="secondary" onClick={()=>setOvertime(rows=>[...rows,{from_minute:rows.at(-1)?.to_minute??0,to_minute:(rows.at(-1)?.to_minute??0)+60,hourly_rate:0}])}>Add OT range</Button>
    </details>
  </div>
}

function ShiftPolicyFields({prefix,shift,policy}: {prefix:string;shift:'day'|'night';policy:ShiftAttendancePolicy|undefined}) {
  return <>
          <strong>Attendance &amp; deductions</strong>
          <div className="setup-fields">
          <Field label="Half-day cutoff"><Input name={prefix+'_cutoff'} type="time" defaultValue={policy?.half_day_cutoff ?? (shift === 'day' ? '12:00' : '00:00')} required /></Field>
          {(['half_day','early_out'] as const).map(action => <Field key={action} label={action === 'half_day' ? 'Half-day deduction' : 'Early-out deduction'}>
            <select name={prefix+'_'+action} className="input" defaultValue={policy?.[action] ?? (action === 'half_day' ? 'half_pay' : 'missing_hours')}>
              <option value="paid">No deduction</option><option value="half_pay">Half daily No Pay rate</option>
              <option value="no_pay">Full No Pay rate</option><option value="missing_hours">Missing hours</option>
            </select>
          </Field>)}
          <Field label="Daily late grace (minutes)"><Input name={prefix+'_late_grace'} type="number" min="0" max="120" defaultValue={policy?.late_grace_minutes ?? 0} required /></Field>
          <Field label="Early departure grace (minutes)"><Input name={prefix+'_early_grace'} type="number" min="0" max="120" defaultValue={policy?.early_grace_minutes ?? 0} required /></Field>
          </div>
          <div className="setup-ot-heading"><strong>Overtime</strong>
          <label><input name={prefix+'_ot_enabled'} type="checkbox" defaultChecked={policy?.ot_enabled ?? shift === 'day'} /> Enable OT</label></div>
          <div className="setup-fields">
          <Field label="OT scan window (minutes)" hint="Minutes after shift end. Later scans need review."><Input name={prefix+'_ot_window'} type="number" min="0" max="720" defaultValue={policy?.ot_window_minutes ?? (shift === 'day' ? 210 : 150)} required /></Field>
          <Field label="Sync delay (minutes)"><Input name={prefix+'_sync_delay'} type="number" min="0" max="120" defaultValue={policy?.sync_delay_minutes ?? 15} required /></Field>
          <Field label="Shift OT hourly rate" hint="A fixed employee OT rate takes priority over shift rates and ranges."><Input name={prefix+'_ot_rate'} type="number" min="0" step="0.01" defaultValue={policy?.ot_rate ?? ''} /></Field>
          <Field label="OT salary multiplier (optional)" hint="Defaults to 1.5 when both fixed rates are blank or zero."><Input name={prefix+'_ot_multiplier'} placeholder="1.5" type="number" min="0" max="10" step="0.01" defaultValue={policy?.ot_multiplier ?? ''} /></Field>
          <Field label="Minimum OT minutes"><Input name={prefix+'_ot_minimum'} type="number" min="0" max="720" defaultValue={policy?.ot_minimum_minutes ?? 0} required /></Field>
          <Field label="Round OT down to minutes"><Input name={prefix+'_ot_rounding'} type="number" min="1" max="60" defaultValue={policy?.ot_rounding_minutes ?? 1} required /></Field>
          </div>
          <ShiftPayRanges shift={prefix} policy={policy} />
  </>
}

function readShiftPolicy(fields: FormData, shift: string) {
  return {
    half_day_cutoff: fields.get(shift+'_cutoff'),
    half_day: fields.get(shift+'_half_day'),
    early_out: fields.get(shift+'_early_out'),
    ot_enabled: fields.get(shift+'_ot_enabled') === 'on',
    ot_window_minutes: Number(fields.get(shift+'_ot_window')),
    sync_delay_minutes: Number(fields.get(shift+'_sync_delay')),
    ot_multiplier: fields.get(shift+'_ot_multiplier') === '' ? null : Number(fields.get(shift+'_ot_multiplier')),
    ot_rate: fields.get(shift+'_ot_rate') === '' ? null : Number(fields.get(shift+'_ot_rate')),
    late_grace_minutes: Number(fields.get(shift+'_late_grace')),
    early_grace_minutes: Number(fields.get(shift+'_early_grace')),
    ot_minimum_minutes: Number(fields.get(shift+'_ot_minimum')),
    ot_rounding_minutes: Number(fields.get(shift+'_ot_rounding')),
    departure_bands: JSON.parse(fields.get(shift+'_departure_bands') as string) as DepartureBand[],
    ot_bands: JSON.parse(fields.get(shift+'_ot_bands') as string) as OvertimeBand[],
  }
}

const poya: SpecialOt = {mode:'full', basis:'employee', factor:2, target:1}
const halfOt: SpecialOt = {mode:'half', basis:'employee', factor:1, target:1}

function TemplateEditor({id, initial, expanded, remove}: {
  id:string; initial:NamedShiftTemplate; expanded:boolean; remove:()=>void
}) {
  const [name,setName] = useState(initial.name)
  const [shift,setShift] = useState(initial.shift)
  const [start,setStart] = useState(initial.start)
  const [end,setEnd] = useState(initial.end)
  const [rate,setRate] = useState(initial.policy.special_ot)
  const sampleHours = rate?.mode==='half' ? 4 : 8
  const samplePay = 350 * (rate?.factor ?? 1) * sampleHours
  const sampleTarget = 25 * (rate?.target ?? 1) * sampleHours
  const changeMode = (mode:string) => {
    if (mode==='half') {
      setShift('day')
      if (shift==='night') setStart('08:00')
      setEnd('13:00')
      setRate({...(rate ?? halfOt),mode:'half'})
    } else {
      if (rate?.mode==='half') setEnd('17:00')
      setRate(mode==='full' ? {...(rate ?? poya), mode:'full'} : undefined)
    }
  }
  return <details className="setup-ranges" open={expanded}>
    <summary>{name || 'New shift template'} · {rate ? templateRateLabel(rate) : shift==='day' ? 'Day' : 'Night'}</summary>
    <div className="form-stack">
      <div className="setup-fields">
        <Field label="Template name"><Input name={id+'_name'} value={name} onChange={event=>setName(event.target.value)} required maxLength={80} /></Field>
        <Field label="Day type"><select className="input" value={rate?.mode ?? 'normal'} onChange={event=>changeMode(event.target.value)}>
          <option value="normal">Normal shift</option><option value="full">Full OT day</option><option value="half">Half OT day</option>
        </select></Field>
        <Field label="Shift type"><select className="input" name={id+'_shift'} value={shift} onChange={event=>{
          const night = event.target.value==='night'
          setShift(night?'night':'day')
          setStart(night?'17:00':'08:00')
          setEnd(night?'08:00':'17:00')
        }}><option value="day">Day</option><option value="night" disabled={rate?.mode==='half'}>Night</option></select></Field>
        <Field label="Start time"><Input type="time" name={id+'_start'} value={start} onChange={event=>setStart(event.target.value)} required /></Field>
        <Field label={rate?.mode==='half'?'OT starts at':'End time'}><Input type="time" name={id+'_end'} value={end} onChange={event=>setEnd(event.target.value)} required /></Field>
      </div>
      {rate ? <>
        <input type="hidden" name={id+'_special'} value={JSON.stringify(rate)} />
        <div className="setup-fields">
          <Field label="Rate basis"><select className="input" value={rate.basis}
            onChange={event=>setRate({...rate,basis:event.target.value==='basic'?'basic':'employee'})}>
            <option value="employee">Employee OT rate</option><option value="basic">Basic hourly rate</option>
          </select></Field>
          <Field label="OT multiplier"><select className="input" value={rate.factor}
            onChange={event=>setRate({...rate,factor:Number(event.target.value) as SpecialOt['factor']})}>
            <option value="1">1× Standard</option><option value="1.5">1.5×</option><option value="2">2× Double</option><option value="3">3× Triple</option>
          </select></Field>
          <Field label="OT target"><select className="input" value={rate.target}
            onChange={event=>setRate({...rate,target:event.target.value==='2'?2:1})}>
            <option value="1">1× Normal</option><option value="2">2× Double</option>
          </select></Field>
        </div>
        <div className="template-pay-preview" aria-live="polite">
          <strong>{rate.mode==='full' ? 'All worked hours count as OT.' : 'Regular hours from '+start+' to '+end+'. Work outside these hours counts as OT.'}</strong>
          <span>Example for {sampleHours} OT hours at LKR 350/hour and LKR 25/hour target</span>
          <strong>{money(samplePay)} pay + {money(sampleTarget)} target = {money(samplePay+sampleTarget)}</strong>
          {rate.basis==='employee' && <small>Without a fixed employee OT rate, the base is 1.5× basic hourly pay.</small>}
        </div>
      </> : <details className="setup-ranges">
        <summary>Attendance, deductions &amp; overtime rules</summary>
        <div className="form-stack"><ShiftPolicyFields prefix={id} shift={shift} policy={initial.policy} /></div>
      </details>}
      <div><Button type="button" variant="secondary" onClick={remove}>Remove template</Button></div>
    </div>
  </details>
}

function NamedTemplateFields({initial}: {initial:Record<string,NamedShiftTemplate>}) {
  const [templates,setTemplates] = useState(Object.entries(initial).map(([key,value])=>({key,...value})))
  function add(name:string, rate?:SpecialOt) {
    const key = crypto.randomUUID()
    setTemplates(rows=>[...rows,{
      key,name,shift:'day',start:'08:00',end:rate?.mode==='half'?'13:00':'17:00',
      policy:{half_day_cutoff:'12:00',half_day:'half_pay',early_out:'missing_hours',ot_enabled:true,ot_window_minutes:210,
        sync_delay_minutes:15,ot_rate:null,...(rate?{special_ot:rate}:{})},
    }])
  }
  return <section className="form-stack">
    <SectionTitle title="Shift templates" description="Choose a preset, schedule the policy, then assign it in Holidays or Shift roster." />
    <div className="row-actions">
      <Button type="button" disabled={templates.length>=30} onClick={()=>add('Poya Day – Double OT',poya)}>Poya · Double OT</Button>
      <Button type="button" disabled={templates.length>=30} variant="secondary" onClick={()=>add('Half OT day',halfOt)}>Half OT</Button>
      <Button type="button" disabled={templates.length>=30} variant="secondary" onClick={()=>add('')}>Custom shift</Button>
    </div>
    <input type="hidden" name="template_keys" value={templates.map(row=>row.key).join(',')} />
    {templates.map(template=><TemplateEditor key={template.key} id={template.key} initial={template}
      expanded={!initial[template.key]} remove={()=>setTemplates(rows=>rows.filter(row=>row.key!==template.key))} />)}
  </section>
}

function readTemplatePolicy(fields:FormData,key:string) {
  const raw = fields.get(key+'_special')
  if (typeof raw!=='string') return readShiftPolicy(fields,key)
  const minutes = (time:FormDataEntryValue | null) => {
    if (typeof time!=='string') throw new Error('Enter template hours')
    return Number(time.slice(0,2))*60+Number(time.slice(3))
  }
  const start = minutes(fields.get(key+'_start'))
  const end = minutes(fields.get(key+'_end'))
  const middle = (start+Math.floor(((end-start+1440)%1440)/2))%1440
  const cutoff = String(Math.floor(middle/60)).padStart(2,'0')+':'+String(middle%60).padStart(2,'0')
  return {
    special_ot:JSON.parse(raw) as SpecialOt,
    half_day_cutoff:cutoff,half_day:'half_pay',early_out:'missing_hours',ot_enabled:true,
    ot_window_minutes:210,sync_delay_minutes:15,ot_rate:null,
  }
}

export function AttendanceRulesEditor({ company, admin, tab, onTab }: {
  company: string; admin: boolean; tab: string; onTab: (tab: string) => void
}) {
  const editing = ['pay','day','night','templates'].includes(tab)
  const rules = useAttendanceRules(company)
  const current = attendanceRuleForDate(rules.data?.items, localIsoDate())
  const draft = rules.data?.items[0] ?? current
  const client = useQueryClient()
  const toast = useToast()
  const save = useMutation({
    mutationFn: (values: object) => api.post('/attendance/rules', values),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['attendance-rules', company] })
      toast.success('Attendance policy scheduled')
    },
  })
  if (rules.isPending) return editing || tab==='general' ? <LoadingState /> : null
  if (rules.isError) return editing || tab==='general' ? <ErrorState error={rules.error} onRetry={() => void rules.refetch()} /> : null
  return <section className="form-stack" hidden={!editing && tab!=='general'}>
    <div className="form-stack" hidden={tab!=='general'}>
    <SectionTitle title="Current policy" description="Annual leave entitlement applies from January 1 of each year." />
    <div className="staff-summary">
      <StatCard label="Monthly late allowance" value={formatDuration(current.monthly_late_allowance ?? 0)} icon={Clock3} tone="blue" />
      <StatCard label="Late rounding" value={formatDuration(current.rounding_minutes)} icon={Timer} tone="amber" />
      <StatCard label="Salary divisor" value={<>{current.salary_divisor}</>} icon={Calculator} tone="slate" />
      <StatCard label="No Pay per day" value={<>{money(current.no_pay_rate)}</>} icon={Banknote} tone="red" />
      <StatCard label="Annual leave policy" value={<>{current.annual_leave} days</>} icon={CalendarDays} tone="green" />
    </div>
    {!!rules.data.items.length && <details className="setup-ranges">
      <summary>Policy history &amp; scheduled changes</summary>
    <TableWrap layout="records"><table>
      <thead><tr><th>Effective date</th><th>Rounding</th><th>Salary divisor</th><th>No Pay</th><th>Annual leave</th></tr></thead>
      <tbody>{rules.data.items.map(rule => <tr key={rule.effective_date}>
        <td>{shortDate(rule.effective_date)}</td><td>{formatDuration(rule.rounding_minutes)}</td><td>{rule.salary_divisor}</td><td>{money(rule.no_pay_rate)}</td><td>{rule.annual_leave}</td>
      </tr>)}</tbody>
    </table></TableWrap>
    </details>}
    </div>
    {admin && <form hidden={!editing} className="form-stack" key={JSON.stringify(draft)} noValidate onSubmit={event => {
      event.preventDefault()
      // All tabs save together. Reveal a hidden invalid control before focusing it.
      const invalid = event.currentTarget.querySelector<HTMLInputElement | HTMLSelectElement>('input:invalid, select:invalid')
      if (invalid) {
        const panel = invalid.closest<HTMLElement>('[data-policy-tab]')
        if (panel?.dataset.policyTab) onTab(panel.dataset.policyTab)
        for (let parent = invalid.parentElement; parent && parent !== event.currentTarget; parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement) parent.open = true
        }
        requestAnimationFrame(()=>invalid.reportValidity())
        return
      }
      const fields = new FormData(event.currentTarget)
      save.mutate({
        effective_date: fields.get('effective_date'),
        rounding_minutes: Number(fields.get('rounding_minutes')),
        salary_divisor: Number(fields.get('salary_divisor')),
        no_pay_rate: Number(fields.get('no_pay_rate')),
        annual_leave: Number(fields.get('annual_leave')),
        monthly_late_allowance: Number(fields.get('monthly_late_allowance')),
        shift_policies: Object.fromEntries((['day','night'] as const).map(shift => [shift, readShiftPolicy(fields,shift)])),
        shift_templates: Object.fromEntries((fields.get('template_keys') as string).split(',').filter(Boolean).map(key=>[key,{
          name:fields.get(key+'_name'),shift:fields.get(key+'_shift'),start:fields.get(key+'_start'),end:fields.get(key+'_end'),
          policy:readTemplatePolicy(fields,key),
        }])),

      })
    }}>
      <div className="setup-policy-header">
        <Field label="Policy effective date" hint="Choose the first day of a future month." required>
          <Input type="date" name="effective_date" min={localIsoDate()} required
            onChange={event=>event.target.setCustomValidity(event.target.value && (!event.target.value.endsWith('-01') || event.target.value<=localIsoDate())
              ? 'Select the first day of a future month.' : '')} />
        </Field>
        <small>Pay, leave, day shift, night shift and templates are scheduled together. {rules.data.items[0] && 'Based on the policy dated '+shortDate(rules.data.items[0].effective_date)+'.'}</small>
      </div>
      <section className="form-stack" hidden={tab!=='pay'} data-policy-tab="pay">
      <SectionTitle title="Pay & leave rules" description="Set the amounts and limits used for attendance deductions." />
      <div className="setup-fields">
      <Field label="Late rounding"><Input name="rounding_minutes" type="number" min="1" max="60" defaultValue={draft.rounding_minutes} required /></Field>
      <Field label="Salary divisor"><Input name="salary_divisor" type="number" min="1" max="1000" defaultValue={draft.salary_divisor} required /></Field>
      <Field label="No Pay per day (LKR)"><Input name="no_pay_rate" type="number" min="0" max="1000000" step="0.01" defaultValue={draft.no_pay_rate} required /></Field>
      <Field label="Annual leave"><Input name="annual_leave" type="number" min="0" max="366" defaultValue={draft.annual_leave} required /></Field>
      <Field label="Monthly late allowance (minutes)"><Input name="monthly_late_allowance" type="number" min="0" max="44640" defaultValue={draft.monthly_late_allowance ?? 0} required /></Field>
      </div>
      </section>
      {(['day','night'] as const).map(shift => {
        const policy = draft.shift_policies?.[shift]
        return <fieldset hidden={tab!==shift} data-policy-tab={shift} key={shift} className="form-stack">
          <legend>{shift === 'day' ? 'Day shift' : 'Night shift'} rules</legend>
          <ShiftPolicyFields prefix={shift} shift={shift} policy={policy} />
        </fieldset>
      })}
      <div hidden={tab!=='templates'} data-policy-tab="templates">
        <NamedTemplateFields initial={draft.shift_templates ?? {}} />
      </div>
      <div className="setup-actions"><Button type="submit" loading={save.isPending}>Schedule policy</Button></div>
      {save.isError && <ErrorState error={save.error} />}
    </form>}
  </section>
}

export function AttendanceOverview({ company, year, canWrite }: { company: string; year: number; canWrite: boolean }) {
  const [date, setDate] = useState(() => year === Number(localIsoDate().slice(0,4)) ? localIsoDate() : year + '-12-31')
  const toast = useToast()
  const [exporting, setExporting] = useState(false)
  const [bulkOpen,setBulkOpen] = useState(false)
  async function exportMonth(format: 'xlsx' | 'pdf') {
    setExporting(true)
    try {
      const month = date.slice(0,7)
      const end = new Date(Number(month.slice(0,4)), Number(month.slice(5,7)), 0).getDate()
      const range = {from_date: month+'-01',to_date: month+'-'+String(end).padStart(2,'0')}
      const [attendance, advances] = await Promise.all([
        readAttendanceRows<AttendanceHistoryEntry>('/attendance/history',range,new AbortController().signal),
        readAttendanceRows<SalaryAdvance>('/salary-advances',range,new AbortController().signal),
      ])
      const headings = ['Date','Employee','Status','IN','OUT','Late (h)','Deductible h','OT (h)','Deduction (LKR)','Advance (LKR)']
      const entries = attendance.map(row => [
        row.work_date,row.employee_name,row.attendance ? attendanceLabel(row.attendance) : row.fingerprint_status ? punchPairLabels[row.fingerprint_status] : row.is_absent ? 'Absent' : 'Present',
        row.in_time?.slice(0,5) ?? '',row.out_time?.slice(0,5) ?? '',(row.attendance?.late_minutes ?? 0) / 60,
        row.attendance ? deductibleHours(row.attendance) : 0,(row.attendance?.ot_minutes ?? 0) / 60,numberValue(row.attendance?.deduction),0,
      ])
      for (const advance of advances.filter(row=>row.status!=='reversed')) {
        entries.push([advance.advance_date,advance.employee_name ?? advance.employee_id,'Salary advance','','',0,0,0,0,numberValue(advance.amount)])
      }
      entries.sort((a,b)=>String(a[0] ?? '').localeCompare(String(b[0] ?? '')))
      if (format==='xlsx') {
        const {default: ExcelJS}=await import('exceljs')
        const workbook=new ExcelJS.Workbook()
        const sheet=workbook.addWorksheet('Attendance')
        sheet.addRow(headings)
        sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}}
        sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF23394D'}}
        for (const entry of entries) sheet.addRow(entry)
        for (const index of [6, 7, 8]) sheet.getColumn(index).numFmt = '0.00'
        sheet.columns.forEach((column,index)=>{column.width=index===1?30:index===2?24:16})
        sheet.views=[{state:'frozen',ySplit:1}]
        const bytes=await workbook.xlsx.writeBuffer()
        const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
        const link=document.createElement('a')
        link.href=url
        link.download='attendance-'+month+'.xlsx'
        link.click()
        URL.revokeObjectURL(url)
      } else {
        const [{jsPDF},{default:autoTable}]=await Promise.all([import('jspdf'),import('jspdf-autotable')])
        const pdf=new jsPDF({orientation:'landscape'})
        pdf.setFontSize(16)
        pdf.text('Monthly attendance · '+month,14,14)
        const printable = entries.map(row => row.map((value, i) =>
          i >= 5 && i <= 7 ? Number(value).toFixed(2) : value))
        autoTable(pdf,{head:[headings],body:printable,startY:20,styles:{fontSize:8},headStyles:{fillColor:[35,57,77]}})
        pdf.save('attendance-'+month+'.pdf')
      }
    } catch(error) {
      toast.error('Attendance report failed',error instanceof Error ? error.message : 'Try again.')
    } finally {setExporting(false)}
  }
  const overview = useQuery({
    queryKey: ['attendance-overview', company, date],
    queryFn: async ({ signal }) => {
      const range = { from_date: date, to_date: date }
      const [history, staff, advances] = await Promise.all([
        readAttendanceRows<AttendanceHistoryEntry>('/attendance/history', range, signal),
        readAttendanceRows<Employee>('/employees', { status: 'active' }, signal),
        readAttendanceRows<SalaryAdvance>('/salary-advances', range, signal),
      ])
      return { history, staff, advances: advances.filter(row => row.status !== 'reversed') }
    },
    ...attendancePolling(useAttendanceRefresh(company)),
  })
  const rows = overview.data?.history ?? []
  const present = rows.filter(row => !row.is_absent && !row.fingerprint_status)
  const provisional = rows.filter(row => row.fingerprint_status && describeRecord(row).matches.pending)
  return <>
    <SectionTitle title="Attendance overview" actions={<div className="row-actions">
      <Input aria-label="Attendance overview date" type="date" min={year+'-01-01'} max={year+'-12-31'} value={date} onChange={event => {if(event.target.value)setDate(event.target.value)}} />
      {canWrite && <Button size="small" disabled={!overview.isSuccess || date>localIsoDate()} onClick={()=>setBulkOpen(true)}>Bulk absence</Button>}
      <Button size="small" variant="secondary" loading={exporting} onClick={()=>void exportMonth('xlsx')}>Monthly Excel</Button>
      <Button size="small" variant="secondary" loading={exporting} onClick={()=>void exportMonth('pdf')}>Monthly PDF</Button>
    </div>} />
    {overview.isLoading ? <LoadingState /> : overview.isError ? <ErrorState error={overview.error} onRetry={() => void overview.refetch()} /> : <>
      <div className="staff-summary attendance-overview-summary">
        <StatCard label="Recorded present" value={present.length} icon={UserCheck} tone="green" />
        <StatCard label="Late arrivals" value={present.filter(row => row.is_late).length} icon={Clock3} tone="amber" />
        <StatCard label="Recorded absent" value={rows.filter(row => row.is_absent).length} icon={UserX} tone="red" />
        <StatCard label="No Pay" value={rows.filter(row => row.attendance?.outcome === 'no_pay').length} icon={Banknote} tone="red" />
        <StatCard label="Fingerprint review" value={provisional.length} icon={Fingerprint} />
        <StatCard label="Pending OT" value={rows.filter(row => row.attendance?.ot_pending).length} icon={ClipboardCheck} tone="slate" />
        <StatCard label="OT hours" value={(rows.reduce((sum,row) => sum + (row.attendance?.ot_minutes ?? 0), 0)/60).toFixed(2)} icon={Timer} tone="purple" />
        <StatCard label="Advances" value={money((overview.data?.advances ?? []).reduce((sum,row) => sum+numberValue(row.amount),0))} icon={Wallet} tone="green" />
      </div>
      {overview.isSuccess&&!overview.isFetching&&rows.length>0&&<MetricBar label="Attendance records" unit="days" total={rows.length} segments={[
        {label:'Present',value:present.length,tone:'regular'},
        {label:'Recorded absent · includes covered',value:rows.filter(row=>row.is_absent).length,tone:'warning'},
        {label:'Scans under review',value:rows.filter(row=>!!row.fingerprint_status&&!row.is_absent).length,tone:'neutral'}
      ]}/>}
      <SectionTitle title="Attendance activity" description={overview.data?.staff.length + ' currently active employees'} />
      <TableWrap layout="records"><table><thead><tr><th>Employee</th><th>IN</th><th>OUT</th><th>Outcome</th><th>Deduction</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td>{row.employee_name}</td><td>{row.in_time?.slice(0,5) ?? '—'}</td><td>{row.out_time?.slice(0,5) ?? '—'}</td>
          <td><Badge tone={attendanceTone(row)}>{row.attendance ? attendanceLabel(row.attendance) : row.fingerprint_status ? punchPairLabels[row.fingerprint_status] : row.is_absent ? 'Absent' : row.is_late ? 'Late' : 'Present'}</Badge></td>
          <td><span className={numberValue(row.attendance?.deduction) > 0 ? 'attendance-deduction-value' : undefined}>{row.attendance ? money(row.attendance.deduction) : '—'}</span></td></tr>)}</tbody></table></TableWrap>
      {!rows.length && <EmptyState title="No attendance recorded" message="Select another date or review incoming fingerprint scans." />}
    </>}
    {bulkOpen && <BulkAttendance date={date} employees={(overview.data?.staff ?? []).filter(employee=>(!employee.joined_date || employee.joined_date<=date) && !rows.some(row=>row.employee_id===employee.id))} onClose={()=>setBulkOpen(false)} />}
  </>
}

export function AttendanceApprovals({ company, year, supervisor, canWrite, onEdit }: {
  company: string; year: number; supervisor: boolean; canWrite: boolean; onEdit: (day: AttendanceDay) => void
}) {
  const [kind,setKind] = useState('ot_pending')
  const [page,setPage] = useState(1)
  const [selected,setSelected] = useState<string[]>([])
  const [overtime,setOvertime] = useState<AttendanceDay[]>([])
  const [reviewing,setReviewing] = useState<AttendanceDay | null>(null)
  const rows = useQuery({
    queryKey: ['attendance-days', company, year, 'approvals', kind, page],
    queryFn: ({signal}) => api.list<AttendanceDay>('/attendance/days', { kind, from_date: year+'-01-01', to_date: year+'-12-31', claimed: false, page, page_size: 25 }, signal),
  })
  return <>
    <SectionTitle title="Pending approvals" />
    <div className="attendance-filters">
      <Field label="Review queue"><select className="input" value={kind} onChange={event => {setKind(event.target.value);setPage(1);setSelected([])}}>
        <option value="ot_pending">Overtime</option><option value="pending">Attendance and covering</option><option value="target_pending">Daily target performance</option>
      </select></Field>
      {supervisor && kind === 'ot_pending' && <div className="row-actions">
        <Button disabled={!selected.length} onClick={()=>setOvertime((rows.data?.items ?? []).filter(day=>selected.includes(day.id) && !day.claimed_payroll_id && day.ot_pending))}>Review selected ({selected.length})</Button>
        {!!overtime.length && <BulkOvertime days={overtime} onClose={()=>setOvertime([])} onSaved={()=>setSelected([])}/>}
      </div>}
    </div>
    {rows.isLoading ? <LoadingState /> : rows.isError ? <ErrorState error={rows.error} onRetry={() => void rows.refetch()} />
      : !rows.data?.items.length ? <EmptyState title="No pending items" message="New items requiring a decision will appear here." />
      : <TableWrap layout="records"><table><thead><tr><th>Employee</th><th>Date</th><th>Status</th><th>OT</th><th>Actions</th></tr></thead>
        <tbody>{rows.data.items.map(row => <tr key={row.id}><td>{supervisor && kind === 'ot_pending' && <input type="checkbox" aria-label={'Select '+row.employee_name+' '+row.work_date}
          checked={selected.includes(row.id)} onChange={event => setSelected(current => event.target.checked ? [...current,row.id] : current.filter(id => id!==row.id))} />} {row.employee_name}</td>
          <td>{shortDate(row.work_date)}</td><td><Badge tone="warning">{row.target_pending ? 'Target review' : row.ot_pending ? 'OT decision required' : attendanceLabel(row)}</Badge></td>
          <td>{formatDuration(row.ot_minutes)}
            {!!row.manual_ot_minutes && <small className="table-subtext">Manual OT {row.manual_ot_minutes > 0 ? '+' : ''}{formatDuration(row.manual_ot_minutes)}</small>}
          </td><td><div className="attendance-actions">
            {supervisor && canWrite && kind === 'ot_pending' &&
              <Button size="small" variant="secondary" icon={Timer} onClick={() => onEdit(row)}>Adjust OT</Button>}
            {supervisor && (kind === 'target_pending' && canWrite ? <Button size="small" icon={Check} variant="success" onClick={() => onEdit(row)}>Confirm daily target</Button>
            : <Button size="small" icon={ClipboardCheck} className="review-action" onClick={() => setReviewing(row)}>Review</Button>)}</div></td></tr>)}</tbody></table></TableWrap>}
    {rows.data && <Pagination page={page} pages={rows.data.pages} total={rows.data.total} onChange={next => {setPage(next);setSelected([])}} />}
    {reviewing && <AttendanceReview key={reviewing.id} row={reviewing} onClose={() => setReviewing(null)} />}
  </>
}

export function ShiftRoster({ company, year, supervisor }: { company: string; year: number; supervisor: boolean }) {
  const [employee,setEmployee] = useState('')
  const [date,setDate] = useState(() => year === Number(localIsoDate().slice(0,4)) ? localIsoDate() : year+'-01-01')
  const [shift,setShift] = useState<'day'|'night'|'off'>('day')
  const [endDate,setEndDate] = useState('')
  const [scheduledHalf,setScheduledHalf] = useState(false)
  const [templateKey,setTemplateKey] = useState('')
  const [rosterView,setRosterView] = useState<'week'|'month'>('week')
  const [anchor,setAnchor] = useState(date)
  const rosterRules = useAttendanceRules(company)
  const templateOptions = attendanceRuleForDate(rosterRules.data?.items,date).shift_templates ?? {}
  const special = templateOptions[templateKey]?.policy.special_ot
  const client = useQueryClient()
  const toast = useToast()
  const query = useQuery({
    queryKey:['attendance-roster',company,employee,year],
    queryFn:({signal}) => readAttendanceRows<EmployeeShiftRoster>('/attendance/roster',{ employee_id:employee,from_date:year+'-01-01',to_date:year+'-12-31' },signal),
    enabled:!!employee,
  })
  const save = useMutation({
    mutationFn:(copy?: string) => api.post('/attendance/roster',{
      employee_id:employee,work_date:copy || date,end_date:copy ? undefined : endDate || undefined,
      scheduled_shift:templateKey && templateOptions[templateKey] ? templateOptions[templateKey].shift : shift,template_key:copy ? undefined : templateKey || null,scheduled_half:!special&&shift!=='off'&&scheduledHalf,copy_previous_week:!!copy,
    }),
    onSuccess:async () => {
      await Promise.all(['attendance-roster','attendance-punch-pairs','attendance-history'].map(key => client.invalidateQueries({queryKey:[key]})))
      toast.success('Employee shift assigned')
    },
  })
  const anchorDate = new Date(anchor+'T00:00:00Z')
  const firstDate = new Date(anchorDate)
  if (rosterView==='week') firstDate.setUTCDate(firstDate.getUTCDate()-(firstDate.getUTCDay()+6)%7)
  else firstDate.setUTCDate(1)
  const count = rosterView==='week' ? 7 : new Date(Date.UTC(anchorDate.getUTCFullYear(),anchorDate.getUTCMonth()+1,0)).getUTCDate()
  const dates = Array.from({length:count},(_,index)=>{
    const value = new Date(firstDate)
    value.setUTCDate(firstDate.getUTCDate()+index)
    return value.toISOString().slice(0,10)
  })
  const halfDates = new Set(query.data?.filter(row=>row.scheduled_half).map(row=>row.work_date))
  const templateByDate = new Map((query.data??[]).map(row=>[row.work_date,row.template_key]))
  const shiftByDate = new Map((query.data??[]).map(row=>[row.work_date,row.scheduled_shift]))
  return <section className="form-stack">
    <SectionTitle title="Employee shift roster" description="Assign a day or night shift for a specific work date, including rotating employees." />
    <RemoteSelect<Employee> label="Employee" endpoint="/employees" queryKey="shift-roster-employee" query={{status:'active'}}
      value={employee} onChange={setEmployee} optionValue={row=>row.id} optionLabel={row=>row.name} />
    {supervisor && <form className="form-grid" onSubmit={event=>{event.preventDefault();save.mutate(undefined)}}>
      <Field label="Work date"><Input type="date" min={year+'-01-01'} max={year+'-12-31'} value={date} onChange={event=>{setDate(event.target.value);setTemplateKey('')}} required /></Field>
      <Field label="Through date (optional)"><Input type="date" min={date} max={year+'-12-31'} value={endDate} onChange={event=>setEndDate(event.target.value)} /></Field>
      <Field label="Scheduled shift"><select className="input" value={templateKey || shift} onChange={event=>{const value=event.target.value; if(templateOptions[value]){setTemplateKey(value);setShift(templateOptions[value].shift)}else{setTemplateKey('');setShift(value as 'day'|'night'|'off')}}}><option value="day">Day</option><option value="night">Night</option><option value="off">Off</option>{Object.entries(templateOptions).map(([key,template])=><option key={key} value={key}>{template.name} ({template.start}–{template.end})</option>)}</select></Field>
      {special && <strong>{templateRateLabel(special)}</strong>}
      {!special && shift!=='off' && <label><input type="checkbox" checked={scheduledHalf} onChange={event=>setScheduledHalf(event.target.checked)} /> Scheduled half day</label>}
      <Button type="submit" disabled={!employee} loading={save.isPending}>Assign shift</Button>
      {save.isError && <ErrorState error={save.error} />}
    </form>}
    {!!employee && <div className="row-actions">
      <Field label="Roster period"><Input type="date" value={anchor} onChange={event=>{if(event.target.value) setAnchor(event.target.value)}} /></Field>
      <Field label="View"><select className="input" value={rosterView} onChange={event=>setRosterView(event.target.value==='month'?'month':'week')}><option value="week">Week</option><option value="month">Month</option></select></Field>
      {supervisor && rosterView==='week' && <Button variant="secondary" loading={save.isPending} onClick={()=>save.mutate(dates[0])}>Copy previous week</Button>}
    </div>}
    {query.isError ? <ErrorState error={query.error} onRetry={()=>void query.refetch()} /> : query.isLoading ? <LoadingState /> : !!employee && <TableWrap layout="records"><table>
      <thead><tr><th>Date</th><th>Assigned shift</th>{supervisor && <th>Action</th>}</tr></thead>
      <tbody>{dates.map(day=><tr key={day}><td>{shortDate(day)}</td>
        <td><Badge tone={shiftByDate.get(day)==='off'?'neutral':'success'}>{attendanceRuleForDate(rosterRules.data?.items,day).shift_templates?.[templateByDate.get(day)??'']?.name ?? shiftByDate.get(day) ?? 'Employee default'}{halfDates.has(day) ? ' · Half day' : ''}</Badge></td>
        {supervisor && <td><Button size="small" icon={CalendarPlus} onClick={()=>{setDate(day);setEndDate('');setShift(shiftByDate.get(day)??'day');setTemplateKey(templateByDate.get(day)??'');setScheduledHalf(halfDates.has(day))}}>Assign</Button></td>}
      </tr>)}</tbody>
    </table></TableWrap>}
  </section>
}
