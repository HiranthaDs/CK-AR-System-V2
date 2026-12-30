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
  draft jsonb; baseline jsonb; preview jsonb;
  device text := 'TEST-POLICY-'||staff;
  i integer;
  p jsonb; b jsonb; res jsonb; req uuid; before_pay jsonb;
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
  p:=jsonb_build_object('company_id',company,'effective_from',d,'effective_to',d+40)
    ||'{"tracking":true,"allowance":120,"minimum":15,"step":15,"category":"all","shift":"all","approval":"supervisor","carry":"none","treatment":"paid","grace":15,"frequency":"day","late_method":"excess","interaction":"combine","allow_late":true,"allow_mid":true,"allow_early":true,"reason":"Test policy"}';
  perform public.erp_execute('leave.policy',p||'{"tracking":false,"carry":"pending"}','policy-draft-'||actor);
  res:=public.erp_execute('leave.policy',p,'policy-test-'||actor);
  begin
   perform public.erp_execute('leave.policy',p,'duplicate-policy-'||actor);
   assert false,'overlapping period';
  exception when raise_exception then assert sqlerrm like '%already a tracking%';end;
  b:=jsonb_build_object('company_id',company,'employee_id',staff,'policy_id',res->>'id','work_date',d)
    ||'{"start":"08:30","end":"09:00","reason":"Appointment","verified":true}';
  saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','09:00',
      'out_time','17:30','target_hours',8,'target_percent',0),'daily-target-'||actor);
  select to_jsonb(r) into strict before_pay from public.attendance_register r where employee_id=staff and work_date=d;
  draft:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),
    'payroll_date',d+8,'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary',
    'description','Basic salary','quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  baseline:=public.erp_execute('payroll.preview',draft,'before-leave-'||actor);
  res:=public.erp_execute('leave.request',b,'leave-test-'||actor);
  assert res->>'id'=public.erp_execute('leave.request',b,'leave-test-'||actor)->>'id';
  req:=(res->>'id')::uuid;
  begin
   perform public.erp_execute('leave.request',b,'leave-overlap-'||actor);
   assert false,'overlap';
  exception when raise_exception then assert sqlerrm like '%Overlapping%';end;
  perform public.erp_execute('leave.review',b||jsonb_build_object('request_id',req,'version',1,'state','approved'),'approve-test-'||actor);
  b:=b||jsonb_build_object('request_id',req,'version',2,'state','consumed');
  perform public.erp_execute('leave.review',b,'consume-test-'||actor);
  begin
   perform public.erp_execute('leave.review',b,'consume-repeat-'||actor);
   assert false,'double consumption';
  exception when raise_exception then assert sqlerrm like '%invalid transition%';end;
  b:=b||'{"start":"10:00","end":"11:30"}';
  res:=public.erp_execute('leave.request',b,'leave-rest-'||actor);
  assert (select sum(minutes)=120 from public.short_leave_current where employee_id=staff);
  begin
   perform public.erp_execute('leave.request',b||'{"start":"13:00","end":"13:15"}','over-test-'||actor);
   assert false,'overdraw';
  exception when raise_exception then assert sqlerrm like '%Insufficient%';end;
  perform public.erp_execute('leave.review',b||jsonb_build_object('request_id',res->>'id','version',1,'state','rejected'),'reject-test-'||actor);
  perform public.erp_execute('leave.request',b,'leave-released-'||actor);
  perform public.erp_execute('leave.adjust',b||'{"minutes":30,"remaining":0,"carry":false}','adjust-allowance-'||actor);
  assert before_pay=(select to_jsonb(r) from public.attendance_register r where employee_id=staff and work_date=d);
  update public.employees set shift='Night' where id=staff;
  perform public.erp_execute('leave.request',b||jsonb_build_object('work_date',d+1,'start','23:45','end','00:15'),'leave-night-'||actor);
  assert exists(select from public.short_leave_current where employee_id=staff and ends_at=d+2+time '00:15' and minutes=30);
  preview:=public.erp_execute('payroll.preview',draft,'after-leave-'||actor);
  assert baseline->'totals'=preview->'totals','Changed payroll totals';
  perform public.erp_execute('payroll.post',draft||jsonb_build_object('expected_totals',preview->'totals'),'leave-post-'||actor);
  assert exists(select from public.payrolls where employee_id=staff and net_pay=(baseline#>>'{totals,net}')::numeric and status='posted');
  begin
   perform public.erp_execute('leave.adjust',b||'{"minutes":15,"remaining":0,"carry":false}','adjust-final-'||actor);
   assert false,'changed posted period';
  exception when raise_exception then assert sqlerrm like '%locked%';end;
end $$;
rollback;
