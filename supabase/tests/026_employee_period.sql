begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  staff uuid;
  d date := date '2026-10-05';
  profile jsonb;
  work jsonb;
  saved uuid;
  preview jsonb;
  foreign_company uuid;
 posted jsonb; worker uuid;
  fixture_machine uuid;
  material uuid; batch uuid;
begin
  select id into strict company from public.companies where code='CK';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'target-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Target test',true,true)
    on conflict(user_id) do update set is_active=true,is_super_admin=true;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary)
    values(company,actor,true,true) on conflict(company_id,user_id) do update set is_active=true;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select company,actor,id from public.roles where code='admin' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.current_company_id',company::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);
  insert into public.company_attendance_settings(company_id,mode,effective_date)
    values(company,'payroll',d) on conflict(company_id) do update set mode='payroll',effective_date=d;
  perform public.erp_execute('shift_settings.upsert',jsonb_build_object('company_id',company,'day_start','08:00','day_end','17:00',
    'night_start','17:00','night_end','08:00','saturday_end','13:00','ot_holidays','[]'::jsonb),'shift-'||actor);
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,monthly_late_allowance,created_by)
    values(company,date_trunc('month',d)::date,15,200,1200,21,30,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=30;
  profile := jsonb_build_object('company_id',company,'name','Target fixture','joined_date',d,
    'pay_model','monthly','monthly_rate',60000,'ot_rate',350,'status','active','employment_type','Permanent','shift','Day');
  staff:=(public.erp_execute('employee.upsert',profile||jsonb_build_object('monthly_incentive',50000),'staff-'||actor)->>'id')::uuid;

  perform public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+2,
    'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','08:12','out_time','17:00',
    'target_hours',8,'target_percent',0),'period-'||actor);
  preview:=public.employee_period(company,staff,date_trunc('month',d)::date);
  assert (preview->>'allowance')::int=30;
  assert (preview->>'used')::int=12;
  assert (preview->>'remaining')::int=18;
  assert (public.employee_period(company,staff,(date_trunc('month',d)+interval '1 month')::date)->>'remaining')::int=30;
  assert preview::text !~ 'monthly_rate|hourly_rate|ot_rate|salary_divisor|bank_details|payroll_defaults';
  -- A valid employee UUID is insufficient without company ownership.
  select id into strict foreign_company from companies where id<>company and is_active limit 1;
  begin
    perform public.employee_period(foreign_company,staff,date_trunc('month',d)::date);
    raise exception 'Cross-company employee visible';
  exception when no_data_found or insufficient_privilege then null;
  end;
  saved:=(public.erp_execute('employee.absence',jsonb_build_object('company_id',company,'employee_id',staff,
    'work_date',d,'choice','absent','notice',true,'reason','Fixture illness','note','Supervisor informed'),'leave-'||actor)->>'id')::uuid;
  preview:=public.employee_period(company,staff,'2026-10-01');
  assert preview->>'taken'='1';
  assert preview#>>'{leave_events,0,reason}'='Fixture illness';
  assert preview->>'leave_remaining'=(select leave_remaining::text from attendance_register where daily_work_id=saved);
  begin
    perform public.erp_execute('employee.absence',jsonb_build_object('company_id',company,'employee_id',staff,
      'work_date',d,'choice','absent','notice',true,'reason','Duplicate'),'duplicate-'||actor);
    raise exception 'Duplicate absence accepted';
  exception when raise_exception then
    if sqlerrm not like 'Attendance or scans%' then raise; end if;
  end;
  begin
    perform public.erp_execute('employee.absence',jsonb_build_object('company_id',company,'employee_id',staff,
      'work_date',current_date+7,'choice','absent','notice',true,'reason','Test'),'future-'||actor);
    raise exception 'Future leave accepted';
  exception when raise_exception then
    if sqlerrm not like 'Select an eligible%' then raise; end if;
  end;
  assert (select count(*)=1 from private.profile_absence_notes where daily_work_id=saved);
  perform set_config('request.jwt.claim.sub',gen_random_uuid()::text,true);
  begin
    perform public.employee_period(company,staff,date_trunc('month',d)::date);
    raise exception 'No role was allowed to see the period';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
