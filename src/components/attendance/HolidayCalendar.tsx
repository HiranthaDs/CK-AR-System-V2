import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { localIsoDate, shortDate } from '../../lib/format'
import type { Employee, NamedShiftTemplate } from '../../types/api'
import { Dialog } from '../Dialog'
import { RemoteSelect } from '../RemoteSelect'
import { Button, ErrorState, Field, Input, LoadingState, SectionTitle } from '../UI'
import { useToast } from '../Toast'
import { templateRateLabel } from '../../lib/attendance'
import { useAttendanceRules } from './AttendanceOperations'

type Shift = 'day' | 'night' | 'all'
const closureKey = 'factory-closed'
const closureLabel = 'Factory Closed - Full Day'
interface Holiday {
  work_date: string
  scheduled_shift: Shift
  template_key: string
  template: NamedShiftTemplate
  employee_ids: string[]
  active: boolean
}

export function HolidayCalendar({company,year,admin}:{company:string;year:number;admin:boolean}) {
  const today = localIsoDate()
  const [month,setMonth] = useState(Number(today.slice(5,7)))
  const [date,setDate] = useState('')
  const [shift,setShift] = useState<Shift>('day')
  const prefix = year+'-'+String(month).padStart(2,'0')+'-'
  const count = new Date(year,month,0).getDate()
  const offset = new Date(year,month-1,1).getDay()
  const query = useQuery({
    queryKey:['attendance-holidays',company,prefix],
    queryFn:({signal})=>api.list<Holiday>('/attendance/holidays',{from_date:prefix+'01',to_date:prefix+count,page_size:100},signal),
  })
  const rows = query.data?.items ?? []
  const selected = rows.find(row=>row.work_date===date && row.scheduled_shift===shift)
  return <section className="form-stack">
    <SectionTitle title="Holiday calendar" description="Assign OT by shift or close the factory for both shifts." />
    <div className="row-actions">
      <select aria-label="Holiday month" className="input" style={{width:'auto'}} value={month} onChange={event=>setMonth(Number(event.target.value))}>
        {Array.from({length:12},(_,i)=><option key={i} value={i+1}>{new Date(year,i,1).toLocaleString('en',{month:'long',year:'numeric'})}</option>)}
      </select>
      <small>Set up additional holiday types in Settings → Setup → Templates.</small>
    </div>
    {query.isPending ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={()=>void query.refetch()} /> :
      <div style={{overflowX:'auto'}}>
        <div style={{display:'grid',gridTemplateColumns:'repeat(7,minmax(78px,1fr))',gap:5}}>
          {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=><strong style={{textAlign:'center'}} key={day}>{day}</strong>)}
          {Array.from({length:count},(_,i)=>{
            const day = prefix+String(i+1).padStart(2,'0')
            const holidays = rows.filter(row=>row.work_date===day)
            const closure = holidays.find(row=>row.scheduled_shift==='all')
            const entries = closure ? [closure] : holidays
            return <button key={day} type="button" aria-label={[shortDate(day),...entries.map(row=>row.template.name)].join(' ')}
              onClick={()=>{setShift(entries[0]?.scheduled_shift ?? 'day');setDate(day)}}
              style={{gridColumnStart:i===0?offset+1:undefined,display:'flex',flexDirection:'column',gap:4,minHeight:78,
                background:'var(--surface,#fff)',color:'inherit',padding:7,borderRadius:8,cursor:'pointer',textAlign:'left',
                border:day===today?'2px solid #3978c9':'1px solid var(--border,#ddd)'}}>
              <strong>{i+1}</strong>
              {entries.map(row=>{
                if (row.scheduled_shift==='all') return <strong key="all" style={{fontSize:12,color:'#a3243b'}}>{closureLabel}</strong>
                const ot = row.template.policy.special_ot
                const color = !row.active?'#525967':ot?.mode==='half'?'#914500':ot?.factor===2?'#a3243b':ot?.factor===1?'#126541':'#2153a5'
                return <span key={row.scheduled_shift} style={{fontSize:12,overflowWrap:'anywhere',background:color+'12',color,padding:4,borderRadius:5}}>
                  {row.template.name}<br/>{row.scheduled_shift} · {row.active ? (ot?.mode==='half'?'Half':'Full')+' '+ot?.factor+'×' : 'Inactive'}
                </span>
              })}
            </button>
          })}
        </div>
      </div>}
    {date && <Dialog open title={'Holiday · '+shortDate(date)} onClose={()=>setDate('')}>
      <HolidayForm key={date+shift} company={company} date={date} shift={shift} setShift={setShift} current={selected} admin={admin} close={()=>setDate('')} />
    </Dialog>}
  </section>
}

function HolidayForm({company,date,shift,setShift,current,admin,close}:{
  company:string;date:string;shift:Shift;setShift:(shift:Shift)=>void;current:Holiday|undefined;admin:boolean;close:()=>void
}) {
  const rules = useAttendanceRules(company,admin,date)
  const client = useQueryClient()
  const toast = useToast()
  const [key,setKey] = useState(current?.template_key ?? '')
  const [name,setName] = useState(current?.template.name ?? '')
  const closed = key===closureKey
  const preset = key==='full-1' || key==='full-2'
  const [active,setActive] = useState(current?.active ?? true)
  const [ids,setIds] = useState(current?.employee_ids ?? [])
  const templates = rules.data?.items[0]?.shift_templates ?? {}
  const options = Object.entries(templates).filter(([,t])=>t.shift===shift && t.policy.special_ot)
  const template = templates[key]
  const save = useMutation({
    mutationFn:(remove:boolean)=>api.post('/attendance/holidays',{
      work_date:date,scheduled_shift:remove ? shift : closed ? 'all' : shift,remove,
      ...(remove?{}:closed?{active:true,template_key:closureKey,employee_ids:[]}:{active,template_key:key,employee_ids:ids,...(preset?{name:name.trim()}:{})}),
    }),
    onSuccess:async (_,remove)=>{
      await client.invalidateQueries({predicate:q=>String(q.queryKey[0]).startsWith('attendance-') || q.queryKey[0]==='daily-work-ot-rate'})
      toast.success(remove?'Holiday removed':'Holiday saved')
      close()
    },
  })
  return <div className="form-stack">
    <Field label="Shift"><select className="input" disabled={closed} value={closed?'all':shift} onChange={event=>setShift(event.target.value as Shift)}>
      {closed && <option value="all">Day &amp; Night</option>}
      <option value="day">Day</option><option value="night">Night</option>
    </select></Field>
    {closed ? <p>{current?.scheduled_shift==='all' ? closureLabel+'. ' : ''}All employees are off for both shifts. Removing the closure restores the previous schedule.</p> : current ? <p>Saved · {current.template.name} · {current.active?'Active':'Inactive'} · {current.employee_ids.length?current.employee_ids.length+' selected':'All employees'}
      {current.template.policy.special_ot && <small className="table-subtext">{templateRateLabel(current.template.policy.special_ot)}</small>}</p> : <p>No holiday assigned for this shift.</p>}
    {admin && <>
      {shift!=='all' && <>
      {rules.isError && <ErrorState error={rules.error} onRetry={()=>void rules.refetch()} />}
      {rules.isPending ? <LoadingState /> : <>
        <Field label="Holiday type"><select className="input" value={key} onChange={event=>setKey(event.target.value)}>
          <option value="">Choose holiday type</option>
          <option value="full-1">Full day OT · 1×</option>
          <option value="full-2">Full day OT · 2× Double</option>
          <option value={closureKey}>{closureLabel}</option>
          {options.map(([id,t])=><option key={id} value={id}>{t.name}</option>)}
        </select></Field>
        {!closed && <>
        {preset && <>
          <Field label="Holiday name"><Input value={name} maxLength={80} placeholder="Poya, Christmas, Avurudu…" onChange={event=>setName(event.target.value)} /></Field>
          <small>Company shift times · {key==='full-2'?2:1}× employee OT rate · 1× OT target</small>
        </>}
        {template?.policy.special_ot && <strong>{template.start} – {template.end} · {templateRateLabel(template.policy.special_ot)}</strong>}
        <Field label="Apply to"><select className="input" value={ids.length?'selected':'all'} onChange={event=>setIds(event.target.value==='all'?[]:[''])}>
          <option value="all">All employees on this shift</option><option value="selected">Selected employees</option>
        </select></Field>
        {ids.map((id,i)=><div key={i} className="row-actions">
          <RemoteSelect<Employee> label={'Employee '+(i+1)} endpoint="/employees" queryKey="holiday-employee" query={{status:'active'}}
            value={id} onChange={value=>setIds(ids.map((item,index)=>index===i?value:item))} optionValue={e=>e.id} optionLabel={e=>e.name} />
          {ids.length>1 && <Button variant="ghost" onClick={()=>setIds(ids.filter((_,index)=>index!==i))}>Remove employee</Button>}
        </div>)}
        {!!ids.length && ids.length<100 && <Button variant="secondary" onClick={()=>setIds([...ids,''])}>Add employee</Button>}
        <label><input type="checkbox" checked={active} onChange={event=>setActive(event.target.checked)} /> Active</label>
        <small>Saving copies the current template for new records. Saved attendance keeps its original calculation.</small>
        </>}
      </>}
      </>}
      {save.isError && <p role="alert">{save.error.message}</p>}
      <div className="row-actions">
        {shift!=='all' && <Button disabled={!closed && ((preset?!name.trim():!options.some(([id])=>id===key)) || ids.includes('') || new Set(ids).size!==ids.length)} loading={save.isPending} onClick={()=>save.mutate(false)}>Save holiday</Button>}
        {current && (!closed || shift==='all') && <Button disabled={save.isPending} variant="secondary" onClick={()=>save.mutate(true)}>Remove holiday</Button>}
      </div>
    </>}
  </div>
}
