begin;

-- Keep both methods in the same shift, minute deduplication and payroll pipeline.
alter table public.attendance_punches
  alter column device_id drop not null,
  alter column device_user_id drop not null,
  add column marked_by uuid,
  add column system_work_date date,
  add column system_direction text check (system_direction in ('in','out')),
  add constraint attendance_punch_origin check (
    (device_id is not null and device_user_id is not null and marked_by is null and system_work_date is null and system_direction is null)
    or (device_id is null and device_user_id is null and marked_by is not null and system_direction is not null
        and system_work_date is not null and employee_id is not null and company_id is not null and retained)
  );

create unique index attendance_system_mark_once
  on public.attendance_punches(company_id,employee_id,system_work_date,system_direction)
  where system_direction is not null;

-- Preserve existing view dependencies and all shift calculations. Enrich only
-- the resulting scan list and the posted register's source label.
do $$
declare
  definition text;
  columns_sql text;
begin
  select string_agg(case when attname='scan_sequence' then
    $scans$(select jsonb_agg(item || jsonb_build_object('source',
        case when p.marked_by is null then 'Fingerprint' else 'System' end,
        'system_direction',p.system_direction) order by position)
      from jsonb_array_elements(q.scan_sequence) with ordinality as entries(item,position)
      join public.attendance_punches p on p.id=(item->>'id')::uuid) as scan_sequence$scans$
    else format('q.%I',attname) end, ', ' order by attnum)
  into columns_sql from pg_attribute where attrelid='public.attendance_punch_pairs'::regclass and attnum>0 and not attisdropped;
  definition:=rtrim(pg_get_viewdef('public.attendance_punch_pairs'::regclass),';');
  execute format('create or replace view public.attendance_punch_pairs with (security_invoker=true) as select %s from (%s) q',
    columns_sql,definition);
  definition:=rtrim(pg_get_viewdef('public.attendance_register'::regclass),';');
  execute format($view$create or replace view public.attendance_register with (security_invoker=true) as
    select q.*, (select case when count(*)=0 then 'Manual attendance'
        when bool_and(p.marked_by is null) then 'Fingerprint'
        when bool_and(p.marked_by is not null) then 'System'
        else 'Fingerprint + System' end
      from public.attendance_punches p where p.id=any(q.punch_ids)) as punch_source
    from (%s) q$view$,definition);
end;
$$;

-- Use the same overnight cutoff as attendance_punch_pairs, including named shifts.
create view public.attendance_clock with (security_invoker=true) as
with staff as (
  select e.company_id,e.id as employee_id,e.employee_no,e.name,e.joined_date,e.left_date,c.effective_date,
    lower(trim(e.shift)) as default_shift, s.night_start,s.night_end,s.day_end,
    now() at time zone 'Asia/Colombo' as local_now
  from public.employees e
  join public.company_shift_settings s on s.company_id=e.company_id
  join public.company_attendance_settings c on c.company_id=e.company_id and c.mode<>'off'
  where e.status='active' and private.has_company_any_permission(e.company_id,array['attendance.supervise'])
    and private.has_company_any_permission(e.company_id,array['employees.write'])
), windows as (
  select s.*, r.scheduled_shift as today_shift, t.value as template,
    coalesce(y.scheduled_shift,s.default_shift)='night' and s.local_now::time <
      coalesce((p.value->>'end')::time,s.night_end) +
      (coalesce((p.value->>'start')::time,s.night_start)-coalesce((p.value->>'end')::time,s.night_end))/2 as previous_night
  from staff s
  left join public.employee_shift_roster y on y.company_id=s.company_id and y.employee_id=s.employee_id and y.work_date=s.local_now::date-1
  left join public.employee_shift_roster r on r.company_id=s.company_id and r.employee_id=s.employee_id and r.work_date=s.local_now::date
  left join lateral (select shift_templates->y.template_key as value from public.attendance_rules
    where company_id=s.company_id and effective_date<=y.work_date order by effective_date desc limit 1) p on true
  left join lateral (select shift_templates->r.template_key as value from public.attendance_rules
    where company_id=s.company_id and effective_date<=r.work_date order by effective_date desc limit 1) t on true
), shifts as (
  select w.*, local_now::date-case when previous_night then 1 else 0 end as work_date,
    case when previous_night then 'night' else coalesce(today_shift,nullif(default_shift,''),'day') end as shift
  from windows w
)
select s.employee_id as id,s.company_id,s.employee_id,s.employee_no,s.name,s.work_date,s.shift,
  pair.in_at, coalesce(pair.out_at,checkout.punch_at) as out_at,
  pair.scan_sequence->0->>'source' as in_source,
  case when pair.out_at is null and checkout.id is not null then 'System' else pair.scan_sequence->-1->>'source' end as out_source,
  case
    when exists (select 1 from public.daily_target_entries d where d.company_id=s.company_id and d.employee_id=s.employee_id
      and d.work_date=s.work_date and d.status='posted') then 'Recorded'
    when s.shift not in ('day','night') then 'Check roster'
    when (pair.out_at is not null and pair.in_at is not null) or checkout.id is not null then 'Completed'
    when pair.in_at is not null and pair.status in ('waiting_out','missing_out') then 'out'
    when pair.id is not null or s.previous_night
      or (s.shift='day' and s.local_now::time>=coalesce((s.template->>'end')::time,s.day_end))
      or (s.shift='night' and s.local_now::time<coalesce((s.template->>'end')::time,s.night_end))
      then 'Review times'
    else 'in' end as action
from shifts s
left join public.attendance_punch_pairs pair on pair.company_id=s.company_id and pair.employee_id=s.employee_id and pair.work_date=s.work_date
left join public.attendance_punches checkout on checkout.company_id=s.company_id and checkout.employee_id=s.employee_id
  and checkout.system_work_date=s.work_date and checkout.system_direction='out'
where s.work_date>=greatest(s.joined_date,s.effective_date) and (s.left_date is null or s.work_date<=s.left_date);
revoke all on public.attendance_clock from public,anon;
grant select on public.attendance_clock to authenticated;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_system_attendance;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  company uuid:=private.current_company_id();
  direction text:=p_payload->>'direction';
  staff uuid;
  current_row public.attendance_clock;
  mark uuid;
  marks uuid[]:='{}';
begin
  if p_operation<>'attendance.mark' then
    return private.perform_before_system_attendance(p_operation,p_payload,p_actor);
  end if;
  if p_actor is null or p_actor is distinct from auth.uid() or company is null
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Authenticated company operation required';
  end if;
  perform private.assert_permission('attendance.supervise');
  perform private.assert_permission('employees.write');
  if direction is null or direction not in ('in','out') or
     coalesce(jsonb_array_length(p_payload->'employee_ids'),0) not between 1 and 100 then
    raise exception using errcode='22023',message='Choose a direction and up to 100 employees';
  end if;
  for staff in select distinct value::uuid from jsonb_array_elements_text(p_payload->'employee_ids') order by 1 loop
    perform 1 from public.employees where company_id=company and id=staff for update;
    select * into current_row from public.attendance_clock where company_id=company and employee_id=staff;
    if not found or current_row.action is distinct from direction
      or current_row.work_date is distinct from (p_payload->>'work_date')::date
      or exists(select 1 from public.payrolls where company_id=company and employee_id=staff
        and status='posted' and salary_month=to_char(current_row.work_date,'YYYY-MM')) then
      raise exception using errcode='22023',message='Attendance changed or unavailable. Refresh and check the selected employees.';
    end if;
    if direction='out' and date_trunc('minute',now())<=date_trunc('minute',current_row.in_at) then
      raise exception using errcode='22023',message='Check out must be in a later minute than check in.';
    end if;
    insert into public.attendance_punches(company_id,employee_id,event_id,punch_at,retained,marked_by,system_direction,system_work_date)
      values(company,staff,gen_random_uuid()::text,now(),true,p_actor,direction,current_row.work_date) returning id into mark;
    if not exists(select 1 from public.attendance_punch_pairs p where p.company_id=company and p.employee_id=staff
      and p.work_date=current_row.work_date and p.in_at is not null
      and (p.scan_sequence->-1->>'id')::uuid=mark and p.status not in ('recorded','shift_required')) then
      raise exception using errcode='22023',message='Check the shift and existing scans before marking attendance.';
    end if;
    marks:=array_append(marks,mark);
  end loop;
  return jsonb_build_object('id',marks[1],'punch_ids',marks,'direction',direction,'marked_at',now());
end;
$$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_system_attendance(text,jsonb,uuid) from public,anon,authenticated;
commit;
