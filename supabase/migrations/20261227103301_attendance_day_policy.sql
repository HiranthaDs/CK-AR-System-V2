begin;
alter table public.company_shift_settings
  add column ot_holidays date[] not null default '{}',
  add column weekday_cover_hours integer not null default 8 check (weekday_cover_hours between 1 and 8),
  add column saturday_cover_hours integer not null default 5 check (saturday_cover_hours between 1 and 8);
alter table public.daily_target_entries add column regular_end time,
  add column allowance_items jsonb not null default '[]';
alter table public.overtime_entries add column exact_target numeric(20,2);
alter table public.overtime_entries alter column target_amount set expression as
  (coalesce(exact_target,round(target_rate*target_percent,2)));
alter table public.attendance_review_events add column before_ot_minutes integer, add column after_ot_minutes integer;

-- Snapshot the cutoff used on this date so later settings edits don't reprice an OT adjustment.
create function private.validate_work_day() returns trigger language plpgsql set search_path='' as $$
declare
  settings public.company_shift_settings;
  holiday boolean;
  duration integer;
begin
  if new.allowance_items <> '[]' then
    if jsonb_array_length(new.allowance_items)>20 or exists (
      select 1 from jsonb_array_elements(new.allowance_items) i where nullif(trim(i->>'description'),'') is null
        or coalesce((i->>'amount')::numeric,0)<=0 or (i->>'amount')::numeric<>round((i->>'amount')::numeric,2)
    ) or new.extra_allowance is distinct from (select sum((i->>'amount')::numeric) from jsonb_array_elements(new.allowance_items) i)
    then raise exception 'Check daily allowance descriptions and amounts'; end if;
  end if;
  if new.day_type is null then return new; end if;
  select * into strict settings from public.company_shift_settings where company_id=new.company_id;
  holiday := extract(isodow from new.work_date)=7 or new.work_date=any(settings.ot_holidays);
  if holiday and new.day_type='normal' then raise exception 'Select OT or covering for Sundays and holidays'; end if;
  if new.day_type='covering' then
    if not holiday or new.leave_date=any(settings.ot_holidays) then
      raise exception 'Cover a regular working date on a Sunday or configured holiday';
    end if;
    duration:=case when new.covering_type='saturday' then settings.saturday_cover_hours else settings.weekday_cover_hours end;
    if new.day_hours<duration then raise exception 'Incomplete covering shift. Review attendance before linking leave'; end if;
  end if;
  return new;
end $$;
revoke all on function private.validate_work_day() from public,anon,authenticated;
create trigger validate_work_day before insert on public.daily_target_entries for each row execute function private.validate_work_day();

-- Use the same dispatcher for confirmed scans, auto-prepared punches and manual Daily Work.
do $$
declare
  body text;
begin
  body:=pg_get_functiondef('private.perform_operation_before_attendance(text,jsonb,uuid)'::regprocedure);
  -- Older installations use a numbering wrapper. The previous migration
  -- patched the wrapper instead of the actual shift settings writer there.
  if strpos(body,'private.perform_operation_before_company_numbers(')>0 then
    body:=pg_get_functiondef('private.perform_before_rs9n(text,jsonb,uuid)'::regprocedure);
    body:=replace(body,'night_start, night_end, updated_by','night_start, night_end, saturday_end, updated_by');
    body:=replace(body,'v_night_start, v_night_end, p_actor',
      $shift$v_night_start, v_night_end, coalesce((v_payload->>'saturday_end')::time,'13:00'), p_actor$shift$);
    body:=replace(body,'night_end = excluded.night_end,','night_end = excluded.night_end, saturday_end=excluded.saturday_end,');
  end if;
  body:=replace(body,'saturday_end, updated_by','saturday_end, ot_holidays,weekday_cover_hours,saturday_cover_hours,updated_by');
  body:=replace(body,$s$coalesce((v_payload->>'saturday_end')::time,'13:00'), p_actor$s$,$s$
    coalesce((v_payload->>'saturday_end')::time,'13:00'),
    array(select jsonb_array_elements_text(v_payload->'ot_holidays')::date),
    coalesce((v_payload->>'weekday_cover_hours')::int,8),coalesce((v_payload->>'saturday_cover_hours')::int,5),p_actor$s$);
  body:=replace(body,'saturday_end=excluded.saturday_end,',$s$
    saturday_end=case when v_payload ? 'saturday_end' then excluded.saturday_end else company_shift_settings.saturday_end end,
    ot_holidays=case when v_payload ? 'ot_holidays' then excluded.ot_holidays else company_shift_settings.ot_holidays end,
    weekday_cover_hours=coalesce((v_payload->>'weekday_cover_hours')::int,company_shift_settings.weekday_cover_hours),
    saturday_cover_hours=coalesce((v_payload->>'saturday_cover_hours')::int,company_shift_settings.saturday_cover_hours),$s$);
  if strpos(body,'excluded.ot_holidays')=0 or strpos(body,'jsonb_array_elements_text(v_payload->''ot_holidays'')')=0 then raise exception 'Shift settings changed'; end if;
  execute body;

  body:=pg_get_functiondef('private.save_attendance_daily_work_before_punch_window(jsonb,uuid,time,time,boolean)'::regprocedure);
  body:=replace(body,'v_day_end:=v_day_start+case when v_payload->>''covering_type''=''saturday'' then interval ''5 hours'' else interval ''8 hours'' end;',
    $s$select v_day_start+make_interval(hours=>case when v_payload->>'covering_type'='saturday' then saturday_cover_hours else weekday_cover_hours end)
      into v_day_end from public.company_shift_settings where company_id=v_company_id;$s$);
  body:=replace(body,'select saturday_end into v_day_end','select least(saturday_end,v_day_end) into v_day_end');
  body:=replace(body,'leave_date,extra_allowance,allowance_note','leave_date,extra_allowance,allowance_note,regular_end,allowance_items');
  body:=replace(body,$s$v_payload->>'allowance_note'$s$,$s$v_payload->>'allowance_note',v_day_end,coalesce(v_payload->'allowance_items','[]')$s$);
  if strpos(body,'make_interval')=0 or strpos(body,'regular_end')=0 then raise exception 'Daily work cutoff changed'; end if;
  execute body;

  body:=pg_get_functiondef('private.perform_operation_before_product_quotations(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,'attendance_amount = v_ot_amount,',$s$attendance_amount = v_ot_amount,
    exact_target=(select round(v_hourly_target*a.ot_minutes/60,2) from public.attendance_days a
      where a.active and a.company_id=v_company_id and a.employee_id=v_target_id and a.work_date=v_date),$s$);
  if strpos(body,'exact_target=')=0 then raise exception 'OT entry calculation changed'; end if;
  execute body;

  body:=pg_get_functiondef('private.apply_attendance_rules()'::regprocedure);
  body:=replace(body,'if new.choice=''present'' and work.day_type is distinct from ''ot''',$s$
    if work.regular_end is not null and new.scheduled_shift='day' then ends_at:=new.work_date+work.regular_end; end if;
    if new.choice='present' and work.day_type is distinct from 'ot'$s$);
  body:=replace(body,'if new.manual_ot_minutes <> 0 and not','if new.manual_ot_minutes <> 0 and work.day_type is distinct from ''ot'' and not');
  body:=replace(body,'new.ot_minutes := auto_minutes + new.manual_ot_minutes;', $s$
    if tg_op='UPDATE' then
      auto_minutes:=old.ot_minutes-old.manual_ot_minutes;
      prior:=old;
    end if;
    new.ot_minutes:=auto_minutes+new.manual_ot_minutes;$s$);
  body:=replace(body,'new.deductible_minutes := ((', $s$
    if tg_op='UPDATE' then
      old.ot_minutes:=new.ot_minutes;
      old.manual_ot_minutes:=new.manual_ot_minutes;
      old.ot_rate:=new.ot_rate;
      old.ot_calculated_amount:=new.ot_calculated_amount;
      old.updated_by:=new.updated_by;
      old.updated_at:=new.updated_at;
      old.ot_approved:=false;
      old.ot_reviewed:=false;
      return old;
    end if;
    new.deductible_minutes := (($s$);
  if strpos(body,'old.ot_minutes:=')=0 or strpos(body,'prior:=old')=0 then raise exception 'OT calculation changed'; end if;
  execute body;
end $$;
create trigger reprice_manual_ot before update of manual_ot_minutes on public.attendance_days
  for each row execute function private.apply_attendance_rules();

do $$
declare body text:=pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
begin
  body:=replace(body,'chosen := payload->>''attendance_choice'';', $s$
    chosen := payload->>'attendance_choice';
    if chosen='present' and payload->>'day_type' is null then
      payload:=payload||jsonb_build_object('day_type',case when extract(isodow from work_day)=7 or exists(
        select 1 from public.company_shift_settings where company_id=company and work_day=any(ot_holidays)
      ) then 'ot' else 'normal' end);
    end if;$s$);
  body:=replace(body,'if chosen is distinct from ''present'' or jsonb_typeof(payload->''manual_ot_minutes'')',$s$
    if nullif(trim(payload->>'attendance_reason'),'') is null then raise exception 'Enter a manual OT reason'; end if;
    if chosen is distinct from 'present' or jsonb_typeof(payload->'manual_ot_minutes')$s$);
  body:=replace(body,'when ''overtime.upsert'' then',$s$
    when 'overtime.upsert' then
      if payload ? 'manual_ot_minutes' then
        perform private.assert_permission('attendance.supervise');
        select a.* into previous from public.attendance_days a where a.active and a.choice='present'
          and a.company_id=company and a.employee_id=employee.id and a.work_date=work_day for update;
        if not found or previous.daily_work_id is distinct from (payload->>'daily_work_id')::uuid
          or previous.manual_ot_minutes is distinct from (payload->>'previous_manual_minutes')::int
          or nullif(trim(payload->>'adjustment_reason'),'') is null
          or exists(select 1 from public.payroll_attendance_claims where attendance_id=previous.id and released_at is null)
          or exists(select 1 from public.payrolls where company_id=company and employee_id=employee.id
            and salary_month=to_char(work_day,'YYYY-MM') and status='posted')
          then raise exception 'Check the OT reason, attendance revision and payroll status'; end if;
        update public.attendance_days set manual_ot_minutes=(payload->>'manual_ot_minutes')::int,
          updated_at=clock_timestamp(),updated_by=p_actor where id=previous.id;
        insert into public.attendance_review_events(company_id,attendance_id,employee_id,work_date,actor_id,actor_name,
          reason,before_deduction,after_deduction,before_outcome,after_outcome,before_ot_minutes,after_ot_minutes)
        select company,a.id,a.employee_id,a.work_date,p_actor,coalesce((select display_name from public.profiles where user_id=p_actor),p_actor::text),
          payload->>'adjustment_reason',coalesce(a.override_deduction,a.calculated_deduction),coalesce(a.override_deduction,a.calculated_deduction),
          a.outcome,a.outcome,previous.ot_minutes,a.ot_minutes from public.attendance_days a where a.id=previous.id;
      end if;$s$);
  if strpos(body,'previous_manual_minutes')=0 or strpos(body,'manual OT reason')=0 or strpos(body,'any(ot_holidays)')=0 then raise exception 'Attendance dispatcher changed'; end if;
  execute body;
end $$;
do $$
begin
  execute format($view$create or replace view public.daily_target_work_view with (security_invoker=true) as
    select q.*,a.manual_ot_minutes,a.ot_minutes-a.manual_ot_minutes as auto_ot_minutes,a.scheduled_shift,
      a.shift_start,w.regular_end,w.allowance_items
    from (%s) q join public.daily_target_entries w on w.id=q.id
    left join public.attendance_days a on a.id=q.attendance_day_id and a.company_id=q.company_id$view$,
    rtrim(pg_get_viewdef('public.daily_target_work_view'::regclass),';'));
end $$;
-- Keep scan suggestions and the confirmation quote aligned with the saved attendance.
do $$
declare
  body text:=rtrim(pg_get_viewdef('public.attendance_punch_pairs'::regclass,true),';');
  holiday text:=$h$(extract(isodow from summarized.work_date)=7 or exists(
    select 1 from public.company_shift_settings calendar where calendar.company_id=summarized.company_id
      and summarized.work_date=any(calendar.ot_holidays)))$h$;
begin
  body:=replace(body,'ELSE d.shift_end', $s$when d.scheduled_shift='day' and extract(isodow from d.work_date)=6
    then coalesce((select saturday_end from public.company_shift_settings where company_id=d.company_id),'13:00'::time)
    else d.shift_end$s$);
  body:=replace(body,'WHEN summarized.has_arrival THEN GREATEST(0::numeric, EXTRACT(epoch FROM date_trunc',
    'when '||holiday||' then 0 WHEN summarized.has_arrival THEN GREATEST(0::numeric, EXTRACT(epoch FROM date_trunc');
  body:=replace(body,'THEN private.attendance_auto_ot_minutes(summarized.first_local',
    $s$and $s$||holiday||$s$ then
      (extract(epoch from date_trunc('minute',summarized.last_local)-date_trunc('minute',summarized.first_local))/60)::int
    when summarized.has_arrival and summarized.closed_pair and (summarized.status<>'waiting_out' or summarized.last_local>=summarized.ends_local)
    THEN private.attendance_auto_ot_minutes(summarized.first_local$s$);
  body:=replace(body,'WHEN summarized.last_local >= summarized.ends_local THEN',
    'WHEN '||holiday||' or summarized.last_local >= summarized.ends_local THEN');
  if strpos(body,'calendar.ot_holidays')=0 or strpos(body,'saturday_end')=0 or strpos(body,'then 0 WHEN summarized')=0
    or strpos(body,'date_trunc(''minute'',summarized.last_local)')=0 then raise exception 'Unexpected scan projection'; end if;
  execute 'create or replace view public.attendance_punch_pairs with (security_invoker=true) as '||body;
  body:=rtrim(pg_get_viewdef('public.attendance_history'::regclass,true),';');
  if strpos(body,'WHEN times.checkout IS NULL')=0 then raise exception 'Unexpected scan quote'; end if;
  execute 'create or replace view public.attendance_history with (security_invoker=true) as '||
    replace(body,'WHEN times.checkout IS NULL',$s$when extract(isodow from pair.work_date)=7 or exists(
      select 1 from public.company_shift_settings calendar where calendar.company_id=pair.company_id
      and pair.work_date=any(calendar.ot_holidays)) or times.checkout is null$s$);
end $$;
notify pgrst,'reload schema';
commit;
