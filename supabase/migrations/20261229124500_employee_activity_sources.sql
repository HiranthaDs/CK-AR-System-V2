begin;
-- Minimal source references. No journal amounts, costing, payroll rates, or attendance pay.
create view public.employee_production_activity with(security_invoker=true) as
select p.company_id,p.operator_employee_id employee_id,p.production_date work_date,
       'production:'||p.id as id,p.reference_no,'Production'::text activity,p.status::text status,
       p.output_quantity quantity,'pieces'::text unit
  from public.production_runs p
union all
select c.company_id,cw.employee_id,cw.work_date,'conversion:'||cw.id,c.reference_no,
       'Conversion · '||cw.task,c.status::text,cw.quantity_kg,'kg'
  from public.conversion_workers cw join public.conversions c on c.id=cw.conversion_id and c.company_id=cw.company_id;
grant select on public.employee_production_activity to authenticated;
-- Project only the employment fields actually captured in an employee update.
create view public.employee_role_changes with(security_invoker=true) as
select l.id,l.company_id,l.entity_id as employee_id,l.occurred_at,
  l.before_data->>'status' previous_status,l.after_data->>'status' new_status,
  l.before_data->>'job_role' previous_role,l.after_data->>'job_role' new_role,
  l.before_data->>'department' previous_department,l.after_data->>'department' new_department,
  l.before_data->>'employment_type' previous_type,l.after_data->>'employment_type' new_type
from public.audit_log l
where l.entity_table='employees' and l.before_data is not null and l.after_data is not null and
  (l.before_data->>'status',l.before_data->>'job_role',l.before_data->>'department',l.before_data->>'employment_type')
  is distinct from
  (l.after_data->>'status',l.after_data->>'job_role',l.after_data->>'department',l.after_data->>'employment_type');
grant select on public.employee_role_changes to authenticated;
commit;
