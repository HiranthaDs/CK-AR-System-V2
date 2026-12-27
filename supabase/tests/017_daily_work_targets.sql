begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  staff uuid;
  d date := date_trunc('week',current_date)::date;
  profile jsonb;
  work jsonb;
  saved uuid;
  sample record;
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
  profile := jsonb_build_object('company_id',company,'name','Target fixture','joined_date',d,
    'pay_model','monthly','monthly_rate',60000,'ot_rate',350,'status','active','employment_type','Permanent','shift','Day');
  for sample in select * from (values
    (5000,25,200,150),(7501,37.51,300.08,225.06),(0,0,0,0)
  ) as cases(incentive,hourly,daily,amount) loop
    profile := profile || jsonb_build_object('monthly_incentive',sample.incentive);
    staff := (public.erp_execute('employee.upsert',profile,'target-staff-'||actor||sample.incentive)->>'id')::uuid;
    if not exists(select 1 from public.employees where id=staff and monthly_incentive=sample.incentive and ot_rate=350)
      or (profile ? 'id' and staff is distinct from (profile->>'id')::uuid) then
      raise exception 'Employee incentive save failed for %',sample;
    end if;
    profile := profile || jsonb_build_object('id',staff);
    work := jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'scheduled_shift','day',
      'attendance_choice','present','is_absent',false,'in_time','08:00','out_time','17:00','target_hours',8,'target_percent',75);
    if saved is not null then
      work := work || jsonb_build_object('id',saved,'attendance_reason','Correct target after updating incentive');
    end if;
    saved := (public.erp_execute('daily_target.upsert',work,'target-work-'||actor||sample.incentive)->>'id')::uuid;
    if not exists(select 1 from public.daily_target_work_view where id=saved and hourly_target=sample.hourly
      and daily_target=sample.daily and target_amount=sample.amount) then
      raise exception 'Daily Work did not use updated incentive for %',sample;
    end if;
  end loop;
end;
$$;
rollback;
