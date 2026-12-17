begin;

alter table public.attendance_devices
  add column collector_health jsonb,
  add column reported_at timestamptz,
  add column paused boolean not null default false,
  add column sync_command uuid,
  add column controlled_by uuid references auth.users(id),
  add column controlled_at timestamptz;

grant select (collector_health, reported_at, paused, sync_command, controlled_at),
  update (collector_health, reported_at, paused, sync_command, controlled_by, controlled_at)
  on public.attendance_devices to service_role;
grant select (device_user_id,punch_at,employee_id,retained) on public.attendance_punches to service_role;
grant select (joined_date) on public.employees to service_role;

create function public.erp_collector_health(p_device text,p_hash text,p_health jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare result jsonb;
begin
  update public.attendance_devices set collector_health=p_health,reported_at=clock_timestamp()
    where id=p_device and secret_hash=p_hash
    returning jsonb_build_object('paused',paused,'command',sync_command) into result;
  if not found then raise exception using errcode='42501',message='Invalid collector'; end if;
  return result;
end;
$$;

-- Called only after group administrator authorization in the API.
create function public.erp_collector_monitor(p_device text,p_action text,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
begin
  if p_action in ('pause','resume','sync') then
    update public.attendance_devices set paused=case when p_action='sync' then paused else p_action='pause' end,
      sync_command=gen_random_uuid(), controlled_by=p_actor, controlled_at=clock_timestamp()
      where id=p_device;
    if not found then raise exception 'Unknown device'; end if;
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('device',id,'health',collector_health,
    'reported',reported_at,'paused',paused,'controlled',controlled_at) order by id)
    from public.attendance_devices),'[]');
end;
$$;
revoke all on function public.erp_collector_monitor(text,text,uuid),public.erp_collector_health(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.erp_collector_monitor(text,text,uuid),public.erp_collector_health(text,text,jsonb) to service_role;

create or replace function public.erp_attendance_import(p_device text, p_secret_hash text, p_events jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  item jsonb;
  prior record;
  company uuid;
  employee_id_match uuid;
  device_user integer;
  event_time timestamptz;
  save_event boolean;
  inserted integer;
  results jsonb := '[]';
begin
  update public.attendance_devices set last_seen = clock_timestamp()
  where id = p_device and secret_hash = p_secret_hash;
  if not found then
    raise exception using errcode = '42501', message = 'Invalid attendance collector credentials';
  end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 100 then
    raise exception using errcode = '22023', message = 'Invalid attendance batch';
  end if;
  if jsonb_array_length(p_events)>0 and (select paused from public.attendance_devices where id=p_device) then
    raise exception 'Synchronization paused';
  end if;
  for item in select value from jsonb_array_elements(p_events)
  loop
    device_user := (item->>'device_user_id')::int;
    event_time := (item->>'punch_at')::timestamptz;
    select device_user_id,punch_at,employee_id,retained into prior from public.attendance_punches
      where device_id=p_device and event_id=item->>'event_id';
    if found then
      results := results || jsonb_build_array(jsonb_build_object('event_id',item->>'event_id','status',
        case when prior.device_user_id<>device_user or prior.punch_at<>event_time or not prior.retained then 'needs_review'
          when prior.employee_id is null then 'unmapped' else 'duplicate' end));
      continue;
    end if;
    if not isfinite(event_time) or event_time > clock_timestamp()+interval '10 minutes' then
      results := results || jsonb_build_array(jsonb_build_object('event_id',item->>'event_id','status','needs_review','reason','invalid_timestamp'));
      continue;
    end if;
    select c.id into company from public.companies c where c.is_active and c.code = case
      when device_user between 1 and 500 then 'CK' when device_user between 501 and 1000 then 'AR' end;
    employee_id_match := null;
    save_event := company is null or exists (select 1 from public.company_attendance_settings s
      where s.company_id = company and s.mode <> 'off' and s.effective_date <= (event_time at time zone 'Asia/Colombo')::date);
    if not save_event then
      results := results || jsonb_build_array(jsonb_build_object('event_id',item->>'event_id','status','skipped',
        'reason',case when exists(select 1 from public.company_attendance_settings where company_id=company and mode<>'off')
          then 'before_effective_date' else 'company_off' end));
      continue;
    end if;
    select a.employee_id into employee_id_match from public.attendance_assignments a
    join public.employees e on e.id = a.employee_id and e.company_id = a.company_id
    where a.company_id = company and a.device_id = p_device and a.device_user_id = device_user
      and a.starts_at <= event_time and (a.ends_at is null or a.ends_at > event_time)
      and e.joined_date <= (event_time at time zone 'Asia/Colombo')::date
      and (e.left_date is null or e.left_date >= (event_time at time zone 'Asia/Colombo')::date)
      and (e.status = 'active' or e.left_date >= (event_time at time zone 'Asia/Colombo')::date)
    order by a.starts_at desc limit 1;
    insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,verify_mode,retained)
    values (p_device,item->>'event_id',device_user,company,employee_id_match,event_time,
      (item->>'io_mode')::int,(item->>'verify_mode')::int,true)
    on conflict (device_id,event_id) do nothing;
    get diagnostics inserted = row_count;
    results := results || jsonb_build_array(jsonb_build_object('event_id',item->>'event_id','status',case
      when inserted = 0 then 'duplicate' when employee_id_match is null then 'unmapped' else 'saved' end));
  end loop;
  return results;
end;
$$;

alter table public.employee_compensation_history add column monthly_incentive numeric(20,2);
alter table public.attendance_days add column basic_snapshot numeric(20,2), add column incentive_snapshot numeric(20,2);
create function private.capture_incentive() returns trigger language plpgsql set search_path='' as $$
begin
  new.monthly_incentive := nullif(current_setting('app.attendance_incentive',true),'')::numeric;
  return new;
end;
$$;
create trigger capture_incentive before insert on public.employee_compensation_history
  for each row execute function private.capture_incentive();

create function private.snapshot_attendance() returns trigger language plpgsql set search_path='' as $$
declare
  prior public.attendance_days;
  terms public.employee_compensation_history;
  staff public.employees;
begin
  if new.choice='absent' and new.permanent is null then
    new.outcome:='pending';
    new.calculated_deduction:=0;
  end if;
  if new.choice<>'present' then return new; end if;
  select a.* into prior from public.daily_target_entries w join public.attendance_days a on a.daily_work_id=w.replaces_id
    where w.id=new.daily_work_id and a.company_id=new.company_id and a.choice='present' and a.outcome='present';
  if found then
    new.basic_snapshot:=prior.basic_snapshot;
    new.incentive_snapshot:=prior.incentive_snapshot;
    new.hourly_rate:=prior.hourly_rate;
    new.ot_rate:=prior.ot_rate;
  else
    select * into staff from public.employees where id=new.employee_id and company_id=new.company_id;
    select * into terms from public.employee_compensation_history
      where employee_id=new.employee_id and company_id=new.company_id and effective_from<=new.work_date
      order by effective_from desc,changed_at desc limit 1;
    if found then
      new.basic_snapshot:=terms.monthly_rate;
      new.incentive_snapshot:=coalesce(terms.monthly_incentive,
        case when terms.effective_from=staff.pay_effective_from then staff.monthly_incentive end);
      new.ot_rate:=coalesce(terms.ot_rate,0);
    elsif staff.pay_effective_from<=new.work_date then
      new.basic_snapshot:=staff.monthly_rate;
      new.incentive_snapshot:=staff.monthly_incentive;
      new.ot_rate:=coalesce(staff.ot_rate,0);
    else
      new.ot_rate:=0;
    end if;
    new.hourly_rate:=case when new.basic_snapshot>0 then coalesce((new.basic_snapshot+new.incentive_snapshot)/200,0) else 0 end;
  end if;
  new.outcome:=case when new.half_hours>0 and new.hourly_rate<=0 then 'pending' else 'present' end;
  new.calculated_deduction:=round(new.half_hours*new.hourly_rate/2,2);
  return new;
end;
$$;
create trigger snapshot_attendance before insert on public.attendance_days for each row execute function private.snapshot_attendance();

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_reconciliation;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  company uuid:=private.current_company_id();
  scan public.attendance_punches;
  staff uuid:=(case when p_operation='attendance.resolve' then p_payload->>'employee_id' end)::uuid;
begin
  if p_operation='employee.upsert' then
    perform set_config('app.attendance_incentive',coalesce(nullif(p_payload->>'monthly_incentive',''),'0'),true);
  elsif p_operation='attendance.resolve' then
    if p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
      raise exception using errcode='42501',message='Authenticated operation required';
    end if;
    perform private.assert_permission('attendance.supervise');
    select * into scan from public.attendance_punches where company_id=company and id=(p_payload->>'id')::uuid
      and employee_id is null and retained for update;
    if not found or nullif(trim(p_payload->>'reason'),'') is null or not exists (
      select 1 from public.employees e where e.company_id=company and e.id=staff
        and (scan.punch_at at time zone 'Asia/Colombo')::date between e.joined_date and coalesce(e.left_date,'infinity'::date)
    ) or exists (select 1 from public.attendance_assignments a where a.device_id=scan.device_id
      and a.device_user_id=scan.device_user_id and a.starts_at<=scan.punch_at and (a.ends_at is null or a.ends_at>scan.punch_at)
      and a.employee_id<>staff) then
      raise exception using errcode='22023',message='Check unresolved punch, reason and employee history';
    end if;
    update public.attendance_punches set employee_id=staff where id=scan.id;
    return jsonb_build_object('ok',true,'operation',p_operation,'id',scan.id,'employee_id',staff,'reason',p_payload->>'reason');
  end if;
  return private.perform_before_reconciliation(p_operation,p_payload,p_actor);
end;
$$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_reconciliation(text,jsonb,uuid),
  private.capture_incentive(),private.snapshot_attendance() from public,anon,authenticated,service_role;
create index attendance_employee_scans on public.attendance_punches(company_id,employee_id,punch_at) where retained;
create or replace view public.attendance_register with (security_invoker=true) as
select a.id,a.company_id,a.employee_id,a.daily_work_id,a.work_date,a.choice,a.notice,a.covered,a.permanent,a.outcome,a.late_minutes,a.half_hours,a.hourly_rate,a.calculated_deduction,a.override_deduction,a.ot_minutes,a.ot_rate,a.ot_approved,a.shift_start,a.shift_end,a.scheduled_shift,a.punch_ids,a.reason,a.active,a.updated_by,a.updated_at, e.name as employee_name, e.employee_no,
  w.in_time, w.out_time, w.day_hours, w.total_hours, w.reference_no,
  coalesce(a.override_deduction, a.calculated_deduction) as deduction,
  c.payroll_id as claimed_payroll_id,
  case when a.permanent then 21
    - coalesce(o.days_used, 0)
    - (select count(*) from public.attendance_days l where l.active and l.company_id = a.company_id
       and l.employee_id = a.employee_id and l.outcome = 'paid_leave'
       and l.work_date >= date_trunc('year', a.work_date)::date and l.work_date <= a.work_date)
  end as leave_remaining,
  case when a.ot_approved and not exists (
    select 1 from public.overtime_entries ot where ot.company_id = a.company_id
      and ot.employee_id = a.employee_id and ot.work_date = a.work_date and ot.status = 'posted'
  ) then round(a.ot_minutes * a.ot_rate / 60, 2) else 0 end as overtime_amount,
  (a.late_minutes>0 or a.outcome in ('pending','no_pay') or a.override_deduction is not null) as register_entry
from public.attendance_days a
join public.employees e on e.id = a.employee_id and e.company_id = a.company_id
join public.daily_target_entries w on w.id = a.daily_work_id and w.company_id = a.company_id
left join public.payroll_attendance_claims c on c.attendance_id = a.id and c.released_at is null
left join public.attendance_leave_opening o on o.company_id = a.company_id and o.employee_id = a.employee_id
  and o.leave_year = extract(year from a.work_date);
notify pgrst,'reload schema';
commit;
