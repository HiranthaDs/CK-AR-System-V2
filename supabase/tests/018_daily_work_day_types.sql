begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  staff uuid;
  d date := date '2026-12-21';
  profile jsonb;
  work jsonb;
  saved uuid;
  preview jsonb;
  sample record;
begin
  select id into strict company from public.companies where code='CK';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'target-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Target test',true,true)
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
  profile := jsonb_build_object('company_id',company,'name','Target fixture','joined_date',d,
    'pay_model','monthly','monthly_rate',60000,'ot_rate',350,'status','active','employment_type','Temporary','shift','Day');

  perform public.erp_execute('shift_settings.upsert',jsonb_build_object('company_id',company,
    'day_start','08:00','day_end','17:00','night_start','17:00','night_end','08:00','saturday_end','13:00','ot_holidays',jsonb_build_array(d+7)),'shift-'||actor);
  profile:=profile||jsonb_build_object('monthly_incentive',5000);
  staff:=(public.erp_execute('employee.upsert',profile,'day-staff-'||actor)->>'id')::uuid;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'attendance_choice','absent','absence_notice',true,'is_absent',true,'target_hours',0,'target_percent',0);
  perform public.erp_execute('daily_target.upsert',work,'day-absent-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and deduction=1200 and outcome='no_pay') then raise exception 'missing deduction'; end if;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+6,'scheduled_shift','day','attendance_choice','present','is_absent',false,'in_time','06:00','out_time','22:00','target_hours',0,'target_percent',0);
  saved:=(public.erp_execute('daily_target.upsert',work,'day-ot-'||actor)->>'id')::uuid;
  if not exists(select 1 from attendance_register where daily_work_id=saved and ot_minutes=900 and day_hours=0 and ot_calculated_amount=5250) then raise exception 'OT mismatch'; end if;
  work:=work||jsonb_build_object('work_date',d+5,'day_type','normal','target_hours',5,'target_percent',100,'in_time','08:00','out_time','17:00');
  perform public.erp_execute('daily_target.upsert',work,'day-sat-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and work_date=d+5 and ot_minutes=240) then raise exception 'Saturday mismatch'; end if;
  work:=work||jsonb_build_object('work_date',d+7,'day_type','covering','covering_type','weekday','leave_date',d,'target_hours',8,'extra_allowance',350,'allowance_note','Daily allowances',
    'allowance_items','[{"description":"Meal","amount":100},{"description":"Travel","amount":250}]'::jsonb);
  perform public.erp_execute('daily_target.upsert',work,'day-cover-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and work_date=d and outcome='covered' and deduction=0) then raise exception 'cover missing'; end if;
  if not exists(select 1 from attendance_register where employee_id=staff and work_date=d+7 and day_hours=8 and ot_minutes=0 and extra_allowance=350) then raise exception 'cover pay mismatch'; end if;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+1,'attendance_choice','absent',
    'absence_notice',false,'is_absent',true,'target_hours',0,'target_percent',0);
  perform public.erp_execute('daily_target.upsert',work,'no-notice-'||actor);
  for sample in select * from attendance_register where employee_id=staff and ot_minutes>0 loop
    perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',sample.id,
      'expected_updated_at',sample.updated_at,'ot_approved',true,'reason','Verified overtime'),'approve-'||sample.id);
  end loop;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),
    'payroll_date',d+8,'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary',
    'description','Basic salary','quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  begin
    perform public.erp_execute('payroll.preview',work,'missing-target-'||actor);
    raise exception 'Incomplete payroll preview accepted';
  exception when unique_violation then
    if sqlerrm not like 'Include all unpaid daily targets%' then raise; end if;
  end;
  work:=work||jsonb_build_object('daily_target_ids',(select jsonb_agg(id) from daily_target_entries
    where employee_id=staff and status='posted' and target_amount>0));
  preview:=public.erp_execute('payroll.preview',work,'preview-'||staff);
  -- 19 OT hours at 350 + 25, plus the travel allowance, less one No Pay day.
  -- Include LKR 325 in regular targets alongside the original OT calculation.
  if (preview#>>'{totals,net}')::numeric is distinct from 66275 + 325 then
    raise exception 'Unexpected payroll %',preview;
  end if;
  perform public.erp_execute('payroll.post',work||jsonb_build_object('expected_totals',preview->'totals'),'post-'||staff);
  -- Covering a Saturday on a Sunday, with early and late OT.
  staff:=(public.erp_execute('employee.upsert',profile||'{"name":"Permanent fixture","employment_type":"Permanent"}','permanent-'||actor)->>'id')::uuid;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'attendance_choice','absent',
    'absence_notice',false,'is_absent',true,'target_hours',0,'target_percent',0);
  perform public.erp_execute('daily_target.upsert',work,'unreported-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and deduction=1200 and leave_remaining=21)
    then raise exception 'Unreported absence reduced paid leave'; end if;
  select * into strict sample from attendance_register where employee_id=staff and work_date=d;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',sample.id,
    'expected_updated_at',sample.updated_at,'override_deduction',600,'reason','Supervisor adjustment'),'adjust-no-pay-'||actor);
  select * into strict sample from attendance_register where employee_id=staff and work_date=d;
  if sample.deduction<>600 or sample.calculated_deduction<>1200 then raise exception 'No Pay override failed'; end if;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',sample.id,
    'expected_updated_at',sample.updated_at,'override_deduction',null,'reason','Restore automatic rate'),'reset-no-pay-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and work_date=d and deduction=1200)
    then raise exception 'No Pay reset failed'; end if;
  perform public.erp_execute('daily_target.upsert',work||jsonb_build_object('work_date',d+5,'absence_notice',true),'reported-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and leave_remaining=20 and outcome='paid_leave')
    then raise exception 'Paid leave missing'; end if;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+6,'attendance_choice','present',
    'is_absent',false,'scheduled_shift','day','day_type','covering','leave_date',d+5,'covering_type','saturday',
    'in_time','06:00','out_time','17:00','target_hours',8,'target_percent',100);
  begin
    perform public.erp_execute('daily_target.upsert',work||jsonb_build_object('work_date',d+8),'bad-cover-'||actor);
    raise exception 'Accepted weekday as covering work date';
  exception when others then if sqlerrm not like 'Cover a regular%' then raise; end if; end;
  saved:=(public.erp_execute('daily_target.upsert',work,'sat-cover-'||actor)->>'id')::uuid;
  if not exists(select 1 from attendance_register where employee_id=staff and work_date=d+6 and leave_remaining=21
    and day_hours=5 and ot_minutes=360) then raise exception 'Saturday coverage failed'; end if;
  perform public.erp_execute('daily_target.reverse',jsonb_build_object('company_id',company,'id',saved,'reason','Recheck covering'),'reverse-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and work_date=d+5 and leave_remaining=20 and outcome='paid_leave')
    then raise exception 'Reversal did not restore leave'; end if;
  saved:=(public.erp_execute('daily_target.upsert',work,'sat-cover-again-'||actor)->>'id')::uuid;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+6,'daily_work_id',saved,
    'previous_manual_minutes',0,'manual_ot_minutes',-60,'adjustment_reason','Supervisor verified','hours',5,'target_hours',5);
  perform public.erp_execute('overtime.upsert',work,'adjust-ot-'||actor);
  if not exists(select 1 from attendance_register where daily_work_id=saved and auto_ot_minutes=360 and ot_minutes=300
    and overtime_amount=0 and ot_target_amount=0)
    or not exists(select 1 from overtime_entries where employee_id=staff and amount=1750 and target_amount=125)
    or not exists(select 1 from attendance_review_events where employee_id=staff and before_ot_minutes=360 and after_ot_minutes=300)
    then raise exception 'Manual OT did not reconcile'; end if;
end;
$$;
rollback;
