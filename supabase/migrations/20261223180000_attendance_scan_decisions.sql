begin;

-- The preview and posting paths use the same shift bands, grace and rounding.
create function private.scan_deduction(
  rules jsonb, starts timestamp, ends timestamp, checkout timestamp,
  late integer, balance integer, hourly numeric, rounding integer, daily numeric, selected text
) returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare
  action text;
  band jsonb;
  missed integer := greatest(0, floor(extract(epoch from ends-checkout)/60));
  eligible integer := greatest(0,late-coalesce((rules->>'late_grace_minutes')::int,0));
  covered integer;
  charged integer;
  departure_amount numeric := 0;
begin
  if selected in ('half_day','early_out') then
    -- Without a configured departure rule, preserve the existing late-only calculation.
    action := coalesce(rules->>selected,'paid');
    select value into band from jsonb_array_elements(rules->'departure_bands')
      where checkout>=starts+make_interval(mins=>(value->>'from_minute')::int)
        and checkout<starts+make_interval(mins=>(value->>'to_minute')::int) limit 1;
    action := coalesce(band->>'action',action);
    if missed<=coalesce((rules->>'early_grace_minutes')::int,0) then action:='paid'; end if;
    departure_amount := case action
      when 'fixed' then (band->>'amount')::numeric
      when 'half_pay' then round(daily/2,2)
      when 'no_pay' then daily
      when 'missing_hours' then round(ceil(missed::numeric/rounding)*rounding*hourly/60,2)
      else 0 end;
  end if;
  if action in ('half_pay','no_pay') then eligible:=0; end if;
  covered:=least(balance,eligible);
  charged:=((eligible-covered+rounding-1)/rounding)*rounding;
  return jsonb_build_object('action',action,'departure',departure_amount,'covered',covered,
    'remaining',balance-covered,'minutes',charged,'amount',departure_amount+case when charged=0 then 0 else round(charged*hourly/60,2) end);
end;
$$;
revoke all on function private.scan_deduction(jsonb,timestamp,timestamp,timestamp,integer,integer,numeric,integer,numeric,text) from public,anon;
grant execute on function private.scan_deduction(jsonb,timestamp,timestamp,timestamp,integer,integer,numeric,integer,numeric,text) to authenticated;

alter table public.attendance_days add column confirmed_departure text check (confirmed_departure in ('full_day','early_out','half_day'));
create or replace function private.apply_attendance_rules() returns trigger language plpgsql set search_path = '' as $$
declare
  policy public.attendance_rules;
  shift_policy jsonb;
  departure timestamp;
  arrival timestamp;
  ends_at timestamp;
  half_at timestamp;
  quote jsonb;
  action text;
  band jsonb;
  paid_minutes integer;
  band_minutes integer;
  overtime_rate numeric;
  ot_start_offset integer;
  overtime_value numeric;
  start_at timestamp;
  work public.daily_target_entries;
  template jsonb;
  prior public.attendance_days;
begin
  policy := private.attendance_rules_on(new.company_id, new.work_date);
  new.no_pay_rate := policy.no_pay_rate;
  new.eligible_late_minutes := new.late_minutes;
  shift_policy := policy.shift_policies -> new.scheduled_shift;
  select a.* into prior from public.daily_target_entries w join public.attendance_days a on a.daily_work_id=w.replaces_id
    where w.id=new.daily_work_id and a.company_id=new.company_id;
  if prior.template_key is not null and prior.scheduled_shift=new.scheduled_shift then
    new.template_key:=prior.template_key;
    new.template_label:=prior.template_label;
    new.template_policy:=prior.template_policy;
  else
    select r.template_key,policy.shift_templates->r.template_key into new.template_key,template
      from public.employee_shift_roster r where r.company_id=new.company_id and r.employee_id=new.employee_id
        and r.work_date=new.work_date and r.scheduled_shift=new.scheduled_shift;
    new.template_label:=template->>'name';
    new.template_policy:=template->'policy';
  end if;
  shift_policy:=coalesce(new.template_policy,shift_policy);
  if new.choice='present' then
    new.confirmed_departure:=nullif(current_setting('app.confirmed_departure',true),'');
    if prior.target_pending and prior.confirmed_departure is not null and prior.punch_ids=new.punch_ids
      and prior.scheduled_shift=new.scheduled_shift and exists(
        select 1 from public.daily_target_entries old_work join public.daily_target_entries updated
          on updated.in_time=old_work.in_time and updated.out_time=old_work.out_time
        where old_work.id=prior.daily_work_id and updated.id=new.daily_work_id) then
      new.confirmed_departure:=prior.confirmed_departure;
      new.override_deduction:=prior.override_deduction;
    end if;
  end if;
  if new.choice='present' and (shift_policy is not null or new.confirmed_departure is not null) then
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
    new.departure_status:=coalesce(new.confirmed_departure,case
      when departure>=ends_at then 'full_day'
      when half_at<ends_at and departure<half_at then 'half_day' else 'early_out' end);
    quote:=private.scan_deduction(shift_policy,start_at,ends_at,departure,new.late_minutes,0,
      (new.basic_snapshot+new.incentive_snapshot)/policy.salary_divisor,policy.rounding_minutes,policy.no_pay_rate,new.departure_status);
    action:=quote->>'action';
    new.departure_pay_action:=action;
    new.departure_deduction:=coalesce((quote->>'departure')::numeric,0);
  end if;
  if new.choice='present' and shift_policy is not null then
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
    elsif new.confirmed_departure is not null and (action='missing_hours' or new.late_minutes>0) then
      raise exception using errcode='22023',message='Verify employee compensation before approving this deduction';
    elsif new.confirmed_departure is not null then
      new.calculated_deduction:=new.departure_deduction;
    end if;
  elsif new.outcome = 'no_pay' then
    new.calculated_deduction := new.no_pay_rate;
  end if;
  return new;
end;
$$;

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
  attendance.late_minutes as preview_late_minutes, attendance.ot_minutes as preview_ot_minutes, attendance.departure_status, null::jsonb as scan_preview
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
  pair.worked_minutes, pair.late_minutes, pair.ot_minutes, pair.departure_status,
  case when pair.in_at is not null and pair.scheduled_shift in ('day','night') and not exists (
    select 1 from public.daily_target_entries w where w.company_id=pair.company_id and w.employee_id=pair.employee_id
      and w.work_date=pair.work_date and w.status='posted'
  ) then jsonb_build_object('shift',pair.scheduled_shift,'balance',terms.balance,
    'suggested',case when times.checkout is null or times.checkout>=times.ends then 'full_day'
      when times.checkout<times.cutoff and times.cutoff<times.ends then 'half_day' else 'early_out' end,
    'options',(select jsonb_object_agg(kind,private.scan_deduction(terms.rules,pair.work_date+pair.shift_start,
      times.ends,times.checkout,pair.late_minutes,terms.balance,terms.hourly,coalesce(policy.rounding_minutes,30),
      coalesce(policy.no_pay_rate,1200),kind)) from unnest(array['full_day','half_day','early_out']) kind))
  end
from public.attendance_punch_pairs pair
join public.employees emp on emp.id=pair.employee_id and emp.company_id=pair.company_id
left join public.employee_shift_roster roster on roster.company_id=pair.company_id and roster.employee_id=pair.employee_id and roster.work_date=pair.work_date
left join lateral (select r.* from public.attendance_rules r where r.company_id=pair.company_id and r.effective_date<=pair.work_date
  order by r.effective_date desc limit 1) policy on true
left join lateral (select h.* from public.employee_compensation_history h where h.company_id=pair.company_id and h.employee_id=pair.employee_id
  and h.effective_from<=pair.work_date order by h.effective_from desc,h.changed_at desc limit 1) salary on true
cross join lateral (select
  coalesce(policy.shift_templates->roster.template_key->'policy',policy.shift_policies->pair.scheduled_shift) rules,
  case when salary.employee_id is not null then
    (salary.monthly_rate+coalesce(salary.monthly_incentive,case when salary.effective_from=emp.pay_effective_from then emp.monthly_incentive end))
    when emp.pay_effective_from<=pair.work_date then emp.monthly_rate+emp.monthly_incentive end / coalesce(policy.salary_divisor,200) hourly,
  greatest(0,coalesce(policy.monthly_late_allowance,0)-coalesce((select sum(a.late_allowance_used) from public.attendance_days a
    where a.active and a.company_id=pair.company_id and a.employee_id=pair.employee_id and a.work_date>=date_trunc('month',pair.work_date)::date
    and a.work_date<pair.work_date),0))::int balance) terms
cross join lateral (select coalesce((terms.rules->>'half_day_cutoff')::time,
  case when pair.scheduled_shift='night' then time '00:00' else time '12:00' end) cutoff) boundary
cross join lateral (select date_trunc('minute',pair.last_scan_at at time zone 'Asia/Colombo') checkout,
  pair.work_date+pair.shift_end+case when pair.shift_end<pair.shift_start then interval '1 day' else interval '0' end ends,
  pair.work_date+boundary.cutoff+case when boundary.cutoff<=pair.shift_start then interval '1 day' else interval '0' end cutoff) times
where pair.status <> 'recorded';

-- Resolve and post the latest distinct scan under the same employee lock as payroll.
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_scan_decisions;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  company uuid:=private.current_company_id();
  staff uuid;
  pair public.attendance_punch_pairs;
  saved jsonb;
  day_row public.attendance_register;
  choice text:=p_payload->>'departure';
  reason text:=trim(p_payload->>'reason');
  arrival timestamp;
  departure timestamp;
begin
  if p_operation<>'attendance.confirm_scan' then
    return private.perform_before_scan_decisions(p_operation,p_payload,p_actor);
  end if;
  if p_actor is null or p_actor is distinct from auth.uid() or company is null
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Authenticated company operation required';
  end if;
  perform private.assert_permission('attendance.supervise');
  perform private.assert_permission('employees.write');
  if coalesce(choice,'') not in ('full_day','half_day','early_out') or coalesce(length(reason),0) not between 1 and 500 then
    raise exception using errcode='22023',message='Select attendance status and enter a reason';
  end if;
  select e.id into staff from public.employees e where e.id=(p_payload->>'employee_id')::uuid and e.company_id=company and e.status='active' for update;
  select * into pair from public.attendance_punch_pairs p where p.company_id=company and p.employee_id=staff
    and p.work_date=(p_payload->>'work_date')::date and p.id=(p_payload->>'in_id')::uuid;
  if not found or pair.status not in ('waiting_out','ready','review','missing_out') or pair.in_at is null
    or pair.last_scan_at is null or pair.last_scan_at>clock_timestamp() or pair.scheduled_shift not in ('day','night')
    or pair.scan_sequence->-1->>'id' is distinct from p_payload->>'out_id'
    or exists(select 1 from public.daily_target_entries w where w.company_id=company and w.employee_id=staff
      and w.work_date=pair.work_date and w.status='posted')
    or exists(select 1 from public.payrolls pay where pay.company_id=company and pay.employee_id=staff
      and pay.salary_month=to_char(pair.work_date,'YYYY-MM') and pay.status='posted') then
    raise exception using errcode='23505',message='Scans changed or this day is already posted. Refresh attendance.';
  end if;
  arrival:=date_trunc('minute',pair.in_at at time zone 'Asia/Colombo');
  departure:=date_trunc('minute',pair.last_scan_at at time zone 'Asia/Colombo');
  if departure<=arrival or departure-arrival>=interval '1 day' or
    (choice<>'full_day' and departure>=pair.work_date+pair.shift_end+
      (case when pair.shift_end<pair.shift_start then interval '1 day' else interval '0' end)) then
    raise exception using errcode='22023',message='Check the selected departure against the shift hours';
  end if;
  perform set_config('app.confirmed_departure',choice,true);
  saved:=private.perform_before_scan_decisions('daily_target.upsert',jsonb_build_object(
    'employee_id',staff,'work_date',pair.work_date,'attendance_choice','present','is_absent',false,
    'scheduled_shift',pair.scheduled_shift,'punch_ids',jsonb_build_array(pair.id,p_payload->>'out_id'),
    'in_time',to_char(arrival,'HH24:MI'),'out_time',to_char(departure,'HH24:MI'),
    'target_hours',least(8,round(extract(epoch from departure-arrival)/3600,2)),'target_percent',0,
    'attendance_reason',reason),p_actor);
  perform set_config('app.confirmed_departure','',true);
  update public.attendance_days set target_pending=true where company_id=company and daily_work_id=(saved->>'id')::uuid;
  select * into strict day_row from public.attendance_register where company_id=company and daily_work_id=(saved->>'id')::uuid;
  if day_row.deduction is distinct from (p_payload->>'expected_deduction')::numeric
    or day_row.late_allowance_remaining is distinct from (p_payload->>'expected_remaining')::int then
    raise exception using errcode='23505',message='Deduction or allowance changed. Refresh and review the new preview.';
  end if;
  return private.perform_before_scan_decisions('attendance.review',jsonb_build_object(
    'id',day_row.id,'expected_updated_at',day_row.updated_at,'reason',reason) ||
    case when (p_payload->>'waive')::boolean then '{"override_deduction":0}'::jsonb else '{}'::jsonb end,p_actor);
end;
$$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_scan_decisions(text,jsonb,uuid)
  from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
