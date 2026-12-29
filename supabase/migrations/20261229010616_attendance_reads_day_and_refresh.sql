begin;
-- Evaluate the same permission predicate over the company directory once per
-- statement. Never replace compound policies or change roles/commands.
do $$
declare p record;
begin
  for p in select tablename,policyname,qual from pg_policies
    where schemaname='public' and cmd='SELECT' and tablename in (
      'employees','daily_target_entries','company_shift_settings','attendance_days',
      'payroll_attendance_claims','overtime_entries','attendance_rules','attendance_leave_opening',
      'employee_compensation_history','payroll_daily_target_claims','attendance_holidays',
      'employee_shift_roster','payroll_overtime_claims')
  loop
    if p.qual !~ '^private\.has_company_any_permission\(company_id, ARRAY\[[a-z._ ,:'']+\]\)$' then
      raise exception 'Unexpected read policy on %',p.tablename;
    end if;
    execute format('alter policy %I on public.%I using (company_id in
      (select c.id from public.companies c where %s))',
      p.policyname,p.tablename,replace(p.qual,'(company_id,','(c.id,'));
  end loop;
end $$;

-- History needs only recorded times and employee identity. Preserve the scan
-- branch and register JSON without expanding payroll joins for every scan.
do $$
declare
  body text := pg_get_viewdef('public.attendance_history'::regclass,true);
  anchor text := 'FROM daily_target_work_view work';
begin
  if strpos(body,anchor)=0 then raise exception 'Unexpected attendance history'; end if;
  execute 'create or replace view public.attendance_history with (security_invoker=true) as '||
    replace(body,anchor,$sql$FROM (
      select d.id,d.company_id,d.employee_id,e.name employee_name,d.work_date,
        d.in_time,d.out_time,d.is_absent,d.status,
        (not d.is_absent and d.in_time is not null and d.in_time>s.day_start) is_late
      from public.daily_target_entries d
      join public.employees e on e.company_id=d.company_id and e.id=d.employee_id
      join public.company_shift_settings s on s.company_id=d.company_id
    ) work$sql$);
  body:=pg_get_viewdef('public.daily_target_work_view'::regclass,true);
  anchor:='private.has_company_any_permission(s.company_id, ARRAY[''payroll.read''::text, ''attendance.supervise''::text, ''employees.manage''::text, ''system.admin''::text])';
  if strpos(body,anchor)=0 then raise exception 'Unexpected compensation projection'; end if;
  execute 'create or replace view public.daily_target_work_view with (security_invoker=true) as '||
    replace(body,anchor,'(s.company_id in (select c.id from public.companies c where '||
      replace(anchor,'s.company_id','c.id')||'))');
end $$;

alter table public.company_attendance_settings add column refresh_seconds integer not null default 15
  check(refresh_seconds in (0,10,15,30,60));

do $$
declare
  body text:=pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
  anchor text:='on conflict (company_id) do update set mode = excluded.mode, effective_date = excluded.effective_date;';
begin
  if strpos(body,anchor)=0 then raise exception 'Unexpected attendance settings'; end if;
  body:=replace(body,anchor,anchor||$sql$
    if payload ? 'refresh_seconds' then
      update public.company_attendance_settings set refresh_seconds=(payload->>'refresh_seconds')::integer
        where company_id=company;
    end if;
  $sql$);
  anchor:='if previous.id is null and (coalesce(settings.mode,''off'') = ''off'' or work_day < settings.effective_date) then';
  if strpos(body,anchor)=0 then raise exception 'Unexpected legacy writer'; end if;
  body:=replace(body,anchor,anchor||$sql$
        if payload->>'day_type'='ot' and extract(isodow from work_day)<>7
          and not exists(select from public.company_shift_settings where company_id=company and work_day=any(ot_holidays))
          and not exists(select from public.effective_attendance_roster r where r.company_id=company
            and r.employee_id=(payload->>'employee_id')::uuid and r.work_date=work_day
            and r.scheduled_shift=coalesce(payload->>'scheduled_shift',r.scheduled_shift)
            and coalesce(r.holiday_template,(private.attendance_rules_on(company,work_day)).shift_templates->r.template_key)
              #>>'{policy,special_ot,mode}'='full')
        then raise exception using errcode='22023',message='Full OT requires Sunday or an applicable full holiday or full OT template'; end if;
  $sql$);
  anchor:='result := private.save_attendance_daily_work(payload, p_actor, shift_start_input, shift_end_input, night_shift);';
  if strpos(body,anchor)=0 then raise exception 'Unexpected attendance writer'; end if;
  execute replace(body,anchor,$sql$
    if payload->>'day_type'='ot' and extract(isodow from work_day)<>7
      and not coalesce(work_day=any(shifts.ot_holidays),false)
      and not exists (
        select from public.effective_attendance_roster r
        where r.company_id=company and r.employee_id=employee.id and r.work_date=work_day
          and r.scheduled_shift=case when night_shift then 'night' else 'day' end
          and coalesce(r.holiday_template,(private.attendance_rules_on(company,work_day)).shift_templates->r.template_key)
            #>>'{policy,special_ot,mode}'='full'
      ) and not coalesce(previous.scheduled_shift=case when night_shift then 'night' else 'day' end
        and previous.template_policy#>>'{special_ot,mode}'='full',false)
    then raise exception using errcode='22023',message='Full OT requires Sunday or an applicable full holiday or full OT template'; end if;
  $sql$||anchor);
end $$;
-- The original reversal recursively reversed every settlement. Require separate
-- reconciliation while holding the existing payroll row lock, including replace.
do $$
declare
  body text:=pg_get_functiondef('private.perform_operation_v2_before_employee_profiles(text,jsonb,uuid)'::regprocedure);
  anchor text:=$sql$for v_row in
      select pp.id
      from public.payroll_payments pp
      where pp.payroll_id = v_id and pp.status = 'posted'
      order by pp.payment_date desc, pp.id desc
    loop
      perform private.perform_operation_v2(
        'payroll_payment.reverse',
        pg_catalog.jsonb_build_object('id', v_row.id, 'reason', v_reason),
        p_actor
      );
    end loop;$sql$;
begin
  -- Earlier deployments stored the original PL/pgSQL source with CRLF.
  if strpos(body,E'\r\n')>0 then anchor:=replace(anchor,E'\n',E'\r\n'); end if;
  if strpos(body,anchor)=0 then raise exception 'Unexpected settlement reversal'; end if;
  execute replace(body,anchor,$guard$if v_payroll.paid_amount>0 or exists (
      select from public.payroll_payments where payroll_id=v_id and status='posted'
    ) then raise exception using errcode='23505',
      message='Reconcile posted payroll payments separately before reversing or replacing payroll';
    end if;$guard$);
end $$;
notify pgrst,'reload schema';
commit;
