begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  staff uuid;
  d date := date '2026-12-22';
  profile jsonb;
  work jsonb;
  saved uuid;
  other_staff uuid;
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
    'pay_model','monthly','monthly_rate',60000,'ot_rate',225,'status','active','employment_type','Temporary','shift','Day');

  perform public.erp_execute('shift_settings.upsert',jsonb_build_object('company_id',company,
    'day_start','08:00','day_end','17:00','night_start','17:00','night_end','08:00','saturday_end','13:00','ot_holidays',jsonb_build_array(d+7)),'shift-'||actor);
  profile:=profile||jsonb_build_object('monthly_incentive',10000);
  staff:=(public.erp_execute('employee.upsert',profile,'day-staff-'||actor)->>'id')::uuid;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'attendance_choice','absent','absence_notice',true,'is_absent',true,'target_hours',0,'target_percent',0);
  perform public.erp_execute('daily_target.upsert',work,'day-absent-'||actor);
  if not exists(select 1 from attendance_register where employee_id=staff and deduction=1200 and outcome='no_pay') then raise exception 'missing deduction'; end if;
  perform public.erp_execute('attendance.holiday',jsonb_build_object('company_id',company,'work_date',d+1,
    'scheduled_shift','day','active',true,'template_key','full-1','name','Poya','employee_ids',jsonb_build_array(staff)),'holiday-'||actor);
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+1,'scheduled_shift','day',
    'attendance_choice','present','day_type','covering','covering_type','weekday','leave_date',d,
    'in_time','06:00','out_time','22:00','target_hours',8,'target_percent',100);
  other_staff:=(public.erp_execute('employee.upsert',profile||'{"name":"Other"}','other-'||actor)->>'id')::uuid;
  begin
    perform public.erp_execute('daily_target.upsert',work||jsonb_build_object('employee_id',other_staff),'excluded-'||actor);
    raise exception 'Holiday applied to an excluded employee';
  exception when others then if sqlerrm not like 'Cover a regular%' then raise; end if; end;
  begin
    perform public.erp_execute('daily_target.upsert',work||jsonb_build_object('employee_id',other_staff,'work_date',d+7),'wrong-leave-'||actor);
    raise exception 'Linked another employee leave';
  exception when others then if sqlerrm not like 'Select an unclaimed%' then raise; end if; end;
  -- On the same assigned Sunday one employee covers leave, another works full OT.
  -- Roll back this scenario before exercising the weekday Poya payroll below.
  begin
    perform public.erp_execute('attendance.holiday',jsonb_build_object('company_id',company,'work_date',d+5,
      'scheduled_shift','day','active',true,'template_key','full-1','name','Sunday','employee_ids','[]'::jsonb),'sunday-'||actor);
    perform public.erp_execute('daily_target.upsert',work||jsonb_build_object('work_date',d+5),'cover-sun-'||actor);
    perform public.erp_execute('daily_target.upsert',(work-'leave_date'-'covering_type')||jsonb_build_object(
      'work_date',d+5,'employee_id',other_staff,'day_type','ot','target_hours',0,'target_percent',0),'ot-sun-'||actor);
    if not exists(select from attendance_register where employee_id=staff and work_date=d+5
        and day_type='covering' and leave_date=d and ot_minutes=420)
      or not exists(select from attendance_register where employee_id=other_staff and work_date=d+5
        and day_type='ot' and day_hours=0 and ot_minutes>420)
      then raise exception 'Sunday day choices were not preserved'; end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null;
  end;
  saved:=(public.erp_execute('daily_target.upsert',work,'poya-'||actor)->>'id')::uuid;
  select * into strict sample from public.daily_target_work_view where id=saved;
  if sample.auto_ot_minutes is distinct from 420 or sample.ot_pay_amount is distinct from 1575
    or sample.ot_target_amount is distinct from 350 or sample.total_target_amount is distinct from 750
    or sample.total_target_amount+sample.display_ot_pay is distinct from 2325 or sample.ot_target_status<>'Projected'
    then raise exception 'Incorrect covering projection %',to_jsonb(sample); end if;
  if not exists(select from public.attendance_register where employee_id=staff and work_date=d and covered and deduction=0)
    then raise exception 'Leave was not offset'; end if;
  begin
    perform public.erp_execute('daily_target.upsert',work||jsonb_build_object('work_date',d+7),'duplicate-'||actor);
    raise exception 'Duplicate covering allowed';
  exception when unique_violation then null;
  end;
  select * into strict sample from public.attendance_register where daily_work_id=saved;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',sample.id,
    'expected_updated_at',sample.updated_at,'ot_approved',true,'reason','Reviewed Poya OT'),'approve-'||actor);
  if not exists(select from public.daily_target_work_view where id=saved and ot_target_status='Approved' and total_target_amount=750)
    then raise exception 'Approval lost target'; end if;
  perform public.erp_execute('overtime.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d+1,
    'hours',7,'target_hours',7),'separate-'||actor);
  if not exists(select from public.daily_target_work_view where id=saved and ot_target_status='Posted'
    and total_target_amount=750 and display_ot_pay=1575)
    or not exists(select from public.attendance_register where daily_work_id=saved and ot_target_amount=0 and overtime_amount=0)
    then raise exception 'Separate OT did not replace attendance in projection'; end if;
  -- Simulate imported history predating the one-post-per-day RPC guard.
  begin
    insert into public.overtime_entries(reference_no,employee_id,work_date,hours,rate,created_by,company_id,target_rate,target_percent)
      values ('QA-'||left(actor::text,8),staff,d+1,1,225,actor,company,50,1);
    select * into strict sample from public.daily_target_work_view where id=saved;
    if sample.display_ot_pay is distinct from 1800 or sample.total_target_amount is distinct from 800 then
      raise exception 'Incorrect historical OT aggregation %',to_jsonb(sample);
    end if;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null;
  end;
  perform set_config('app.test_work',saved::text,true);
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month','2026-12',
    'payroll_date',d+8,'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary',
      'description','Basic salary','quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')),
    'daily_target_ids',jsonb_build_array(saved),'overtime_ids',jsonb_build_array(
      (select id from public.overtime_entries where employee_id=staff and work_date=d+1 and status='posted')));
  preview:=public.erp_execute('payroll.preview',work,'preview-cover-'||staff);
  if (preview#>>'{totals,net}')::numeric is distinct from 62325 then
    raise exception 'Unexpected net after covering %',preview; end if;
  perform public.erp_execute('payroll.post',work||jsonb_build_object('expected_totals',preview->'totals'),'post-cover-'||staff);
  if not exists(select from public.daily_target_work_view where id=saved and ot_target_status='Claimed'
    and claimed_payroll_id is not null and total_target_amount=750) then raise exception 'Lost claimed amounts'; end if;
  begin
    perform public.erp_execute('daily_target.reverse',jsonb_build_object('company_id',company,'id',saved,
      'reason','Check immutable payroll'),'locked-'||actor);
    raise exception 'Claimed covering was reversed';
  exception when unique_violation then if sqlerrm not like 'This day is claimed by payroll%' then raise; end if; end;
  declare
    original uuid:=(select claimed_payroll_id from public.daily_target_work_view where id=saved);
    replacement jsonb;
  begin
    perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',original,'reason','QA replacement'),'unpost-'||actor);
    if not exists(select from payrolls where id=original and status='reversed' and reversal_journal_entry_id is not null)
      or exists(select from payroll_attendance_claims where payroll_id=original and released_at is null)
      or exists(select from payroll_overtime_claims where payroll_id=original and is_active)
      or exists(select from payroll_daily_target_claims where payroll_id=original and is_active)
      then raise exception 'Reversal did not release earnings or preserve payroll history'; end if;
    preview:=public.erp_execute('payroll.preview',work,'replacement-preview-'||actor);
    if (preview#>>'{totals,net}')::numeric is distinct from 62325 then raise exception 'Replacement net changed'; end if;
    work:=work||jsonb_build_object('expected_totals',preview->'totals');
    replacement:=public.erp_execute('payroll.post',work,'replacement-'||actor);
    if public.erp_execute('payroll.post',work,'replacement-'||actor)->>'id' is distinct from replacement->>'id'
      or (select claimed_payroll_id from daily_target_work_view where id=saved) is distinct from (replacement->>'id')::uuid
      then raise exception 'Replacement claim or retry failed'; end if;
  end;
  update public.profiles set is_super_admin=false where user_id=actor;
  delete from public.company_user_roles where user_id=actor and company_id=company;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select company,actor,id from public.roles where code='data_entry';
end $$;
set local role authenticated;
do $$
declare item record;
begin
  select * into strict item from public.daily_target_work_view where id=current_setting('app.test_work')::uuid;
  if item.ot_pay_rate is not null or item.ot_pay_amount is not null or item.hourly_target is not null
    or item.target_amount is not null or item.ot_target_rate is not null or item.extra_allowance is not null
    or item.display_ot_pay is not null or item.ot_target_amount is not null or item.total_target_amount is not null
    then raise exception 'Pay projection visible to data entry'; end if;
  if exists(select from public.daily_target_work_view where company_id<>current_setting('app.current_company_id')::uuid)
    then raise exception 'Another company visible to data entry'; end if;
end $$;
rollback;
