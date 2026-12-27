begin;

alter table public.attendance_days
  add column manual_ot_minutes integer not null default 0,
  add column employee_ot_rate_snapshot numeric(20,2),
  add constraint valid_manual_ot check (
    manual_ot_minutes = 0 or (choice = 'present' and manual_ot_minutes between -1440 and 1440
      and ot_minutes >= manual_ot_minutes and ot_minutes <= 1440)
  );

-- The effective clock times are stored at minute precision. A scan outside
-- the sync window still needs review, but confirmed work counts in full.
create function private.attendance_auto_ot_minutes(
  arrival timestamp, departure timestamp, starts_at timestamp, ends_at timestamp,
  shift_name text, policy jsonb
) returns integer language sql immutable security invoker set search_path = '' as $$
  with worked as (
    select date_trunc('minute', arrival) as clock_in, date_trunc('minute', departure) as clock_out
  ), overtime as (
    select floor(extract(epoch from (
      greatest(interval '0', least(clock_out, starts_at) - clock_in)
      + greatest(interval '0', clock_out - greatest(clock_in, ends_at))
    )) / 60)::integer as minutes,
    coalesce((policy->>'ot_rounding_minutes')::int, 1) as step
    from worked
  )
  select case when coalesce((policy->>'ot_enabled')::boolean, shift_name = 'day')
      and minutes >= coalesce((policy->>'ot_minimum_minutes')::int, 0)
    then minutes / step * step else 0 end from overtime;
$$;
revoke all on function private.attendance_auto_ot_minutes(timestamp,timestamp,timestamp,timestamp,text,jsonb) from public, anon;
grant execute on function private.attendance_auto_ot_minutes(timestamp,timestamp,timestamp,timestamp,text,jsonb) to authenticated;

-- Keep the original approval, claim locks and revision chain. Older clients
-- omitting the adjustment retain it when correcting a present day.
do $$
declare
  body text := pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
  marker text := 'chosen := payload->>''attendance_choice'';';
  old_ot text := $old$        if not night_shift then
          minutes_ot := greatest(0, floor(extract(epoch from (departure - greatest(arrival,shift_end_at))) / 60));
        end if;$old$;
begin
  if strpos(body,marker)=0 or strpos(body,old_ot)=0
    or strpos(body,'ot_minutes, ot_rate, shift_start, shift_end,')=0
    or strpos(body,'minutes_ot, rate_ot, shift_start_input, shift_end_input,')=0 then
    raise exception 'Attendance insert changed';
  end if;
  body := replace(body,marker,marker || $new$
      if payload ? 'manual_ot_minutes' then
        perform private.assert_permission('attendance.supervise');
        if chosen is distinct from 'present' or jsonb_typeof(payload->'manual_ot_minutes') <> 'number'
          or (payload->>'manual_ot_minutes')::integer not between -1440 and 1440
          or (previous.id is null and (coalesce(settings.mode,'off')='off' or work_day < settings.effective_date)) then
          raise exception using errcode='22023',message='Manual OT requires present attendance and valid minutes';
        end if;
      end if;$new$);
  body := replace(body,old_ot,'');
  body := replace(body,'minutes_ot integer := 0;', '');
  body := replace(body,'ot_minutes, ot_rate, shift_start, shift_end,','manual_ot_minutes, ot_rate, shift_start, shift_end,');
  body := replace(body,'minutes_ot, rate_ot, shift_start_input, shift_end_input,',
    $new$case when chosen='present' then coalesce((payload->>'manual_ot_minutes')::integer,previous.manual_ot_minutes,0)
          else 0 end, rate_ot, shift_start_input, shift_end_input,$new$);
  execute body;
end;
$$;

create or replace function private.apply_attendance_rules() returns trigger language plpgsql set search_path = '' as $$
declare
  policy public.attendance_rules;
  shift_policy jsonb;
  departure timestamp;
  arrival timestamp;
  ends_at timestamp;
  half_at timestamp;
  quote jsonb;
  action text;
  band jsonb;
  auto_minutes integer;
  post_shift_minutes integer;
  band_minutes integer;
  overtime_rate numeric;
  ot_start_offset integer;
  overtime_value numeric;
  start_at timestamp;
  work public.daily_target_entries;
  template jsonb;
  prior public.attendance_days;
begin
  policy := private.attendance_rules_on(new.company_id, new.work_date);
  new.no_pay_rate := policy.no_pay_rate;
  new.eligible_late_minutes := new.late_minutes;
  shift_policy := policy.shift_policies -> new.scheduled_shift;
  select a.* into prior from public.daily_target_entries w join public.attendance_days a on a.daily_work_id=w.replaces_id
    where w.id=new.daily_work_id and a.company_id=new.company_id;
  if prior.template_key is not null and prior.scheduled_shift=new.scheduled_shift then
    new.template_key:=prior.template_key;
    new.template_label:=prior.template_label;
    new.template_policy:=prior.template_policy;
  else
    select r.template_key,policy.shift_templates->r.template_key into new.template_key,template
      from public.employee_shift_roster r where r.company_id=new.company_id and r.employee_id=new.employee_id
        and r.work_date=new.work_date and r.scheduled_shift=new.scheduled_shift;
    new.template_label:=template->>'name';
    new.template_policy:=template->'policy';
  end if;
  shift_policy:=coalesce(new.template_policy,shift_policy);
  if new.choice='present' then
    new.confirmed_departure:=nullif(current_setting('app.confirmed_departure',true),'');
    if prior.target_pending and prior.confirmed_departure is not null and prior.punch_ids=new.punch_ids
      and prior.scheduled_shift=new.scheduled_shift and exists(
        select 1 from public.daily_target_entries old_work join public.daily_target_entries updated
          on updated.in_time=old_work.in_time and updated.out_time=old_work.out_time
        where old_work.id=prior.daily_work_id and updated.id=new.daily_work_id) then
      new.confirmed_departure:=prior.confirmed_departure;
      new.override_deduction:=prior.override_deduction;
    end if;
  end if;
  if new.choice='present' then
    select * into work from public.daily_target_entries where id=new.daily_work_id;
    new.eligible_late_minutes := greatest(0,new.late_minutes-coalesce((shift_policy->>'late_grace_minutes')::int,0));
    start_at := new.work_date + new.shift_start;
    arrival := new.work_date + work.in_time;
    if new.shift_end < new.shift_start and work.in_time <= new.shift_end then
      arrival := arrival + interval '1 day';
    end if;
    departure := arrival::date + work.out_time;
    if departure < arrival then departure := departure + interval '1 day'; end if;
    ends_at := new.work_date + new.shift_end;
    if new.shift_end < new.shift_start then ends_at := ends_at + interval '1 day'; end if;
  end if;
  if new.choice='present' and (shift_policy is not null or new.confirmed_departure is not null) then
    half_at := new.work_date + (shift_policy->>'half_day_cutoff')::time;
    if half_at <= new.work_date + new.shift_start then half_at := half_at + interval '1 day'; end if;
    new.departure_status:=coalesce(new.confirmed_departure,case
      when departure>=ends_at then 'full_day'
      when half_at<ends_at and departure<half_at then 'half_day' else 'early_out' end);
    quote:=private.scan_deduction(shift_policy,start_at,ends_at,departure,new.late_minutes,0,
      (new.basic_snapshot+new.incentive_snapshot)/policy.salary_divisor,policy.rounding_minutes,policy.no_pay_rate,new.departure_status);
    action:=quote->>'action';
    new.departure_pay_action:=action;
    new.departure_deduction:=coalesce((quote->>'departure')::numeric,0);
  end if;
  if new.choice='present' then
    if new.manual_ot_minutes <> 0 and not coalesce((shift_policy->>'ot_enabled')::boolean, new.scheduled_shift='day') then
      raise exception using errcode='22023',message='OT is disabled for this shift';
    end if;
    auto_minutes := private.attendance_auto_ot_minutes(arrival,departure,start_at,ends_at,new.scheduled_shift,shift_policy);
    new.ot_minutes := auto_minutes + new.manual_ot_minutes;
    if new.ot_minutes not between 0 and 1440 then
      raise exception using errcode='22023',message='Final OT must be between 0 and 24 hours';
    end if;

    -- Preserve the employee rate before applying shift rates or blending bands.
    new.employee_ot_rate_snapshot := coalesce(prior.employee_ot_rate_snapshot,new.ot_rate);
    new.ot_rate := coalesce(
      case when shift_policy->>'ot_multiplier' is not null then round(
        (coalesce(new.basic_snapshot,0)+coalesce(new.incentive_snapshot,0))/policy.salary_divisor*(shift_policy->>'ot_multiplier')::numeric,2) end,
      (shift_policy->>'ot_rate')::numeric,new.employee_ot_rate_snapshot);
    overtime_value := new.ot_minutes * new.ot_rate / 60;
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
    new.ot_calculated_amount := round(overtime_value,2);
    if new.ot_minutes>0 and post_shift_minutes>0 and jsonb_array_length(shift_policy->'ot_bands')>0 then
      new.ot_rate := round(new.ot_calculated_amount*60/new.ot_minutes,2);
    end if;
    -- The Daily Work list and separate OT entry workflow read this column.
    update public.daily_target_entries set night_ot_hours=round(new.ot_minutes::numeric/60,2)
      where id=new.daily_work_id and company_id=new.company_id
        and night_ot_hours<>round(new.ot_minutes::numeric/60,2);
  end if;
  new.deductible_minutes := ((new.eligible_late_minutes + policy.rounding_minutes - 1) / policy.rounding_minutes) * policy.rounding_minutes;
  if new.choice = 'present' then
    if new.basic_snapshot > 0 and new.incentive_snapshot is not null then
      new.hourly_rate := (new.basic_snapshot + new.incentive_snapshot) / policy.salary_divisor;
      if action in ('half_pay','no_pay') then new.deductible_minutes := 0; end if;
      new.calculated_deduction := round(new.deductible_minutes * new.hourly_rate / 60, 2) + new.departure_deduction;
      new.outcome := 'present';
    elsif new.confirmed_departure is not null and (action='missing_hours' or new.late_minutes>0) then
      raise exception using errcode='22023',message='Verify employee compensation before approving this deduction';
    elsif new.confirmed_departure is not null then
      new.calculated_deduction:=new.departure_deduction;
    end if;
  elsif new.outcome = 'no_pay' then
    new.calculated_deduction := new.no_pay_rate;
  end if;
  return new;
end;
$$;

-- Keep the source-enriched scan projection and its roster grouping. Only
-- replace the OT expression between the late and departure columns.
do $$
declare
  definition text := pg_get_viewdef('public.attendance_punch_pairs'::regclass,true);
  before_ot text := 'END AS late_minutes,';
  after_ot text := 'END AS ot_minutes,';
  start_pos integer := strpos(definition,before_ot);
  end_pos integer := strpos(definition,after_ot);
begin
  if start_pos=0 or end_pos<=start_pos or strpos(substr(definition,start_pos,end_pos-start_pos),'ot_enabled')=0 then
    raise exception 'Attendance punch projection changed';
  end if;
  definition := left(definition,start_pos+length(before_ot)-1) || $ot$
    case when has_arrival and closed_pair and (status<>'waiting_out' or last_local>=ends_local)
      then private.attendance_auto_ot_minutes(first_local,last_local,work_date+shift_start,ends_local,scheduled_shift,shift_policy)
    end as ot_minutes,$ot$ || substr(definition,end_pos+length(after_ot));
  execute 'create or replace view public.attendance_punch_pairs with (security_invoker=true) as ' || definition;

  definition := rtrim(pg_get_viewdef('public.attendance_register'::regclass),';');
  execute format($view$create or replace view public.attendance_register with (security_invoker=true) as
    select q.*, a.manual_ot_minutes, q.ot_minutes-a.manual_ot_minutes as auto_ot_minutes
    from (%s) q join public.attendance_days a on a.id=q.id and a.company_id=q.company_id$view$,definition);
end;
$$;

commit;
