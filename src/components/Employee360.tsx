import {useState,type ReactNode} from 'react'
import {useQuery,useMutation,useQueryClient} from '@tanstack/react-query'
import {api} from '../lib/api'
import {fetchStaffRows,salaryMonthRange} from '../lib/staffRows'
import {localIsoDate,shortDate,money,formatDuration,titleCase,quantity} from '../lib/format'
import {createPayrollPaysheetPdfBlob,payrollPaysheetPdfFilename} from '../lib/payrollPaysheetPdf'
import {ActionMenu} from './ActionMenu'
import {Button,Field,Input,Select,TableWrap,ErrorState,LoadingState,Textarea} from './UI'
import {BalanceBar,MetricBar,OTBreakdown,PaymentProgress,PayrollComposition,measured} from './Metrics'
import type {DailyWork,Employee,EmployeeCompensationHistory,OvertimeRecord,Payroll,SalaryAdvance,EmployeeShiftRoster,MutationReceipt} from '../types/api'

export type ProfileRights={
 company:string;companyName:string;year:number;payroll:boolean;attendance:boolean;work:boolean;supervisor:boolean
 otPay:boolean;leave:boolean;edit?:((employee:Employee)=>void)|undefined
 log:(employee:Employee)=>void;sheet:(payroll:Payroll)=>void;close:()=>void
}
export const profileSections=['Overview','Attendance','Leave','Payroll','Work & OT','Advances','Employment History','Personal Details'] as const
export type ProfileSection=typeof profileSections[number]
export type AttendanceSummary={
 allowance:number;used:number;remaining:number;eligible:number;deductible:number;late:number
 present:number;absent:number;covered:number;review:number;leave:number
 eligible_leave:boolean|null;entitlement:number|null;opening:number;taken:number;leave_remaining:number|null;excess:number|null
 days:{date:string;choice:string;notice:boolean|null;outcome:string;consumed:number;available:number|null;late:number;eligible:number;deductible:number;covering_for:string|null;covered_on:string|null;leave_remaining:number|null;claimed:boolean;reason:string|null;note:string|null}[]
}
function useHistory<T>(path:string,worker:Employee,rights:ProfileRights,month:string,enabled:boolean){
 const filters=month?salaryMonthRange(month):{}
 return useQuery({
 queryKey:['employee-360',rights.company,worker.id,path,month,rights.payroll,rights.otPay],
 queryFn:({signal})=>fetchStaffRows<T>(path,{...filters,employee_id:worker.id},signal,true),
 enabled,staleTime:30000
 })
}
function textAmount(value:unknown){
 return measured(value as number)===null?'—':money(value)
}
function facts(entries:[string,ReactNode][]){
 return <dl className="people-facts">{entries.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value??'—'}</dd></div>)}</dl>
}
function claim(row:{status:string;claimed_payroll_id?:string|null|undefined;claimed_payroll_reference?:string|null|undefined}){
 if(row.status==='reversed'||row.status==='rejected')return titleCase(row.status)
 return row.claimed_payroll_id?'Claimed · '+(row.claimed_payroll_reference||row.claimed_payroll_id):titleCase(row.status)+' · Unclaimed'
}
function ProfileRows({children,head}:{children:ReactNode;head:string[]}){
 return <TableWrap layout="records"><table><thead><tr>{head.map(label=><th key={label}>{label}</th>)}</tr></thead><tbody>{children}</tbody></table></TableWrap>
}
function LeaveStatus({report}:{report:AttendanceSummary}){
 return <section className="people-panel"><h3>Annual leave · year to date</h3>
 {report.eligible_leave?<><BalanceBar label="Annual leave" entitlement={report.entitlement} used={report.opening+report.taken} remaining={report.leave_remaining} unit="days"/>
 <p>Opening usage {report.opening} · Paid leave recorded {report.taken} · Excess {report.excess} days</p></>:<p>{report.eligible_leave===false?'Annual entitlement does not apply to the recorded employment type.':'Entitlement unavailable for this period.'}</p>}
 </section>
}
export function EmployeePeriod({employee,rights,section,month,changeSection,addLeave,stopAdding}:{
 employee:Employee;rights:ProfileRights;section:ProfileSection;month:string;changeSection:(s:ProfileSection)=>void;addLeave:boolean;stopAdding:()=>void
}){
 const [year,setYear]=useState(Number(month.slice(0,4)))
 const [page,setPage]=useState(1)
 const [payPage,setPayPage]=useState(1)
 const [payments,setPayments]=useState<Payroll>()
 const [failure,setFailure]=useState('')
 const overview=section==='Overview',leave=section==='Leave',work=section==='Work & OT',employment=section==='Employment History'
 const [leaveMonth,setLeaveMonth]=useState(month)
 const chosen=leave?leaveMonth:month
 const period=useQuery({queryKey:['employee-period',rights.company,employee.id,chosen],
 queryFn:({signal})=>api.get<AttendanceSummary>('/employees/'+employee.id+'/period',{month:chosen},signal),
 enabled:rights.attendance&&(overview||leave)&&!!chosen,staleTime:30000})
 const daily=useHistory<DailyWork>('/daily-work',employee,rights,month,rights.work&&(work||overview))
 const overtime=useHistory<OvertimeRecord>('/overtime',employee,rights,month,rights.work&&(work||overview))
 const advances=useHistory<SalaryAdvance>('/salary-advances',employee,rights,month,rights.payroll&&(overview||section==='Advances'))
 const roster=useHistory<EmployeeShiftRoster>('/attendance/roster',employee,rights,month,employment&&rights.work)
 const history=useQuery({
 queryKey:['employee-compensation',rights.company,employee.id,'timeline',page],
 queryFn:({signal})=>api.list<EmployeeCompensationHistory>('/employees/'+employee.id+'/compensation-history',{page,page_size:15},signal),
 enabled:employment&&rights.payroll,
 })
 const payroll=useQuery({
 queryKey:['payroll',rights.company,employee.id,'profile',overview?month:'all',payPage],
 queryFn:({signal})=>api.list<Payroll>('/payroll',{employee_id:employee.id,...(overview?{salary_month:month}:{}),page:overview?1:payPage,page_size:overview?1:10},signal),
 enabled:rights.payroll&&(overview||section==='Payroll'),
 })
 const report=period.data
 const posted=daily.data?.filter(row=>row.status==='posted')??[]
 const otRows=overtime.data?.filter(row=>row.status==='posted')??[]
 const separatelyPosted=new Set(otRows.map(row=>row.work_date))
 const latest=payroll.data?.items[0]
 const regular=posted.filter(row=>!row.is_absent).map(row=>measured(row.day_hours))
 const recordedOT=[...otRows.map(row=>measured(row.hours)),...posted.filter(row=>!row.is_absent&&!separatelyPosted.has(row.work_date)).map(row=>measured(row.night_ot_hours))]
 const sum=(values:(number|null)[])=>values.length&&values.every(n=>n!==null)?values.reduce<number>((a,b)=>a+b!,0):null
 const hrs=sum(regular),ot=sum(recordedOT)
 const outstanding=advances.data?.filter(a=>a.status==='posted'&&!a.claimed_payroll_id)
 const payrollLabel=(row:Payroll)=>row.status==='reversed'?'Reversed':row.payment_status?titleCase(row.payment_status):'Settlement unknown'
 const exportSheet=async(row:Payroll,print:boolean)=>{
 const preview=print?window.open('about:blank','_blank'):null
 try{
 if(print&&!preview)throw new Error('Allow pop-ups to print the paysheet.')
 const input={payrolls:[row],employee:row.employee??null,companyName:rights.companyName,salaryMonth:row.salary_month}
 const file=await createPayrollPaysheetPdfBlob(input)
 const url=URL.createObjectURL(file)
 if(preview){preview.location.replace(url);preview.addEventListener('load',()=>preview.print(),{once:true})}
 else{const a=document.createElement('a');a.href=url;a.download=payrollPaysheetPdfFilename(input);a.click()}
 window.setTimeout(()=>URL.revokeObjectURL(url),120000)
 }catch(error){preview?.close();setFailure(String(error))}
 }
 const relevant=[...(rights.attendance&&(overview||leave)?[period]:[]),...(rights.work&&(overview||work)?[daily,overtime]:[]),
 ...(rights.payroll&&(overview||section==='Payroll')?[payroll]:[]),...(rights.payroll&&(overview||section==='Advances')?[advances]:[]),
 ...(employment&&rights.work?[roster]:[]),...(employment&&rights.payroll?[history]:[])]
 const failed=relevant.find(q=>q.isError)
 if(failed)return <ErrorState error={failed.error} onRetry={()=>void failed.refetch()}/>
 if(relevant.some(q=>q.isLoading))return <LoadingState/>
 return <div className="people-period">
 {overview&&<>
 {report&&<>
 {facts([['Present',report.present],['Absent',report.absent],['Covered · part of absences',report.covered],['Pending decisions',report.review],['Paid leave',report.leave],['Late',formatDuration(report.late)]])}
 <div className="people-panels">
 <section className="people-panel"><h3>Late allowance</h3>
 <BalanceBar label="Monthly entitlement" entitlement={report.allowance} used={report.used} remaining={report.remaining} unit="min"/>
 <p>Eligible {report.eligible} min · Deductible {report.deductible} min after policy rounding</p>
 <Button variant="ghost" onClick={()=>changeSection('Attendance')}>Daily consumption</Button>
 </section>
 <LeaveStatus report={report}/>
 </div>
 </>}
 {rights.work&&<div className="people-panel">
 <h3>Recorded hours</h3>
 {hrs!=null&&ot!=null?<MetricBar label="Regular and final OT" unit="h" total={hrs+ot} segments={[{label:'Regular',value:hrs,tone:'regular'},{label:'OT',value:ot,tone:'ot'}]}/>:<p>Regular {hrs??'—'} h · OT {ot??'—'} h</p>}
 <small>Separately posted OT takes precedence on the same date. Recorded hours can still require approval.</small>
 </div>}
 {rights.payroll&&facts([['Latest payroll · selected month',latest?latest.reference_no+' · '+titleCase(latest.status):'No posting'],['Settlement',latest?payrollLabel(latest):'—'],['Open advances issued',outstanding?.length]])}
 {!rights.attendance&&<p>Attendance decisions require attendance access.</p>}
 </>}
 {leave&&rights.attendance&&<>
 <div className="toolbar">
 <Field label="Leave year"><Input type="number" min="1900" max="2100" value={year} onChange={ev=>{const y=Number(ev.target.value);setYear(y);if(y>=1900&&y<=2100)setLeaveMonth(y+'-12')}}/></Field>
 <Field label="Through month"><Input type="month" value={leaveMonth} onChange={ev=>{if(ev.target.value){setLeaveMonth(ev.target.value);setYear(+ev.target.value.slice(0,4))}}}/></Field>
 </div>
 {report&&<LeaveStatus report={report}/>}
 {rights.leave&&addLeave&&<LeaveEntry employee={employee} rights={rights} onClose={stopAdding}/>}
 <LeaveTransactions employee={employee} rights={rights} year={Number(leaveMonth.slice(0,4))}/>
 </>}
 {section==='Advances'&&rights.payroll&&<>
 <h3>Advances issued in {month}</h3>
 {advances.data?.length?<ProfileRows head={['Date','Reference','Amount','Payroll deduction','Notes']}>{advances.data.map(row=><tr key={row.id}><td>{shortDate(row.advance_date)}</td><td>{row.reference_no}</td><td>{textAmount(row.amount)}</td><td>{claim(row)}</td><td>{row.notes}</td></tr>)}</ProfileRows>:<p>No salary advances for this period.</p>}
 </>}
 {section==='Payroll'&&rights.payroll&&<>
 <h3>Payroll postings · all periods</h3>
 {failure&&<p role="alert">{failure}</p>}
 {payroll.data?.items.map(row=>{
 const reversed=row.status==='reversed'
 return <section key={row.id} className="people-panel">
 <div className="toolbar"><h4>{row.salary_month} · {row.reference_no}</h4><span>{shortDate(row.payroll_date)} · {titleCase(row.status)} · {payrollLabel(row)}</span>
 <ActionMenu accessibleLabel={'Paysheet '+row.reference_no}>
 <Button onClick={()=>rights.sheet(row)} disabled={reversed}>View paysheet</Button>
 <Button onClick={()=>void exportSheet(row,false)} disabled={reversed}>Download PDF</Button>
 <Button onClick={()=>void exportSheet(row,true)} disabled={reversed}>Print paysheet</Button>
 <Button onClick={()=>setPayments(payments?.id===row.id?undefined:row)}>Payment history</Button>
 </ActionMenu></div>
 {facts([['Regular earnings',textAmount(row.regular_earnings)],['Daily wages',textAmount(row.daily_wages)],['Piecework',textAmount(row.piecework_earnings)],['Net salary',textAmount(row.net_pay)]])}
 {!reversed&&<><PayrollComposition gross={row.gross_pay} net={row.net_pay} deductions={row.deductions_total} contributions={row.employer_contributions}/>
 <PaymentProgress net={row.net_pay} due={row.balance_due} paid={row.paid_amount}/></>}
 <details><summary>Saved salary lines · {row.payroll_details?.length}</summary>
 {row.payroll_details?.map(line=><p key={line.id}>{line.line_kind} · {line.earning_type} · {line.description} · {textAmount(line.amount)}</p>)}</details>
 {payments?.id===row.id&&<div><h4>Payment history</h4>
 {row.payroll_payments?.map(item=><p key={item.id}>{shortDate(item.payment_date)} · {item.reference_no} · {textAmount(item.amount)} · {item.status}</p>)}
 {!row.payroll_payments?.length&&<p>No separate receipts. Check the payment at posting on the paysheet.</p>}</div>}
 </section>
 })}
 {!payroll.data?.items.length&&<p>No payroll history.</p>}
 <Paging page={payPage} pages={payroll.data?.pages} change={setPayPage}/>
 </>}
 {work&&rights.work&&<>
 <h3>Daily work · {month}</h3>
 {daily.data?.length?<ProfileRows head={['Date / ref','Work','Regular / OT','Status','Review',...(rights.otPay?['Target / OT target','Production / offset','Allowances']:[])]}>
 {daily.data.map(row=><tr key={row.id}><td>{shortDate(row.work_date)} · {row.reference_no}</td><td>{row.is_absent?'Absent':row.activity}</td><td>{row.day_hours??'—'} / {row.night_ot_hours??'—'} h</td>
 <td>{claim(row)}</td><td>{row.target_pending?'Pending review':row.ot_target_status??'—'}</td>
 {rights.otPay&&<><td>{textAmount(row.target_amount)} / {textAmount(row.ot_target_amount)}</td><td>{textAmount(row.production_total)} / {textAmount(row.production_cover)}</td><td>{textAmount(row.extra_allowance)} · {row.allowance_note}</td></>}</tr>)}</ProfileRows>:<p>No daily work in this month.</p>}
 <h3>Separate OT postings</h3>
 {overtime.data?.map(row=><p key={row.id}>{shortDate(row.work_date)} · {row.reference_no} · {row.hours} h · {claim(row)} {rights.otPay&&textAmount(row.amount)}</p>)}
 {!overtime.data?.length&&<p>No separate overtime records.</p>}
 {rights.payroll&&<OpenEarnings employee={employee} rights={rights} month={month}/>}
 </>}
 {employment&&<>
 {facts([['Joining date',shortDate(employee.joined_date)],['Leaving date',shortDate(employee.left_date)],['Current status',titleCase(employee.status)],['Current shift',employee.shift]])}
 {rights.work&&<><h3>Shift assignments · {month}</h3>{roster.data?.length?<div className="metric-key">{roster.data.map(row=><span key={row.work_date}>{shortDate(row.work_date)} · {row.scheduled_shift} {row.template_key} {row.scheduled_half?'Half day':''}</span>)}</div>:<p>No recorded assignments for this month.</p>}</>}
 {rights.payroll&&<><h3>Compensation history</h3>
 {history.data?.items.map(row=><section className="people-panel" key={row.id}><strong>{shortDate(row.effective_from)} · {row.pay_model}</strong>
 {facts([['Monthly',textAmount(row.monthly_rate)],['Daily',textAmount(row.daily_rate)],['OT rate',textAmount(row.ot_rate)],['Monthly incentive',textAmount(row.monthly_incentive)]])}</section>)}
 {!history.data?.items.length&&<p>No recorded rate changes.</p>}
 <Paging page={page} pages={history.data?.pages} change={setPage}/></>}
 </>}
 </div>
}
function Paging({page,pages,change}:{page:number;pages:number|undefined;change:(n:number)=>void}){
 if(!pages||pages<2)return null
 return <div className="toolbar"><Button disabled={page===1} onClick={()=>change(page-1)}>Earlier page</Button>{page} / {pages}<Button disabled={page===pages} onClick={()=>change(page+1)}>Next page</Button></div>
}
type ProfileQuery={employee:Employee;rights:ProfileRights;month:string}
function OpenEarnings({employee,rights,month}:ProfileQuery){
 const query=useHistory<{source_id:string;source_type:string;work_date:string;description:string;amount:number}>('/open-earnings',employee,rights,month,true)
 return <><h3>Unclaimed earnings</h3>{query.error?.message||query.data?.map(row=><p key={row.source_type+row.source_id}>{row.work_date} · {row.source_type} · {row.description} · {row.source_id} · {textAmount(row.amount)}</p>)}</>
}
function LeaveTransactions({employee,rights,year}:{employee:Employee;rights:ProfileRights;year:number}){
 const days=useQuery({queryKey:['attendance-days',rights.company,employee.id,year,'leave-ledger'],
 queryFn:({signal})=>fetchStaffRows<import('../types/api').AttendanceDay>('/attendance/days',{employee_id:employee.id,from_date:year+'-01-01',to_date:year+'-12-31'},signal,true)})
 if(days.isLoading)return <LoadingState/>
 if(days.error)return <ErrorState error={days.error} onRetry={()=>void days.refetch()}/>
 const entries=days.data?.filter(row=>row.choice!=='present'||row.leave_date)
 return <><h3>Leave transactions · {year}</h3>
 {entries?.length?<ProfileRows head={['Date','Outcome','Notice','Balance','Payroll','Reason']}>
 {entries.map(day=><tr key={day.id}><td>{shortDate(day.work_date)}</td><td>{day.leave_date?'Covering for '+shortDate(day.leave_date):day.outcome==='covered'?'Absent · Covered':titleCase(day.outcome)}</td><td>{day.notice==null?'—':day.notice?'Reported':'Unreported'}</td><td>{day.leave_remaining??'—'}</td><td>{day.claimed_payroll_id?'Claimed':'—'}</td><td>{day.reason}</td></tr>)}
 </ProfileRows>:<p>No leave decisions for this year.</p>}</>
}
function LeaveEntry({employee,rights,onClose}:{employee:Employee;rights:ProfileRights;onClose:()=>void}){
 const cache=useQueryClient()
 const [date,setDate]=useState(localIsoDate())
 const [choice,setChoice]=useState('absent')
 const save=useMutation({mutationFn:(payload:Record<string,unknown>)=>api.post<MutationReceipt,Record<string,unknown>>('/employee-absences',payload),
 onSuccess:async()=>{
 await Promise.all(['attendance-days','employee-daily-log','attendance-history','attendance-summary','employee-period','employee-360','attendance-punch-pairs','daily-work','payroll-preview'].map(prefix=>cache.invalidateQueries({queryKey:[prefix]})))
 onClose()
 }})
 return <form className="people-panel form-grid form-grid--two" onSubmit={event=>{
 event.preventDefault()
 const data=new FormData(event.currentTarget)
 save.mutate({employee_id:employee.id,work_date:date,choice,...(choice==='absent'?{notice:data.get('notice')==='yes'}:{}),reason:data.get('reason'),note:data.get('note')})
 }}>
 <h3 className="field--span-2">Add leave · {employee.name} · {rights.companyName}</h3>
 <Field label="Leave date" required><Input required type="date" min={employee.joined_date||undefined} max={localIsoDate()} value={date} onChange={ev=>setDate(ev.target.value)}/></Field>
 <Field label="Attendance choice"><Select value={choice} onChange={ev=>setChoice(ev.target.value)}><option value="absent">Absent · apply attendance policy</option><option value="no_pay">No pay</option></Select></Field>
 {choice==='absent'&&<Field required label="Notice"><Select name="notice" required defaultValue=""><option value="">Choose</option><option value="yes">Reported</option><option value="no">Unreported</option></Select></Field>}
 <Field required label="Reason"><Input name="reason" required maxLength={500}/></Field>
 <Field label="Notes"><Textarea name="note" maxLength={1000}/></Field>
 <p>Only record actual absences. Attendance decides leave and payroll treatment.</p>
 {save.error&&<p role="alert">{save.error.message}</p>}
 <div className="toolbar"><Button variant="secondary" type="button" disabled={save.isPending} onClick={onClose}>Cancel</Button><Button loading={save.isPending}>Record absence</Button></div>
 </form>
}
export function LateRegister({report}:{report:AttendanceSummary}){
 return <>
 <BalanceBar label="Monthly late allowance" entitlement={report.allowance} used={report.used} remaining={report.remaining} unit="min"/>
 <ProfileRows head={['Date','Late','Eligible','Used','Remaining','Deductible']}>
 {report.days.filter(d=>d.choice==='present').map(d=><tr key={d.date}><td>{shortDate(d.date)}</td><td>{formatDuration(d.late)}</td><td>{d.eligible==null?'—':formatDuration(d.eligible)}</td><td>{formatDuration(d.consumed)}</td><td>{formatDuration(d.available)}</td><td>{formatDuration(d.deductible)}</td></tr>)}
 </ProfileRows>
 </>
}
