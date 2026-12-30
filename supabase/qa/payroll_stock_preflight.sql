-- Read-only preflight for an authorized operator with visibility of every owner.
-- Review results before activation. Never overwrite records to clear a discrepancy.
begin read only;
with owned as (
  select item_id, sum(quantity_on_hand) qty, sum(inventory_value) amount
    from public.company_inventory_balances group by item_id
)
select item_id,b.quantity_on_hand physical_qty,o.qty owned_qty,b.inventory_value physical_value,o.amount owned_value
  from public.inventory_balances b full join owned o using(item_id)
 where coalesce(b.quantity_on_hand,0)<>coalesce(o.qty,0)
    or coalesce(b.inventory_value,0)<>coalesce(o.amount,0);

with workers as (
  select w.company_id,w.employee_id,w.conversion_id,w.work_date,w.daily_target_kg,
         private.option_key(w.task) task,w.quantity_kg,c.input_kg
    from public.conversion_workers w join public.conversions c
      on c.company_id=w.company_id and c.id=w.conversion_id and c.status='posted'
), checks as (
  select company_id,employee_id,work_date,'Repeated daily pay' issue
    from workers where daily_target_kg is not null group by 1,2,3 having count(*)>1
  union all
  select company_id,employee_id,work_date,'Repeated task' from workers
    group by 1,2,3,conversion_id,task having count(*)>1
  union all
  select company_id,employee_id,work_date,'Task exceeds batch input'
    from (select *,sum(quantity_kg) over(partition by company_id,conversion_id,task) task_kg from workers) q
    where task_kg>input_kg
  union all
  select w.company_id,w.employee_id,w.work_date,'Review conversion against Daily Work'
    from public.conversion_workers w join public.conversions b on b.company_id=w.company_id and b.id=w.conversion_id
    join public.daily_target_entries d using(employee_id,work_date)
    where d.company_id=w.company_id and b.status='posted' and d.status='posted'
      and (d.is_absent or (d.day_type<>'ot' and not w.id=any(d.production_source_ids)))
  union all
  select company_id,employee_id,work_date,'Pending attendance or OT'
    from public.attendance_register where active and (ot_pending or target_pending or outcome='pending')
  union all
  select company_id,employee_id,work_date,'Unclaimed source in posted month'
    from (
      select company_id,employee_id,work_date from public.employee_open_earnings
      union all select company_id,employee_id,advance_date from public.employee_salary_advance_view where status='posted' and claimed_payroll_id is null
      union all select company_id,employee_id,work_date from public.overtime_work_view where status='posted' and claimed_payroll_id is null
      union all select company_id,employee_id,work_date from public.daily_target_work_view where status='posted' and claimed_payroll_id is null and target_amount>0
    ) q where exists(select from public.payrolls p where p.company_id=q.company_id and p.employee_id=q.employee_id
      and p.salary_month=to_char(q.work_date,'YYYY-MM') and p.status='posted')
)
select distinct c.code,e.employee_no,q.work_date,q.issue from checks q
  join public.companies c on c.id=q.company_id
  join public.employees e on e.company_id=q.company_id and e.id=q.employee_id
 order by 1,2,3,4;
rollback;
