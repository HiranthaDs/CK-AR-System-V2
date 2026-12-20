begin;
set local app.erp_rpc_guard = 'enabled';

alter table public.company_attendance_settings add column auto_prepare boolean not null default false;

-- A false approval alone cannot distinguish a rejection from an unreviewed shift.
alter table public.attendance_days
  add column ot_reviewed boolean not null default false,
  add column target_pending boolean not null default false,
  add column deductible_minutes integer not null default 0,
  add column no_pay_rate numeric(20,2) not null default 1200;
update public.attendance_days set ot_reviewed = ot_approved, deductible_minutes = half_hours * 30;

-- Separate profile/compensation maintenance from attendance entry while
-- retaining all existing role grants.
insert into public.permissions(code,description) values('employees.manage','Manage employee profiles and compensation')
on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select rp.role_id, target.id from public.role_permissions rp
join public.permissions previous on previous.id=rp.permission_id and previous.code='employees.write'
cross join public.permissions target where target.code='employees.manage'
on conflict do nothing;

insert into public.roles(code,name,description) values
 ('supervisor','Attendance Supervisor','Attendance entry, review and shift assignment'),
 ('data_entry','Attendance Data Entry','Daily work entry')
on conflict(code) do nothing;
insert into public.role_permissions(role_id,permission_id)
select r.id,p.id from public.roles r cross join public.permissions p
where (r.code in ('supervisor','data_entry') and p.code in ('dashboard.read','employees.read','employees.write'))
   or (r.code='supervisor' and p.code='attendance.supervise')
on conflict do nothing;

create table public.employee_shift_roster (
  company_id uuid not null references public.companies(id),
  employee_id uuid not null references public.employees(id),
  work_date date not null,
  scheduled_shift text not null check(scheduled_shift in ('day','night')),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key(company_id,employee_id,work_date)
);
alter table public.employee_shift_roster enable row level security;
revoke all on public.employee_shift_roster from public,anon,authenticated;
grant select on public.employee_shift_roster to authenticated;
create policy roster_read on public.employee_shift_roster for select to authenticated
using (private.has_company_any_permission(company_id,array['employees.read','employees.write','payroll.read','attendance.supervise']));
create index employee_shift_roster_company_date on public.employee_shift_roster(company_id,work_date);

create table public.attendance_review_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  attendance_id uuid not null references public.attendance_days(id),
  employee_id uuid not null references public.employees(id),
  work_date date not null,
  actor_id uuid not null references auth.users(id),
  actor_name text not null,
  reason text not null,
  before_deduction numeric(20,2) not null,
  after_deduction numeric(20,2) not null,
  before_outcome text not null,
  after_outcome text not null,
  overtime_decision text,
  reviewed_at timestamptz not null default clock_timestamp()
);
alter table public.attendance_review_events enable row level security;
revoke all on public.attendance_review_events from public,anon,authenticated;
grant select on public.attendance_review_events to authenticated;
create policy attendance_review_events_read on public.attendance_review_events for select to authenticated
using(private.has_company_any_permission(company_id,array['attendance.supervise','payroll.read','audit.read']));
create index attendance_review_events_employee_date on public.attendance_review_events(company_id,employee_id,work_date,reviewed_at desc);

create table public.attendance_rules (
  company_id uuid not null references public.companies(id),
  effective_date date not null,
  rounding_minutes integer not null check (rounding_minutes in (15,30,60)),
  salary_divisor integer not null check (salary_divisor between 1 and 1000),
  no_pay_rate numeric(20,2) not null check (no_pay_rate >= 0 and no_pay_rate <= 1000000),
  annual_leave integer not null check (annual_leave between 0 and 366),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  primary key (company_id, effective_date)
);
alter table public.attendance_rules enable row level security;
revoke all on public.attendance_rules from public, anon, authenticated;
grant select on public.attendance_rules to authenticated;
create policy attendance_rules_read on public.attendance_rules for select to authenticated
using (private.has_company_any_permission(company_id, array['employees.read','employees.write','payroll.read','payroll.write','attendance.supervise']));

create function private.attendance_rules_on(p_company uuid, p_date date)
returns public.attendance_rules language plpgsql stable set search_path = '' as $$
declare policy public.attendance_rules;
begin
  select * into policy from public.attendance_rules where company_id = p_company and effective_date <= p_date
    order by effective_date desc limit 1;
  if not found then
    policy.rounding_minutes := 30;
    policy.salary_divisor := 200;
    policy.no_pay_rate := 1200;
    policy.annual_leave := 21;
  end if;
  return policy;
end;
$$;

-- The existing salary snapshot trigger runs first, so historical pay terms are retained.
create function private.apply_attendance_rules() returns trigger language plpgsql set search_path = '' as $$
declare policy public.attendance_rules;
begin
  policy := private.attendance_rules_on(new.company_id, new.work_date);
  new.no_pay_rate := policy.no_pay_rate;
  new.deductible_minutes := ((new.late_minutes + policy.rounding_minutes - 1) / policy.rounding_minutes) * policy.rounding_minutes;
  if new.choice = 'present' then
    if new.basic_snapshot > 0 and new.incentive_snapshot is not null then
      new.hourly_rate := (new.basic_snapshot + new.incentive_snapshot) / policy.salary_divisor;
      new.calculated_deduction := round(new.deductible_minutes * new.hourly_rate / 60, 2);
      new.outcome := 'present';
    end if;
  elsif new.outcome = 'no_pay' then
    new.calculated_deduction := new.no_pay_rate;
  end if;
  return new;
end;
$$;
create trigger zz_apply_attendance_rules before insert on public.attendance_days
for each row execute function private.apply_attendance_rules();

alter table public.attendance_leave_opening drop constraint attendance_leave_opening_days_used_check;
alter table public.attendance_leave_opening add constraint attendance_leave_opening_days_used_check check (days_used between 0 and 366);

create or replace function private.rebalance_attendance_leave(p_company uuid, p_employee uuid, p_year integer)
returns void language plpgsql set search_path = '' as $$
declare
  entry record;
  remaining integer := (private.attendance_rules_on(p_company, make_date(p_year,1,1))).annual_leave;
  decision text;
begin
  remaining := greatest(0, remaining - coalesce((
    select days_used from public.attendance_leave_opening where company_id = p_company and employee_id = p_employee and leave_year = p_year
  ),0));
  for entry in select a.id, a.outcome, a.no_pay_rate from public.attendance_days a
    where a.active and a.company_id = p_company and a.employee_id = p_employee
      and a.permanent and a.choice = 'absent' and a.notice
      and a.work_date >= make_date(p_year,1,1) and a.work_date < make_date(p_year+1,1,1)
    order by a.work_date
  loop
    decision := case when remaining > 0 then 'paid_leave' else 'no_pay' end;
    remaining := greatest(remaining - 1,0);
    if entry.outcome <> decision then
      if exists (select 1 from public.payroll_attendance_claims where attendance_id = entry.id and released_at is null) then
        raise exception using errcode = '23505', message = 'This leave change affects posted payroll. Correct that payroll first.';
      end if;
      update public.attendance_days set outcome = decision,
        calculated_deduction = case when decision = 'no_pay' then entry.no_pay_rate else 0 end,
        override_deduction = null, updated_at = clock_timestamp() where id = entry.id;
    end if;
  end loop;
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
  ) then round(a.ot_minutes * a.ot_rate / 60, 2) else 0 end as overtime_amount,
  (a.late_minutes>0 or a.outcome in ('pending','no_pay') or a.override_deduction is not null) as register_entry,
  a.ot_reviewed, a.target_pending, a.deductible_minutes, a.no_pay_rate,
  (a.ot_minutes > 0 and not a.ot_reviewed and not a.ot_approved and not exists (
    select 1 from public.overtime_entries ot where ot.company_id=a.company_id and ot.employee_id=a.employee_id
      and ot.work_date=a.work_date and ot.status='posted')) as ot_pending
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
), minute_scans as (
  -- Retain raw scans but count repeated punches within the same local minute once.
  select distinct on (company_id, employee_id, work_date, date_trunc('minute', local_at)) *
  from dated_punches
  where work_date >= greatest(effective_date, joined_date) and (left_date is null or work_date <= left_date)
  order by company_id, employee_id, work_date, date_trunc('minute', local_at), punch_at, id
), grouped_punches as (
  select company_id, employee_id, employee_name, scheduled_shift, work_date, shift_start, shift_end,
    min(local_at) as first_local, max(local_at) as last_local,
    min(punch_at) as first_at, max(punch_at) as last_at, max(received_at) as latest_received_at,
    array_agg(id order by punch_at, id) as punch_ids,
    array_agg(punch_at order by punch_at, id) as scan_times,
    count(*)::integer as distinct_scans,
    work_date + shift_end + case when shift_end < shift_start then interval '1 day' else interval '0' end as ends_local
  from minute_scans
  group by company_id, employee_id, employee_name, scheduled_shift, work_date, shift_start, shift_end
), classified as (
  select g.*,
    (scheduled_shift is not null and first_local::date = work_date and first_local < ends_local) as has_arrival,
    (distinct_scans % 2 = 0) as closed_pair
  from grouped_punches g
), evaluated as (
  select g.*, case
    when exists (select 1 from public.daily_target_entries d
      where d.company_id=g.company_id and d.employee_id=g.employee_id and d.work_date=g.work_date and d.status='posted'
        and d.updated_at < g.latest_received_at and exists (
          select 1 from public.attendance_days a where a.daily_work_id=d.id and a.active and cardinality(a.punch_ids)>0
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
    when not g.closed_pair then case when now() at time zone 'Asia/Colombo' < g.ends_local then 'waiting_out' else 'missing_out' end
    when g.distinct_scans > 2 then 'break_review'
    when g.last_local >= g.ends_local
      or (g.shift_end < g.shift_start and g.last_local::date = g.work_date + 1) then 'ready'
    else 'review'
  end as status
  from classified g
), summarized as (
  select g.*, totals.scan_sequence, totals.break_minutes,
    case when g.has_arrival and g.closed_pair then totals.worked_minutes end as worked_minutes
  from evaluated g
  cross join lateral (
    select jsonb_agg(jsonb_build_object('id', g.punch_ids[n], 'at', g.scan_times[n], 'direction',
      case
        when not coalesce(g.has_arrival, false) then
          case when g.scheduled_shift is not null and g.distinct_scans = 1 then 'out' else 'unclassified' end
        when n = 1 then 'in'
        when n = g.distinct_scans and g.closed_pair then 'out'
        when n % 2 = 0 then 'break_out'
        else 'break_in'
      end) order by n) as scan_sequence,
      case when g.has_arrival then coalesce(floor(sum(extract(epoch from (g.scan_times[n + 1] - g.scan_times[n])))
        filter (where n % 2 = 0 and n < g.distinct_scans) / 60), 0)::integer end as break_minutes,
      coalesce(floor(sum(extract(epoch from (g.scan_times[n + 1] - g.scan_times[n])))
        filter (where n % 2 = 1 and n < g.distinct_scans) / 60), 0)::integer as worked_minutes
    from generate_subscripts(g.scan_times, 1) as scan(n)
  ) totals
)
select punch_ids[1] as id, company_id, employee_id, employee_name, work_date, scheduled_shift, status,
  case when has_arrival then first_at end as in_at,
  case when (has_arrival and closed_pair) or (scheduled_shift is not null and not has_arrival and distinct_scans = 1) then last_at end as out_at,
  case when status = 'ready' then array[punch_ids[1], punch_ids[cardinality(punch_ids)]] end as pair_ids,
  first_at as first_scan_at,
  case when distinct_scans >= 2 then last_at end as last_scan_at,
  scan_sequence, break_minutes, worked_minutes
from summarized;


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
  dt.night_ot_hours,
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
  attendance.claimed_payroll_id as attendance_claimed_payroll_id, attendance.target_pending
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


-- Reuse the actual posting transaction for validation and totals. The preview
-- deliberately rolls back the inner transaction including journals and claims.
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_attendance_workflow;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  company uuid := private.current_company_id();
  result jsonb;
  totals jsonb;
  month_start date;
  month_end date;
  policy_date date;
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
    insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,created_by)
      values(company,policy_date,(p_payload->>'rounding_minutes')::int,(p_payload->>'salary_divisor')::int,
        (p_payload->>'no_pay_rate')::numeric,(p_payload->>'annual_leave')::int,p_actor)
    on conflict(company_id,effective_date) do update set rounding_minutes=excluded.rounding_minutes,
      salary_divisor=excluded.salary_divisor,no_pay_rate=excluded.no_pay_rate,annual_leave=excluded.annual_leave,
      created_by=p_actor,created_at=clock_timestamp();
    return jsonb_build_object('ok',true,'id',company,'effective_date',policy_date);
  elsif p_operation = 'attendance.roster' then
    perform private.assert_permission('attendance.supervise');
    staff := (p_payload->>'employee_id')::uuid;
    policy_date := (p_payload->>'work_date')::date;
    perform 1 from public.employees where company_id=company and id=staff and status='active' for update;
    if not found then raise exception using errcode='22023',message='Employee is unavailable'; end if;
    if exists(select 1 from public.attendance_days where company_id=company and employee_id=staff and work_date=policy_date and active) then
      raise exception using errcode='23505',message='Correct the saved attendance shift instead';
    end if;
    insert into public.employee_shift_roster(company_id,employee_id,work_date,scheduled_shift,updated_by)
      values(company,staff,policy_date,p_payload->>'scheduled_shift',p_actor)
    on conflict(company_id,employee_id,work_date) do update set scheduled_shift=excluded.scheduled_shift,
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
      where p.company_id=company and p.status='ready' and p.work_date < current_day
        and p.work_date between (p_payload->>'from_date')::date and (p_payload->>'to_date')::date
        and not exists(select 1 from public.payrolls pay where pay.company_id=company and pay.employee_id=p.employee_id
          and pay.status='posted' and pay.salary_month=to_char(p.work_date,'YYYY-MM'))
      order by p.employee_id,p.work_date limit 100
    loop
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
    update public.company_attendance_settings set auto_prepare=(p_payload->>'auto_prepare')::boolean where company_id=company;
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
revoke all on function private.attendance_rules_on(uuid,date),private.apply_attendance_rules(),
  private.rebalance_attendance_leave(uuid,uuid,integer),private.perform_operation_v2(text,jsonb,uuid),
  private.perform_before_attendance_workflow(text,jsonb,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
