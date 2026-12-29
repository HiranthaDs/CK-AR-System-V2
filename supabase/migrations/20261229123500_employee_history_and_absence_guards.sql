begin;
-- Extend the profile read model with explicit roster gaps and annual transactions.
-- Replace the profile write dispatcher in place to preserve the previous signature and access grants.
create or replace function public.employee_period(p_company_id uuid,p_employee_id uuid,p_month date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  first_day date:=date_trunc('month',p_month)::date;
  next_month date:=(first_day+interval '1 month')::date;
  year_start date:=date_trunc('year',first_day)::date;
  month_rule public.attendance_rules;
  leave_rule public.attendance_rules;
  worker public.employees;
  last_day public.attendance_days;
  opening integer;
  leave_taken integer;
  allowance integer;
  summary jsonb;
  remaining integer;
  employee_permanent boolean;
begin
  if auth.uid() is null or not coalesce(private.has_company_any_permission(p_company_id,
    array['employees.write','attendance.supervise','payroll.read','payroll.write']),false) then
    raise exception using errcode='42501',message='Attendance access required';
  end if;
  if first_day is null or p_month<>first_day then raise exception 'Select a month'; end if;
  select * into strict worker from public.employees where company_id=p_company_id and id=p_employee_id;
  month_rule:=private.attendance_rules_on(p_company_id,first_day);
  leave_rule:=private.attendance_rules_on(p_company_id,year_start);
  select * into last_day from public.attendance_days where company_id=p_company_id and employee_id=p_employee_id
    and active and work_date>=year_start and work_date<next_month order by work_date desc limit 1;
  employee_permanent:=case when last_day.id is not null then last_day.permanent
    when lower(trim(worker.employment_type))='permanent' and worker.joined_date<next_month then true
    when lower(trim(worker.employment_type)) in ('casual','temporary','contract','part-time','part time') then false end;
  select coalesce((select days_used from public.attendance_leave_opening where company_id=p_company_id
    and employee_id=p_employee_id and leave_year=extract(year from year_start)),0) into opening;
  select count(*) into leave_taken from public.attendance_days
    where company_id=p_company_id and employee_id=p_employee_id and active and outcome='paid_leave'
    and work_date>=year_start and work_date<next_month;

  allowance:=coalesce(month_rule.monthly_late_allowance,0);
  select coalesce(late_allowance_remaining,0) into remaining from public.attendance_days
    where company_id=p_company_id and employee_id=p_employee_id and active and choice='present'
    and work_date>=first_day and work_date<next_month order by work_date desc limit 1;
  select jsonb_build_object(
    'allowance',allowance,'used',coalesce(sum(d.late_allowance_used),0),'remaining',coalesce(remaining,allowance),
    'eligible',coalesce(sum(d.eligible_late_minutes),0),'deductible',coalesce(sum(d.deductible_minutes),0),
    'late',coalesce(sum(d.late_minutes),0),'present',count(*) filter(where d.choice='present'),
    'absent',count(*) filter(where d.choice in ('absent','no_pay')),
    'covered',count(*) filter(where w.work_date is not null and d.choice='absent'),
    'ot_pending',count(*) filter(where d.ot_pending),'review',count(*) filter(where d.outcome='pending' or d.target_pending),
    'leave',count(*) filter(where d.outcome='paid_leave'),
    'days',coalesce(jsonb_agg(jsonb_build_object('date',d.work_date,'choice',d.choice,'notice',d.notice,
      'outcome',d.outcome,'consumed',d.late_allowance_used,'available',case when d.choice='present' then d.late_allowance_remaining end,
      'late',d.late_minutes,'eligible',d.eligible_late_minutes,'deductible',d.deductible_minutes,
      'covering_for',d.leave_date,'covered_on',w.work_date,'leave_remaining',d.leave_remaining,
      'claimed',d.claimed_payroll_id is not null,'reason',coalesce(lr.reason,d.reason),'note',lr.note) order by d.work_date),'[]'::jsonb))
  into summary
  from public.attendance_register d
  left join private.profile_absence_notes lr on lr.daily_work_id=d.daily_work_id and lr.company_id=d.company_id
  left join lateral (select work_date from public.daily_target_entries e where e.employee_id=p_employee_id
    and e.company_id=p_company_id and e.leave_date=d.work_date and e.status='posted' order by work_date limit 1) w on true
  where d.company_id=p_company_id and d.employee_id=p_employee_id and d.active and d.work_date>=first_day and d.work_date<next_month;
  -- Only explicit working assignments count as missing. Unscheduled dates have no implied absence.
  return summary||jsonb_build_object(
    'missing',(select count(*) from public.effective_attendance_roster r where r.company_id=p_company_id
      and r.employee_id=p_employee_id and r.work_date>=greatest(first_day,worker.joined_date) and r.work_date<next_month
      and r.work_date<(now() at time zone 'Asia/Colombo')::date and r.work_date<=coalesce(worker.left_date,r.work_date)
      and r.scheduled_shift<>'off' and r.holiday_template is null
      and not exists(select from public.daily_target_entries t where t.company_id=p_company_id and t.employee_id=p_employee_id
         and t.work_date=r.work_date and t.status='posted')),
    'leave_events',(select coalesce(jsonb_agg(jsonb_build_object(
       'date',h.work_date,'choice',h.choice,'outcome',h.outcome,'notice',h.notice,'claimed',h.claimed_payroll_id is not null,
       'leave_remaining',h.leave_remaining,'covering_for',h.leave_date,'covered_on',cov.work_date,
       'reason',coalesce(notes.reason,h.reason),'note',notes.note) order by h.work_date desc),'[]'::jsonb)
      from public.attendance_register h
      left join private.profile_absence_notes notes on notes.company_id=h.company_id and notes.daily_work_id=h.daily_work_id
      left join lateral (select w.work_date from public.daily_target_entries w
        where w.company_id=p_company_id and w.employee_id=p_employee_id and w.leave_date=h.work_date
        and w.status='posted' order by w.work_date limit 1) cov on true
      where h.active and h.company_id=p_company_id and h.employee_id=p_employee_id and h.work_date>=year_start
        and h.work_date<year_start+interval '1 year' and (h.choice<>'present' or h.leave_date is not null)),
    'month',first_day,'policy_date',month_rule.effective_date,
    'eligible_leave',employee_permanent,'entitlement',case when employee_permanent then leave_rule.annual_leave end,
    'opening',opening,'taken',leave_taken,'leave_remaining',case when employee_permanent
      then coalesce((select r.leave_remaining from public.attendance_register r
        where r.company_id=p_company_id and r.employee_id=p_employee_id and r.id=last_day.id),
        greatest(0,leave_rule.annual_leave-opening-leave_taken)) end,
    'excess',case when employee_permanent then greatest(0,opening+leave_taken-leave_rule.annual_leave) end);
end $$;
revoke all on function public.employee_period(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.employee_period(uuid,uuid,date) to authenticated;

create or replace function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  company uuid:=private.current_company_id();
  staff uuid;
  day date;
  worker public.employees;
  result jsonb;
begin
  if p_operation is distinct from 'employee.absence' then
    return private.perform_before_employee_period(p_operation,p_payload,p_actor);
  end if;
  if company is null or p_actor is null or p_actor is distinct from auth.uid()
     or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Authenticated company required';
  end if;
  perform private.assert_permission('employees.write');
  staff:=(p_payload->>'employee_id')::uuid;
  day:=(p_payload->>'work_date')::date;
  select * into strict worker from public.employees where company_id=company and id=staff for update;
  if not coalesce((case when p_payload->>'choice'='absent' then jsonb_typeof(p_payload->'notice')='boolean'
    else not (p_payload?'notice') end),false) then raise exception 'Check the absence notice'; end if;
  if worker.status<>'active' or day is null or day>(now() at time zone 'Asia/Colombo')::date or day<worker.joined_date
      or day>worker.left_date or coalesce(p_payload->>'choice','') not in ('absent','no_pay') then
    raise exception 'Select an eligible employee and a completed attendance date';
  end if;
  if not exists(select from public.company_attendance_settings where company_id=company and mode<>'off' and effective_date<=day) then
    raise exception 'Attendance is not enabled for this date';
  end if;
  if exists(select from public.payrolls py where py.company_id=company and py.employee_id=staff
      and py.salary_month=to_char(day,'YYYY-MM') and py.status='posted') then
    raise exception 'Salary period already posted. Review payroll locks before making a correction.';
  end if;
  if exists(select from public.daily_target_entries w where w.company_id=company and w.employee_id=staff and w.work_date=day and w.status='posted')
    or exists(select from public.attendance_days a where a.company_id=company and a.employee_id=staff and a.work_date=day and a.active)
    or exists(select from public.attendance_punch_pairs pp where pp.company_id=company and pp.employee_id=staff and pp.work_date=day and pp.first_scan_at is not null) then
    raise exception 'Attendance or scans already exist. Review the daily log before making a correction.';
  end if;
  if exists(select from public.effective_attendance_roster r where r.company_id=company and r.employee_id=staff
    and r.work_date=day and (r.scheduled_shift='off' or r.holiday_template is not null))
    or exists(select from public.company_shift_settings s where s.company_id=company and day=any(s.ot_holidays))
    or extract(isodow from day)=7 then
    raise exception 'Review this non-standard work date in Daily Work';
  end if;
  result:=private.perform_before_employee_period('daily_target.upsert',jsonb_build_object(
    'company_id',company,'employee_id',staff,'work_date',day,'is_absent',true,
    'attendance_choice',p_payload->>'choice','absence_notice',case when p_payload->>'choice'='absent' then (p_payload->>'notice')::boolean end,
    'target_hours',0,'target_percent',0,'activity','','notes','','attendance_reason',p_payload->>'reason'),p_actor);
  insert into private.profile_absence_notes(daily_work_id,company_id,reason,note,recorded_by)
    values((result->>'id')::uuid,company,trim(p_payload->>'reason'),nullif(trim(p_payload->>'note'),''),p_actor);
  return result||jsonb_build_object('operation',p_operation);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
commit;
