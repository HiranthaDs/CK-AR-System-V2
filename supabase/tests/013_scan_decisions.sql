begin;
do $$
declare
  actor uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  company uuid;
  -- First Monday of the prior month. Sunday is an OT day.
  d date := date_trunc('week', date_trunc('month',now() at time zone 'Asia/Colombo') - interval '1 month' + interval '6 days')::date;
  config jsonb := '{"day":{"half_day_cutoff":"12:00","half_day":"half_pay","early_out":"missing_hours","ot_enabled":true,"ot_window_minutes":210,"sync_delay_minutes":15,"ot_rate":200},"night":{"half_day_cutoff":"00:00","half_day":"half_pay","early_out":"missing_hours","ot_enabled":true,"ot_window_minutes":150,"sync_delay_minutes":15,"ot_rate":300,"ot_bands":[{"from_minute":60,"to_minute":150,"hourly_rate":400}]}}';
  saved jsonb;
  day_row public.attendance_register;
  pair public.attendance_punch_pairs;
  device text := 'TEST-POLICY-'||staff;
  preview jsonb;
  payload jsonb;
begin
  select id into strict company from public.companies where code='CK';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'policy-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Policy test',true,true)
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
    values(company,'08:30','17:30','17:30','08:30') on conflict(company_id) do update set day_start='08:30',day_end='17:30',night_start='17:30',night_end='08:30';
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(staff,company,'TEST-'||left(staff::text,8),'Policy test employee',d,d,60000,0,100,'Permanent','Day');
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,monthly_late_allowance,shift_policies,created_by)
    values(company,date_trunc('month',d)::date,15,200,1200,21,30,config,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=30,shift_policies=config,rounding_minutes=15,salary_divisor=200,no_pay_rate=1200;

  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    select device,gen_random_uuid()::text,1,company,staff,(d+t) at time zone 'Asia/Colombo',1,true
    from unnest(array[time '08:40',time '09:30',time '11:50']) t;
  set local role authenticated;
  select scan_preview into strict preview from public.attendance_history where employee_id=staff and work_date=d;
  reset role;
  if preview->>'suggested' is distinct from 'half_day' or (preview#>>'{options,half_day,amount}')::numeric is distinct from 600 then
    raise exception 'Preview failed %',preview;
  end if;
  select * into strict pair from public.attendance_punch_pairs where employee_id=staff and work_date=d;
  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'in_id',pair.id,
    'out_id',pair.scan_sequence->-1->>'id','departure','early_out','reason','Supervisor approved early departure',
    'expected_deduction',preview#>>'{options,early_out,amount}','expected_remaining',20,'waive',true);
  begin
    perform public.erp_execute('attendance.confirm_scan',payload||jsonb_build_object('out_id',gen_random_uuid()),'stale-'||staff);
    raise exception 'Stale scan accepted';
  exception when unique_violation then null;
  end;
  -- Roll back just this approval to exercise waiver on the same punches.
  begin
    perform public.erp_execute('attendance.confirm_scan',payload||'{"waive":false}'::jsonb,'approve-'||staff);
    select * into strict day_row from public.attendance_register where employee_id=staff and work_date=d;
    if day_row.deduction is distinct from 1725 or day_row.late_allowance_remaining is distinct from 20 then
      raise exception 'Incorrect approval %',to_jsonb(day_row);
    end if;
    raise exception using errcode='ZX001',message='Reset approval';
  exception when sqlstate 'ZX001' then null;
  end;
  saved:=public.erp_execute('attendance.confirm_scan',payload,'manual-'||staff);
  select * into strict day_row from public.attendance_register where employee_id=staff and work_date=d;
  if day_row.departure_status<>'early_out' or day_row.deduction<>0 or day_row.late_allowance_remaining<>30
    or day_row.departure_deduction<>1725 or not day_row.target_pending then raise exception 'Incorrect decision %',to_jsonb(day_row); end if;
  begin
    perform public.erp_execute('attendance.confirm_scan',payload,'duplicate-'||staff);
    raise exception 'Duplicate accepted';
  exception when unique_violation then null;
  end;
end;
$$;
rollback;
