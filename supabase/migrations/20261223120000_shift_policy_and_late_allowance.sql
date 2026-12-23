begin;
alter table public.attendance_rules drop constraint attendance_rules_rounding_minutes_check;
alter table public.attendance_rules add constraint attendance_rules_rounding_minutes_check check (rounding_minutes between 1 and 60);
alter table public.attendance_rules
  add column monthly_late_allowance integer not null default 0 check (monthly_late_allowance between 0 and 44640),
  add column shift_policies jsonb not null default '{}'::jsonb;
alter table public.company_attendance_settings add column auto_prepare_actor uuid references auth.users(id);
alter table public.employee_shift_roster add column scheduled_half boolean not null default false;
alter table public.employee_shift_roster drop constraint employee_shift_roster_scheduled_shift_check;
alter table public.employee_shift_roster add constraint employee_shift_roster_scheduled_shift_check check (scheduled_shift in ('day','night','off'));
alter table public.attendance_days
  add column eligible_late_minutes integer,
  add column late_allowance_used integer not null default 0,
  add column late_allowance_remaining integer not null default 0,
  add column departure_status text not null default 'full_day' check (departure_status in ('full_day','half_day','early_out')),
  add column departure_deduction numeric(20,2) not null default 0,
  add column departure_pay_action text,
  add column ot_calculated_amount numeric(20,2);

-- A policy is resolved by work date, including the start date of an overnight shift.
create or replace function private.apply_attendance_rules() returns trigger language plpgsql set search_path = '' as $$
declare
  policy public.attendance_rules;
  shift_policy jsonb;
  departure timestamp;
  arrival timestamp;
  ends_at timestamp;
  half_at timestamp;
  missed integer;
  action text;
  band jsonb;
  paid_minutes integer;
  band_minutes integer;
  overtime_rate numeric;
  ot_start_offset integer;
  overtime_value numeric;
  start_at timestamp;
  work public.daily_target_entries;
begin
  policy := private.attendance_rules_on(new.company_id, new.work_date);
  new.no_pay_rate := policy.no_pay_rate;
  new.eligible_late_minutes := new.late_minutes;
  shift_policy := policy.shift_policies -> new.scheduled_shift;
  if new.choice = 'present' and shift_policy is not null then
    select * into work from public.daily_target_entries where id=new.daily_work_id;
    new.eligible_late_minutes := greatest(0,new.late_minutes-coalesce((shift_policy->>'late_grace_minutes')::int,0));
    start_at := new.work_date + new.shift_start;
    arrival := new.work_date + work.in_time;
    departure := new.work_date + work.out_time;
    if departure < arrival then departure := departure + interval '1 day'; end if;
    ends_at := new.work_date + new.shift_end;
    if new.shift_end < new.shift_start then ends_at := ends_at + interval '1 day'; end if;
    half_at := new.work_date + (shift_policy->>'half_day_cutoff')::time;
    if half_at <= new.work_date + new.shift_start then half_at := half_at + interval '1 day'; end if;
    if departure < ends_at then
      new.departure_status := case when half_at<ends_at and departure < half_at then 'half_day' else 'early_out' end;
      action := shift_policy->>new.departure_status;
      select value into band from jsonb_array_elements(coalesce(shift_policy->'departure_bands','[]')) as value
        where departure>=start_at+make_interval(mins=>(value->>'from_minute')::int)
          and departure<start_at+make_interval(mins=>(value->>'to_minute')::int) limit 1;
      action := coalesce(band->>'action',action);
      missed := greatest(0, floor(extract(epoch from ends_at-departure)/60));
      if missed<=coalesce((shift_policy->>'early_grace_minutes')::int,0) then action:='paid'; end if;
      new.departure_pay_action := action;
      new.departure_deduction := case action
        when 'fixed' then (band->>'amount')::numeric
        when 'half_pay' then policy.no_pay_rate / 2
        when 'no_pay' then policy.no_pay_rate
        when 'missing_hours' then round(ceil(missed::numeric / policy.rounding_minutes)*policy.rounding_minutes*(coalesce(new.basic_snapshot,0)+coalesce(new.incentive_snapshot,0))/policy.salary_divisor/60,2)
        else 0 end;
    end if;
    new.ot_minutes := case when (shift_policy->>'ot_enabled')::boolean then
      greatest(0, floor(extract(epoch from least(departure,ends_at+make_interval(mins=>(shift_policy->>'ot_window_minutes')::int))-greatest(arrival,ends_at))/60))
      else 0 end;
    new.ot_rate := coalesce(
      case when shift_policy->>'ot_multiplier' is not null then round(
        (coalesce(new.basic_snapshot,0)+coalesce(new.incentive_snapshot,0))/policy.salary_divisor*(shift_policy->>'ot_multiplier')::numeric,2) end,
      (shift_policy->>'ot_rate')::numeric,new.ot_rate);
    paid_minutes := case when new.ot_minutes < coalesce((shift_policy->>'ot_minimum_minutes')::int,0) then 0
      else new.ot_minutes / coalesce((shift_policy->>'ot_rounding_minutes')::int,1)*coalesce((shift_policy->>'ot_rounding_minutes')::int,1) end;
    new.ot_minutes := paid_minutes;
    overtime_value := paid_minutes*new.ot_rate/60;
    ot_start_offset := greatest(0,floor(extract(epoch from arrival-ends_at)/60));
    for band in select value from jsonb_array_elements(coalesce(shift_policy->'ot_bands','[]')) loop
      band_minutes := greatest(0,least(ot_start_offset+paid_minutes,(band->>'to_minute')::int)-greatest(ot_start_offset,(band->>'from_minute')::int));
      overtime_rate := (band->>'hourly_rate')::numeric;
      overtime_value := overtime_value+band_minutes*(overtime_rate-new.ot_rate)/60;
    end loop;
    new.ot_calculated_amount := round(overtime_value,2);
    if paid_minutes>0 then new.ot_rate := round(new.ot_calculated_amount*60/paid_minutes,2); end if;
  end if;
  new.deductible_minutes := ((new.eligible_late_minutes + policy.rounding_minutes - 1) / policy.rounding_minutes) * policy.rounding_minutes;
  if new.choice = 'present' then
    if new.basic_snapshot > 0 and new.incentive_snapshot is not null then
      new.hourly_rate := (new.basic_snapshot + new.incentive_snapshot) / policy.salary_divisor;
      if action in ('half_pay','no_pay') then new.deductible_minutes := 0; end if;
      new.calculated_deduction := round(new.deductible_minutes * new.hourly_rate / 60, 2) + new.departure_deduction;
      new.outcome := 'present';
    end if;
  elsif new.outcome = 'no_pay' then
    new.calculated_deduction := new.no_pay_rate;
  end if;
  return new;
end;
$$;

create function private.rebalance_monthly_late() returns trigger language plpgsql set search_path='' as $$
declare
  entry public.attendance_days;
  policy public.attendance_rules;
  month_start date := date_trunc('month',new.work_date)::date;
  remaining integer;
  used integer;
  charge integer;
  amount numeric;
begin
  if tg_op='UPDATE' and new.active is not distinct from old.active
    and new.override_deduction is not distinct from old.override_deduction then return new; end if;
  policy := private.attendance_rules_on(new.company_id,month_start);
  remaining := coalesce(policy.monthly_late_allowance,0);
  if remaining=0 then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.company_id::text||new.employee_id::text||month_start::text,0));
  for entry in select * from public.attendance_days a where a.active and a.company_id=new.company_id and a.employee_id=new.employee_id
    and a.work_date>=month_start and a.work_date<month_start+interval '1 month' and a.choice='present' order by a.work_date loop
    policy := private.attendance_rules_on(entry.company_id,entry.work_date);
    used := case when entry.override_deduction=0 or coalesce(entry.departure_pay_action,'') in ('half_pay','no_pay') then 0 else least(remaining,coalesce(entry.eligible_late_minutes,entry.late_minutes)) end;
    remaining := remaining-used;
    charge := case when coalesce(entry.departure_pay_action,'') in ('half_pay','no_pay') then 0 else ((coalesce(entry.eligible_late_minutes,entry.late_minutes)-used+policy.rounding_minutes-1)/policy.rounding_minutes)*policy.rounding_minutes end;
    amount := round(charge*entry.hourly_rate/60,2)+entry.departure_deduction;
    if (entry.late_allowance_used,entry.late_allowance_remaining,entry.deductible_minutes,entry.calculated_deduction)
      is distinct from (used,remaining,charge,amount) then
      if exists(select 1 from public.payroll_attendance_claims c where c.attendance_id=entry.id and c.released_at is null) then
        raise exception using errcode='23505',message='Monthly late allowance affects claimed payroll. Correct payroll first.';
      end if;
      update public.attendance_days set late_allowance_used=used,late_allowance_remaining=remaining,deductible_minutes=charge,
        calculated_deduction=amount,updated_at=clock_timestamp() where id=entry.id;
    end if;
  end loop;
  return new;
end;
$$;
create trigger monthly_late_balance after insert or update of active,override_deduction on public.attendance_days
for each row execute function private.rebalance_monthly_late();
revoke all on function private.rebalance_monthly_late() from public,anon,authenticated,service_role;
create or replace function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  company uuid := private.current_company_id();
  result jsonb;
  totals jsonb;
  month_start date;
  month_end date;
  policy_date date;
  roster_end date;
  policy_shift text;
  policy_settings jsonb;
  shift_settings public.company_shift_settings;
  cutoff time;
  start_time time;
  end_time time;
  staff uuid;
  pair public.attendance_punch_pairs;
  saved_count integer := 0;
  effective date;
  current_day date := (now() at time zone 'Asia/Colombo')::date;
begin
  if p_operation not in ('payroll.preview','payroll.post','attendance.review','attendance.rules','attendance.prepare','attendance.opening','attendance.configure','attendance.roster','attendance.bulk_absence','daily_target.upsert','daily_target.reverse','employee.upsert','employee.delete','shift_settings.upsert','fingerprint.queue','overtime.upsert','overtime.reverse','system.purge_business_data') then
    return private.perform_before_attendance_workflow(p_operation,p_payload,p_actor);
  end if;
  if p_actor is null or p_actor is distinct from (select auth.uid()) or company is null
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Authenticated company operation required';
  end if;
  if p_operation='system.purge_business_data' then
    perform private.assert_permission('system.admin');
    if not private.is_group_super_admin() then raise exception using errcode='42501',message='Group administrator required'; end if;
    delete from public.attendance_review_events where company_id=company;
    delete from public.employee_shift_roster where company_id=company;
    delete from public.attendance_rules where company_id=company;
  elsif p_operation in ('employee.upsert','employee.delete','shift_settings.upsert','fingerprint.queue') then
    perform private.assert_permission('employees.manage');
  elsif p_operation='daily_target.reverse' then
    if exists(select 1 from public.attendance_days where company_id=company and daily_work_id=(p_payload->>'id')::uuid and active) then
      perform private.assert_permission('attendance.supervise');
    end if;
  elsif p_operation in ('overtime.upsert','overtime.reverse') then
    if exists(select 1 from public.company_attendance_settings where company_id=company and mode<>'off') then
      perform private.assert_permission('attendance.supervise');
    end if;
  elsif p_operation = 'attendance.rules' then
    perform private.assert_permission('system.admin');
    policy_date := (p_payload->>'effective_date')::date;
    if policy_date <= current_day then
      raise exception using errcode='22023',message='New rules must take effect after today';
    end if;
    if exists(select 1 from public.attendance_days where company_id=company and work_date>=policy_date and active) then
      raise exception using errcode='23505',message='Select an effective date after already recorded attendance';
    end if;
    if p_payload ? 'monthly_late_allowance' and extract(day from policy_date)<>1 then
      raise exception using errcode='22023',message='Monthly allowance policy must start on the first of a month';
    end if;
    if p_payload ? 'shift_policies' then
      select * into shift_settings from public.company_shift_settings where company_id=company;
      foreach policy_shift in array array['day','night'] loop
        policy_settings := p_payload->'shift_policies'->policy_shift;
        cutoff := (policy_settings->>'half_day_cutoff')::time;
        start_time := case when policy_shift='day' then coalesce(shift_settings.day_start,time '08:30') else coalesce(shift_settings.night_start,time '17:30') end;
        end_time := case when policy_shift='day' then coalesce(shift_settings.day_end,time '17:30') else coalesce(shift_settings.night_end,time '08:30') end;
        if policy_settings is null or cutoff is null or start_time is null or end_time is null
          or (case when end_time>start_time then cutoff<=start_time or cutoff>=end_time
            else cutoff<=start_time and cutoff>=end_time end)
          or coalesce(policy_settings->>'half_day','') not in ('paid','half_pay','no_pay','missing_hours')
          or coalesce(policy_settings->>'early_out','') not in ('paid','half_pay','no_pay','missing_hours')
          or coalesce((policy_settings->>'ot_window_minutes')::int,-1) not between 0 and 720
          or coalesce((policy_settings->>'sync_delay_minutes')::int,-1) not between 0 and 120
          or (policy_settings->>'ot_enabled')::boolean is null
          or (policy_settings->>'ot_rate')::numeric not between 0 and 1000000
          or (policy_settings->>'ot_multiplier')::numeric not between 0 and 10
          or (policy_settings->>'ot_rate' is not null and policy_settings->>'ot_multiplier' is not null) then
          raise exception using errcode='22023',message='Invalid shift rules or half-day cutoff outside the shift';
        end if;
        if coalesce((policy_settings->>'late_grace_minutes')::int,0) not between 0 and 120
          or coalesce((policy_settings->>'early_grace_minutes')::int,0) not between 0 and 120
          or coalesce((policy_settings->>'ot_minimum_minutes')::int,0) not between 0 and 720
          or coalesce((policy_settings->>'ot_rounding_minutes')::int,1) not between 1 and 60
          or exists(select 1 from jsonb_array_elements(coalesce(policy_settings->'departure_bands','[]')) x
            where (x->>'from_minute')::int<0 or (x->>'to_minute')::int<=(x->>'from_minute')::int or (x->>'to_minute')::int>
              extract(epoch from (end_time-start_time+case when end_time<start_time then interval '1 day' else interval '0' end))/60
              or x->>'action' not in ('paid','half_pay','no_pay','missing_hours','fixed')
              or (x->>'amount')::numeric not between 0 and 1000000)
          or exists(select 1 from jsonb_array_elements(coalesce(policy_settings->'ot_bands','[]')) x
            where (x->>'from_minute')::int<0 or (x->>'to_minute')::int<=(x->>'from_minute')::int
              or (x->>'to_minute')::int>(policy_settings->>'ot_window_minutes')::int
              or (x->>'hourly_rate')::numeric not between 0 and 1000000)
          or exists(select 1 from (values ('departure_bands'),('ot_bands')) b(key),
              lateral jsonb_array_elements(coalesce(policy_settings->b.key,'[]')) with ordinality x(v,n),
              lateral jsonb_array_elements(coalesce(policy_settings->b.key,'[]')) with ordinality y(v,n)
            where x.n<y.n and (x.v->>'from_minute')::int<(y.v->>'to_minute')::int
              and (y.v->>'from_minute')::int<(x.v->>'to_minute')::int) then
          raise exception using errcode='22023',message='Invalid or overlapping shift pay ranges';
        end if;
      end loop;
    end if;
    insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,created_by,monthly_late_allowance,shift_policies)
      values(company,policy_date,(p_payload->>'rounding_minutes')::int,(p_payload->>'salary_divisor')::int,
        (p_payload->>'no_pay_rate')::numeric,(p_payload->>'annual_leave')::int,p_actor,coalesce((p_payload->>'monthly_late_allowance')::int,(private.attendance_rules_on(company,policy_date)).monthly_late_allowance,0),coalesce(p_payload->'shift_policies',(private.attendance_rules_on(company,policy_date)).shift_policies,'{}'::jsonb))
    on conflict(company_id,effective_date) do update set rounding_minutes=excluded.rounding_minutes,
      salary_divisor=excluded.salary_divisor,no_pay_rate=excluded.no_pay_rate,annual_leave=excluded.annual_leave,
      created_by=p_actor,created_at=clock_timestamp(),monthly_late_allowance=excluded.monthly_late_allowance,shift_policies=excluded.shift_policies;
    return jsonb_build_object('ok',true,'id',company,'effective_date',policy_date);
  elsif p_operation = 'attendance.roster' then
    perform private.assert_permission('attendance.supervise');
    staff := (p_payload->>'employee_id')::uuid;
    policy_date := (p_payload->>'work_date')::date;
    roster_end := case when coalesce((p_payload->>'copy_previous_week')::boolean,false) then policy_date+6
      else coalesce((p_payload->>'end_date')::date,policy_date) end;
    if roster_end<policy_date or roster_end-policy_date>30 then
      raise exception using errcode='22023',message='Assign up to 31 dates at once';
    end if;
    perform 1 from public.employees where company_id=company and id=staff and status='active' for update;
    if not found then raise exception using errcode='22023',message='Employee is unavailable'; end if;
    if exists(select 1 from public.attendance_days where company_id=company and employee_id=staff and work_date between policy_date and roster_end and active) then
      raise exception using errcode='23505',message='Correct the saved attendance shift instead';
    end if;
    insert into public.employee_shift_roster(company_id,employee_id,work_date,scheduled_shift,updated_by,scheduled_half)
      select company,staff,day::date,
        case when coalesce((p_payload->>'copy_previous_week')::boolean,false) then previous.scheduled_shift else p_payload->>'scheduled_shift' end,p_actor,
        case when coalesce((p_payload->>'copy_previous_week')::boolean,false) then previous.scheduled_half else coalesce((p_payload->>'scheduled_half')::boolean,false) end
      from generate_series(policy_date::timestamp,roster_end::timestamp,interval '1 day') day
      left join public.employee_shift_roster previous on previous.company_id=company and previous.employee_id=staff and previous.work_date=day::date-7
      where not coalesce((p_payload->>'copy_previous_week')::boolean,false) or previous.scheduled_shift is not null
    on conflict(company_id,employee_id,work_date) do update set scheduled_shift=excluded.scheduled_shift,scheduled_half=excluded.scheduled_half,
      updated_by=p_actor,updated_at=clock_timestamp();
    return jsonb_build_object('ok',true,'id',staff,'work_date',policy_date);
  elsif p_operation = 'attendance.opening' then
    if (p_payload->>'days_used')::int > (private.attendance_rules_on(company,make_date((p_payload->>'year')::int,1,1))).annual_leave then
      raise exception using errcode='22023',message='Leave used cannot exceed the annual entitlement';
    end if;
  elsif p_operation='attendance.bulk_absence' then
    perform private.assert_permission('employees.write');
    if jsonb_array_length(p_payload->'employee_ids') not between 1 and 100
      or p_payload->>'attendance_choice' not in ('absent','no_pay') then
      raise exception using errcode='22023',message='Select employees and an absence status';
    end if;
    if not exists(select 1 from public.company_attendance_settings where company_id=company and mode<>'off'
      and effective_date <= (p_payload->>'work_date')::date) then
      raise exception using errcode='22023',message='Attendance is not enabled for this date';
    end if;
    for staff in select distinct value::uuid from jsonb_array_elements_text(p_payload->'employee_ids') order by 1 loop
      perform private.perform_operation_v2('daily_target.upsert',
        jsonb_build_object('employee_id',staff,'work_date',p_payload->>'work_date','is_absent',true,
          'attendance_choice',p_payload->>'attendance_choice','absence_notice',p_payload->'absence_notice',
          'target_hours',0,'target_percent',0),p_actor);
      saved_count:=saved_count+1;
    end loop;
    return jsonb_build_object('ok',true,'id',company,'prepared',saved_count);
  elsif p_operation = 'attendance.prepare' then
    perform private.assert_permission('attendance.supervise');
    perform private.assert_permission('employees.write');
    -- Completed shifts for earlier dates, using the classified, deduplicated pairs.
    for pair in select p.* from public.attendance_punch_pairs p
      where p.company_id=company and p.status='ready' and p.work_date <= current_day
        and p.work_date between (p_payload->>'from_date')::date and (p_payload->>'to_date')::date
        and not exists(select 1 from public.payrolls pay where pay.company_id=company and pay.employee_id=p.employee_id
          and pay.status='posted' and pay.salary_month=to_char(p.work_date,'YYYY-MM'))
      order by p.employee_id,p.work_date limit 100
    loop
      begin
      perform 1 from public.employees e where e.id=pair.employee_id and e.company_id=company and e.status='active' for update;
      if not found or exists (select 1 from public.daily_target_entries w where w.company_id=company
          and w.employee_id=pair.employee_id and w.work_date=pair.work_date and w.status='posted') then continue; end if;
      -- Recheck after locking to avoid pairing an updated or concurrently saved shift.
      if not exists(select 1 from public.attendance_punch_pairs p where p.company_id=company and p.id=pair.id
        and p.status='ready' and p.pair_ids=pair.pair_ids) then continue; end if;
      result := private.perform_operation_v2('daily_target.upsert',jsonb_build_object(
        'employee_id',pair.employee_id,'work_date',pair.work_date,'attendance_choice','present','is_absent',false,
        'scheduled_shift',pair.scheduled_shift,'punch_ids',pair.pair_ids,
        'in_time',to_char(pair.in_at at time zone 'Asia/Colombo','HH24:MI'),
        'out_time',to_char(pair.out_at at time zone 'Asia/Colombo','HH24:MI'),
        'target_hours',least(8,round(pair.worked_minutes::numeric/60,2)), 'target_percent',0,
        'notes','Fingerprint attendance prepared. Confirm daily target performance.'),p_actor);
      update public.attendance_days set target_pending=true where daily_work_id=(result->>'id')::uuid and company_id=company;
      saved_count := saved_count + 1;
      exception when others then
        raise warning 'Attendance preparation needs review for employee %, date %: %',pair.employee_id,pair.work_date,sqlerrm;
      end;
    end loop;
    return jsonb_build_object('ok',true,'id',company,'prepared',saved_count);
  elsif p_operation = 'daily_target.upsert' then
    -- Protect rotating employees even when a caller omits the scheduled shift.
    if p_payload->>'attendance_choice'='present' and p_payload->>'scheduled_shift' is null
      and exists(select 1 from public.employees e where e.company_id=company and e.id=(p_payload->>'employee_id')::uuid
        and lower(trim(e.shift)) in ('rotating','flexible')) then
      raise exception using errcode='22023',message='Select the actual scheduled shift';
    end if;
  elsif p_operation = 'payroll.preview' then
    perform private.assert_permission('payroll.write');
    begin
      if p_payload->>'replace_id' is null then
        result := private.perform_operation_v2('payroll.post',p_payload-'replace_id'-'expected_totals',p_actor);
      else
        result := private.perform_operation_v2('payroll.replace',jsonb_build_object(
          'target',jsonb_build_object('id',p_payload->>'replace_id'),'replacement',p_payload-'replace_id'-'expected_totals'),p_actor);
      end if;
      select jsonb_build_object('gross',gross_pay,'deductions',deductions_total,'contributions',employer_contributions,'net',net_pay)
        into totals from public.payrolls where id=(result->>'id')::uuid and company_id=company;
      if totals is null then raise exception 'Preview could not calculate payroll'; end if;
      raise exception using errcode='PZ001',message='Rollback payroll preview';
    exception when sqlstate 'PZ001' then
      return jsonb_build_object('ok',true,'operation',p_operation,'id',company,'totals',totals);
    end;
  elsif p_operation = 'payroll.post' then
    perform private.assert_permission('payroll.write');
    if exists(select 1 from jsonb_array_elements(coalesce(p_payload->'deductions','[]')) d
      where lower(trim(d->>'type'))='salary_advance') then
      raise exception using errcode='22023',message='Record salary advances through the salary advances register';
    end if;
    staff := (p_payload->>'employee_id')::uuid;
    perform 1 from public.employees e where e.company_id=company and e.id=staff for update;
    month_start := (p_payload->>'salary_month'||'-01')::date;
    month_end := (month_start + interval '1 month')::date;
    if exists(select 1 from public.attendance_register a where a.company_id=company and a.employee_id=staff and a.active
      and a.work_date>=month_start and a.work_date<month_end and a.target_pending and a.claimed_payroll_id is null) then
      raise exception using errcode='23505',message='Confirm daily target performance before posting payroll';
    end if;
    select effective_date into effective from public.company_attendance_settings where company_id=company and mode='payroll';
    if effective is not null and exists (
      select 1 from public.attendance_punch_pairs p where p.company_id=company and p.employee_id=staff
        and p.work_date>=greatest(month_start,effective) and p.work_date<month_end and p.status='review'
        and exists(select 1 from public.attendance_days a where a.company_id=company and a.employee_id=staff
          and a.work_date=p.work_date and a.active and cardinality(a.punch_ids)>0)
    ) then raise exception using errcode='23505',message='Review newly received fingerprint scans before payroll'; end if;
    if effective is not null and month_end > effective and exists(select 1 from jsonb_array_elements(coalesce(p_payload->'deductions','[]')) d where lower(trim(d->>'type'))='no_pay') then
      raise exception using errcode='22023',message='Record No Pay through the attendance register';
    end if;
    if effective is not null and exists(select 1 from public.attendance_register a where a.company_id=company and a.employee_id=staff and a.active
      and a.work_date >= greatest(month_start,effective) and a.work_date < month_end
      and a.claimed_payroll_id is null and (a.ot_pending or a.target_pending)) then
      raise exception using errcode='23505',message='Resolve pending overtime and daily target reviews before posting payroll';
    end if;
    result := private.perform_before_attendance_workflow(p_operation,p_payload-'expected_totals',p_actor);
    if p_payload ? 'expected_totals' then
      select jsonb_build_object('gross',gross_pay,'deductions',deductions_total,'contributions',employer_contributions,'net',net_pay)
        into totals from public.payrolls where id=(result->>'id')::uuid and company_id=company;
      if totals is distinct from p_payload->'expected_totals' then
        raise exception using errcode='23505',message='Payroll changed after verification. Review the latest amounts again.';
      end if;
    end if;
    return result;
  end if;
  result := private.perform_before_attendance_workflow(p_operation,p_payload,p_actor);
  if p_operation='attendance.configure' and p_payload ? 'auto_prepare' then
    update public.company_attendance_settings set auto_prepare=(p_payload->>'auto_prepare')::boolean,
      auto_prepare_actor=case when (p_payload->>'auto_prepare')::boolean then p_actor else null end where company_id=company;
  elsif p_operation='attendance.review' then
    update public.attendance_days set
      ot_reviewed=case when p_payload ? 'ot_approved' then true else ot_reviewed end,
      calculated_deduction=case when outcome='no_pay' and p_payload ? 'covered' then no_pay_rate else calculated_deduction end
    where company_id=company and id=(p_payload->>'id')::uuid;
    result := result || jsonb_build_object('current',(select to_jsonb(a) from public.attendance_days a where a.id=(p_payload->>'id')::uuid and a.company_id=company));
    insert into public.attendance_review_events(company_id,attendance_id,employee_id,work_date,actor_id,actor_name,reason,
      before_deduction,after_deduction,before_outcome,after_outcome,overtime_decision)
    select company,a.id,a.employee_id,a.work_date,p_actor,coalesce((select display_name from public.profiles where user_id=p_actor),p_actor::text),
      p_payload->>'reason',coalesce((result#>>'{previous,override_deduction}')::numeric,(result#>>'{previous,calculated_deduction}')::numeric),
      coalesce(a.override_deduction,a.calculated_deduction),result#>>'{previous,outcome}',a.outcome,
      case when p_payload ? 'ot_approved' then case when a.ot_approved then 'approved' else 'rejected' end end
    from public.attendance_days a where a.company_id=company and a.id=(p_payload->>'id')::uuid;

  end if;
  return result;
end;
$$;
create or replace view public.attendance_register with (security_invoker = true) as
select a.id,a.company_id,a.employee_id,a.daily_work_id,a.work_date,a.choice,a.notice,a.covered,a.permanent,a.outcome,a.late_minutes,a.half_hours,a.hourly_rate,a.calculated_deduction,a.override_deduction,a.ot_minutes,a.ot_rate,a.ot_approved,a.shift_start,a.shift_end,a.scheduled_shift,a.punch_ids,a.reason,a.active,a.updated_by,a.updated_at, e.name as employee_name, e.employee_no,
  w.in_time, w.out_time, w.day_hours, w.total_hours, w.reference_no,
  coalesce(a.override_deduction, a.calculated_deduction) as deduction,
  c.payroll_id as claimed_payroll_id,
  case when a.permanent then greatest(0, coalesce((select annual_leave from public.attendance_rules r
    where r.company_id = a.company_id and r.effective_date <= make_date(extract(year from a.work_date)::int,1,1)
    order by r.effective_date desc limit 1),21)
    - coalesce(o.days_used, 0)
    - (select count(*) from public.attendance_days l where l.active and l.company_id = a.company_id
       and l.employee_id = a.employee_id and l.outcome = 'paid_leave'
       and l.work_date >= date_trunc('year', a.work_date)::date and l.work_date <= a.work_date)) end as leave_remaining,
  case when a.ot_approved and not exists (
    select 1 from public.overtime_entries ot where ot.company_id = a.company_id
      and ot.employee_id = a.employee_id and ot.work_date = a.work_date and ot.status = 'posted'
  ) then coalesce(a.ot_calculated_amount,round(a.ot_minutes * a.ot_rate / 60, 2)) else 0 end as overtime_amount,
  (a.late_minutes>0 or a.departure_status in ('half_day','early_out') or a.outcome in ('pending','no_pay') or a.override_deduction is not null) as register_entry,
  a.ot_reviewed, a.target_pending, a.deductible_minutes, a.no_pay_rate,
  (a.ot_minutes > 0 and not a.ot_reviewed and not a.ot_approved and not exists (
    select 1 from public.overtime_entries ot where ot.company_id=a.company_id and ot.employee_id=a.employee_id
      and ot.work_date=a.work_date and ot.status='posted')) as ot_pending, a.late_allowance_used,a.late_allowance_remaining,a.departure_status,a.departure_deduction,a.eligible_late_minutes,a.departure_pay_action
from public.attendance_days a
join public.employees e on e.id = a.employee_id and e.company_id = a.company_id
join public.daily_target_entries w on w.id = a.daily_work_id and w.company_id = a.company_id
left join public.payroll_attendance_claims c on c.attendance_id = a.id and c.released_at is null
left join public.attendance_leave_opening o on o.company_id = a.company_id and o.employee_id = a.employee_id
  and o.leave_year = extract(year from a.work_date);

create or replace view public.attendance_punch_pairs with (security_invoker = true) as
with punch_shifts as (
  select p.id, p.company_id, p.employee_id, e.name as employee_name, p.punch_at, p.received_at,
    p.punch_at at time zone 'Asia/Colombo' as local_at,
    case when coalesce(previous_roster.scheduled_shift, lower(trim(e.shift))) = 'night'
        and s.night_end < s.night_start
        and (p.punch_at at time zone 'Asia/Colombo')::time < s.night_end + (s.night_start-s.night_end)/2 then 'night'
      when today_roster.scheduled_shift='night' and coalesce(previous_roster.scheduled_shift, lower(trim(e.shift)), 'day') <> 'night'
        and (p.punch_at at time zone 'Asia/Colombo')::time < s.night_end + (s.night_start-s.night_end)/2 then null
      else coalesce(today_roster.scheduled_shift, case coalesce(nullif(lower(trim(e.shift)), ''),'day')
        when 'day' then 'day' when 'night' then 'night' end) end as scheduled_shift,
    s.day_start, s.day_end, s.night_start, s.night_end,
    case when coalesce(previous_roster.scheduled_shift,lower(trim(e.shift)))='night'
        and (p.punch_at at time zone 'Asia/Colombo')::time < s.night_end+(s.night_start-s.night_end)/2
      then coalesce(previous_roster.scheduled_half,false) else coalesce(today_roster.scheduled_half,false) end as scheduled_half,
    c.effective_date, e.joined_date, e.left_date
  from public.attendance_punches p
  join public.employees e on e.id = p.employee_id and e.company_id = p.company_id
  join public.company_shift_settings s on s.company_id = p.company_id
  join public.company_attendance_settings c on c.company_id = p.company_id and c.mode <> 'off'
  left join public.employee_shift_roster today_roster on today_roster.company_id=p.company_id and today_roster.employee_id=p.employee_id
    and today_roster.work_date=(p.punch_at at time zone 'Asia/Colombo')::date
  left join public.employee_shift_roster previous_roster on previous_roster.company_id=p.company_id and previous_roster.employee_id=p.employee_id
    and previous_roster.work_date=(p.punch_at at time zone 'Asia/Colombo')::date-1
  where p.retained
), punch_windows as (
  select *,
    case scheduled_shift when 'day' then day_start when 'night' then night_start end as shift_start,
    case scheduled_shift when 'day' then day_end when 'night' then night_end end as shift_end
  from punch_shifts
), dated_punches as (
  select *, local_at::date - case
    -- The middle of the gap between overnight shifts separates morning OUT and evening IN.
    when shift_end < shift_start and local_at::time < shift_end + (shift_start - shift_end) / 2 then 1
    else 0
  end as work_date
  from punch_windows
), roster_windows as (
  select d.*, case when d.scheduled_half then coalesce(
    (policy.shift_policies->d.scheduled_shift->>'half_day_cutoff')::time,d.shift_end) else d.shift_end end as actual_shift_end
  from dated_punches d
  left join lateral (select r.shift_policies from public.attendance_rules r where r.company_id=d.company_id and r.effective_date<=d.work_date order by r.effective_date desc limit 1) policy on true
), minute_scans as (
  -- Retain raw scans but count repeated punches within the same local minute once.
  select distinct on (company_id, employee_id, work_date, date_trunc('minute', local_at)) *
  from roster_windows
  where work_date >= greatest(effective_date, joined_date) and (left_date is null or work_date <= left_date)
  order by company_id, employee_id, work_date, date_trunc('minute', local_at), punch_at, id
), grouped_punches as (
  select company_id, employee_id, employee_name, scheduled_shift, work_date, shift_start, actual_shift_end as shift_end,
    min(local_at) as first_local, max(local_at) as last_local,
    min(punch_at) as first_at, max(punch_at) as last_at, max(received_at) as latest_received_at,
    array_agg(id order by punch_at, id) as punch_ids,
    array_agg(punch_at order by punch_at, id) as scan_times,
    count(*)::integer as distinct_scans,
    work_date + actual_shift_end + case when actual_shift_end < shift_start then interval '1 day' else interval '0' end as ends_local
  from minute_scans
  group by company_id, employee_id, employee_name, scheduled_shift, work_date, shift_start, actual_shift_end
), classified as (
  select g.*,
    (scheduled_shift is not null and first_local::date = work_date and first_local < ends_local) as has_arrival,
    (distinct_scans >= 2) as closed_pair
  from grouped_punches g
), evaluated as (
  select g.*, policy.shift_policies->g.scheduled_shift as shift_policy, case
    when exists (select 1 from public.daily_target_entries d
      where d.company_id=g.company_id and d.employee_id=g.employee_id and d.work_date=g.work_date and d.status='posted'
        and d.updated_at < g.latest_received_at and exists (
          select 1 from public.attendance_days a where a.daily_work_id=d.id and a.active and cardinality(a.punch_ids)>0
            and (a.punch_ids[1] is distinct from g.punch_ids[1] or a.punch_ids[2] is distinct from g.punch_ids[cardinality(g.punch_ids)])
        )) then 'review'
    when exists (select 1 from public.daily_target_entries d
      where d.company_id = g.company_id and d.employee_id = g.employee_id and d.work_date = g.work_date and d.status = 'posted')
      then 'recorded'
    when g.scheduled_shift is null or g.shift_start is null or g.shift_end is null then 'shift_required'
    when g.last_at - g.first_at >= interval '1 day'
      or exists (select 1 from public.attendance_days a
        join dated_punches p on p.company_id = a.company_id and p.employee_id = a.employee_id and p.id = any(a.punch_ids)
        where a.company_id = g.company_id and a.employee_id = g.employee_id and a.active and p.work_date = g.work_date)
      then 'review'
    when not g.has_arrival then case when distinct_scans = 1 then 'missing_in' else 'review' end
    when policy.shift_policies ? g.scheduled_shift
      and now() at time zone 'Asia/Colombo' < g.ends_local + make_interval(mins=>case when (policy.shift_policies->g.scheduled_shift->>'ot_enabled')::boolean then (policy.shift_policies->g.scheduled_shift->>'ot_window_minutes')::int else 0 end+coalesce((policy.shift_policies->g.scheduled_shift->>'sync_delay_minutes')::int,0)) then 'waiting_out'
    when not g.closed_pair then case when now() at time zone 'Asia/Colombo' < g.ends_local then 'waiting_out' else 'missing_out' end
    when policy.shift_policies ? g.scheduled_shift and g.last_local > g.ends_local + make_interval(mins=>case when (policy.shift_policies->g.scheduled_shift->>'ot_enabled')::boolean then (policy.shift_policies->g.scheduled_shift->>'ot_window_minutes')::int else 0 end) then 'review'
    when policy.shift_policies ? g.scheduled_shift and g.last_local < g.ends_local then 'review'
    when g.last_local >= g.ends_local
      or (g.shift_end < g.shift_start and g.last_local::date = g.work_date + 1 and now() at time zone 'Asia/Colombo' >= g.ends_local) then 'ready'
    when now() at time zone 'Asia/Colombo' < g.ends_local then 'waiting_out'
    else 'review'
  end as status
  from classified g
  left join lateral (select r.shift_policies from public.attendance_rules r where r.company_id=g.company_id and r.effective_date<=g.work_date order by r.effective_date desc limit 1) policy on true
), summarized as (
  select g.*,
    (select jsonb_agg(jsonb_build_object('id',g.punch_ids[n],'at',g.scan_times[n],'direction',
      case when not coalesce(g.has_arrival,false) then
        case when g.scheduled_shift is not null and g.distinct_scans=1 then 'out' else 'unclassified' end
      when n=1 then 'in'
      when n=g.distinct_scans and g.closed_pair and (g.status<>'waiting_out' or g.last_local>=g.ends_local) then 'out'
      else 'unclassified' end) order by n)
      from generate_subscripts(g.scan_times,1) as scan(n)) as scan_sequence,
    null::integer as break_minutes,
    case when g.has_arrival and g.closed_pair and (g.status<>'waiting_out' or g.last_local>=g.ends_local)
      then floor(extract(epoch from(g.last_at-g.first_at))/60)::integer end as worked_minutes
  from evaluated g
)
select punch_ids[1] as id, company_id, employee_id, employee_name, work_date, scheduled_shift, status,
  case when has_arrival then first_at end as in_at,
  case when (has_arrival and closed_pair and (status<>'waiting_out' or last_local>=ends_local)) or (scheduled_shift is not null and not has_arrival and distinct_scans = 1) then last_at end as out_at,
  case when status = 'ready' or (status='review' and has_arrival and closed_pair and shift_policy is not null and last_local<ends_local) then array[punch_ids[1], punch_ids[cardinality(punch_ids)]] end as pair_ids,
  first_at as first_scan_at,
  case when distinct_scans >= 2 then last_at end as last_scan_at,
  scan_sequence, break_minutes, worked_minutes,
  shift_start, shift_end,
  case when has_arrival then greatest(0,extract(epoch from(date_trunc('minute',first_local)-(work_date+shift_start)))/60)::integer end as late_minutes,
  case when (case when shift_policy is null then scheduled_shift='day' else (shift_policy->>'ot_enabled')::boolean end) and has_arrival and closed_pair and (status<>'waiting_out' or last_local>=ends_local)
    then greatest(0,floor(extract(epoch from(least(last_local,case when shift_policy is null then last_local else ends_local+make_interval(mins=>(shift_policy->>'ot_window_minutes')::int) end)-greatest(first_local,ends_local)))/60))::integer end as ot_minutes,
  case when has_arrival and closed_pair and status<>'waiting_out' and shift_policy is not null then
    case when last_local>=ends_local then 'full_day'
    when (shift_policy->>'half_day_cutoff')::time<>shift_end and last_local < work_date+(shift_policy->>'half_day_cutoff')::time+case when (shift_policy->>'half_day_cutoff')::time<=shift_start then interval '1 day' else interval '0' end then 'half_day'
    else 'early_out' end end as departure_status
from summarized;


create or replace view public.attendance_history with (security_invoker = true) as
select
  work.id,
  work.company_id,
  work.employee_id,
  work.employee_name,
  work.work_date,
  work.in_time,
  work.out_time,
  work.is_absent,
  coalesce(attendance.late_minutes > 0, work.is_late) as is_late,
  coalesce(attendance.choice, case when work.is_absent then 'absent' else 'present' end) as choice,
  attendance.outcome,
  attendance.ot_minutes,
  to_jsonb(attendance) as attendance,
  null::text as fingerprint_status,
  null::timestamptz as first_scan_at,
  null::timestamptz as last_scan_at,
  null::jsonb as scan_sequence,
  null::integer as break_minutes,
  null::integer as worked_minutes,
  attendance.late_minutes as preview_late_minutes, attendance.ot_minutes as preview_ot_minutes, attendance.departure_status
from public.daily_target_work_view work
left join public.attendance_register attendance
  on attendance.daily_work_id = work.id and attendance.company_id = work.company_id and attendance.active
where work.status = 'posted'
union all
select
  pair.id,
  pair.company_id,
  pair.employee_id,
  pair.employee_name,
  pair.work_date,
  (pair.in_at at time zone 'Asia/Colombo')::time,
  (pair.out_at at time zone 'Asia/Colombo')::time,
  false,
  coalesce(pair.late_minutes > 0,false),
  'present'::text,
  'pending'::text,
  pair.ot_minutes,
  null::jsonb,
  pair.status,
  pair.first_scan_at,
  pair.last_scan_at,
  pair.scan_sequence,
  pair.break_minutes,
  pair.worked_minutes, pair.late_minutes, pair.ot_minutes, pair.departure_status
from public.attendance_punch_pairs pair
where pair.status <> 'recorded';




-- Keep the original automatic attendance line types for existing payroll consumers.
do $$
declare definition text;
begin
  definition := pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
  if position('''Late attendance''' in definition)=0 then
    raise exception 'Expected attendance payroll calculation was not found';
  end if;
  definition := replace(definition,
    'case when a.outcome = ''no_pay'' then ''No Pay'' else ''Late attendance'' end',
    'case when a.outcome = ''no_pay'' then ''No Pay'' when a.departure_status = ''half_day'' then ''Half Day attendance'' when a.departure_status = ''early_out'' then ''Early Out attendance'' else ''Late attendance'' end');
  definition := replace(definition,'''Attendance OT · '' || a.work_date','''Attendance '' || initcap(a.scheduled_shift) || '' OT · '' || a.work_date');
  if position('selected_punches := case when chosen = ''present''' in definition)=0 then
    raise exception 'Expected shift calculation was not found';
  end if;
  definition := replace(definition,'selected_punches := case when chosen = ''present''',
    'if previous.id is null and exists(select 1 from public.employee_shift_roster r where r.company_id=company and r.employee_id=employee.id and r.work_date=work_day and r.scheduled_half and r.scheduled_shift=case when night_shift then ''night'' else ''day'' end) then
      shift_end_input := coalesce(((private.attendance_rules_on(company,work_day)).shift_policies->(case when night_shift then ''night'' else ''day'' end)->>''half_day_cutoff'')::time,shift_end_input);
    end if;
    selected_punches := case when chosen = ''present''');
  execute definition;
end;
$$;

create function private.prepare_scheduled_attendance() returns void
language plpgsql security definer set search_path='' as $$
declare
  settings public.company_attendance_settings;
  today date := (now() at time zone 'Asia/Colombo')::date;
begin
  for settings in select * from public.company_attendance_settings
    where auto_prepare and auto_prepare_actor is not null and mode<>'off' loop
    begin
      perform set_config('request.jwt.claim.sub',settings.auto_prepare_actor::text,true);
      perform set_config('app.current_company_id',settings.company_id::text,true);
      perform set_config('app.erp_rpc_guard','enabled',true);
      if not private.can_access_company(settings.company_id) then continue; end if;
      perform private.perform_operation_v2('attendance.prepare',
        jsonb_build_object('from_date',settings.effective_date,'to_date',today),settings.auto_prepare_actor);
    exception when others then
      raise warning 'Scheduled attendance preparation failed for company %: %',settings.company_id,sqlerrm;
    end;
  end loop;
end;
$$;
revoke all on function private.prepare_scheduled_attendance() from public,anon,authenticated,service_role;
-- Hosted Supabase supports pg_cron. Local installations may have it disabled.
do $$
begin
  if not exists(select 1 from pg_extension where extname='pg_cron') then
    begin
      create extension if not exists pg_cron;
    exception when insufficient_privilege or feature_not_supported or object_not_in_prerequisite_state then
      raise notice 'pg_cron unavailable. Enable it and schedule private.prepare_scheduled_attendance() to run every 5 minutes.';
    end;
  end if;
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('ck-attendance-prepare','*/5 * * * *','select private.prepare_scheduled_attendance()');
  end if;
end;
$$;

notify pgrst,'reload schema';
commit;
