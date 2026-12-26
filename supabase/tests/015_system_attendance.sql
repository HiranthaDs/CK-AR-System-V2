begin;
do $$
declare
  actor uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  company uuid;
  d date := (now() at time zone 'Asia/Colombo')::date;
  other_staff uuid:=gen_random_uuid();
  pair public.attendance_punch_pairs;
  device text := 'TEST-CLOCK-'||staff;
  payload jsonb;
begin
  select id into strict company from public.companies where code='CK';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'clock-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Clock test',true,true)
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
  insert into public.company_shift_settings(company_id,day_start,day_end,night_start,night_end)
    values(company,'00:00','23:59:59.999999','23:59:59.999999','00:00') on conflict(company_id) do update set day_start='00:00',day_end='23:59:59.999999',night_start='23:59:59.999999',night_end='00:00';
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(staff,company,'TEST-'||left(staff::text,8),'Clock test employee',d,d,60000,0,100,'Permanent','Day');
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(other_staff,company,'TEST-'||left(other_staff::text,8),'Second employee',d,d,60000,0,100,'Permanent','Day');
  payload:=jsonb_build_object('company_id',company,'employee_ids',jsonb_build_array(staff,other_staff),'direction','in','work_date',d);
  perform public.erp_execute('attendance.mark',payload,'clock-test-'||staff);
  perform public.erp_execute('attendance.mark',payload,'clock-test-'||staff);
  if (select count(*) from public.attendance_punches where marked_by=actor and system_direction='in')<>2 then
    raise exception 'Expected two audited punches';
  end if;
  begin
    perform public.erp_execute('attendance.mark',payload,'duplicate-'||staff);
    raise exception 'Duplicate accepted';
  exception when invalid_parameter_value then null;
  end;
  payload:=payload||jsonb_build_object('direction','out');
  begin
    perform public.erp_execute('attendance.mark',payload,'same-minute-'||staff);
    raise exception 'Same minute accepted';
  exception when invalid_parameter_value then null;
  end;
  if (now() at time zone 'Asia/Colombo')::time >= '00:03' then
    update public.attendance_punches set punch_at=now()-interval '2 minutes' where marked_by=actor;
    insert into public.attendance_devices(id) values(device);
    -- Simulate a fingerprint arrival for the second employee instead.
    delete from public.attendance_punches where employee_id=other_staff;
    insert into public.attendance_punches(company_id,employee_id,device_id,device_user_id,event_id,punch_at,retained)
      values(company,other_staff,device,2,'arrival',now()-interval '2 minutes',true);
    perform public.erp_execute('attendance.mark',payload,'clock-out-'||staff);
    if not exists(select 1 from public.attendance_clock where employee_id=other_staff
      and action='Completed' and in_source='Fingerprint' and out_source='System') then
      raise exception 'Mixed attendance did not close';
    end if;
    insert into public.attendance_punches(company_id,employee_id,device_id,device_user_id,event_id,punch_at,retained)
      values(company,staff,device,1,'delayed',now()-interval '2 minutes',true);
    insert into public.attendance_punches(company_id,employee_id,device_id,device_user_id,event_id,punch_at,retained)
      values(company,staff,device,1,'delayed-out',date_trunc('minute',now()),true);
    select * into strict pair from public.attendance_punch_pairs where employee_id=staff;
    if jsonb_array_length(pair.scan_sequence)<>2 or not exists(
      select 1 from public.attendance_clock where employee_id=staff and action='Completed') then
      raise exception 'Incorrect clock status after delayed sync';
    end if;
  end if;
end;
$$;
rollback;
