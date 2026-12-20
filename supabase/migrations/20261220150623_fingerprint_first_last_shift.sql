begin;

-- First and last distinct punches define working time. Intermediate scans remain visible without automatic break deductions.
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
    (distinct_scans >= 2) as closed_pair
  from grouped_punches g
), evaluated as (
  select g.*, case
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
    when not g.closed_pair then case when now() at time zone 'Asia/Colombo' < g.ends_local then 'waiting_out' else 'missing_out' end
    when g.last_local >= g.ends_local
      or (g.shift_end < g.shift_start and g.last_local::date = g.work_date + 1 and now() at time zone 'Asia/Colombo' >= g.ends_local) then 'ready'
    when now() at time zone 'Asia/Colombo' < g.ends_local then 'waiting_out'
    else 'review'
  end as status
  from classified g
), summarized as (
  select g.*,
    (select jsonb_agg(jsonb_build_object('id',g.punch_ids[n],'at',g.scan_times[n],'direction',
      case when not coalesce(g.has_arrival,false) then
        case when g.scheduled_shift is not null and g.distinct_scans=1 then 'out' else 'unclassified' end
      when n=1 then 'in'
      when n=g.distinct_scans and g.closed_pair and g.status<>'waiting_out' then 'out'
      else 'unclassified' end) order by n)
      from generate_subscripts(g.scan_times,1) as scan(n)) as scan_sequence,
    null::integer as break_minutes,
    case when g.has_arrival and g.closed_pair and g.status<>'waiting_out'
      then floor(extract(epoch from(g.last_at-g.first_at))/60)::integer end as worked_minutes
  from evaluated g
)
select punch_ids[1] as id, company_id, employee_id, employee_name, work_date, scheduled_shift, status,
  case when has_arrival then first_at end as in_at,
  case when (has_arrival and closed_pair and status<>'waiting_out') or (scheduled_shift is not null and not has_arrival and distinct_scans = 1) then last_at end as out_at,
  case when status = 'ready' then array[punch_ids[1], punch_ids[cardinality(punch_ids)]] end as pair_ids,
  first_at as first_scan_at,
  case when distinct_scans >= 2 then last_at end as last_scan_at,
  scan_sequence, break_minutes, worked_minutes,
  shift_start, shift_end,
  case when has_arrival then greatest(0,extract(epoch from(date_trunc('minute',first_local)-(work_date+shift_start)))/60)::integer end as late_minutes,
  case when scheduled_shift='day' and has_arrival and closed_pair and status<>'waiting_out'
    then greatest(0,floor(extract(epoch from(last_local-greatest(first_local,ends_local)))/60))::integer end as ot_minutes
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
  attendance.late_minutes as preview_late_minutes, attendance.ot_minutes as preview_ot_minutes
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
  pair.worked_minutes, pair.late_minutes, pair.ot_minutes
from public.attendance_punch_pairs pair
where pair.status <> 'recorded';


notify pgrst, 'reload schema';
commit;
