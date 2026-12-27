begin;
alter table public.company_shift_settings add column saturday_end time not null default '13:00';
alter table public.daily_target_entries
  add column day_type text check(day_type in ('normal','ot','covering')),
  add column covering_type text check(covering_type in ('weekday','saturday')),
  add column leave_date date,
  add column extra_allowance numeric(14,2) not null default 0 check(extra_allowance between 0 and 1000000),
  add column allowance_note text check(length(allowance_note)<=150),
  add constraint valid_cover check (
    case when day_type='covering' then covering_type is not null and leave_date is not null
      and leave_date<work_date and extract(isodow from leave_date) between 1 and 6
      and (covering_type='saturday')=(extract(isodow from leave_date)=6)
    else leave_date is null and covering_type is null end),
  add constraint valid_day_allowance check (
    (not is_absent or day_type is null) and
    (extra_allowance=0 or (not is_absent and day_type<>'ot' and nullif(trim(allowance_note),'') is not null)));
create unique index daily_work_one_cover on public.daily_target_entries(company_id,employee_id,leave_date)
  where status='posted' and leave_date is not null;

-- Keep the original absence, time and total checks. OT-only shifts have zero regular hours.
do $$
declare
  definition text;
begin
  select pg_get_constraintdef(oid) into definition from pg_constraint
    where conrelid='public.daily_target_entries'::regclass and conname='daily_target_attendance_valid';
  if strpos(definition,'target_hours > (0)::numeric')=0 then raise exception 'Unexpected target constraint'; end if;
  alter table public.daily_target_entries drop constraint daily_target_attendance_valid;
  execute 'alter table public.daily_target_entries add constraint daily_target_attendance_valid ' ||
    replace(definition,'target_hours > (0)::numeric','target_hours > 0 or (day_type is not null and day_hours=0 and target_hours=0)');
end $$;

create function private.link_covering_day() returns trigger language plpgsql set search_path='' as $$
declare
  absence public.attendance_days;
  linking boolean := new.status='posted';
begin
  if new.leave_date is null then return new; end if;
  select * into absence from public.attendance_days a where a.company_id=new.company_id
    and a.employee_id=new.employee_id and a.active and a.work_date=new.leave_date
    and a.choice='absent' and a.notice for update;
  if not found or (linking and absence.covered is true) or exists(
    select 1 from public.payroll_attendance_claims where attendance_id=absence.id and released_at is null
  ) then raise exception 'Select an unclaimed, reported absence for this employee'; end if;
  update public.attendance_days set covered=linking,
    outcome=case when linking then 'covered' else 'no_pay' end,
    calculated_deduction=case when linking then 0 else no_pay_rate end,
    override_deduction=null, updated_at=clock_timestamp(),updated_by=auth.uid()
    where id=absence.id;
  if absence.permanent then
    perform private.rebalance_attendance_leave(new.company_id,new.employee_id,extract(year from new.leave_date)::int);
  end if;
  return new;
end $$;
create trigger link_cover after insert or update of status on public.daily_target_entries
  for each row execute function private.link_covering_day();

create function private.guard_covered_leave() returns trigger language plpgsql set search_path='' as $$
begin
  if old.active and old.choice='absent' and exists(select 1 from public.daily_target_entries d
    where d.company_id=old.company_id and d.employee_id=old.employee_id and d.leave_date=old.work_date and d.status='posted')
    and (not new.active or new.covered is not true or new.outcome<>'covered') then
    raise exception 'Reverse the linked covering day first';
  end if;
  if new.covered is true and old.covered is not true and not exists(select 1 from public.daily_target_entries d
    where d.company_id=new.company_id and d.employee_id=new.employee_id and d.leave_date=new.work_date and d.status='posted')
    then raise exception 'Record a covering day in Daily Work'; end if;
  return new;
end $$;
create trigger guard_covered_leave before update of active,covered,outcome on public.attendance_days
  for each row execute function private.guard_covered_leave();
revoke all on function private.guard_covered_leave(), private.link_covering_day() from public,anon,authenticated;

do $$
declare
  body text;
begin
  body:=pg_get_functiondef('private.rebalance_attendance_leave(uuid,uuid,integer)'::regprocedure);
  execute replace(body,'and a.notice','and a.notice and a.covered is not true');

  body:=pg_get_functiondef('private.perform_operation_before_attendance(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,'night_start, night_end, updated_by','night_start, night_end, saturday_end, updated_by');
  body:=replace(body,'v_night_start, v_night_end, p_actor', $shift$v_night_start, v_night_end, coalesce((v_payload->>'saturday_end')::time,'13:00'), p_actor$shift$);
  execute replace(body,'night_end = excluded.night_end,','night_end = excluded.night_end, saturday_end=excluded.saturday_end,');

  body:=pg_get_functiondef('private.save_attendance_daily_work_before_punch_window(jsonb,uuid,time,time,boolean)'::regprocedure);
  body:=replace(body,'v_target_hours <= 0','v_target_hours < 0 or (v_target_hours=0 and v_payload->>''day_type'' is null)');
  body:=replace(body,'v_day_end_ts := v_date + v_day_end;', $hours$
      if not p_night and v_payload->>'day_type'='covering' then
        v_day_end:=v_day_start+case when v_payload->>'covering_type'='saturday' then interval '5 hours' else interval '8 hours' end;
      elsif not p_night and v_payload->>'day_type'='normal' and extract(isodow from v_date)=6 then
        select saturday_end into v_day_end from public.company_shift_settings where company_id=v_company_id;
      end if;
      v_day_end_ts := v_date + v_day_end;$hours$);
  body:=replace(body,'if v_target_hours > least(8::numeric, v_total_hours) then',$target$
      if v_payload->>'day_type'='ot' then
        v_day_hours:=0;
        v_target_percent:=0;
      end if;
      if v_payload->>'day_type' is not null then
        v_target_hours:=least(v_target_hours,v_day_hours);
      end if;
      if v_target_hours > least(8::numeric, v_total_hours) then$target$);
  body:=replace(body,'activity, notes, revision, replaces_id, created_by, updated_by',
    'activity, notes, revision, replaces_id, created_by, updated_by,day_type,covering_type,leave_date,extra_allowance,allowance_note');
  body:=replace(body,'v_revision, v_replaces_id, p_actor, p_actor',$fields$v_revision, v_replaces_id, p_actor, p_actor,
      v_payload->>'day_type',v_payload->>'covering_type',(v_payload->>'leave_date')::date,
      coalesce((v_payload->>'extra_allowance')::numeric,0),v_payload->>'allowance_note'$fields$);
  if strpos(body,'v_target_hours:=least')=0 or strpos(body,'allowance_note')=0 then raise exception 'Daily work definition changed'; end if;
  execute body;

  body:=pg_get_functiondef('private.apply_attendance_rules()'::regprocedure);
  body:=replace(body,'new.no_pay_rate := policy.no_pay_rate;', $absence$new.no_pay_rate := policy.no_pay_rate;
  if new.choice='absent' and new.permanent is not true and new.covered is not true then
    new.outcome:='no_pay';
  end if;$absence$);
  body:=replace(body,'if new.choice=''present'' and (shift_policy',$window$
  if work.day_type='ot' then
    new.late_minutes:=0;
    new.eligible_late_minutes:=0;
    new.half_hours:=0;
    new.outcome:='present';
    new.confirmed_departure:=null;
    new.departure_status:='full_day';
  elsif work.day_type='covering' then
    if new.scheduled_shift<>'day' then raise exception 'Select day shift for covering'; end if;
    ends_at:=start_at+case when work.covering_type='saturday' then interval '5 hours' else interval '8 hours' end;
  elsif work.day_type='normal' and new.scheduled_shift='day' and extract(isodow from new.work_date)=6 then
    select new.work_date+saturday_end into ends_at from public.company_shift_settings where company_id=new.company_id;
  end if;
  if new.choice='present' and work.day_type is distinct from 'ot' and (shift_policy$window$);
  body:=replace(body,'auto_minutes := private.attendance_auto_ot_minutes(arrival,departure,start_at,ends_at,new.scheduled_shift,shift_policy);',
    $ot$auto_minutes := case when work.day_type='ot' then floor(extract(epoch from departure-arrival)/60)::int
      else private.attendance_auto_ot_minutes(arrival,departure,start_at,ends_at,new.scheduled_shift,shift_policy) end;$ot$);
  if strpos(body,'work.day_type=''covering''')=0 or strpos(body,'auto_minutes := case')=0 then raise exception 'Attendance definition changed'; end if;
  execute body;
end $$;

do $$
declare
  body text;
begin
  execute format($view$create or replace view public.daily_target_work_view with (security_invoker=true) as
    select q.*,w.day_type,w.covering_type,w.leave_date,w.extra_allowance,w.allowance_note
    from (%s) q join public.daily_target_entries w on w.id=q.id and w.company_id=q.company_id$view$,
    rtrim(pg_get_viewdef('public.daily_target_work_view'::regclass),';'));
  execute format($view$create or replace view public.attendance_register with (security_invoker=true) as
    select q.*,w.day_type,w.covering_type,w.leave_date,w.extra_allowance,w.allowance_note,
      case when w.day_type is not null and q.ot_approved and not exists (
        select 1 from public.overtime_entries o where o.company_id=q.company_id and o.employee_id=q.employee_id
          and o.work_date=q.work_date and o.status='posted'
      ) then round(w.hourly_target*q.ot_minutes/60,2) else 0 end as ot_target_amount
    from (%s) q join public.daily_target_entries w on w.id=q.daily_work_id and w.company_id=q.company_id$view$,
    rtrim(pg_get_viewdef('public.attendance_register'::regclass),';'));

  body:=pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,'into ids, deductions, earnings',$lines$
      || coalesce(jsonb_agg(jsonb_build_object('type','attendance_ot_target','description','OT target · '||a.work_date,
        'amount',a.ot_target_amount,'account_code','WAGES_EXPENSE') order by a.work_date)
        filter(where a.ot_target_amount>0),'[]')
      || coalesce(jsonb_agg(jsonb_build_object('type','daily_allowance','description',a.allowance_note||' · '||a.work_date,
        'amount',a.extra_allowance,'account_code','WAGES_EXPENSE') order by a.work_date)
        filter(where a.extra_allowance>0),'[]')
      into ids, deductions, earnings$lines$);
  if strpos(body,'a.ot_target_amount')=0 then raise exception 'Unexpected payroll calculation'; end if;
  execute replace(body,'= ''attendance_overtime''','in (''attendance_overtime'',''attendance_ot_target'',''daily_allowance'')');
end $$;
notify pgrst,'reload schema';
commit;
