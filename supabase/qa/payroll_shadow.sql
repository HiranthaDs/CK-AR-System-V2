-- Run as a SELECT inside a read-only transaction on disposable, authorized data.
-- No grants, persistent objects, verification tickets, mutations or posting RPCs.
-- Recalculate claim-backed components. Other approved inputs are carried forward
-- explicitly so that the comparison never claims independent policy coverage.
with scope as (
  select * from public.payrolls where status='posted'
), lines as (
  select p.company_id,p.id,d.line_kind,coalesce(d.earning_type,d.line_kind) component,
    sum(d.amount) actual, bool_and(d.quantity is not null and d.rate is not null) priced,
    sum(case when d.quantity is not null and d.rate is not null and d.line_kind in ('daily_wage','conversion_piecework','manual_piecework')
      then round(d.quantity*d.rate,2)
      when d.line_kind='earning' and d.earning_type='monthly_salary'
      and d.quantity is not null and d.rate is not null then round(d.quantity*d.rate,2)
      else d.amount end) basis
  from scope p join public.payroll_details d on d.company_id=p.company_id and d.payroll_id=p.id and d.is_active
  group by 1,2,3,4
), attendance as (
  select p.company_id,p.id,a.outcome,a.deduction,a.overtime_amount,a.ot_target_amount,a.extra_allowance
  from scope p join public.payroll_attendance_claims c
    on c.company_id=p.company_id and c.payroll_id=p.id and c.released_at is null
  join public.attendance_register a on a.company_id=p.company_id and a.employee_id=p.employee_id and a.id=c.attendance_id
), sources as (
  select a.company_id,a.id,v.component,v.amount from attendance a
  cross join lateral (values
    ('attendance_late',case when outcome='present' then deduction end),
    ('attendance_no_pay',case when outcome='no_pay' then deduction end),
    ('attendance_overtime',overtime_amount),('attendance_ot_target',ot_target_amount),
    ('daily_allowance',extra_allowance)
  ) v(component,amount)
  union all
  select p.company_id,p.id,'salary_advance',s.amount from scope p
  join public.payroll_salary_advance_claims c on c.company_id=p.company_id and c.payroll_id=p.id and c.is_active
  join public.employee_salary_advances s on s.company_id=p.company_id and s.employee_id=p.employee_id and s.id=c.salary_advance_id
  union all
  select p.company_id,p.id,'daily_target_incentive',
    round(round(d.hourly_target*d.target_hours,2)*d.target_percent/100,2)-d.production_cover
  from scope p join public.payroll_daily_target_claims c on c.company_id=p.company_id and c.payroll_id=p.id and c.is_active
  join public.daily_target_entries d on d.company_id=p.company_id and d.employee_id=p.employee_id and d.id=c.daily_target_id
  union all
  select p.company_id,p.id,v.component,v.amount from scope p
  join public.payroll_overtime_claims c on c.company_id=p.company_id and c.payroll_id=p.id and c.is_active
  join public.overtime_entries o on o.company_id=p.company_id and o.employee_id=p.employee_id and o.id=c.overtime_id
  cross join lateral (values ('overtime',o.amount),('overtime_target_allowance',o.target_amount)) v(component,amount)
), claims as (
  select company_id,id,component,case when component in
    ('attendance_late','attendance_no_pay','salary_advance') then 'deduction' else 'earning' end line_kind,
    sum(amount) amount from sources group by 1,2,3,4
), classified as (
  select company_id,id,component,line_kind kind,coalesce(actual,0) actual,basis,amount,
    case when priced and line_kind in ('daily_wage','conversion_piecework','manual_piecework') then 'work quantity and rate'
      when priced and line_kind='earning' and component='monthly_salary' then 'salary line'
      when line_kind='deduction' and component in ('attendance_late','attendance_no_pay','salary_advance') then 'claim'
      when line_kind='earning' and component in ('daily_allowance','attendance_overtime',
        'attendance_ot_target','daily_target_incentive','overtime','overtime_target_allowance') then 'claim'
      else 'carried input' end method
  from lines full join claims using(company_id,id,component,line_kind)
), comparison as (
  select company_id,id,component,kind,actual,method,
    case when method='claim' then coalesce(amount,0) else basis end candidate
  from classified
), sums as (
  select company_id,id,
    coalesce(sum(candidate) filter(where kind not in ('deduction','employer_contribution')),0) gross,
    coalesce(sum(candidate) filter(where kind='deduction'),0) deductions,
    coalesce(sum(candidate) filter(where kind='employer_contribution'),0) contributions
  from comparison group by 1,2
), checks as (
  select company_id,id,component,actual,candidate,method from comparison
  union all
  select p.company_id,p.id,v.component,v.actual,v.candidate,'total'
  from scope p left join sums s using(company_id,id)
  cross join lateral (values ('gross',p.gross_pay,s.gross),('deductions',p.deductions_total,s.deductions),
    ('contributions',p.employer_contributions,s.contributions),('net',p.net_pay,s.gross-s.deductions)) v(component,actual,candidate)
)
select company_id,id,component,method,actual,candidate,candidate-actual as delta,
  case when candidate is distinct from actual then 'investigate' when method='carried input' then 'not independently verified'
    else 'match' end result from checks order by company_id,id,component;
