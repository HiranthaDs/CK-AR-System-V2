begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  staff uuid;
  d date := date_trunc('week',current_date)::date;
  profile jsonb;
  work jsonb;
  saved uuid;
  preview jsonb; posted jsonb; worker uuid;
  fixture_machine uuid;
  material uuid; batch uuid;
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
  perform public.erp_execute('shift_settings.upsert',jsonb_build_object('company_id',company,'day_start','08:00','day_end','17:00',
    'night_start','17:00','night_end','08:00','saturday_end','13:00','ot_holidays','[]'::jsonb),'shift-'||actor);
  profile := jsonb_build_object('company_id',company,'name','Target fixture','joined_date',d,
    'pay_model','monthly','monthly_rate',60000,'ot_rate',350,'status','active','employment_type','Permanent','shift','Day');
  staff:=(public.erp_execute('employee.upsert',profile||jsonb_build_object('monthly_incentive',50000),'staff-'||actor)->>'id')::uuid;
  material:=private.resolve_inventory_item(null,'Bulk '||actor,'bulk',actor);
  update public.inventory_balances set quantity_on_hand=200,inventory_value=2000 where item_id=material;
  insert into public.company_inventory_balances(company_id,item_id,quantity_on_hand,inventory_value)
    values(company,material,200,2000) on conflict(company_id,item_id) do update set quantity_on_hand=200,inventory_value=2000;
  fixture_machine:=(public.erp_execute('machine.save',jsonb_build_object(
    'company_id',company,'name','','kind','Crusher Machine','category','Conversions',
    'location','Block A','status','Active'),'crusher-'||actor)->>'id')::uuid;
  batch:=(public.erp_execute('conversion.post',jsonb_build_object('machine_id',fixture_machine,'company_id',company,'conversion_date',d,
    'source_item_id',material,'chip_name','Chip '||actor,'chip_type','Grinding','input_kg',100,'output_kg',90,
    'workers',jsonb_build_array(jsonb_build_object('employee_id',staff,'task','Grinding','quantity_kg',83,
      'daily_target_kg',100,'daily_pay',1500))),'convert-'||actor)->>'id')::uuid;
  assert exists(select from machine_output_yearly where machine_id=fixture_machine and activity='Conversion' and batches=1 and input_kg=100 and output=90);
  if not exists(select 1 from public.conversions where id=batch and machine_id=fixture_machine and labor_cost=1500)
    or not exists(select 1 from public.employee_open_earnings where employee_id=staff and daily_target_kg=100 and quantity=83 and amount=1500)
    then raise exception 'Daily pay or production target mismatch'; end if;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'scheduled_shift','day',
    'attendance_choice','present','is_absent',false,'in_time','08:00','out_time','17:00','target_hours',8,'target_percent',100,
    'production_total',1500,'production_cover',1500);
  saved:=(public.erp_execute('daily_target.upsert',work,'daily-'||actor)->>'id')::uuid;
  if not exists(select 1 from daily_target_work_view where id=saved and daily_target=2000 and target_amount=500
    and production_cover=1500 and cardinality(production_source_ids)=1) then raise exception 'Production not offset'; end if;
  work:=work||jsonb_build_object('id',saved,'attendance_reason','Confirm actual coverage');
  begin
    perform public.erp_execute('daily_target.upsert',work||'{"production_cover":1501}', 'bad-cover-'||actor);
    raise exception 'Excessive cover accepted';
  exception when sqlstate '22023' then if sqlerrm not like 'Check the target%' then raise; end if; end;
  saved:=(public.erp_execute('daily_target.upsert',work||'{"production_cover":1250}', 'manual-'||actor)->>'id')::uuid;
  if not exists(select 1 from daily_target_work_view where id=saved and target_amount=750 and production_cover=1250)
    then raise exception 'Manual coverage mismatch'; end if;
  select source_id into strict worker from employee_open_earnings where employee_id=staff and amount=1500;
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'salary_month',to_char(d,'YYYY-MM'),
    'payroll_date',d,'status','payable','earnings',jsonb_build_array(jsonb_build_object('type','monthly_salary',
      'description','Salary','quantity',1,'rate',60000,'amount',60000,'account_code','WAGES_EXPENSE')),
    'daily_target_ids',jsonb_build_array(saved),'conversion_worker_ids',jsonb_build_array(worker));
  for attempt in 1..2 loop
    preview:=public.erp_execute('payroll.preview',work,'verify-'||actor||attempt);
    if (preview#>>'{totals,net}')::numeric is distinct from 62250 then raise exception 'Unexpected production net %',preview; end if;
    posted:=public.erp_execute('payroll.post',work||jsonb_build_object('expected_totals',preview->'totals'),'claim-'||actor||attempt);
    if exists(select from employee_open_earnings where source_id=worker) then raise exception 'Production earnings still available'; end if;
    if attempt=1 then
      perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id','reason','QA production reversal'),'undo-'||actor);
      if not exists(select from employee_open_earnings where source_id=worker and amount=1500) then raise exception 'Production release failed'; end if;
    end if;
  end loop;
end $$;
rollback;
