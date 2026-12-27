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
  i integer;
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
  -- Leave the employee rate unset so this exercises shift-specific rates.
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(staff,company,'TEST-'||left(staff::text,8),'Policy test employee',d,d,60000,0,0,'Permanent','Day');
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,monthly_late_allowance,shift_policies,created_by)
    values(company,date_trunc('month',d)::date,15,200,1200,21,30,config,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=30,shift_policies=config,rounding_minutes=15,salary_divisor=200,no_pay_rate=1200;
  for i in 0..2 loop
    saved := public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+i,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time',case i when 0 then '08:40' when 1 then '08:45' else '08:38' end,
      'out_time','17:30','target_hours',8,'target_percent',0),'test-policy-'||staff||i);
    select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
    if day_row.late_allowance_used<>(case i when 0 then 10 when 1 then 15 else 5 end)
      or day_row.deductible_minutes<>(case i when 2 then 15 else 0 end) then
      raise exception 'Unexpected monthly late allocation %',to_jsonb(day_row);
    end if;
  end loop;
  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    values(device,gen_random_uuid()::text,1,company,staff,(d+3+time '08:30') at time zone 'Asia/Colombo',1,true),
      (device,gen_random_uuid()::text,1,company,staff,(d+3+time '11:59') at time zone 'Asia/Colombo',1,true);
  select * into strict pair from public.attendance_punch_pairs where employee_id=staff and work_date=d+3;
  if pair.departure_status<>'half_day' or pair.status<>'review' or pair.pair_ids is null then raise exception 'Half-day suggestion failed %',to_jsonb(pair); end if;
  saved := public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+3,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','08:30','out_time','11:59',
      'punch_ids',pair.pair_ids,'target_hours',3,'target_percent',0),'test-half-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.departure_status<>'half_day' or day_row.deduction<>600 then raise exception 'Half-day deduction failed %',to_jsonb(day_row); end if;
  saved := public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+4,
      'attendance_choice','present','scheduled_shift','night','is_absent',false,'in_time','17:30','out_time','10:00',
      'target_hours',8,'target_percent',0),'test-night-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.ot_minutes<>90 or day_row.ot_rate<>333.33 or not day_row.ot_pending then raise exception 'Night OT failed %',to_jsonb(day_row); end if;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',day_row.id,
    'expected_updated_at',day_row.updated_at,'ot_approved',true,'reason','Approve range OT'),'test-approve-night-'||staff);
  select * into strict day_row from public.attendance_register where id=day_row.id;
  if day_row.overtime_amount<>500 then raise exception 'OT band amount failed %',to_jsonb(day_row); end if;
  select * into strict day_row from public.attendance_register where employee_id=staff and work_date=d and active;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',day_row.id,
    'expected_updated_at',day_row.updated_at,'override_deduction',0,'reason','Waive first late day'),'test-waive-'||staff);
  if not exists(select 1 from public.attendance_register where employee_id=staff and work_date=d+2 and active
    and late_allowance_used=8 and late_allowance_remaining=7 and deductible_minutes=0) then
    raise exception 'Allowance did not rebalance after waiver';
  end if;
  perform public.erp_execute('attendance.roster',jsonb_build_object('company_id',company,'employee_id',staff,
    'work_date',d+5,'end_date',d+6,'scheduled_shift','day','scheduled_half',true),'test-roster-range-'||staff);
  perform public.erp_execute('attendance.roster',jsonb_build_object('company_id',company,'employee_id',staff,
    'work_date',d+12,'scheduled_shift','day','copy_previous_week',true),'test-roster-copy-'||staff);
  if (select count(*) from public.employee_shift_roster where company_id=company and employee_id=staff and scheduled_half)<>4 then
    raise exception 'Roster range or previous-week copy failed';
  end if;
  saved := public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+5,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','08:30','out_time','12:00',
      'target_hours',3,'target_percent',0),'test-scheduled-half-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.shift_end<>time '12:00' or day_row.departure_status<>'full_day' or day_row.deduction<>0 then
    raise exception 'Scheduled half day failed %',to_jsonb(day_row);
  end if;
  perform public.erp_execute('attendance.rules',jsonb_build_object('company_id',company,
    'effective_date',(date_trunc('month',now() at time zone 'Asia/Colombo')+interval '1 month')::date,
    'rounding_minutes',1,'salary_divisor',200,'no_pay_rate',1200,'annual_leave',21,
    'monthly_late_allowance',45,'shift_policies',config),'test-save-policy-'||staff);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    values(device,gen_random_uuid()::text,1,company,staff,(d+8+time '08:30') at time zone 'Asia/Colombo',1,true),
      (device,gen_random_uuid()::text,1,company,staff,(d+8+time '17:30') at time zone 'Asia/Colombo',1,true);
  perform public.erp_execute('attendance.configure',jsonb_build_object('company_id',company,'mode','payroll',
    'effective_date',d,'auto_prepare',true),'test-schedule-enable-'||staff);
  perform private.prepare_scheduled_attendance();
  if not exists(select 1 from public.attendance_register where company_id=company and employee_id=staff and work_date=d+8 and target_pending) then
    raise exception 'Scheduled server preparation failed';
  end if;
  raise notice 'Monthly allowance, half-day and overnight OT verified';
end;
$$;
rollback;
