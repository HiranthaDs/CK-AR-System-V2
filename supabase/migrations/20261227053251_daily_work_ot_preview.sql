begin;

-- Resolve the rate once per employee, date and shift. The browser can then
-- preview clock edits without receiving the employee's salary or pay history.
create function public.erp_daily_work_ot_rate(
  p_company_id uuid, p_employee_id uuid, p_work_date date, p_shift text, p_work_id uuid default null
) returns jsonb language sql stable security invoker set search_path=''
begin atomic
  with context as (
    select a.employee_ot_rate_snapshot,a.ot_hourly_basis,
      (a.ot_rate>0 and a.ot_hourly_basis is not null and a.employee_ot_rate_snapshot is not null) as use_snapshot,
      case when a.id is not null or (c.mode<>'off' and c.effective_date<=p_work_date) then
        coalesce(case when a.scheduled_shift=p_shift and a.template_key is not null
          then a.template_policy else rules.shift_templates->r.template_key->'policy' end,
          rules.shift_policies->p_shift)
      end as policy
    from public.employees e
    left join public.attendance_days a on a.company_id=e.company_id and a.employee_id=e.id
      and a.work_date=p_work_date and a.daily_work_id=p_work_id and a.active
    left join public.company_attendance_settings c on c.company_id=e.company_id
    left join public.employee_shift_roster r on r.company_id=e.company_id and r.employee_id=e.id
      and r.work_date=p_work_date and r.scheduled_shift=p_shift
    left join lateral (
      select shift_templates,shift_policies from public.attendance_rules
        where company_id=e.company_id and effective_date<=p_work_date order by effective_date desc limit 1
    ) rules on true
    where e.company_id=p_company_id and e.id=p_employee_id and p_shift in ('day','night')
      and private.has_company_any_permission(p_company_id,
        array['attendance.supervise','payroll.read','employees.manage','system.admin'])
  ), pricing as (
    select case when use_snapshot then employee_ot_rate_snapshot else terms.fixed_rate end as fixed,
      case when use_snapshot then ot_hourly_basis else terms.hourly_basis end as basis, policy
    from context left join private.ot_pay_basis(p_company_id,p_employee_id,p_work_date) terms on true
  )
  select jsonb_build_object(
    'rate',coalesce(nullif(fixed,0),nullif((policy->>'ot_rate')::numeric,0),
      round(basis*coalesce((policy->>'ot_multiplier')::numeric,1.5),2),0),
    'bands',case when fixed>0 then '[]'::jsonb else coalesce(policy->'ot_bands','[]') end
  ) from pricing;
end;
revoke all on function public.erp_daily_work_ot_rate(uuid,uuid,date,text,uuid) from public,anon;
grant execute on function public.erp_daily_work_ot_rate(uuid,uuid,date,text,uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
