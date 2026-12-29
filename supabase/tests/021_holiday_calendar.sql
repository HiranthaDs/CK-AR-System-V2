begin;
do $$
declare
  actor uuid:=gen_random_uuid();
  company uuid;
  staff uuid;
  d date:=date_trunc('week',date_trunc('month',current_date)-interval '1 month'+interval '6 days')::date;
  worker jsonb;
  request jsonb;
  holiday jsonb;
  other_staff uuid;
  closure jsonb;
  shift_name text;
  saved uuid;
  row_data public.attendance_register;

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
  request:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'scheduled_shift','day');
  other_staff:=(public.erp_execute('employee.upsert',worker||'{"name":"Other worker"}','other-'||actor)->>'id')::uuid;
  holiday:=(request-'employee_id')||jsonb_build_object('active',true,'template_key','full-2','name','Christmas','employee_ids',jsonb_build_array(staff));
  perform public.erp_execute('attendance.holiday',holiday,'selected-'||actor);
  if exists(select from public.effective_attendance_roster where employee_id=other_staff and work_date=d)
    then raise exception 'Holiday applied to unselected employee'; end if;
  perform public.erp_execute('attendance.holiday',holiday||'{"active":false}','disable-'||actor);
  if exists(select from public.effective_attendance_roster where employee_id=staff and work_date=d)
    then raise exception 'Inactive holiday applied'; end if;
  perform public.erp_execute('attendance.holiday',holiday||'{"employee_ids":[]}','all-'||actor);
  if not exists(select from public.effective_attendance_roster where employee_id=other_staff and work_date=d)
    then raise exception 'Company holiday missing'; end if;
  closure:=jsonb_build_object('company_id',company,'work_date',d,'scheduled_shift','all',
    'template_key','factory-closed','employee_ids','[]'::jsonb,'active',true,'remove',false);
  insert into public.employee_shift_roster(company_id,employee_id,work_date,scheduled_shift,updated_by)
    values(company,other_staff,d,'night',actor);
  perform public.erp_execute('attendance.holiday',closure,'close-'||actor);
  if (select count(*) from public.effective_attendance_roster where employee_id in (staff,other_staff)
    and work_date=d and scheduled_shift='off' and template_key is null)<>2
    or exists(select from public.effective_attendance_roster where employee_id in (staff,other_staff)
      and work_date=d and scheduled_shift<>'off') then raise exception 'Closure did not override both shifts'; end if;
  foreach shift_name in array array['day','night'] loop
    begin
      perform public.erp_execute('attendance.roster',request||jsonb_build_object('scheduled_shift',shift_name),'blocked-'||shift_name||actor);
      raise exception 'Allowed roster on closed date';
    exception when sqlstate '22023' then
      if sqlerrm not like 'Factory closed%' then raise; end if;
    end;
    begin
      perform public.erp_execute('daily_target.upsert',request||jsonb_build_object('scheduled_shift',shift_name,
        'attendance_choice','present','in_time',case when shift_name='day' then '09:00' else '20:00' end,
        'out_time',case when shift_name='day' then '17:00' else '05:00' end,
        'day_type','normal','target_hours',8,'target_percent',100),'work-'||shift_name||actor);
      raise exception 'Allowed work on closed date';
    exception when sqlstate '22023' then
      if sqlerrm not like 'Factory closed%' then raise; end if;
    end;
  end loop;
  insert into public.attendance_devices(id) values(device);
  insert into public.attendance_punches(device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,retained)
    select device,gen_random_uuid()::text,1,company,staff,(d+t) at time zone 'Asia/Colombo',1,true
      from unnest(array[time '09:00',time '17:00']) t;
  if exists(select from public.attendance_punch_pairs where employee_id=staff and work_date=d)
    then raise exception 'Closed day scans became attendance'; end if;
  perform public.erp_execute('attendance.holiday',closure||'{"remove":true}','open-'||actor);
  if not exists(select from public.effective_attendance_roster where employee_id=other_staff and work_date=d and scheduled_shift='night')
    then raise exception 'Night roster not restored'; end if;
  if not exists(select 1 from public.attendance_punch_pairs where employee_id=staff and work_date=d and ot_minutes=480 and late_minutes=0)
    then raise exception 'Full OT scan mismatch'; end if;
  if (public.erp_daily_work_ot_rate(company,staff,d,'day')->>'rate')::numeric is distinct from 700
    then raise exception 'Wrong rate in preview'; end if;
  saved:=(public.erp_execute('daily_target.upsert',request||'{"attendance_choice":"present","in_time":"09:00","out_time":"17:00",
    "day_type":"normal","target_hours":8,"target_percent":100}','full-'||actor)->>'id')::uuid;
  begin
    perform public.erp_execute('attendance.holiday',closure,'conflict-'||actor);
    raise exception 'Closed a date with posted work';
  exception when sqlstate '22023' then
    if sqlerrm not like 'Resolve existing work%' then raise; end if;
  end;
  select * into strict row_data from public.attendance_register where daily_work_id=saved;
  if row_data.day_type is distinct from 'ot' or row_data.ot_minutes<>480 or row_data.late_minutes<>0 or row_data.ot_calculated_amount<>5600 or row_data.day_hours<>0
    then raise exception 'Expected 8 hours at 700, got %',to_jsonb(row_data); end if;
  perform public.erp_execute('attendance.review',jsonb_build_object('company_id',company,'id',row_data.id,
    'expected_updated_at',row_data.updated_at,'ot_approved',true,'reason','Approved'),'approve-'||actor);
  if not exists(select 1 from public.attendance_register where daily_work_id=saved and ot_target_amount=200 and overtime_amount=5600)
    then raise exception 'Full day OT target failed'; end if;
  perform public.erp_execute('attendance.holiday',holiday||'{"remove":true}','remove-'||actor);
  if exists(select from public.effective_attendance_roster where employee_id=staff and work_date=d)
    or (public.erp_daily_work_ot_rate(company,staff,d,'day',saved)->>'rate')::numeric is distinct from 700
    then raise exception 'Removed holiday changed saved rate or left a roster'; end if;
  update public.attendance_days set manual_ot_minutes=-60 where daily_work_id=saved;
  if not exists(select from public.attendance_days where daily_work_id=saved and ot_calculated_amount=4900)
    then raise exception 'Manual correction lost holiday rate'; end if;
end $$;
rollback;
