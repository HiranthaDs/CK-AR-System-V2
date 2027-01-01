begin;
do $$
declare
  actor uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  company uuid;
  -- A completed weekday year-end shift, even when the suite runs on January 1.
  d date := date '2025-12-31';
  monday date := date_trunc('week',d+10)::date;
  config jsonb := '{"day":{"half_day_cutoff":"12:00","half_day":"half_pay","early_out":"missing_hours","ot_enabled":true,"ot_window_minutes":210,"sync_delay_minutes":15,"ot_rate":200},"night":{"half_day_cutoff":"00:00","half_day":"half_pay","early_out":"missing_hours","ot_enabled":true,"ot_window_minutes":150,"sync_delay_minutes":15,"ot_rate":300,"ot_bands":[{"from_minute":60,"to_minute":150,"hourly_rate":400}]}}';
  day_row public.attendance_register;
  pair public.attendance_punch_pairs;
  device text := 'TEST-POLICY-'||staff;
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
    values(staff,company,'TEST-'||left(staff::text,8),'Policy test employee',d,d,60000,0,100,'Permanent','Night');
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,monthly_late_allowance,shift_policies,created_by)
    values(company,d-30,15,200,1200,21,30,config,actor),(company,d+1,15,200,1200,21,30,config,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=30,shift_policies=config,rounding_minutes=15,salary_divisor=200,no_pay_rate=1200;

  insert into public.attendance_devices(id) values(device);

  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    select device,gen_random_uuid()::text,1,company,staff,t at time zone 'Asia/Colombo',1,true
    from unnest(array[d+time '17:40',d+1+time '00:05',d+1+time '09:30']) t;
  select * into strict pair from public.attendance_punch_pairs where employee_id=staff;
  if pair.work_date<>d or pair.status<>'ready' or pair.ot_minutes<>60 or pair.late_minutes<>10
    or pair.worked_minutes<>950 then raise exception 'Wrong year-end pair %',to_jsonb(pair); end if;
  begin
    perform public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
      'attendance_choice','present','scheduled_shift','night','is_absent',false,'in_time','17:40','out_time','22:30',
      'punch_ids',pair.pair_ids,'target_hours',4,'target_percent',100),'wrong-date-'||staff);
    raise exception 'Overnight OUT moved to the previous date';
  exception when invalid_parameter_value then
    if sqlerrm not like 'The selected OUT%' then raise; end if;
  end;
  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d+1,'YYYY-MM'),'payroll_date',d+1,
    'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary','description','Basic salary',
    'quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  begin
    perform public.erp_execute('payroll.preview',payload||jsonb_build_object('salary_month',to_char(d,'YYYY-MM'),'payroll_date',d),'dec-'||staff);
    raise exception 'Unprocessed December shift was ignored';
  exception when unique_violation then
    if sqlerrm not like '%unprocessed fingerprint%' then raise; end if;
  end;
  perform public.erp_execute('payroll.preview',payload,'jan-'||staff);
  perform public.erp_execute('attendance.prepare',jsonb_build_object('company_id',company,'from_date',d,'to_date',d),'prepare-'||staff);
  select * into strict day_row from public.attendance_register where employee_id=staff and work_date=d;
  if day_row.ot_minutes<>60 or day_row.late_allowance_used<>10 or day_row.late_allowance_remaining<>20
    or day_row.departure_status<>'full_day' then raise exception 'Wrong prepared night %',to_jsonb(day_row); end if;
  perform public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+2,
    'attendance_choice','present','scheduled_shift','night','is_absent',false,'in_time','00:30','out_time','09:30',
    'target_hours',8,'target_percent',100),'manual-night-'||staff);
  select * into strict day_row from public.attendance_register where employee_id=staff and work_date=d+2;
  if day_row.ot_minutes<>60 or day_row.late_minutes<>420 or day_row.late_allowance_used<>30
    or day_row.departure_status<>'full_day' then raise exception 'Wrong post-midnight IN %',to_jsonb(day_row); end if;
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    select device,gen_random_uuid()::text,1,company,staff,t at time zone 'Asia/Colombo',1,true
    from unnest(array[monday+time '17:30',monday+time '23:59',monday+1+time '17:30',monday+2+time '00:00']) t;
  if not exists(select 1 from public.attendance_history where employee_id=staff and work_date=monday
      and departure_status='half_day' and scan_preview->>'suggested'='half_day')
    or not exists(select 1 from public.attendance_history where employee_id=staff and work_date=monday+1
      and departure_status='early_out' and scan_preview->>'suggested'='early_out') then
    raise exception 'Night departure cutoff must use the next midnight';
  end if;
end;
$$;
rollback;
