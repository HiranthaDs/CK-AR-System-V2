begin;
do $$
declare
  actor uuid:=gen_random_uuid();
  company uuid;
  staff uuid;
  d date:=date '2026-12-21';
  worker jsonb;
  request jsonb;
  other_staff uuid;
  row_data public.attendance_register;
  seconds integer;
  other_settings jsonb;

begin
  select id into strict company from public.companies where code='CK';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Template test',true,true)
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
  worker:=jsonb_build_object('company_id',company,'name','OT test','joined_date',d,
    'pay_model','monthly','monthly_rate',60000,'ot_rate',350,'status','active','employment_type','Permanent','shift','Day',
    'monthly_incentive',5000);
  staff:=(public.erp_execute('employee.upsert',worker,'create-'||actor)->>'id')::uuid;
  request:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'scheduled_shift','day');
  other_staff:=(public.erp_execute('employee.upsert',worker||'{"name":"Other worker"}','other-'||actor)->>'id')::uuid;
  perform public.erp_execute('shift_settings.upsert',jsonb_build_object('company_id',company,
    'day_start','08:00','day_end','17:00','night_start','17:00','night_end','08:00','saturday_end','13:00','ot_holidays','[]'::jsonb),'shift-'||actor);
  request:=request||'{"attendance_choice":"present","day_type":"ot","in_time":"06:00","out_time":"22:00","target_hours":0,"target_percent":0}';
  begin
    perform public.erp_execute('daily_target.upsert',request,'monday-'||actor);
    raise exception 'Accepted regular Monday OT day';
  exception when invalid_parameter_value then if sqlerrm not like 'Full OT%' then raise; end if; end;
  perform public.erp_execute('daily_target.upsert',request||'{"day_type":"normal","target_hours":8,"target_percent":100}','ordinary-'||actor);
  select * into strict row_data from attendance_register where employee_id=staff and work_date=d;
  if row_data.ot_minutes is distinct from 420 then raise exception 'Expected seven hours'; end if;
  perform public.erp_execute('daily_target.upsert',request||jsonb_build_object('work_date',d+6),'sunday-'||actor);
  perform public.erp_execute('attendance.holiday',jsonb_build_object('company_id',company,'work_date',d+1,
    'scheduled_shift','day','active',true,'template_key','full-1','name','Poya','employee_ids',jsonb_build_array(staff)),'poya-'||actor);
  perform public.erp_execute('daily_target.upsert',request||jsonb_build_object('work_date',d+1),'full-'||actor);
  begin
    perform public.erp_execute('daily_target.upsert',request||jsonb_build_object('work_date',d+1,'employee_id',other_staff),'excluded-'||actor);
    raise exception 'Employee-specific holiday leaked';
  exception when invalid_parameter_value then if sqlerrm not like 'Full OT%' then raise; end if; end;
  request:=jsonb_build_object('company_id',company,'effective_date',d,'mode','payroll');
  select jsonb_agg(to_jsonb(s) order by company_id) into other_settings
    from company_attendance_settings s where company_id<>company;
  foreach seconds in array array[0,10,15,60,30] loop
    perform public.erp_execute('attendance.configure',request||jsonb_build_object('refresh_seconds',seconds),
      'refresh-'||actor||'-'||seconds);
    if not exists(select from company_attendance_settings where company_id=company and refresh_seconds=seconds)
      then raise exception 'Failed to persist % seconds',seconds; end if;
    if other_settings is distinct from (select jsonb_agg(to_jsonb(s) order by company_id)
        from company_attendance_settings s where company_id<>company)
      then raise exception 'Refresh changed another company'; end if;
  end loop;
  begin
    perform public.erp_execute('attendance.configure',request||'{"refresh_seconds":1}','reject-'||actor);
    raise exception 'Invalid refresh interval saved';
  exception when check_violation then null; end;
  if not exists(select from company_attendance_settings where company_id=company and refresh_seconds=30) then
    raise exception 'Refresh interval lost'; end if;
end $$;
rollback;
