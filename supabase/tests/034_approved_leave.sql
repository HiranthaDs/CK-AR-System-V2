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
  pay jsonb; p jsonb; b jsonb; res jsonb; req uuid; before_pay jsonb;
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
    values(company,date_trunc('month',d)::date,15,200,1200,21,0,config,actor)
    on conflict(company_id,effective_date) do update set monthly_late_allowance=0,shift_policies=config,rounding_minutes=15,salary_divisor=200,no_pay_rate=1200;
  p:=jsonb_build_object('company_id',company,'effective_from',d,'effective_to',d+10)
    ||'{"tracking":true,"allowance":120,"minimum":15,"step":15,"category":"all","shift":"all","approval":"supervisor","carry":"none","treatment":"paid","grace":15,"frequency":"day","late_method":"excess","interaction":"combine","allow_late":true,"allow_mid":true,"allow_early":true,"reason":"Test policy"}';
  perform public.erp_execute('leave.policy',p||'{"tracking":false,"carry":"pending"}','policy-draft-'||actor);
  res:=public.erp_execute('leave.policy',p||jsonb_build_object('payroll_from',d),'policy-test-'||actor);
  begin
   perform public.erp_execute('leave.policy',p,'duplicate-policy-'||actor);
   assert false,'overlapping period';
  exception when raise_exception then assert sqlerrm like '%already a tracking%';end;
  b:=jsonb_build_object('company_id',company,'employee_id',staff,'policy_id',res->>'id','work_date',d)
    ||'{"start":"08:30","end":"09:00","reason":"Appointment","verified":true}';
  saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','09:15',
      'out_time','17:30','target_hours',8,'target_percent',0),'daily-target-'||actor);
  select to_jsonb(r) into strict before_pay from public.attendance_register r where employee_id=staff and work_date=d;
  draft:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),
    'payroll_date',d+8,'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary',
    'description','Basic salary','quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  baseline:=public.erp_execute('payroll.preview',draft,'before-leave-'||actor);

  assert (before_pay->>'deductible_minutes')::int=45;
  pay:=jsonb_build_object('company_id',company,'policy_id',b->>'policy_id','from_date',d,'reference','QA approved grace and pay','confirmed',true);
  begin
    perform public.erp_execute('leave.payroll',pay-'confirmed',gen_random_uuid()::text);
    assert false,'missing approval';
  exception when raise_exception then assert sqlerrm like 'Confirm the payroll%';end;
  perform public.erp_execute('leave.payroll',pay,gen_random_uuid()::text);
  select * into strict day_row from attendance_register where employee_id=staff and active;
  assert day_row.deductible_minutes=30 and day_row.late_minutes=45 and day_row.leave_impact->>'grace'='15';
  res:=public.erp_execute('leave.request',b,'leave-test-'||actor);
  assert res->>'id'=public.erp_execute('leave.request',b,'leave-test-'||actor)->>'id';
  req:=(res->>'id')::uuid;
  begin
   perform public.erp_execute('leave.request',b,'leave-overlap-'||actor);
   assert false,'overlap';
  exception when raise_exception then assert sqlerrm like '%Overlapping%';end;
  perform public.erp_execute('leave.review',b||jsonb_build_object('request_id',req,'version',1,'state','approved'),'approve-test-'||actor);
  b:=b||jsonb_build_object('request_id',req,'version',2,'state','consumed');

  begin
    preview:=public.erp_execute('payroll.preview',draft,gen_random_uuid()::text);
    perform public.erp_execute('payroll.post',draft||jsonb_build_object('expected_totals',preview->'totals'),gen_random_uuid()::text);
    assert false,'cannot post unresolved leave';
  exception when raise_exception then assert sqlerrm like '%Resolve short leave%';end;
  perform public.erp_execute('leave.review',b,'consume-test-'||actor);
  select * into strict day_row from attendance_register where employee_id=staff and active;
  assert day_row.deductible_minutes=15 and day_row.late_minutes=45 and day_row.leave_impact->>'grace'='0';
  assert day_row.leave_impact->>'paid'='30' and day_row.deduction=75 and day_row.ot_minutes=0;
  assert day_row.in_time=time '09:15';
  assert (public.employee_period(company,staff,date_trunc('month',d)::date)#>>'{days,0,paid_short}')::int=30;
  begin
  -- A later period uses a new approved policy. Verify full late charges, manual
  -- confirmation of unpaid mid-shift time and no duplicate on rebalancing.
  d:=d+14;
  d:=d+((8-extract(isodow from d)::int)%7);
  p:=p||jsonb_build_object('effective_from',d,'effective_to',d+4,'treatment','unpaid','late_method','full','approval','automatic');
  res:=public.erp_execute('leave.policy',p,gen_random_uuid()::text);
  pay:=pay||jsonb_build_object('policy_id',res->>'id','from_date',d);
  perform public.erp_execute('leave.payroll',pay,gen_random_uuid()::text);
  saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','08:55',
      'out_time','17:30','target_hours',8,'target_percent',0),gen_random_uuid()::text);
  select * into strict day_row from attendance_register where employee_id=staff and work_date=d and active;
  assert day_row.late_minutes=25 and day_row.deductible_minutes=30 and day_row.leave_impact->>'grace'='0';
  b:=jsonb_build_object('company_id',company,'employee_id',staff,'policy_id',pay->>'policy_id','work_date',d)
    ||'{"start":"10:30","end":"11:00","reason":"Appointment","verified":true}';
  res:=public.erp_execute('leave.request',b,gen_random_uuid()::text);
  perform public.erp_execute('leave.review',b||jsonb_build_object('request_id',res->>'id','state','consumed','version',1),gen_random_uuid()::text);
  perform private.reprice_leave(company,staff,d);
  select * into strict day_row from attendance_register where employee_id=staff and work_date=d and active;
  assert day_row.leave_impact->>'unpaid'='30' and day_row.deduction=300;
  assert day_row.in_time=time '08:55' and day_row.ot_minutes=0;
  raise exception 'test rollback';
  exception when raise_exception then if sqlerrm<>'test rollback' then raise;end if; end;
  d:=(before_pay->>'work_date')::date;
  select jsonb_build_object('policy_id',id) into strict pay from short_leave_policies where company_id=company and payroll_from=d;
  -- Simulate a second record after activation, including a separate monthly allowance.
  begin
    update public.attendance_rules set monthly_late_allowance=10 where company_id=company and effective_date=date_trunc('month',d)::date;
    perform private.reprice_leave(company,staff,d);
    select * into strict day_row from attendance_register where employee_id=staff and work_date=d and active;
    assert day_row.late_allowance_used=10 and day_row.deductible_minutes=15;
    saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+1,
      'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','08:30',
      'out_time','17:00','target_hours',8,'target_percent',0),gen_random_uuid()::text);
    b:=jsonb_build_object('company_id',company,'employee_id',staff,'policy_id',pay->>'policy_id','work_date',d+1,
        'start','17:00','end','17:30','verified',true,'reason','Early departure');
    res:=public.erp_execute('leave.request',b,gen_random_uuid()::text);
    perform public.erp_execute('leave.review',b||jsonb_build_object('request_id',res->>'id','version',1,'state','approved'),gen_random_uuid()::text);
    perform public.erp_execute('leave.review',b||jsonb_build_object('request_id',res->>'id','version',2,'state','consumed'),gen_random_uuid()::text);
    select * into strict day_row from attendance_register where employee_id=staff and work_date=d+1 and active;
    assert day_row.leave_impact->>'early_leave'='30' and day_row.departure_deduction=0 and day_row.deduction=0;
    raise exception 'test rollback';
  exception when raise_exception then if sqlerrm<>'test rollback' then raise;end if; end;
  preview:=public.erp_execute('payroll.preview',draft,'after-leave-'||actor);
  assert (preview#>>'{totals,net}')::numeric=(baseline#>>'{totals,net}')::numeric+150;
  perform public.erp_execute('payroll.post',draft||jsonb_build_object('expected_totals',preview->'totals'),'leave-post-'||actor);
  assert exists(select from public.payrolls where employee_id=staff and net_pay=(preview#>>'{totals,net}')::numeric and status='posted');

end $$;
rollback;
