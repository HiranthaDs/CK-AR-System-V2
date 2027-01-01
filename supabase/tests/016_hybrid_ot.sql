begin;
do $$
declare
  actor uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  clerk uuid := gen_random_uuid();
  company uuid;
  -- Ordinary weekday OT. The sixth of the previous month can be a Sunday.
  d date := date_trunc('week',date_trunc('month',current_date)-interval '1 month'+interval '7 days')::date;
  config jsonb := '{"day":{"half_day_cutoff":"12:00","half_day":"half_pay","early_out":"missing_hours","ot_enabled":true,"ot_window_minutes":210,"sync_delay_minutes":15,"ot_rate":200,"ot_bands":[{"from_minute":0,"to_minute":60,"hourly_rate":300}]}}';
  sample record;
  pricing jsonb;
  saved jsonb;
  work_id uuid;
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
    values(company,'08:00','17:00','17:00','08:00') on conflict(company_id) do update set day_start='08:00',day_end='17:00',night_start='17:00',night_end='08:00';
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(staff,company,'TEST-'||left(staff::text,8),'Policy test employee',d,d,60000,0,100,'Permanent','Day');
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,monthly_late_allowance,shift_policies,created_by)
    values(company,d,15,200,1200,21,30,config,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=30,shift_policies=config,rounding_minutes=15,salary_divisor=200,no_pay_rate=1200;

  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    select device,gen_random_uuid()::text,1,company,staff,t at time zone 'Asia/Colombo',1,true
    from unnest(array[d+time '06:00:54',d+time '22:00:02']) t;
  select * into strict pair from public.attendance_punch_pairs where employee_id=staff and work_date=d;
  if pair.ot_minutes is distinct from 420 or pair.status<>'review' then
    raise exception 'Wrong fingerprint OT or review status %',to_jsonb(pair);
  end if;

  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
    'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','06:00','out_time','22:00',
    'target_hours',8,'target_percent',100);
  insert into auth.users(id,email,raw_user_meta_data) values(clerk,'clerk-'||clerk||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(clerk,'Clerk',true,false)
    on conflict(user_id) do update set is_active=true,is_super_admin=false;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary)
    values(company,clerk,true,true) on conflict(company_id,user_id) do update set is_active=true;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select company,clerk,id from public.roles where code='data_entry' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',clerk::text,true);
  set local role authenticated;
  if public.erp_daily_work_ot_rate(company,staff,d,'day') is not null then
    raise exception 'Data entry user read OT pricing';
  end if;
  reset role;
  begin
    perform public.erp_execute('daily_target.upsert',payload||'{"manual_ot_minutes":90}','unauthorized-'||staff);
    raise exception 'A data entry user changed OT';
  exception when insufficient_privilege then null;
  end;
  saved:=public.erp_execute('daily_target.upsert',payload,'auto-'||staff);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.auto_ot_minutes<>420 or day_row.ot_minutes<>420 or not day_row.ot_pending
    or day_row.day_hours<>8 or day_row.total_hours<>16 then raise exception 'Wrong initial OT %',to_jsonb(day_row); end if;
  update public.employees set ot_rate=350 where id=staff;
  set local role authenticated;
  pricing:=public.erp_daily_work_ot_rate(company,staff,d,'day',(saved->>'id')::uuid);
  reset role;
  if pricing is distinct from '{"rate":100,"bands":[]}'::jsonb then
    raise exception 'Correction preview lost the saved employee rate: %',pricing;
  end if;
  payload:=payload||jsonb_build_object('attendance_reason','Correct OT','id',saved->>'id');
  saved:=public.erp_execute('daily_target.upsert',payload||'{"manual_ot_minutes":90}','add-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.manual_ot_minutes<>90 or day_row.ot_minutes<>510 then raise exception 'OT addition failed'; end if;
  saved:=public.erp_execute('daily_target.upsert',payload||jsonb_build_object('id',saved->>'id'),'retain-'||staff);
  if not exists(select 1 from public.attendance_register where daily_work_id=(saved->>'id')::uuid and ot_minutes=510) then
    raise exception 'Re-saving changed final OT';
  end if;
  work_id:=(saved->>'id')::uuid;
  begin
    perform public.erp_execute('daily_target.upsert',payload||jsonb_build_object('id',work_id,'manual_ot_minutes',-421),'invalid-'||staff);
    raise exception 'Excessive deduction accepted';
  exception when invalid_parameter_value then
    if sqlerrm not like 'Final OT%' then raise; end if;
  end;
  saved:=public.erp_execute('daily_target.upsert',payload||jsonb_build_object('id',work_id,'manual_ot_minutes',-60),'subtract-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.auto_ot_minutes<>420 or day_row.manual_ot_minutes<>-60 or day_row.ot_minutes<>360
    or not exists(select 1 from public.daily_target_work_view where id=day_row.daily_work_id and night_ot_hours=6)
    then raise exception 'OT deduction failed %',to_jsonb(day_row); end if;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',day_row.id,
    'expected_updated_at',day_row.updated_at,'ot_approved',true,'reason','Approved corrected OT'),'approve-'||staff);
  -- The fixed employee rate of 100 takes priority over shift and band rates.
  if not exists(select 1 from public.attendance_register where id=day_row.id and overtime_amount=600)
    then raise exception 'Wrong approved amount'; end if;
  payload:=jsonb_build_object('company_id',company,'employee_id',staff,
    'salary_month',to_char(d,'YYYY-MM'),'payroll_date',d,'status','payable',
    'earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary','description','Basic salary',
    'quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  saved:=public.erp_execute('payroll.preview',payload,'preview-'||staff);
  saved:=public.erp_execute('payroll.post',payload||jsonb_build_object('expected_totals',saved->'totals'),'pay-'||staff);
  if not exists(select 1 from public.payroll_attendance_claims where payroll_id=(saved->>'id')::uuid
    and attendance_id=day_row.id and overtime=600) then raise exception 'Payroll OT claim mismatch'; end if;

  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'is_absent',true,'target_hours',0,'target_percent',0);
  perform public.erp_execute('daily_target.upsert',payload||jsonb_build_object('work_date',d+31,
    'attendance_choice','absent','absence_notice',true),'absent-'||staff);
  perform public.erp_execute('daily_target.upsert',payload||jsonb_build_object('work_date',d+32,
    'attendance_choice','absent','absence_notice',false),'unreported-'||staff);
  perform public.erp_execute('daily_target.upsert',payload||jsonb_build_object('work_date',d+33,
    'attendance_choice','no_pay'),'no-pay-'||staff);
  if (select count(*) from public.attendance_register where employee_id=staff and choice<>'present'
      and ot_minutes=0 and manual_ot_minutes=0 and in_time is null and out_time is null)<>3
    or (select count(*) from public.attendance_register where employee_id=staff and outcome='no_pay')<>2 then
    raise exception 'Invalid absence or No Pay results';
  end if;
  -- Compare both posting paths, including when no incentive is paid.
  for sample in select * from (values
    ('monthly',60000,0,0,5000,0,'{}'::jsonb,450,3150),
    ('daily',0,2400,0,0,0,'{}'::jsonb,450,3150),
    ('hybrid',60000,3200,0,0,0,'{}'::jsonb,450,3150),
    ('daily',0,2400,0,0,6,'{"ot_multiplier":2}'::jsonb,800,5600),
    ('monthly',60000,0,350,0,0,'{"ot_rate":400}'::jsonb,350,2450),
    ('daily',0,2400,300,0,0,'{"ot_multiplier":1.5}'::jsonb,300,2100),
    ('monthly',60000,0,0,0,0,'{"ot_rate":300,"ot_bands":[{"from_minute":0,"to_minute":60,"hourly_rate":400}]}'::jsonb,314.29,2200)
  ) t(model,salary,wage,rate,incentive,standard_hours,settings,expected_rate,expected_amount) loop
    staff:=gen_random_uuid();
    insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,pay_model,
      monthly_rate,daily_rate,monthly_incentive,ot_rate,standard_hours_per_day,employment_type,shift)
    values(staff,company,'TEST-'||left(staff::text,8),'OT rate test',d,d,sample.model,
      sample.salary,sample.wage,sample.incentive,sample.rate,sample.standard_hours,'Permanent','Day');
    update public.attendance_rules set shift_policies=jsonb_build_object('day',
      ((config->'day')-'ot_rate'-'ot_bands')||sample.settings)
      where company_id=company and effective_date=d;
    payload:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d);
    set local role authenticated;
    pricing:=public.erp_daily_work_ot_rate(company,staff,d,'day');
    reset role;
    if pricing->'bands' is distinct from coalesce(sample.settings->'ot_bands','[]')
      or (pricing->>'rate')::numeric is distinct from
        (case when sample.settings ? 'ot_bands' then 300 else sample.expected_rate end) then
      raise exception 'Wrong preview for %: %',sample,pricing;
    end if;
    saved:=public.erp_execute('daily_target.upsert',payload||jsonb_build_object('scheduled_shift','day',
      'attendance_choice','present','is_absent',false,'in_time','06:00','out_time','22:00',
      'target_hours',8,'target_percent',100),'rate-work-'||staff);
    if not exists(select 1 from public.daily_target_work_view where id=(saved->>'id')::uuid
        and ot_pay_rate=sample.expected_rate and ot_pay_amount=sample.expected_amount) then
      raise exception 'Wrong attendance OT preview for %',sample;
    end if;
    saved:=public.erp_execute('overtime.upsert',payload||jsonb_build_object('hours',1,'target_hours',1,'rate',1),'rate-ot-'||staff);
    if not exists(select 1 from public.overtime_entries where id=(saved->>'id')::uuid and hours=7
        and rate=sample.expected_rate and amount=sample.expected_amount and target_amount=sample.incentive*7/200) then
      raise exception 'Wrong separate OT posting for %',sample;
    end if;
  end loop;
  begin
    perform public.erp_execute('overtime.upsert',payload||'{"hours":7,"target_hours":7}','duplicate-ot-'||staff);
    raise exception 'A second full-day OT entry was accepted';
  exception when unique_violation then
    if sqlerrm not like 'OT is already recorded%' then raise; end if;
  end;
  saved:=public.erp_execute('overtime.upsert',payload||jsonb_build_object('id',saved->>'id','hours',7,'target_hours',7),'edit-ot-'||staff);
  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),
    'payroll_date',d,'status','payable','overtime_ids',jsonb_build_array(saved->>'id'),
    'earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary','description','Basic salary',
    'quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  saved:=public.erp_execute('payroll.preview',payload,'preview-ot-'||staff);
  if (saved#>>'{totals,gross}')::numeric is distinct from 62200 then
    raise exception 'Payroll preview must include exactly one OT payment using the exact band amount: %',saved;
  end if;
  update public.company_attendance_settings set mode='off' where company_id=company;
  if public.erp_daily_work_ot_rate(company,staff,d+1,'day') is distinct from '{"rate":450,"bands":[]}'::jsonb then
    raise exception 'Incorrect legacy OT rate';
  end if;
  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+1);
  saved:=public.erp_execute('daily_target.upsert',payload||jsonb_build_object('is_absent',false,
    'in_time','06:00','out_time','22:00','target_hours',8,'target_percent',100),'legacy-work-'||staff);
  saved:=public.erp_execute('overtime.upsert',payload||'{"hours":7,"target_hours":7}','legacy-ot-'||staff);
  if not exists(select 1 from public.overtime_entries where id=(saved->>'id')::uuid
      and hours=7 and rate=450 and amount=3150 and target_amount=0) then
    raise exception 'Legacy zero-incentive OT calculation failed';
  end if;
end;
$$;
rollback;
