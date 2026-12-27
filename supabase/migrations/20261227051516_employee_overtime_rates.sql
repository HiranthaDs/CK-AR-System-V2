begin;

alter table public.attendance_days add column ot_hourly_basis numeric;

-- Retain dated salary terms on corrections, including a zero employee rate.
-- A hybrid profile uses the monthly salary first. Incentives are separate.
create function private.ot_pay_basis(company uuid, staff uuid, work_day date)
returns table(fixed_rate numeric, hourly_basis numeric)
language sql stable security invoker set search_path='' as $$
  with terms as (
    select pay_model, ot_rate, monthly_rate, daily_rate, standard_hours_per_day
    from (
      select h.pay_model,h.ot_rate,h.monthly_rate,h.daily_rate,h.standard_hours_per_day,
        h.effective_from,h.changed_at
      from public.employee_compensation_history h
      where h.company_id=company and h.employee_id=staff and h.effective_from<=work_day
      union all
      select e.pay_model,e.ot_rate,e.monthly_rate,e.daily_rate,e.standard_hours_per_day,
        e.pay_effective_from,null
      from public.employees e
      where e.company_id=company and e.id=staff and e.pay_effective_from<=work_day
    ) dated
    order by effective_from desc,changed_at desc nulls last limit 1
  )
  select ot_rate, case
    when pay_model in ('monthly','hybrid') and monthly_rate>0
      then monthly_rate / coalesce((select salary_divisor from public.attendance_rules
        where company_id=company and effective_date<=work_day order by effective_date desc limit 1),200)
    when pay_model in ('daily','hybrid') and daily_rate>0
      then daily_rate / coalesce(nullif(standard_hours_per_day,0),8)
    else 0 end
  from terms;
$$;
revoke all on function private.ot_pay_basis(uuid,uuid,date) from public,anon;
grant execute on function private.ot_pay_basis(uuid,uuid,date) to authenticated;

-- Replace only the pricing section of the existing shift and deduction trigger.
do $$
declare
  body text := pg_get_functiondef('private.apply_attendance_rules()'::regprocedure);
  start_pos integer := strpos(body,'    -- Preserve the employee rate');
  end_pos integer := strpos(body,'    -- The Daily Work list');
  definition text;
begin
  if start_pos=0 or end_pos<=start_pos then raise exception 'Attendance OT pricing changed'; end if;
  execute left(body,start_pos-1) || $rates$
    if prior.ot_rate>0 and prior.ot_hourly_basis is not null and prior.employee_ot_rate_snapshot is not null then
      new.employee_ot_rate_snapshot := prior.employee_ot_rate_snapshot;
      new.ot_hourly_basis := prior.ot_hourly_basis;
    else
      select fixed_rate,hourly_basis into new.employee_ot_rate_snapshot,new.ot_hourly_basis
        from private.ot_pay_basis(new.company_id,new.employee_id,new.work_date);
    end if;
    new.ot_rate := coalesce(
      nullif(new.employee_ot_rate_snapshot,0),
      nullif((shift_policy->>'ot_rate')::numeric,0),
      round(new.ot_hourly_basis * coalesce((shift_policy->>'ot_multiplier')::numeric,1.5),2),0);
    overtime_value := new.ot_minutes * new.ot_rate / 60;
    if coalesce(new.employee_ot_rate_snapshot,0)=0 then
      -- Bands are offsets after shift end. Early and added minutes use the
      -- base rate. Deductions remove the last paid minutes first.
      post_shift_minutes := greatest(0,least(auto_minutes,
        floor(extract(epoch from departure-greatest(arrival,ends_at))/60)::int)
          + least(0,new.manual_ot_minutes));
      ot_start_offset := greatest(0,floor(extract(epoch from arrival-ends_at)/60));
      for band in select value from jsonb_array_elements(coalesce(shift_policy->'ot_bands','[]')) loop
        band_minutes := greatest(0,least(ot_start_offset+post_shift_minutes,(band->>'to_minute')::int)-greatest(ot_start_offset,(band->>'from_minute')::int));
        overtime_rate := (band->>'hourly_rate')::numeric;
        overtime_value := overtime_value+band_minutes*(overtime_rate-new.ot_rate)/60;
      end loop;
    end if;
    new.ot_calculated_amount := round(overtime_value,2);
    if new.ot_minutes>0 and post_shift_minutes>0 and jsonb_array_length(shift_policy->'ot_bands')>0 then
      new.ot_rate := round(new.ot_calculated_amount*60/new.ot_minutes,2);
    end if;
$rates$ || substr(body,end_pos);

  definition := rtrim(pg_get_viewdef('public.attendance_register'::regclass),';');
  execute format($view$create or replace view public.attendance_register with (security_invoker=true) as
    select q.*, a.ot_calculated_amount
    from (%s) q join public.attendance_days a on a.id=q.id and a.company_id=q.company_id$view$,definition);
end;
$$;

create or replace view public.daily_target_work_view
with (security_invoker = true)
as
select
  dt.id,
  dt.reference_no,
  dt.employee_id,
  e.employee_no,
  e.name as employee_name,
  dt.work_date,
  dt.target_hours,
  dt.hourly_target,
  dt.daily_target,
  dt.target_percent,
  dt.target_amount,
  dt.is_absent,
  dt.in_time,
  dt.out_time,
  dt.total_hours,
  dt.day_hours,
  coalesce(round(attendance.ot_minutes::numeric/60,2),dt.night_ot_hours)::numeric(6,2) as night_ot_hours,
  dt.activity,
  dt.notes,
  dt.revision,
  dt.status,
  dt.replaces_id,
  dt.created_at,
  dt.updated_at,
  c.payroll_id as claimed_payroll_id,
  c.payroll_reference_no as claimed_payroll_reference,
  dt.company_id,
  coalesce(attendance.late_minutes > 0, (
    not dt.is_absent
    and dt.in_time is not null
    and dt.in_time > css.day_start
  )) as is_late,
  attendance.id as attendance_day_id, attendance.outcome as attendance_outcome,
  attendance.claimed_payroll_id as attendance_claimed_payroll_id, attendance.target_pending,
  case when attendance.ot_minutes>0 then attendance.ot_rate
    when attendance.id is null and dt.night_ot_hours>0 then
      (select coalesce(nullif(legacy.fixed_rate,0),round(legacy.hourly_basis*1.5,2),0)
        from private.ot_pay_basis(dt.company_id,dt.employee_id,dt.work_date) legacy)
    end as ot_pay_rate,
  coalesce(attendance.ot_calculated_amount,round(attendance.ot_minutes*attendance.ot_rate/60,2)) as ot_pay_amount
from public.daily_target_entries dt
join public.employees e
  on e.id = dt.employee_id and e.company_id = dt.company_id
join public.company_shift_settings css
  on css.company_id = dt.company_id
left join lateral (
  select pdtc.payroll_id, pdtc.payroll_reference_no
  from public.payroll_daily_target_claims pdtc
  where pdtc.company_id = dt.company_id
    and pdtc.daily_target_id = dt.id
    and pdtc.is_active
  order by pdtc.claimed_at desc, pdtc.id desc
  limit 1
) c on true
left join public.attendance_register attendance on attendance.daily_work_id=dt.id and attendance.company_id=dt.company_id and attendance.active;

-- The original OT register stores two-decimal hours. Keep exact minute and
-- band amounts from attendance instead of multiplying rounded hours again.
alter table public.overtime_entries add column attendance_amount numeric(20,2)
  check (attendance_amount >= 0);
alter table public.overtime_entries alter column amount set expression as
  (coalesce(attendance_amount,round(hours*rate,2)));

-- Retain the existing revision, reversal, company and payroll claim checks.
do $$
declare
  body text := pg_get_functiondef('private.perform_operation_before_product_quotations(text,jsonb,uuid)'::regprocedure);
  start_pos integer := strpos(body,'select e.ot_rate, e.monthly_incentive');
  end_pos integer := strpos(body,'v_payload := pg_catalog.jsonb_set(
      v_payload, ''{rate}''');
  old_target text := 'set target_rate = pg_catalog.round(v_monthly_incentive / 200, 2),';
  old_overlap text := 'least(v_out_ts, v_night_end_ts) - greatest(v_in_ts, v_night_start_ts)';
  incentive_guard text := $old$      if v_monthly_incentive <= 0 then
        raise exception using errcode = '22023', message = 'Set a Monthly Incentive for this employee first';
      end if;$old$;
begin
  if start_pos=0 or end_pos<=start_pos or strpos(body,old_target)=0 then
    raise exception 'Overtime entry calculation changed';
  end if;
  body := left(body,start_pos-1) || $new$-- The employee row is locked by the outer attendance dispatcher.
    -- One OT entry already represents the full day, including adjustments.
    if exists (select 1 from public.overtime_entries o
        where o.company_id=v_company_id and o.employee_id=v_target_id and o.work_date=v_date
          and o.status='posted' and o.id is distinct from (v_payload->>'id')::uuid) then
      raise exception using errcode='23505',message='OT is already recorded for this day. Edit the existing OT entry.';
    end if;
    select w.ot_pay_rate,w.ot_pay_amount,w.hourly_target
      into v_ot_rate,v_ot_amount,v_hourly_target
      from public.daily_target_work_view w
      where w.company_id=v_company_id and w.employee_id=v_target_id and w.work_date=v_date
        and w.status='posted' and not w.is_absent;
    if not found or coalesce(v_ot_rate,0)<=0 then
      raise exception using errcode='22023',message='Set an OT rate or applicable salary for the work date';
    end if;
    $new$ || substr(body,end_pos);
  body := replace(body,'v_ot_rate numeric(20,2);','v_ot_rate numeric(20,2);
  v_ot_amount numeric(20,2);');
  execute replace(body,old_target,'set target_rate = v_hourly_target, attendance_amount = v_ot_amount,');

  body := pg_get_functiondef('private.perform_operation_before_attendance(text,jsonb,uuid)'::regprocedure);
  -- Some deployments wrap the original Daily Work implementation for employee numbering.
  if strpos(body,'private.perform_operation_before_company_numbers(')>0 then
    body := pg_get_functiondef('private.perform_before_rs9n(text,jsonb,uuid)'::regprocedure);
  end if;
  if strpos(body,incentive_guard)=0 then raise exception 'Legacy incentive validation changed'; end if;
  body := replace(body,incentive_guard,'');
  -- Attendance-off dates still use the two contiguous company shift windows.
  -- Also count work before day start in the previous night's window.
  if strpos(body,old_overlap)=0 then raise exception 'Legacy shift calculation changed'; end if;
  body := replace(body,old_overlap,$overlap$greatest(interval '0', least(v_out_ts,v_night_end_ts) - greatest(v_in_ts,v_night_start_ts))
          + greatest(interval '0', least(v_out_ts,v_night_end_ts-interval '1 day')
            - greatest(v_in_ts,v_night_start_ts-interval '1 day'))$overlap$);
  body := replace(body,'into v_in_time, v_out_time, v_is_absent, v_night_ot_hours
    from public.daily_target_entries dt','into v_in_time, v_out_time, v_is_absent, v_night_ot_hours
    from public.daily_target_work_view dt');
  execute replace(body,'No OT hours exist after the configured Day Shift End Time','Daily Work has zero OT hours for this date');
end;
$$;

notify pgrst, 'reload schema';
commit;
