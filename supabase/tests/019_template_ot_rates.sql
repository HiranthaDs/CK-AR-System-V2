begin;
do $$
declare
  actor uuid:=gen_random_uuid();
  company uuid;
  staff uuid;
  d date:=date_trunc('week',date_trunc('month',current_date)-interval '1 month'+interval '6 days')::date;
  worker jsonb;
  request jsonb;
  key text:=gen_random_uuid()::text;
  half_key text:=gen_random_uuid()::text;
  template jsonb;
  templates jsonb;
  policy jsonb;
  saved uuid;
  row_data public.attendance_register;
  preview jsonb;
  device text:='TEST-POYA-'||actor;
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
  policy:='{"half_day_cutoff":"12:00","half_day":"half_pay","early_out":"missing_hours","ot_enabled":true,
    "ot_window_minutes":210,"sync_delay_minutes":15,"ot_rate":null,"special_ot":{"mode":"full","factor":2,"basis":"employee","target":1}}';
  template:=jsonb_build_object('shift','day','start','08:00','end','17:00','name','Poya','policy',policy);
  templates:=jsonb_build_object(key,template,half_key,template||jsonb_build_object('name','Half OT','end','13:00',
    'policy',policy||'{"special_ot":{"mode":"half","factor":2,"basis":"basic","target":2}}'));
  perform public.erp_execute('attendance.rules',jsonb_build_object('company_id',company,
    'effective_date',(date_trunc('month',current_date)+interval '1 month')::date,'rounding_minutes',30,
    'salary_divisor',200,'no_pay_rate',1200,'annual_leave',21,'shift_templates',templates),'schedule-'||actor);
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,shift_templates,created_by)
    values(company,d,30,200,1200,21,templates,actor) on conflict(company_id,effective_date)
    do update set shift_templates=excluded.shift_templates,salary_divisor=200;
  request:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'scheduled_shift','day');
  perform public.erp_execute('attendance.roster',request||jsonb_build_object('template_key',key),'roster-'||actor);
  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    select device,gen_random_uuid()::text,1,company,staff,(d+t) at time zone 'Asia/Colombo',1,true
      from unnest(array[time '09:00',time '17:00']) t;
  if not exists(select 1 from public.attendance_punch_pairs where employee_id=staff and work_date=d and ot_minutes=480 and late_minutes=0)
    then raise exception 'Full OT scan mismatch'; end if;
  if (public.erp_daily_work_ot_rate(company,staff,d,'day')->>'rate')::numeric is distinct from 700
    then raise exception 'Wrong rate in preview'; end if;
  saved:=(public.erp_execute('daily_target.upsert',request||'{"attendance_choice":"present","in_time":"09:00","out_time":"17:00",
    "day_type":"normal","target_hours":8,"target_percent":100}','full-'||actor)->>'id')::uuid;
  select * into strict row_data from public.attendance_register where daily_work_id=saved;
  if row_data.day_type is distinct from 'ot' or row_data.ot_minutes<>480 or row_data.late_minutes<>0 or row_data.ot_calculated_amount<>5600 or row_data.day_hours<>0
    then raise exception 'Expected 8 hours at 700, got %',to_jsonb(row_data); end if;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',row_data.id,
    'expected_updated_at',row_data.updated_at,'ot_approved',true,'reason','Approved'),'approve-'||actor);
  if not exists(select 1 from public.attendance_register where daily_work_id=saved and ot_target_amount=200 and overtime_amount=5600)
    then raise exception 'Full day OT target failed'; end if;
  request:=request||jsonb_build_object('work_date',d+1);
  perform public.erp_execute('attendance.roster',request||jsonb_build_object('template_key',half_key),'half-roster-'||actor);
  saved:=(public.erp_execute('daily_target.upsert',request||'{"attendance_choice":"present","in_time":"08:00","out_time":"17:00",
    "target_hours":8,"target_percent":100}','half-'||actor)->>'id')::uuid;
  if not exists(select 1 from public.daily_target_work_view where id=saved and ot_target_rate=50 and target_amount=125
      and day_hours=5 and night_ot_hours=4 and ot_pay_amount=2400) then raise exception 'Half OT mismatch'; end if;
  saved:=(public.erp_execute('overtime.upsert',request||'{"hours":4,"target_hours":4}','add-'||actor)->>'id')::uuid;
  if not exists(select 1 from public.overtime_entries where employee_id=staff and amount=2400 and target_amount=200)
    then raise exception 'OT register target mismatch'; end if;
  if private.template_ot_rate(0,300,policy)<>900 then raise exception 'Missing rate fallback failed'; end if;
  request:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),
    'payroll_date',d+2,'status','payable','overtime_ids',jsonb_build_array(saved),
    'earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary','description','Basic salary',
    'quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  begin
    perform public.erp_execute('payroll.preview',request,'missing-target-'||actor);
    raise exception 'Incomplete payroll preview accepted';
  exception when unique_violation then
    if sqlerrm not like 'Include all unpaid daily targets%' then raise; end if;
  end;
  request:=request||jsonb_build_object('daily_target_ids',(select jsonb_agg(id) from daily_target_entries
    where employee_id=staff and status='posted' and target_amount>0));
  begin
    perform public.erp_execute('payroll.preview',request-'overtime_ids','missing-ot-'||actor);
    raise exception 'Incomplete overtime accepted';
  exception when unique_violation then
    if sqlerrm not like 'Include all open overtime%' then raise; end if;
  end;
  preview:=public.erp_execute('payroll.preview',request,'preview-'||actor);
  -- 60,000 + 5,800 approved attendance + 2,600 separate OT. Regular targets are separately claimed.
  -- Include LKR 125 in regular targets alongside the original OT calculation.
  if (preview#>>'{totals,net}')::numeric is distinct from 68400 + 125 then raise exception 'Wrong payroll %',preview; end if;
  perform public.erp_execute('payroll.post',request||jsonb_build_object('expected_totals',preview->'totals'),'post-'||actor);
end $$;
rollback;
