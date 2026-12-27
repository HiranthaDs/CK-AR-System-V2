begin;

-- An explicit template rate replaces the legacy rate selection for this roster only.
create function private.template_ot_rate(fixed numeric, basis numeric, policy jsonb)
returns numeric language sql immutable set search_path='' as $$
  select case when policy->'special_ot' is not null then
    round((case policy#>>'{special_ot,basis}'
      when 'basic' then coalesce(basis,0)
      else coalesce(nullif(fixed,0),round(basis*1.5,2),0) end)
      * (policy#>>'{special_ot,factor}')::numeric,2)
  else coalesce(nullif(fixed,0),nullif((policy->>'ot_rate')::numeric,0),
    round(basis*coalesce((policy->>'ot_multiplier')::numeric,1.5),2),0) end;
$$;
revoke all on function private.template_ot_rate(numeric,numeric,jsonb) from public,anon;
grant execute on function private.template_ot_rate(numeric,numeric,jsonb) to authenticated;

create function private.validate_template_ot() returns trigger language plpgsql set search_path='' as $$
declare t jsonb; special jsonb;
begin
  for t in select value from jsonb_each(new.shift_templates) loop
    special:=t#>'{policy,special_ot}';
    if special is not null and not coalesce(
      special->>'mode' in ('full','half') and special->>'basis' in ('employee','basic')
      and special->>'factor' in ('1','1.5','2','3') and special->>'target' in ('1','2')
      and (special->>'mode'<>'half' or t->>'shift'='day')
      and t#>>'{policy,ot_enabled}'='true'
      and jsonb_array_length(coalesce(t#>'{policy,ot_bands}','[]'))=0
      and t#>>'{policy,ot_rate}' is null and t#>>'{policy,ot_multiplier}' is null,false)
    then raise exception using errcode='22023',message='Check the template OT rate and shift type'; end if;
  end loop;
  return new;
end $$;
revoke all on function private.validate_template_ot() from public,anon,authenticated;
create trigger validate_template_ot before insert or update of shift_templates on public.attendance_rules
  for each row execute function private.validate_template_ot();
create or replace function public.erp_daily_work_ot_rate(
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
    'rate',private.template_ot_rate(fixed,basis,policy),
    'bands',case when fixed>0 or policy ? 'special_ot' then '[]'::jsonb else coalesce(policy->'ot_bands','[]') end
  ) from pricing;
end;
revoke all on function public.erp_daily_work_ot_rate(uuid,uuid,date,text,uuid) from public,anon;
grant execute on function public.erp_daily_work_ot_rate(uuid,uuid,date,text,uuid) to authenticated;

-- The captured policy on attendance takes precedence on corrections.
do $$
declare
  body text;
  pos integer;
begin
  body:=pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,'    selected_punches := case when chosen', $patch$
    if chosen='present' and payload->>'day_type' is distinct from 'covering' and coalesce(
      case when previous.scheduled_shift=case when night_shift then 'night' else 'day' end
        then previous.template_policy#>>'{special_ot,mode}' end,
      (select (private.attendance_rules_on(company,work_day)).shift_templates->r.template_key#>>'{policy,special_ot,mode}'
        from public.employee_shift_roster r where r.company_id=company and r.employee_id=employee.id
          and r.work_date=work_day and r.scheduled_shift=case when night_shift then 'night' else 'day' end)
    )='full' then
      payload:=payload||'{"day_type":"ot","target_hours":0,"target_percent":0}'::jsonb;
    end if;
    selected_punches := case when chosen$patch$);
  if strpos(body,'{policy,special_ot,mode}')=0 then raise exception 'Daily Work dispatcher changed'; end if;
  execute body;

  body:=pg_get_functiondef('private.apply_attendance_rules()'::regprocedure);
  pos:=strpos(body,'new.ot_rate := coalesce(');
  if pos=0 or strpos(body,'overtime_value := new.ot_minutes')<=pos then raise exception 'OT pricing changed'; end if;
  body:=left(body,pos-1)||$patch$
    new.ot_rate:=private.template_ot_rate(new.employee_ot_rate_snapshot,new.ot_hourly_basis,shift_policy);
    $patch$||substr(body,strpos(body,'overtime_value := new.ot_minutes'));
  execute body;

  -- Apply the target multiplier only to OT, including the separate OT entry path.
  body:=rtrim(pg_get_viewdef('public.attendance_register'::regclass,true),';');
  body:=replace(body,'w.hourly_target * q.ot_minutes', $patch$
    w.hourly_target * coalesce((q.template_policy#>>'{special_ot,target}')::int,1) * q.ot_minutes$patch$);
  if strpos(body,'special_ot,target')=0 then raise exception 'Attendance target changed'; end if;
  execute 'create or replace view public.attendance_register with (security_invoker=true) as '||body;

  body:=rtrim(pg_get_viewdef('public.daily_target_work_view'::regclass,true),';');
  execute format($view$create or replace view public.daily_target_work_view with (security_invoker=true) as
    select w.*,w.hourly_target*coalesce((a.template_policy#>>'{special_ot,target}')::int,1) as ot_target_rate
    from (%s) w left join public.attendance_days a on a.company_id=w.company_id and a.id=w.attendance_day_id$view$,body);

  body:=pg_get_functiondef('private.perform_operation_before_product_quotations(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,'select w.ot_pay_rate,w.ot_pay_amount,w.hourly_target','select w.ot_pay_rate,w.ot_pay_amount,w.ot_target_rate');
  if strpos(body,'w.ot_target_rate')=0 then raise exception 'OT entry calculation changed'; end if;
  execute body;

  -- Half OT templates use shift end as the cutoff. Keep the earlier Saturday cutoff.
  body:=rtrim(pg_get_viewdef('public.attendance_punch_pairs'::regclass,true),';');
  body:=replace(body,'EXTRACT(isodow FROM summarized.work_date) = 7::numeric',
    $s$summarized.shift_policy#>>'{special_ot,mode}'='full' or EXTRACT(isodow FROM summarized.work_date) = 7::numeric$s$);
  body:=replace(body,'WHEN d.scheduled_half THEN', $s$
    when d.scheduled_shift='day' and extract(isodow from d.work_date)=6
      and policy.shift_templates->assignment.template_key#>>'{policy,special_ot,mode}'='half'
      then least(d.shift_end,(select saturday_end from public.company_shift_settings where company_id=d.company_id))
    WHEN d.scheduled_half THEN$s$);
  if strpos(body,'summarized.shift_policy#>>')=0 or strpos(body,'least(d.shift_end')=0 then raise exception 'Scan projection changed'; end if;
  execute 'create or replace view public.attendance_punch_pairs with (security_invoker=true) as '||body;

  body:=rtrim(pg_get_viewdef('public.attendance_history'::regclass,true),';');
  body:=replace(body,'EXTRACT(isodow FROM pair.work_date) = 7::numeric',
    $s$terms.rules#>>'{special_ot,mode}'='full' or EXTRACT(isodow FROM pair.work_date) = 7::numeric$s$);
  if strpos(body,'terms.rules#>>')=0 then raise exception 'Scan quote changed'; end if;
  execute 'create or replace view public.attendance_history with (security_invoker=true) as '||body;
end $$;
notify pgrst,'reload schema';
commit;
