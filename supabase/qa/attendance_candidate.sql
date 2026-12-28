-- Isolated committed 008 only. Each company has one complete monthly salary
-- fixture. Source selection uses no payroll IDs, details, totals or claims.
begin read only;
with source as (
  select e.company_id,e.id employee_id,to_char(a.work_date,'YYYY-MM') period,
    e.monthly_rate salary,
    round((e.monthly_rate+e.monthly_incentive)*a.deductible_minutes/(60*r.salary_divisor),2) late,
    case when a.ot_approved then round(a.ot_minutes*e.ot_rate/60,2) else 0 end overtime,
    (select sum(v.amount) from public.employee_salary_advances v
      where v.employee_id=e.id and v.company_id=e.company_id and v.status='posted'
        and to_char(v.advance_date,'YYYY-MM')=to_char(a.work_date,'YYYY-MM')) advance
  from public.employees e
  join public.attendance_register a on a.employee_id=e.id and a.company_id=e.company_id and a.active
  cross join lateral (select salary_divisor from public.attendance_rules
    where company_id=e.company_id and effective_date<=a.work_date order by effective_date desc limit 1) r
  where e.name='Payroll test employee' and a.outcome='present' and a.ot_reviewed
), candidate as (
  select *,salary+overtime gross,late+advance deductions from source
)
select c.code,x.period,x.salary,x.late,x.overtime,x.advance,x.gross,x.deductions,
  x.gross-x.deductions net,
  (x.salary,x.late,x.overtime,x.advance,x.gross,x.deductions,x.gross-x.deductions)
    is not distinct from (60000,87.50,0,5000,60000,5087.50,54912.50) fixture_match,
  (x.gross,x.deductions,x.gross-x.deductions)
    is not distinct from (p.gross_pay,p.deductions_total,p.net_pay) posted_match
from candidate x join public.companies c on c.id=x.company_id
left join public.payrolls p on p.company_id=x.company_id and p.employee_id=x.employee_id
  and p.salary_month=x.period and p.status='posted'
order by c.code;
rollback;
