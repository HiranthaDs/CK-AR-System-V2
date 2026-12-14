begin;

create table public.company_attendance_settings (
  company_id uuid primary key references public.companies(id),
  mode text not null check (mode in ('off', 'attendance', 'preview', 'payroll')),
  effective_date date not null
);

create table public.attendance_days (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  employee_id uuid not null references public.employees(id),
  daily_work_id uuid not null unique references public.daily_target_entries(id),
  work_date date not null,
  choice text not null check (choice in ('present', 'absent', 'no_pay')),
  notice boolean,
  covered boolean,
  permanent boolean,
  outcome text not null check (outcome in ('present', 'paid_leave', 'covered', 'no_pay', 'pending')),
  late_minutes integer not null default 0 check (late_minutes >= 0),
  half_hours integer not null default 0 check (half_hours >= 0),
  hourly_rate numeric not null default 0,
  calculated_deduction numeric(20,2) not null default 0,
  override_deduction numeric(20,2) check (override_deduction >= 0 and override_deduction < 'Infinity'::numeric),
  ot_minutes integer not null default 0 check (ot_minutes >= 0),
  ot_rate numeric(20,2) not null default 0,
  ot_approved boolean not null default false,
  shift_start time,
  shift_end time,
  scheduled_shift text not null check (scheduled_shift in ('day','night')),
  punch_ids uuid[] not null default '{}',
  reason text,
  active boolean not null default true,
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);
create unique index attendance_one_active_day on public.attendance_days(company_id, employee_id, work_date) where active;
create index attendance_days_company_date on public.attendance_days(company_id, work_date, id);

create table public.attendance_leave_opening (
  company_id uuid not null references public.companies(id),
  employee_id uuid not null references public.employees(id),
  leave_year integer not null check (leave_year between 1900 and 9999),
  days_used integer not null check (days_used between 0 and 21),
  primary key (company_id, employee_id, leave_year)
);
create table public.payroll_attendance_claims (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  attendance_id uuid not null references public.attendance_days(id),
  payroll_id uuid not null references public.payrolls(id),
  deduction numeric(20,2) not null,
  overtime numeric(20,2) not null,
  released_at timestamptz
);
create unique index payroll_attendance_one_claim on public.payroll_attendance_claims(attendance_id) where released_at is null;

insert into public.permissions(code, description) values ('attendance.supervise', 'Supervise attendance')
on conflict (code) do nothing;
insert into public.role_permissions(role_id, permission_id)
select r.id, p.id from public.roles r cross join public.permissions p
where r.code in ('admin', 'payroll') and p.code = 'attendance.supervise'
on conflict do nothing;

alter table public.company_attendance_settings enable row level security;
alter table public.attendance_days enable row level security;
alter table public.attendance_leave_opening enable row level security;
alter table public.payroll_attendance_claims enable row level security;
revoke all on public.company_attendance_settings, public.attendance_days, public.attendance_leave_opening,
  public.payroll_attendance_claims from public, anon, authenticated;
grant select on public.company_attendance_settings, public.attendance_days, public.attendance_leave_opening,
  public.payroll_attendance_claims to authenticated;

create policy attendance_settings_read on public.company_attendance_settings for select to authenticated
using (private.has_company_any_permission(company_id, array['employees.read','employees.write','payroll.read','payroll.write','attendance.supervise']));
create policy attendance_days_read on public.attendance_days for select to authenticated
using (private.has_company_any_permission(company_id, array['employees.write','payroll.read','payroll.write','attendance.supervise']));
create policy attendance_leave_read on public.attendance_leave_opening for select to authenticated
using (private.has_company_any_permission(company_id, array['employees.write','payroll.read','attendance.supervise']));
create policy attendance_claim_read on public.payroll_attendance_claims for select to authenticated
using (private.has_company_any_permission(company_id, array['employees.write','payroll.read','payroll.write','attendance.supervise']));

create view public.attendance_register with (security_invoker = true) as
select a.*, e.name as employee_name, e.employee_no,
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
  ) then round(a.ot_minutes * a.ot_rate / 60, 2) else 0 end as overtime_amount
from public.attendance_days a
join public.employees e on e.id = a.employee_id and e.company_id = a.company_id
join public.daily_target_entries w on w.id = a.daily_work_id and w.company_id = a.company_id
left join public.payroll_attendance_claims c on c.attendance_id = a.id and c.released_at is null
left join public.attendance_leave_opening o on o.company_id = a.company_id and o.employee_id = a.employee_id
  and o.leave_year = extract(year from a.work_date);
revoke all on public.attendance_register from public, anon, authenticated;
grant select on public.attendance_register to authenticated;

-- Recalculate dated leave in work-date order while the dispatcher holds the employee lock.
create function private.rebalance_attendance_leave(p_company uuid, p_employee uuid, p_year integer)
returns void language plpgsql set search_path = '' as $$
declare
  entry record;
  remaining integer := 21;
  decision text;
begin
  remaining := remaining - coalesce((
    select days_used from public.attendance_leave_opening
    where company_id = p_company and employee_id = p_employee and leave_year = p_year
  ), 0);
  for entry in select a.id, a.outcome from public.attendance_days a
    where a.active and a.company_id = p_company and a.employee_id = p_employee
      and a.permanent and a.choice = 'absent' and a.notice
      and a.work_date >= make_date(p_year, 1, 1) and a.work_date < make_date(p_year + 1, 1, 1)
    order by a.work_date
  loop
    decision := case when remaining > 0 then 'paid_leave' else 'no_pay' end;
    remaining := greatest(remaining - 1, 0);
    if entry.outcome <> decision then
      if exists (select 1 from public.payroll_attendance_claims where attendance_id = entry.id and released_at is null) then
        raise exception using errcode = '23505', message = 'This leave change affects posted payroll. Reverse or correct that payroll first.';
      end if;
      update public.attendance_days set outcome = decision,
        calculated_deduction = case when decision = 'no_pay' then 1200 else 0 end,
        override_deduction = null, updated_at = clock_timestamp()
      where id = entry.id;
    end if;
  end loop;
end;
$$;

alter table public.daily_target_entries drop constraint daily_target_rates_valid;
alter table public.daily_target_entries add constraint daily_target_rates_valid check (
  hourly_target >= 0 and daily_target = round(hourly_target * target_hours, 2)
  and target_percent between 0 and 100 and target_amount = round(daily_target * target_percent / 100, 2)
);

create function private.save_attendance_daily_work(v_payload jsonb, p_actor uuid, p_shift_start time, p_shift_end time, p_night boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_company_id uuid := private.current_company_id();
  v_employee_id uuid;
  v_id uuid;
  v_date date;
  v_reference text;
  p_operation text := 'daily_target.upsert';
  v_monthly_incentive numeric(20,2);
  v_target_hours numeric(5,2);
  v_hourly_target numeric(20,2);
  v_daily_target numeric(20,2);
  v_target_percent numeric(5,2);
  v_target_amount numeric(20,2);
  v_is_absent boolean;
  v_in_time time without time zone;
  v_out_time time without time zone;
  v_day_start time without time zone;
  v_day_end time without time zone;
  v_in_ts timestamp;
  v_out_ts timestamp;
  v_day_start_ts timestamp;
  v_day_end_ts timestamp;
  v_total_hours numeric(6,2) := 0;
  v_day_hours numeric(6,2) := 0;
  v_night_ot_hours numeric(6,2) := 0;
  v_revision integer := 1;
  v_replaces_id uuid;
  v_daily_old public.daily_target_entries%rowtype;
begin
    perform private.assert_permission('employees.write');
    v_employee_id := (v_payload ->> 'employee_id')::uuid;
    v_date := (v_payload ->> 'work_date')::date;
    v_is_absent := coalesce((v_payload ->> 'is_absent')::boolean, false);

    insert into public.company_shift_settings (company_id, updated_by)
    values (v_company_id, p_actor)
    on conflict (company_id) do nothing;

    select e.monthly_incentive
    into v_monthly_incentive
    from public.employees e
    where e.id = v_employee_id
      and e.company_id = v_company_id
      and e.status = 'active';
    if not found then
      raise exception using errcode = 'P0001', message = 'Active employee not found';
    end if;

    v_day_start := p_shift_start;
    v_day_end := p_shift_end;
    if v_is_absent then
      v_target_hours := 0;
      v_target_percent := 0;
    else
      v_in_time := (v_payload ->> 'in_time')::time;
      v_out_time := (v_payload ->> 'out_time')::time;
      v_target_hours := pg_catalog.round((v_payload ->> 'target_hours')::numeric, 2);
      v_target_percent := pg_catalog.round((v_payload ->> 'target_percent')::numeric, 2);
      if v_target_hours <= 0 or v_target_hours > 8
         or v_target_hours::text in ('NaN', 'Infinity', '-Infinity') then
        raise exception using errcode = '22023', message = 'Target Hours must be greater than 0 and no more than 8';
      end if;
      if v_target_percent < 0 or v_target_percent > 100
         or v_target_percent::text in ('NaN', 'Infinity', '-Infinity') then
        raise exception using errcode = '22023', message = 'Target percentage must be between 0 and 100';
      end if;

      if v_in_time is null or v_out_time is null or v_in_time = v_out_time then
        raise exception using errcode = '22023', message = 'Enter distinct In and Out times';
      end if;
      v_in_ts := v_date + v_in_time;
      v_day_start_ts := v_date + v_day_start;
      v_day_end_ts := v_date + v_day_end;
      if v_day_end_ts <= v_day_start_ts then
        v_day_end_ts := v_day_end_ts + interval '1 day';
        if v_in_time <= v_day_end then v_in_ts := v_in_ts + interval '1 day'; end if;
      end if;
      v_out_ts := date_trunc('day', v_in_ts) + (v_out_time - time '00:00');
      if v_out_ts < v_in_ts then v_out_ts := v_out_ts + interval '1 day'; end if;
      v_total_hours := round(extract(epoch from (v_out_ts - v_in_ts)) / 3600, 2);
      v_day_hours := round(least(8, greatest(0, extract(epoch from
        (least(v_out_ts, v_day_end_ts) - greatest(v_in_ts, v_day_start_ts))) / 3600)), 2);
      if not p_night then
        v_night_ot_hours := round(greatest(0, extract(epoch from
          (v_out_ts - greatest(v_in_ts, v_day_end_ts))) / 3600), 2);
      end if;
      if v_target_hours > least(8::numeric, v_total_hours) then
        raise exception using errcode = '22023', message = 'Target Hours cannot exceed the employee total working hours';
      end if;
    end if;

    if nullif(v_payload ->> 'id', '') is not null then
      v_id := (v_payload ->> 'id')::uuid;
      select * into v_daily_old
      from public.daily_target_entries dt
      where dt.id = v_id and dt.company_id = v_company_id
      for update;
      if not found then
        raise exception using errcode = 'P0001', message = 'Daily Target record not found';
      end if;
      if v_daily_old.status <> 'posted' then
        raise exception using errcode = 'P0001', message = 'Reversed Daily Target cannot be edited';
      end if;
      if exists (
        select 1 from public.payroll_daily_target_claims c
        where c.daily_target_id = v_id and c.is_active
      ) then
        raise exception using errcode = 'P0001', message = 'Claimed Daily Target cannot be edited';
      end if;
      if exists (
        select 1 from public.overtime_entries ot
        where ot.company_id = v_company_id
          and ot.employee_id = v_daily_old.employee_id
          and ot.work_date = v_daily_old.work_date
          and ot.status = 'posted'
      ) then
        raise exception using errcode = 'P0001', message = 'Reverse the linked OT record before correcting this Daily Work record';
      end if;
      update public.daily_target_entries
      set status = 'reversed',
          reversed_at = pg_catalog.clock_timestamp(),
          reversed_by = p_actor,
          reversal_reason = 'Replaced by corrected Daily Work',
          updated_at = pg_catalog.clock_timestamp(),
          updated_by = p_actor
      where id = v_id;
      v_replaces_id := v_id;
      v_revision := v_daily_old.revision + 1;
    end if;

    v_hourly_target := case
      when v_is_absent then 0
      else pg_catalog.round(v_monthly_incentive / 200, 2)
    end;
    v_daily_target := pg_catalog.round(v_hourly_target * v_target_hours, 2);
    v_target_amount := pg_catalog.round(v_daily_target * v_target_percent / 100, 2);
    v_id := pg_catalog.gen_random_uuid();
    v_reference := private.new_reference('DT');
    insert into public.daily_target_entries (
      id, company_id, reference_no, employee_id, work_date, target_hours,
      hourly_target, daily_target, target_percent, target_amount,
      is_absent, in_time, out_time, total_hours, day_hours, night_ot_hours,
      activity, notes, revision, replaces_id, created_by, updated_by
    ) values (
      v_id, v_company_id, v_reference, v_employee_id, v_date, v_target_hours,
      v_hourly_target, v_daily_target, v_target_percent, v_target_amount,
      v_is_absent, v_in_time, v_out_time, v_total_hours, v_day_hours, v_night_ot_hours,
      nullif(pg_catalog.left(pg_catalog.btrim(v_payload ->> 'activity'), 2000), ''),
      nullif(pg_catalog.left(pg_catalog.btrim(v_payload ->> 'notes'), 2000), ''),
      v_revision, v_replaces_id, p_actor, p_actor
    );
    return pg_catalog.jsonb_build_object(
      'ok', true, 'operation', p_operation, 'id', v_id,
      'reference_no', v_reference, 'idempotent', false
    );
end;
$$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_operation_before_attendance;

create function private.perform_operation_v2(p_operation text, p_payload jsonb, p_actor uuid)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  company uuid := private.current_company_id();
  settings public.company_attendance_settings%rowtype;
  employee public.employees%rowtype;
  shifts public.company_shift_settings%rowtype;
  previous public.attendance_days%rowtype;
  work public.daily_target_entries%rowtype;
  result jsonb;
  payload jsonb := p_payload;
  employee_id_input uuid;
  work_day date;
  month_start date;
  month_end date;
  day_id uuid;
  chosen text;
  decision text;
  notice_input boolean;
  night_shift boolean;
  shift_start_input time;
  shift_end_input time;
  arrival timestamp;
  departure timestamp;
  shift_start_at timestamp;
  shift_end_at timestamp;
  minutes_late integer := 0;
  minutes_ot integer := 0;
  blocks integer := 0;
  late_rate numeric := 0;
  late_basic numeric;
  selected_punches uuid[];
  punch_count integer;
  rate_ot numeric := 0;
  ids uuid[];
  earnings jsonb;
  deductions jsonb;
begin
  if p_operation not in ('attendance.configure','attendance.review','attendance.opening','attendance.device','attendance.assign',
      'daily_target.upsert','daily_target.reverse','overtime.upsert','payroll.post','payroll.reverse','system.purge_business_data') then
    return private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
  end if;
  if p_actor is null or p_actor <> (select auth.uid()) or company is null
    or current_setting('app.erp_rpc_guard', true) is distinct from 'enabled' then
    raise exception using errcode = '42501', message = 'Attendance requires an authenticated company operation';
  end if;
  select s.* into settings from public.company_attendance_settings s where s.company_id = company;

  if p_operation = 'attendance.configure' then
    perform private.assert_permission('system.admin');
    insert into public.company_attendance_settings values (company, payload->>'mode', (payload->>'effective_date')::date)
    on conflict (company_id) do update set mode = excluded.mode, effective_date = excluded.effective_date;
    return jsonb_build_object('ok', true, 'operation', p_operation, 'id', company);
  elsif p_operation in ('attendance.device','attendance.assign') then
    return private.manage_attendance_devices(p_operation, payload, p_actor, company);
  elsif p_operation = 'system.purge_business_data' then
    delete from public.payroll_attendance_claims where company_id = company;
    delete from public.attendance_days where company_id = company;
    delete from public.attendance_leave_opening where company_id = company;
    delete from public.attendance_punches where company_id = company;
    delete from public.attendance_assignments where company_id = company;
    return private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
  elsif p_operation = 'payroll.reverse' then
    result := private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
    update public.payroll_attendance_claims set released_at = now()
    where company_id = company and payroll_id = (payload->>'id')::uuid and released_at is null;
    return result;
  end if;

  -- Client entry lines cannot impersonate attendance-derived payroll amounts.
  if p_operation = 'payroll.post' then
    if exists (select 1 from jsonb_array_elements(coalesce(payload->'deductions','[]')) d
               where lower(trim(d->>'type')) in ('attendance_late','attendance_no_pay'))
       or exists (select 1 from jsonb_array_elements(coalesce(payload->'earnings','[]')) e
               where lower(trim(e->>'type')) = 'attendance_overtime') then
      raise exception using errcode = '22023', message = 'Attendance payroll lines are calculated by the system';
    end if;
    if settings.mode is distinct from 'payroll' then
      return private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
    end if;
  end if;

  if p_operation in ('daily_target.upsert','daily_target.reverse') then
    perform private.assert_permission('employees.write');
  elsif p_operation in ('attendance.review','attendance.opening') then
    perform private.assert_permission('attendance.supervise');
  elsif p_operation = 'payroll.post' then
    perform private.assert_permission('payroll.write');
  elsif p_operation = 'overtime.upsert' then
    perform private.assert_permission('employees.write');
  end if;

  if p_operation in ('daily_target.reverse','daily_target.upsert') and payload->>'id' is not null then
    select w.* into work from public.daily_target_entries w
    where w.id = (payload->>'id')::uuid and w.company_id = company;
  elsif p_operation = 'attendance.review' then
    select a.* into previous from public.attendance_days a
    where a.id = (payload->>'id')::uuid and a.company_id = company and a.active;
    if not found then raise exception using errcode = '22023', message = 'Attendance revision is unavailable'; end if;
  elsif p_operation = 'overtime.upsert' then
    -- Existing OT callers supply employee_id and date.
    null;
  end if;
  employee_id_input := coalesce(work.employee_id, previous.employee_id, (payload->>'employee_id')::uuid);
  select e.* into employee from public.employees e where e.id = employee_id_input and e.company_id = company for update;
  work_day := coalesce(work.work_date, previous.work_date, (payload->>'work_date')::date);

  if work.id is not null then
    select a.* into previous from public.attendance_days a where a.daily_work_id = work.id and a.active;
  end if;
  if previous.id is not null and p_operation <> 'payroll.post'
    and exists (select 1 from public.payroll_attendance_claims c where c.attendance_id = previous.id and c.released_at is null) then
    raise exception using errcode = '23505', message = 'This day is claimed by payroll. Correct that payroll first.';
  end if;

  case p_operation
    when 'attendance.opening' then
      if employee.id is null then raise exception using errcode = '22023', message = 'Employee is unavailable'; end if;
      insert into public.attendance_leave_opening values (company, employee.id, (payload->>'year')::int, (payload->>'days_used')::int)
      on conflict (company_id, employee_id, leave_year) do update set days_used = excluded.days_used;
      perform private.rebalance_attendance_leave(company, employee.id, (payload->>'year')::int);
      return jsonb_build_object('ok', true, 'operation', p_operation, 'id', employee.id);
    when 'attendance.review' then
      select a.* into previous from public.attendance_days a where a.id = previous.id and a.active for update;
      if previous.id is null or (payload->>'expected_updated_at')::timestamptz is distinct from previous.updated_at then
        raise exception using errcode = '23505', message = 'Attendance changed. Reload the record before reviewing it.';
      end if;
      if exists (select 1 from public.payroll_attendance_claims where attendance_id = previous.id and released_at is null) then
        raise exception using errcode = '23505', message = 'This day is claimed by payroll';
      end if;
      if trim(coalesce(payload->>'reason','')) = '' then raise exception using errcode = '22023', message = 'Enter a correction reason'; end if;
      if payload->>'covered' is not null and (previous.choice <> 'absent' or previous.permanent is distinct from false
          or previous.notice is distinct from true) then
        raise exception using errcode = '22023', message = 'Covering is for reported non-permanent absences';
      end if;
      if payload->>'override_deduction' is not null and previous.outcome not in ('present','no_pay') then
        raise exception using errcode = '22023', message = 'Resolve the attendance decision before overriding its amount';
      end if;
      if (payload->>'ot_approved')::boolean is true and (previous.ot_minutes <= 0 or previous.ot_rate <= 0) then
        raise exception using errcode = '22023', message = 'Approved overtime requires worked minutes and an employee OT rate';
      end if;
      update public.attendance_days a set
        covered = coalesce((payload->>'covered')::boolean, a.covered),
        outcome = case when payload->>'covered' is null then a.outcome
          when (payload->>'covered')::boolean then 'covered' else 'no_pay' end,
        calculated_deduction = case when payload->>'covered' is null then a.calculated_deduction
          when (payload->>'covered')::boolean then 0 else 1200 end,
        override_deduction = case when payload ? 'override_deduction' then (payload->>'override_deduction')::numeric
          when payload->>'covered' is not null then null else a.override_deduction end,
        ot_approved = coalesce((payload->>'ot_approved')::boolean, a.ot_approved),
        reason = left(trim(payload->>'reason'),500), updated_by = p_actor, updated_at = clock_timestamp()
      where a.id = previous.id;
      return jsonb_build_object('ok', true, 'operation', p_operation, 'id', previous.id, 'reason', payload->>'reason',
        'previous', to_jsonb(previous), 'current', (select to_jsonb(a) from public.attendance_days a where a.id = previous.id));
    when 'daily_target.reverse' then
      result := private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
      if previous.id is not null then
        update public.attendance_days set active = false where id = previous.id;
        perform private.rebalance_attendance_leave(company, employee.id, extract(year from work_day)::int);
      end if;
      return result;
    when 'overtime.upsert' then
      if exists (
        select 1 from public.attendance_days a join public.payroll_attendance_claims c on c.attendance_id = a.id
        where a.active and a.company_id = company and a.employee_id = employee.id and a.work_date = work_day
          and c.released_at is null and c.overtime > 0
      ) then raise exception using errcode = '23505', message = 'Attendance overtime has already been paid'; end if;
      return private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
    when 'daily_target.upsert' then
      chosen := payload->>'attendance_choice';
      if previous.id is null and (coalesce(settings.mode,'off') = 'off' or work_day < settings.effective_date) then
        return private.perform_operation_before_attendance(p_operation, p_payload, p_actor);
      end if;
      if work.id is not null and (work.employee_id <> (payload->>'employee_id')::uuid or work.work_date <> (payload->>'work_date')::date) then
        raise exception using errcode = '22023', message = 'Reverse this entry to change its employee or date';
      end if;
      if previous.id is not null then
        perform private.assert_permission('attendance.supervise');
        if trim(coalesce(payload->>'attendance_reason','')) = '' then
          raise exception using errcode = '22023', message = 'Enter a reason for the attendance correction';
        end if;
      end if;
      if chosen is null then raise exception using errcode = '22023', message = 'Select the attendance status'; end if;
      if chosen not in ('present','absent','no_pay') or (chosen = 'absent' and payload->>'absence_notice' is null) then
        raise exception using errcode = '22023', message = 'Select attendance and whether the absence was reported';
      end if;
      if employee.id is null or work_day < employee.joined_date or work_day > employee.left_date then
        raise exception using errcode = '22023', message = 'Work date is outside this employee’s employment';
      end if;
      select * into shifts from public.company_shift_settings where company_id = company;
      night_shift := coalesce(payload->>'scheduled_shift', case when lower(trim(employee.shift)) = 'night' then 'night' else 'day' end) = 'night';
      if chosen = 'present' and lower(trim(employee.shift)) in ('rotating','flexible') and payload->>'scheduled_shift' is null then
        raise exception using errcode = '22023', message = 'Select the scheduled shift for this date';
      end if;
      shift_start_input := coalesce(case when previous.scheduled_shift = case when night_shift then 'night' else 'day' end
          then previous.shift_start end,
        case when night_shift then shifts.night_start else shifts.day_start end, case when night_shift then '17:30' else '08:30' end::time);
      shift_end_input := coalesce(case when previous.scheduled_shift = case when night_shift then 'night' else 'day' end
          then previous.shift_end end,
        case when night_shift then shifts.night_end else shifts.day_end end, case when night_shift then '08:30' else '17:30' end::time);
      selected_punches := case when chosen = 'present' then previous.punch_ids end;
      if chosen = 'present' and payload ? 'punch_ids' then
        select array_agg(id order by punch_at), count(*) into selected_punches, punch_count
        from public.attendance_punches
        where company_id = company and employee_id = employee.id
          and id in (select value::uuid from jsonb_array_elements_text(payload->'punch_ids'));
        if punch_count <> 2 or not exists (
          select 1 from public.attendance_punches
          where id = selected_punches[1] and (punch_at at time zone 'Asia/Colombo')::date = work_day
        ) or exists (
          select 1 from public.attendance_days a where a.active and a.employee_id = employee.id
            and a.id is distinct from previous.id and a.punch_ids && selected_punches
        ) then
          raise exception using errcode = '22023', message = 'Select two unused punches for this employee and shift';
        end if;
      end if;
      payload := payload || jsonb_build_object('is_absent', chosen <> 'present');
      if chosen <> 'present' then
        payload := (payload - 'in_time' - 'out_time' - 'activity' - 'notes') || jsonb_build_object('target_hours',0,'target_percent',0);
      end if;
      result := private.save_attendance_daily_work(payload, p_actor, shift_start_input, shift_end_input, night_shift);
      if previous.id is not null then update public.attendance_days set active = false where id = previous.id; end if;
      notice_input := case when chosen = 'absent' then (payload->>'absence_notice')::boolean end;
      decision := case when chosen = 'present' then 'present'
        when chosen = 'no_pay' or notice_input = false then 'no_pay' else 'pending' end;
      if chosen = 'present' then
        shift_start_at := work_day + shift_start_input;
        shift_end_at := work_day + shift_end_input;
        arrival := work_day + (payload->>'in_time')::time;
        if shift_end_at <= shift_start_at then
          shift_end_at := shift_end_at + interval '1 day';
          if arrival <= work_day + shift_end_input then arrival := arrival + interval '1 day'; end if;
        end if;
        departure := date_trunc('day',arrival) + ((payload->>'out_time')::time - time '00:00');
        if departure < arrival then departure := departure + interval '1 day'; end if;
        minutes_late := greatest(0, extract(epoch from (date_trunc('minute',arrival) - date_trunc('minute',shift_start_at))) / 60);
        blocks := (minutes_late + 29) / 30;
        select h.monthly_rate, h.ot_rate into late_basic, rate_ot from public.employee_compensation_history h
        where h.company_id = company and h.employee_id = employee.id and h.effective_from <= work_day
        order by h.effective_from desc, h.changed_at desc limit 1;
        late_basic := coalesce(late_basic, employee.monthly_rate, 0);
        rate_ot := coalesce(rate_ot, employee.ot_rate, 0);
        if blocks > 0 and late_basic <= 0 then decision := 'pending'; end if;
        late_rate := (late_basic + employee.monthly_incentive) / 200;
        if previous.choice = 'present' and previous.hourly_rate > 0 then
          late_rate := previous.hourly_rate;
          rate_ot := previous.ot_rate;
        end if;
        if not night_shift then
          minutes_ot := greatest(0, floor(extract(epoch from (departure - greatest(arrival,shift_end_at))) / 60));
        end if;
      end if;
      insert into public.attendance_days(company_id, employee_id, daily_work_id, work_date, choice,
        notice, covered, permanent, outcome, late_minutes, half_hours, hourly_rate, calculated_deduction,
        ot_minutes, ot_rate, shift_start, shift_end, scheduled_shift, punch_ids, reason, updated_by)
      values (company, employee.id, (result->>'id')::uuid, work_day, chosen, notice_input,
        case when chosen = 'absent' and notice_input and previous.choice = 'absent' then previous.covered end,
        case when lower(trim(employee.employment_type)) = 'permanent' then true
          when lower(trim(employee.employment_type)) in ('contract','temporary','casual','part time','part-time') then false end,
        case when decision = 'pending' and chosen = 'absent' and notice_input and previous.covered is not null
          then case when previous.covered then 'covered' else 'no_pay' end else decision end,
        minutes_late, blocks, late_rate,
        case when decision = 'no_pay' or (decision = 'pending' and chosen = 'absent' and notice_input and previous.covered = false)
          then 1200 when decision = 'present' then round(blocks * late_rate / 2,2) else 0 end,
        minutes_ot, rate_ot, shift_start_input, shift_end_input, case when night_shift then 'night' else 'day' end,
        coalesce(selected_punches,'{}'), nullif(left(trim(payload->>'attendance_reason'),500),''), p_actor);
      perform private.rebalance_attendance_leave(company, employee.id, extract(year from work_day)::int);
      return result || jsonb_build_object('attendance_choice', chosen, 'reason', payload->>'attendance_reason',
        'superseded_attendance_id', previous.id);
    when 'payroll.post' then
      if coalesce(payload->>'salary_month','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
        raise exception using errcode = '22023', message = 'Salary month must use YYYY-MM';
      end if;
      month_start := ((payload->>'salary_month') || '-01')::date;
      month_end := (month_start + interval '1 month')::date;
      if exists (select 1 from public.attendance_days a where a.active and a.company_id = company and a.employee_id = employee.id
        and a.work_date >= greatest(month_start, settings.effective_date) and a.work_date < month_end and a.outcome = 'pending')
      then raise exception using errcode = '23505', message = 'Resolve pending attendance decisions for this salary month'; end if;
      if exists (
        select 1 from public.attendance_punches scan
        where scan.company_id = company and scan.employee_id = employee.id and scan.retained
          and (scan.punch_at at time zone 'Asia/Colombo')::date >= greatest(month_start, settings.effective_date)
          and (scan.punch_at at time zone 'Asia/Colombo')::date < month_end
          and not exists (
            select 1 from public.attendance_days a where a.active and a.company_id = company and a.employee_id = employee.id
              and (scan.id = any(a.punch_ids) or a.work_date = (scan.punch_at at time zone 'Asia/Colombo')::date)
          )
      ) then raise exception using errcode = '23505', message = 'Review unprocessed fingerprint scans for this salary month'; end if;
      select array_agg(a.id order by a.work_date),
        coalesce(jsonb_agg(jsonb_build_object('type', case when a.outcome = 'no_pay' then 'attendance_no_pay' else 'attendance_late' end,
          'description', (case when a.outcome = 'no_pay' then 'No Pay' else 'Late attendance' end) || ' · ' || a.work_date,
          'amount', a.deduction, 'account_code', 'PAYROLL_DEDUCTIONS_PAYABLE') order by a.work_date)
          filter (where a.deduction > 0), '[]'),
        coalesce(jsonb_agg(jsonb_build_object('type','attendance_overtime','description','Attendance OT · ' || a.work_date,
          'quantity', round(a.ot_minutes::numeric / 60, 6), 'rate', a.ot_rate,
          'amount', a.overtime_amount, 'account_code','WAGES_EXPENSE') order by a.work_date)
          filter (where a.overtime_amount > 0), '[]')
      into ids, deductions, earnings
      from public.attendance_register a where a.active and a.company_id = company and a.employee_id = employee.id
        and a.work_date >= greatest(month_start, settings.effective_date) and a.work_date < month_end
        and a.claimed_payroll_id is null;
      payload := payload || jsonb_build_object('deductions', coalesce(payload->'deductions','[]') || deductions,
        'earnings', coalesce(payload->'earnings','[]') || earnings);
      result := private.perform_operation_before_attendance(p_operation, payload, p_actor);
      insert into public.payroll_attendance_claims(company_id, attendance_id, payroll_id, deduction, overtime)
        select company, a.id, (result->>'id')::uuid, a.deduction, a.overtime_amount from public.attendance_register a
        where a.id = any(ids);
      return result;
    else
      raise exception using errcode = '22023', message = 'Unsupported attendance operation';
  end case;
end;
$$;

revoke all on function private.perform_operation_v2(text,jsonb,uuid),
  private.perform_operation_before_attendance(text,jsonb,uuid),
  private.save_attendance_daily_work(jsonb,uuid,time,time,boolean),
  private.rebalance_attendance_leave(uuid,uuid,integer) from public, anon, authenticated, service_role;

create table public.attendance_devices (
  id text primary key check (id ~ '^[A-Za-z0-9._-]{1,80}$'),
  secret_hash text check (secret_hash ~ '^[a-f0-9]{64}$'),
  last_seen timestamptz
);
create table public.attendance_assignments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  employee_id uuid not null references public.employees(id),
  device_id text not null references public.attendance_devices(id),
  device_user_id integer not null check (device_user_id between 1 and 1000),
  starts_at timestamptz not null default clock_timestamp(),
  ends_at timestamptz,
  check (ends_at is null or ends_at >= starts_at)
);
create unique index attendance_assigned_id on public.attendance_assignments(device_id,device_user_id) where ends_at is null;
create unique index attendance_assigned_employee on public.attendance_assignments(device_id,employee_id) where ends_at is null;
create table public.attendance_punches (
  id uuid primary key default gen_random_uuid(),
  device_id text not null references public.attendance_devices(id),
  event_id text not null,
  device_user_id integer not null,
  company_id uuid references public.companies(id),
  employee_id uuid references public.employees(id),
  punch_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  io_mode integer,
  verify_mode integer,
  retained boolean not null,
  unique(device_id,event_id)
);
create index attendance_punches_company_date on public.attendance_punches(company_id,punch_at,id);

alter table public.attendance_devices enable row level security;
alter table public.attendance_assignments enable row level security;
alter table public.attendance_punches enable row level security;
revoke all on public.attendance_devices, public.attendance_assignments, public.attendance_punches from public, anon, authenticated;
grant select on public.attendance_assignments, public.attendance_punches to authenticated;
create policy attendance_assignments_read on public.attendance_assignments for select to authenticated
using (private.has_company_any_permission(company_id, array['attendance.supervise','employees.write','payroll.read']));
create policy attendance_punches_read on public.attendance_punches for select to authenticated
using (retained and (private.has_company_any_permission(company_id, array['attendance.supervise','employees.write','payroll.read'])
  or (company_id is null and private.is_group_super_admin())));

create function private.manage_attendance_devices(operation text, payload jsonb, actor uuid, company uuid)
returns jsonb language plpgsql set search_path = '' as $$
declare
  device text := payload->>'device_id';
  employee_id_input uuid := (payload->>'employee_id')::uuid;
  terminal_user integer := (payload->>'device_user_id')::int;
  assignment uuid;
  company_code text;
  change_at timestamptz;
begin
  if operation = 'attendance.device' then
    if not private.is_group_super_admin() then
      raise exception using errcode = '42501', message = 'Shared device setup requires a group administrator';
    end if;
    insert into public.attendance_devices(id,secret_hash) values (device,payload->>'secret_hash')
    on conflict (id) do update set secret_hash = excluded.secret_hash;
    return jsonb_build_object('ok',true,'operation',operation,'id',device);
  end if;
  perform private.assert_permission('system.admin');
  perform 1 from public.attendance_devices where id = device for update;
  if not found then raise exception using errcode = '22023', message = 'Register this device first'; end if;
  select code into company_code from public.companies where id = company;
  if not coalesce((company_code = 'CK' and terminal_user between 1 and 500)
    or (company_code = 'AR' and terminal_user between 501 and 1000), false) then
    raise exception using errcode = '22023', message = 'Device user ID is outside this company range';
  end if;
  perform 1 from public.employees where id = employee_id_input and company_id = company and status = 'active';
  if not found then raise exception using errcode = '22023', message = 'Active employee is unavailable'; end if;
  change_at := clock_timestamp();
  update public.attendance_assignments set ends_at = change_at
    where company_id = company and employee_id = employee_id_input and device_id = device and ends_at is null;
  if coalesce((payload->>'remove')::boolean,false) then
    return jsonb_build_object('ok',true,'operation',operation,'id',employee_id_input);
  end if;
  insert into public.attendance_assignments(company_id,employee_id,device_id,device_user_id,starts_at)
  values(company,employee_id_input,device,terminal_user,change_at) returning id into assignment;
  return jsonb_build_object('ok',true,'operation',operation,'id',assignment);
end;
$$;

create function public.erp_attendance_import(p_device text, p_secret_hash text, p_events jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  item jsonb;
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
  for item in select value from jsonb_array_elements(p_events)
  loop
    device_user := (item->>'device_user_id')::int;
    event_time := (item->>'punch_at')::timestamptz;
    select c.id into company from public.companies c where c.is_active and c.code = case
      when device_user between 1 and 500 then 'CK' when device_user between 501 and 1000 then 'AR' end;
    employee_id_match := null;
    save_event := company is null or exists (select 1 from public.company_attendance_settings s
      where s.company_id = company and s.mode <> 'off' and s.effective_date <= (event_time at time zone 'Asia/Colombo')::date);
    if not save_event then
      results := results || jsonb_build_array(jsonb_build_object('event_id',item->>'event_id','status','skipped'));
      continue;
    end if;
    select a.employee_id into employee_id_match from public.attendance_assignments a
    join public.employees e on e.id = a.employee_id and e.company_id = a.company_id
    where a.company_id = company and a.device_id = p_device and a.device_user_id = device_user
      and a.starts_at <= event_time and (a.ends_at is null or a.ends_at > event_time)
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

revoke all on function private.manage_attendance_devices(text,jsonb,uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function public.erp_attendance_import(text,text,jsonb) from public, anon, authenticated;
grant select (id, secret_hash), update (last_seen) on public.attendance_devices to service_role;
grant select on public.attendance_assignments, public.company_attendance_settings to service_role;
grant select (id, code, is_active) on public.companies to service_role;
grant select (id, company_id, status, left_date) on public.employees to service_role;
grant insert, select (device_id,event_id) on public.attendance_punches to service_role;
grant execute on function public.erp_attendance_import(text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
