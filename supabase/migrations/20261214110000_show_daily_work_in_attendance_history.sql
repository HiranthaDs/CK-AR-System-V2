begin;

create view public.attendance_history with (security_invoker = true) as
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
  to_jsonb(attendance) as attendance
from public.daily_target_work_view work
left join public.attendance_register attendance
  on attendance.daily_work_id = work.id and attendance.company_id = work.company_id and attendance.active
where work.status = 'posted';

revoke all on public.attendance_history from public, anon, authenticated;
grant select on public.attendance_history to authenticated;
notify pgrst, 'reload schema';

commit;
