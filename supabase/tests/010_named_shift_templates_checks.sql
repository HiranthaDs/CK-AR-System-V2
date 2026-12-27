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
  template_key text := gen_random_uuid()::text;
  template jsonb;
  night_key text:=gen_random_uuid()::text;
  night_template jsonb;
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
    values(company,d,15,200,1200,21,30,config,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=30,shift_policies=config,rounding_minutes=15,salary_divisor=200,no_pay_rate=1200;

  template:=jsonb_build_object('name','Packing morning','shift','day','start','07:00','end','15:00','policy',
    (config->'day')||jsonb_build_object('half_day_cutoff','11:00','ot_rate',250));
  update public.attendance_rules set shift_templates=jsonb_build_object(template_key,template) where company_id=company and effective_date=d;
  perform public.erp_execute('attendance.roster',jsonb_build_object('company_id',company,'employee_id',staff,
    'work_date',d,'scheduled_shift','day','template_key',template_key),'template-roster-'||staff);
  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    values(device,gen_random_uuid()::text,1,company,staff,(d+time '07:00') at time zone 'Asia/Colombo',1,true),
      (device,gen_random_uuid()::text,1,company,staff,(d+time '16:00') at time zone 'Asia/Colombo',1,true);
  select * into strict pair from public.attendance_punch_pairs where employee_id=staff and work_date=d;
  if pair.shift_start<>time '07:00' or pair.shift_end<>time '15:00' or pair.status<>'ready' then
    raise exception 'Named template pairing failed %',to_jsonb(pair);
  end if;
  saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
    'attendance_choice','present','scheduled_shift','day','in_time','07:00','out_time','16:00',
    'punch_ids',pair.pair_ids,'target_hours',8,'target_percent',0),'template-work-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.shift_start<>time '07:00' or day_row.shift_end<>time '15:00' or day_row.ot_minutes<>60 or day_row.ot_rate<>250
      or day_row.template_label<>'Packing morning' then raise exception 'Named template payroll failed %',to_jsonb(day_row); end if;
  perform public.erp_execute('attendance.rules',jsonb_build_object('company_id',company,
    'effective_date',(date_trunc('month',now() at time zone 'Asia/Colombo')+interval '1 month')::date,
    'rounding_minutes',1,'salary_divisor',200,'no_pay_rate',1200,'annual_leave',21,
    'monthly_late_allowance',30,'shift_policies',config,'shift_templates',jsonb_build_object(template_key,template)),'save-template-'||staff);
  night_template:=jsonb_build_object('name','Packing overnight','shift','night','start','19:00','end','07:00','policy',
    (config->'night')||jsonb_build_object('half_day_cutoff','01:00','ot_rate',350));
  update public.attendance_rules set shift_templates=shift_templates||jsonb_build_object(night_key,night_template) where company_id=company and effective_date=d;
  perform public.erp_execute('attendance.roster',jsonb_build_object('company_id',company,'employee_id',staff,
    'work_date',d+2,'scheduled_shift','night','template_key',night_key),'night-template-roster-'||staff);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    values(device,gen_random_uuid()::text,1,company,staff,(d+2+time '19:00') at time zone 'Asia/Colombo',1,true),
      (device,gen_random_uuid()::text,1,company,staff,(d+3+time '08:00') at time zone 'Asia/Colombo',1,true);
  select * into strict pair from public.attendance_punch_pairs where employee_id=staff and work_date=d+2;
  if pair.shift_start<>time '19:00' or pair.shift_end<>time '07:00' or pair.status<>'ready' then
    raise exception 'Named night template pairing failed %',to_jsonb(pair);
  end if;
  perform public.erp_execute('attendance.roster',jsonb_build_object('company_id',company,'employee_id',staff,
    'work_date',d+9,'scheduled_shift','day','copy_previous_week',true),'copy-night-template-'||staff);
  if not exists(select 1 from public.employee_shift_roster r where r.employee_id=staff and r.work_date=d+9 and r.template_key=night_key and r.scheduled_shift='night') then
    raise exception 'Copy did not retain template';
  end if;
  saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+2,
    'attendance_choice','present','scheduled_shift','night','in_time','19:00','out_time','08:00',
    'punch_ids',pair.pair_ids,'target_hours',8,'target_percent',0),'night-template-work-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.shift_start<>time '19:00' or day_row.shift_end<>time '07:00' or day_row.ot_minutes<>60 or day_row.ot_rate<>350
    or day_row.template_label<>'Packing overnight' then raise exception 'Named night template payroll failed %',to_jsonb(day_row); end if;
  raise notice 'Named shift templates pairing, payroll and policy save verified';
end;
$$;
rollback;
