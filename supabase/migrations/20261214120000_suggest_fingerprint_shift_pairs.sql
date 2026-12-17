begin;

create view public.attendance_punch_pairs with (security_invoker = true) as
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
  case when status = 'ready' then array[punch_ids[1], punch_ids[cardinality(punch_ids)]] end as pair_ids
from evaluated;

revoke all on public.attendance_punch_pairs from public, anon, authenticated;
grant select on public.attendance_punch_pairs to authenticated;
notify pgrst, 'reload schema';

commit;
