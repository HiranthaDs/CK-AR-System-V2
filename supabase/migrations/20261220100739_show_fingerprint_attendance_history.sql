begin;

create or replace view public.attendance_punch_pairs with (security_invoker = true) as
with punch_shifts as (
  select p.id, p.company_id, p.employee_id, e.name as employee_name, p.punch_at,
    p.punch_at at time zone 'Asia/Colombo' as local_at,
    case coalesce(nullif(lower(trim(e.shift)), ''), 'day')
      when 'day' then 'day' when 'night' then 'night'
    end as scheduled_shift,
    s.day_start, s.day_end, s.night_start, s.night_end,
    c.effective_date, e.joined_date, e.left_date
  from public.attendance_punches p
  join public.employees e on e.id = p.employee_id and e.company_id = p.company_id
  join public.company_shift_settings s on s.company_id = p.company_id
  join public.company_attendance_settings c on c.company_id = p.company_id and c.mode <> 'off'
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
), grouped_punches as (
  select company_id, employee_id, employee_name, scheduled_shift, work_date, shift_start, shift_end,
    min(local_at) as first_local, max(local_at) as last_local,
    min(punch_at) as first_at, max(punch_at) as last_at,
    array_agg(id order by punch_at, id) as punch_ids,
    count(distinct date_trunc('minute', local_at)) as distinct_scans
  from dated_punches
  where work_date >= greatest(effective_date, joined_date) and (left_date is null or work_date <= left_date)
  group by company_id, employee_id, employee_name, scheduled_shift, work_date, shift_start, shift_end
), evaluated as (
  select g.*, case
    when exists (select 1 from public.daily_target_entries d
      where d.company_id = g.company_id and d.employee_id = g.employee_id and d.work_date = g.work_date and d.status = 'posted')
      then 'recorded'
    when g.scheduled_shift is null then 'shift_required'
    when g.distinct_scans < 2 then 'incomplete'
    when g.distinct_scans <> 2 or g.last_at - g.first_at >= interval '1 day'
      or exists (select 1 from public.attendance_days a
        where a.company_id = g.company_id and a.employee_id = g.employee_id and a.active and a.punch_ids && g.punch_ids)
      then 'review'
    when g.shift_end < g.shift_start and g.first_local::date = g.work_date and g.last_local::date = g.work_date + 1
      then 'ready'
    when g.shift_end > g.shift_start and g.first_local < g.work_date + g.shift_end and g.last_local >= g.work_date + g.shift_end
      then 'ready'
    else 'review'
  end as status
  from grouped_punches g
)
select punch_ids[1] as id, company_id, employee_id, employee_name, work_date, scheduled_shift, status,
  case when status = 'ready' then first_at end as in_at,
  case when status = 'ready' then last_at end as out_at,
  case when status = 'ready' then array[punch_ids[1], punch_ids[cardinality(punch_ids)]] end as pair_ids,
  first_at as first_scan_at,
  case when distinct_scans >= 2 then last_at end as last_scan_at
from evaluated;

revoke all on public.attendance_punch_pairs from public, anon, authenticated;
grant select on public.attendance_punch_pairs to authenticated;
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
  null::timestamptz as last_scan_at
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
  false,
  'present'::text,
  'pending'::text,
  null::integer,
  null::jsonb,
  pair.status,
  pair.first_scan_at,
  pair.last_scan_at
from public.attendance_punch_pairs pair
where pair.status <> 'recorded';

revoke all on public.attendance_history from public, anon, authenticated;
grant select on public.attendance_history to authenticated;
notify pgrst, 'reload schema';

commit;
