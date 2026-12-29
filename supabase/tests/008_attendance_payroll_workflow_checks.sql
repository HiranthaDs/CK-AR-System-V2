-- Local transaction: verifies the real posting calculation, dated rules, and review gates.
begin;
do $$
declare
  actor uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  company uuid;
  d date := date '2026-12-21';
  saved jsonb;
  payload jsonb;
  preview jsonb;
  posted jsonb;
  day_row public.attendance_register;
  blocked boolean := false;
  before_count integer;
  rotate_staff uuid := gen_random_uuid();
  absent_staff uuid := gen_random_uuid();
  device text := 'TEST-WORKFLOW-'||staff;
  pair public.attendance_punch_pairs;
begin
  for company in select id from public.companies where code in ('CK','AR') order by code loop
  actor:=gen_random_uuid();
  staff:=gen_random_uuid();
  rotate_staff:=gen_random_uuid();
  absent_staff:=gen_random_uuid();
  device:='TEST-WORKFLOW-'||staff;
  blocked:=false;
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'attendance-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id, display_name, is_active, is_super_admin)
    values(actor,'Attendance test admin',true,true) on conflict(user_id) do update set is_active=true,is_super_admin=true;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary)
    values(company,actor,true,true) on conflict(company_id,user_id) do update set is_active=true;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select company,actor,id from public.roles where code='admin' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.current_company_id',company::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);
  -- The expected five-minute delay assumes an 08:30 start in both test companies.
  insert into public.company_shift_settings(company_id,day_start,day_end,night_start,night_end)
    values(company,'08:30','17:30','17:30','08:30')
    on conflict(company_id) do update set day_start='08:30',day_end='17:30',night_start='17:30',night_end='08:30';
  insert into public.company_attendance_settings(company_id,mode,effective_date)
    values(company,'payroll',d-30) on conflict(company_id) do update set mode='payroll',effective_date=d-30;
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(staff,company,'TEST-'||left(staff::text,8),'Payroll test employee',d-30,d-30,60000,10000,300,'Permanent','Day');
  -- Install a dated rule directly for this isolated historical fixture.
  insert into public.attendance_rules(company_id,effective_date,rounding_minutes,salary_divisor,no_pay_rate,annual_leave,created_by)
    values(company,d-1,15,200,1500,21,actor);
  saved:=public.erp_execute('daily_target.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,
    'attendance_choice','present','scheduled_shift','day','is_absent',false,'in_time','08:35','out_time','18:30',
    'target_hours',8,'target_percent',0),'test-work-'||staff);
  select * into strict day_row from public.attendance_register where daily_work_id=(saved->>'id')::uuid;
  if day_row.deductible_minutes<>15 or day_row.deduction<>87.50 or not day_row.ot_pending then
    raise exception 'Dated late calculation or OT pending flag failed: %',to_jsonb(day_row);
  end if;
  payload:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),'payroll_date',d,
    'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary','description','Basic salary',
    'quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')));
  begin
    perform public.erp_execute('payroll.preview',payload,'test-pending-'||staff);
  exception when unique_violation then blocked:=true;
  end;
  if not blocked then raise exception 'Unreviewed OT did not block payroll'; end if;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',day_row.id,
    'expected_updated_at',day_row.updated_at,'ot_approved',false,'reason','Rejected test OT'),'test-review-'||staff);
  select * into strict day_row from public.attendance_register where id=day_row.id;
  if not day_row.ot_reviewed or day_row.ot_pending or day_row.ot_approved then raise exception 'Explicit OT rejection failed'; end if;
  if not exists(select 1 from public.attendance_review_events e where e.attendance_id=day_row.id and e.actor_id=actor and e.overtime_decision='rejected' and e.before_deduction=e.after_deduction) then
    raise exception 'Attendance review audit event missing';
  end if;
  perform public.erp_execute('salary_advance.upsert',jsonb_build_object('company_id',company,'employee_id',staff,'advance_date',d,'amount',5000),
    'test-advance-'||staff);
  select count(*) into before_count from public.payrolls where employee_id=staff;
  preview:=public.erp_execute('payroll.preview',payload,'test-preview-'||staff);
  if (preview#>>'{totals,deductions}')::numeric<>5087.50 or (preview#>>'{totals,net}')::numeric<>54912.50 then
    raise exception 'Unexpected verified totals %',preview;
  end if;
  if (select count(*) from public.payrolls where employee_id=staff)<>before_count or exists(
    select 1 from public.payroll_attendance_claims where attendance_id=day_row.id and released_at is null) then
    raise exception 'Preview persisted payroll or claims';
  end if;
  blocked:=false;
  begin
    perform public.erp_execute('payroll.post',payload||jsonb_build_object('expected_totals',jsonb_build_object('gross',1,'deductions',0,'contributions',0,'net',1)),
      'test-stale-preview-'||staff);
  exception when unique_violation then blocked:=true;
  end;
  if not blocked then raise exception 'Stale verification was accepted'; end if;
  posted:=public.erp_execute('payroll.post',payload||jsonb_build_object('expected_totals',preview->'totals'),'test-post-'||staff);
  if not exists(select 1 from public.payrolls where id=(posted->>'id')::uuid and net_pay=54912.50) then
    raise exception 'Posted payroll differs from verified amount';
  end if;
  perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id',
    'reason','Attendance reversal'),'undo-'||staff);
  if exists(select from payroll_attendance_claims where attendance_id=day_row.id and released_at is null)
    then raise exception 'Attendance claim not released'; end if;
  preview:=public.erp_execute('payroll.preview',payload,'again-'||staff);
  if (preview#>>'{totals,net}')::numeric is distinct from 54912.50 then raise exception 'Attendance net changed'; end if;
  posted:=public.erp_execute('payroll.post',payload||jsonb_build_object('expected_totals',preview->'totals'),'redo-'||staff);
  if not exists(select from payroll_attendance_claims where attendance_id=day_row.id and released_at is null and payroll_id=(posted->>'id')::uuid)
    then raise exception 'Replacement attendance claim missing'; end if;
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,monthly_rate,monthly_incentive,ot_rate,employment_type,shift)
    values(rotate_staff,company,'TEST-'||left(rotate_staff::text,8),'Rotating test',d-30,d-30,60000,10000,300,'Permanent','Rotating'),
      (absent_staff,company,'TEST-'||left(absent_staff::text,8),'Absent test',d-30,d-30,60000,10000,300,'Permanent','Day');
  perform public.erp_execute('attendance.bulk_absence',jsonb_build_object('company_id',company,'employee_ids',jsonb_build_array(absent_staff),
    'work_date',d,'attendance_choice','absent','absence_notice',false),'test-absence-'||staff);
  if not exists(select 1 from public.attendance_register where employee_id=absent_staff and work_date=d and outcome='no_pay'
      and deduction=1500 and leave_remaining=21) then raise exception 'No Pay did not preserve leave or use dated policy'; end if;
  perform public.erp_execute('attendance.roster',jsonb_build_object('company_id',company,'employee_id',rotate_staff,
    'work_date',d,'scheduled_shift','night'),'test-roster-'||staff);
  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    values(device,gen_random_uuid()::text,1,company,rotate_staff,(d+time '17:35') at time zone 'Asia/Colombo',1,true),
      (device,gen_random_uuid()::text,1,company,rotate_staff,(d+1+time '08:30') at time zone 'Asia/Colombo',1,true);
  select * into strict pair from public.attendance_punch_pairs where employee_id=rotate_staff and work_date=d;
  if pair.status<>'ready' or pair.scheduled_shift<>'night' then raise exception 'Dated shift classification failed: %',to_jsonb(pair); end if;
  saved:=public.erp_execute('attendance.prepare',jsonb_build_object('company_id',company,'from_date',d,'to_date',d),'test-prepare-'||staff);
  if (saved->>'prepared')::int<>1 or not exists(select 1 from public.attendance_register a join public.daily_target_entries w on w.id=a.daily_work_id
    where a.employee_id=rotate_staff and a.active and a.target_pending and w.target_percent=0 and a.late_minutes=5) then
    raise exception 'Attendance preparation did not preserve pending daily target';
  end if;
  saved:=public.erp_execute('attendance.prepare',jsonb_build_object('company_id',company,'from_date',d,'to_date',d),'test-prepare-retry-'||staff);
  if (saved->>'prepared')::int<>0 then raise exception 'Repeated preparation created duplicates'; end if;
  raise notice 'Attendance rules, pending OT, preview rollback, roster, preparation and claims verified for %',company;
  end loop;
end;
$$;
rollback;
