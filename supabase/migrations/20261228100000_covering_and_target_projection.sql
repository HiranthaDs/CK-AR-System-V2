begin;

-- Change the existing guarded writer in place. Fail closed on schema drift.
do $$
declare
  body text;
  anchor text;
begin
  body:=pg_get_functiondef('private.validate_work_day()'::regprocedure);
  anchor:='if holiday and new.day_type=''normal''';
  if strpos(body,anchor)=0 then raise exception 'Unexpected work day validator'; end if;
  body:=replace(body,anchor,$patch$
    holiday := holiday or exists (
      select from public.effective_attendance_roster r
      where r.company_id=new.company_id and r.employee_id=new.employee_id
        and r.work_date=new.work_date and r.scheduled_shift='day'
        and r.holiday_template#>>'{policy,special_ot,mode}'='full'
    );
    if new.day_type='covering' and exists (
      select from public.effective_attendance_roster r
      where r.company_id=new.company_id and r.employee_id=new.employee_id
        and r.work_date=new.leave_date and r.holiday_template#>>'{policy,special_ot,mode}'='full'
    ) then raise exception 'Select leave on a regular working day'; end if;
  $patch$||anchor);
  execute body;

  body:=pg_get_functiondef('private.save_attendance_daily_work_before_punch_window(jsonb,uuid,time,time,boolean)'::regprocedure);
  anchor:=$old$if not p_night and v_payload->>'day_type'='covering' then
        select v_day_start+make_interval(hours=>case when v_payload->>'covering_type'='saturday' then saturday_cover_hours else weekday_cover_hours end)
      into v_day_end from public.company_shift_settings where company_id=v_company_id;
      elsif not p_night and v_payload->>'day_type'='normal' and extract(isodow from v_date)=6 then$old$;
  if strpos(body,anchor)=0 then raise exception 'Unexpected regular cutoff writer'; end if;
  body:=replace(body,anchor,$patch$if not p_night and (
        (v_payload->>'day_type'='covering' and v_payload->>'covering_type'='saturday')
        or (v_payload->>'day_type'='normal' and extract(isodow from v_date)=6)
      ) then$patch$);
  anchor:='v_target_hours:=least(v_target_hours,v_day_hours);';
  if strpos(body,anchor)=0 then raise exception 'Unexpected paid hours'; end if;
  execute replace(body,anchor,$patch$
        if v_payload->>'day_type'='covering' then
          select least(v_day_hours,case when v_payload->>'covering_type'='saturday'
            then saturday_cover_hours else weekday_cover_hours end) into v_day_hours
          from public.company_shift_settings where company_id=v_company_id;
        end if;
        $patch$||anchor);

  body:=pg_get_functiondef('private.apply_attendance_rules()'::regprocedure);
  anchor:=$old$ends_at:=start_at+case when work.covering_type='saturday' then interval '5 hours' else interval '8 hours' end;$old$;
  if strpos(body,anchor)=0 then raise exception 'Unexpected covering calculation'; end if;
  body:=replace(body,anchor,'-- Use the saved regular_end below.');
  anchor:='then ends_at:=new.work_date+work.regular_end; end if;';
  if strpos(body,anchor)=0 then raise exception 'Missing regular end snapshot'; end if;
  execute replace(body,anchor,$patch$then
      ends_at:=new.work_date+work.regular_end;
      if ends_at<=start_at then ends_at:=ends_at+interval '1 day'; end if;
    end if;$patch$);
end $$;

-- Display only. Posted OT supersedes attendance, including a posted zero.
-- Never infer a missing historical claim from present-day employee terms.
do $$
declare
  existing text:=rtrim(pg_get_viewdef('public.daily_target_work_view'::regclass,true),';');
begin
  execute 'create or replace view public.daily_target_work_view with (security_invoker=true) as
    with saved as ('||existing||$view$)
    select s.*, t.ot_target_amount, s.target_amount+t.ot_target_amount as total_target_amount,
      case when s.status='reversed' then 'Reversed'
        when o.claimed_payroll_id is not null then 'Claimed'
        when o.id is not null then 'Posted'
        when a.claimed_payroll_id is not null then 'Claimed'
        when a.ot_approved then 'Approved'
        when a.ot_reviewed then 'Rejected'
        else 'Projected' end as ot_target_status,
      case when not access.can_view then null when o.id is not null then o.amount
        when a.ot_reviewed and not a.ot_approved then 0
        else s.ot_pay_amount end as display_ot_pay,
      coalesce(s.ot_pay_rate>0 and (s.ot_pay_amount>0 or (s.ot_pay_amount is null and s.night_ot_hours>0)),false)
        as ot_pay_available
    from saved s
    left join public.attendance_register a on a.company_id=s.company_id and a.id=s.attendance_day_id
    left join public.overtime_work_view o on o.company_id=s.company_id and o.employee_id=s.employee_id
      and o.work_date=s.work_date and o.status='posted' and s.status='posted'
    cross join lateral (select private.has_company_any_permission(s.company_id,
      array['payroll.read','attendance.supervise','employees.manage','system.admin']) can_view) access
    cross join lateral (select case
      when not access.can_view then null
      when o.id is not null then o.target_amount
      when a.ot_approved or a.ot_reviewed or a.claimed_payroll_id is not null then a.ot_target_amount
      when a.id is not null and s.day_type is not null then round(s.ot_target_rate*a.ot_minutes/60,2)
      else 0::numeric end as ot_target_amount) t$view$;
end $$;
notify pgrst,'reload schema';
commit;
