begin;
create function pg_temp.reject_pay_input(op text,body jsonb,expected text) returns void
language plpgsql as $$
begin
  begin
    perform public.erp_execute(op,body,gen_random_uuid()::text);
  exception when others then
    if position(expected in sqlerrm)=0 then raise; end if;
    return;
  end;
  raise exception 'Expected % to reject %',op,expected;
end $$;
do $$
declare
  allocation jsonb; daily jsonb; piece jsonb;
  sale_id uuid; sale_body jsonb;
  actor uuid := gen_random_uuid();
  company uuid;
  staff uuid;
  d date := date_trunc('week',current_date)::date;
  profile jsonb;
  work jsonb;
  saved uuid;
  preview jsonb; posted jsonb; worker uuid;
  fixture_machine uuid;
  rate_id uuid; purchase_id uuid; material uuid; batch uuid; chip uuid; product uuid; press uuid; before_stock numeric;
begin
  for company in select id from public.companies where code in ('CK','AR') loop
  actor:=gen_random_uuid();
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
  rate_id:=(public.erp_execute('bulk_rm_rate.upsert',jsonb_build_object('company_id',company,
    'material_type','Bulk '||actor,'effective_from',d,'rate_per_kg',10),'rate-'||actor)->>'id')::uuid;
  purchase_id:=(public.erp_execute('rm_purchase.post',jsonb_build_object('company_id',company,
    'purchase_date',d,'payment_method','credit','items',jsonb_build_array(jsonb_build_object(
    'bulk_rm_rate_id',rate_id,'quantity_kg',200,'rate_per_kg',10))),'purchase-'||actor)->>'id')::uuid;
  select item_id into strict material from raw_material_purchases where consignment_id=purchase_id;
  assert exists(select from company_inventory_position where company_id=company and item_id=material
    and quantity_on_hand=200 and shared_quantity_on_hand=200 and inventory_value=2000);
  fixture_machine:=(public.erp_execute('machine.save',jsonb_build_object(
    'company_id',company,'name','','kind','Crusher Machine','category','Conversions',
    'location','Block A','status','Active'),'crusher-'||actor)->>'id')::uuid;
  daily:=jsonb_build_object('employee_id',staff,'task','Grinding','quantity_kg',83,'daily_target_kg',100,'daily_pay',1500);
  piece:=jsonb_build_object('employee_id',staff,'task','Grinding','quantity_kg',83,'rate_per_kg',10);
  allocation:=jsonb_build_object('machine_id',fixture_machine,'company_id',company,'conversion_date',d,
    'source_item_id',material,'chip_name','Chip '||actor,'chip_type','Grinding','input_kg',100,'output_kg',90,
    'workers',jsonb_build_array(daily));
  perform pg_temp.reject_pay_input('conversion.post',allocation||jsonb_build_object('workers',
    jsonb_build_array(daily,daily||'{"task":" grinding "}')),'same worker');
  perform pg_temp.reject_pay_input('conversion.post',allocation||jsonb_build_object('workers',
    jsonb_build_array(piece||'{"quantity_kg":830}')),'batch input');
  begin
    perform public.erp_execute('machine.transition',jsonb_build_object('company_id',company,'machine_id',fixture_machine,
      'revision',0,'target','Idle','note','QA'),gen_random_uuid()::text);
    perform pg_temp.reject_pay_input('conversion.post',allocation,'idle');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  batch:=(public.erp_execute('conversion.post',allocation,'convert-'||actor)->>'id')::uuid;
  perform pg_temp.reject_pay_input('conversion.post',allocation,'already has a daily');
  allocation:=allocation||jsonb_build_object('workers',jsonb_build_array(piece));
  assert exists(select from machine_output_yearly where machine_id=fixture_machine and activity='Conversion' and batches=1 and input_kg=100 and output=90);
  if not exists(select 1 from public.conversions where id=batch and machine_id=fixture_machine and labor_cost=1500)
    or not exists(select 1 from public.employee_open_earnings where employee_id=staff and daily_target_kg=100 and quantity=83 and amount=1500)
    then raise exception 'Daily pay or production target mismatch'; end if;
  -- Consume the actual conversion output in a run before claiming the worker's earnings.
  select output_item_id into strict chip from conversions where id=batch;
  assert exists(select from company_inventory_position where company_id=company and item_id=material and quantity_on_hand=100 and shared_quantity_on_hand=100);
  assert exists(select from company_inventory_position where company_id=company and item_id=chip and quantity_on_hand=90 and shared_quantity_on_hand=90);
  press:=(public.erp_execute('machine.save',jsonb_build_object('company_id',company,'name','','kind','Injection Molding Machine',
    'category','Production','location','Block A','status','Active'),'press-'||actor)->>'id')::uuid;
  product:=(public.erp_execute('product.upsert',jsonb_build_object('company_id',company,'name','Clip '||actor,
    'product_category','Head Clip','product_type','QA '||actor,'selling_price',80),'clip-'||actor)->>'id')::uuid;
  select coalesce(sum(total_quantity),0) into before_stock from company_inventory_stage_summary where company_id=company and stage='finished';
  perform public.erp_execute('production.post',jsonb_build_object('company_id',company,'machine_id',press,'production_date',d,
    'operator_employee_id',staff,'chip_item_id',chip,'finished_item_id',product,'product_category','Head Clip',
    'product_type','QA '||actor,'selling_price',80,'input_kg',20,'output_quantity',50,'overhead_cost',0,'working_hours',2),'run-'||actor);
  assert exists(select from company_inventory_position where company_id=company and item_id=chip and quantity_on_hand=70 and shared_quantity_on_hand=70);
  assert exists(select from company_inventory_position where company_id=company and item_id=product and quantity_on_hand=50 and shared_quantity_on_hand=50);
  assert not exists(select from company_inventory_position where company_id<>company and item_id in (chip,product,material) and quantity_on_hand<>0);
  perform public.erp_execute('inventory.minimum',jsonb_build_object('company_id',company,'item_id',product,'minimum',45),'min-'||actor);
  assert exists(select from inventory_watch where item_id=product and company_id=company and minimum=45 and quantity_on_hand=50);
  assert not exists(select from inventory_watch where item_id=product and company_id<>company and minimum>0);
  sale_body:=jsonb_build_object('company_id',company,'sale_date',d,'payment_method','cash','amount_paid',800,
    'customer_name','QA','items',jsonb_build_array(jsonb_build_object('item_id',product,'quantity',10,'unit_price',80)));
  begin
    -- A discrepancy in opening ownership must roll the entire sale back.
    update public.company_inventory_balances set quantity_on_hand=quantity_on_hand+1
      where company_id=company and item_id=product;
    perform pg_temp.reject_pay_input('sale.post',sale_body,'do not reconcile');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  sale_id:=(public.erp_execute('sale.post',sale_body,'sale-'||actor)->>'id')::uuid;
  assert exists(select from inventory_watch where company_id=company and item_id=product and quantity_on_hand=40 and shared_quantity_on_hand=40 and minimum>quantity_on_hand);
  assert exists(select from inventory_ledger where company_id=company and item_id=product and quantity_delta=-10 and balance=40);
  begin
    perform public.erp_execute('sale.post',jsonb_set(sale_body,'{items,0,quantity}','51'),'excess-'||actor);
    raise exception 'Overselling was allowed';
  exception when raise_exception then
    if sqlerrm not ilike '%insufficient%' then raise; end if;
  end;
  perform public.erp_execute('sale.reverse',jsonb_build_object('company_id',company,'id',sale_id,'reason','Inventory test'),'return-'||actor);
  set local role authenticated;
  assert exists(select from inventory_ledger where item_id=product and company_id=company and quantity_delta=10 and balance=50);
  assert exists(select from inventory_ledger where item_id=product and company_id=company and quantity_delta=50 and balance=50 and machine is not null);
  assert exists(select from inventory_watch where item_id=product and company_id=company and minimum=45);
  reset role;
  perform public.erp_execute('product.reverse',jsonb_build_object('company_id',company,'id',product,'confirmation','reverse'),'off-'||actor);
  assert exists(select from company_inventory_stage_summary where company_id=company and stage='finished' and total_quantity=before_stock+50);
  work:=jsonb_build_object('company_id',company,'employee_id',staff,'work_date',d,'scheduled_shift','day',
    'attendance_choice','present','is_absent',false,'in_time','08:00','out_time','17:00','target_hours',8,'target_percent',100,
    'production_total',1500,'production_cover',1500);
  perform pg_temp.reject_pay_input('daily_target.upsert',work||'{"production_cover":1200}','Enter a reason');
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
  perform pg_temp.reject_pay_input('payroll.preview',work-'conversion_worker_ids','Unclaimed earnings');
  begin
    preview:=public.erp_execute('payroll.preview',work,'before-late-'||actor);
    batch:=(public.erp_execute('conversion.post',allocation,'late-'||actor)->>'id')::uuid;
    perform pg_temp.reject_pay_input('payroll.post',work||jsonb_build_object('expected_totals',preview->'totals'),'verification');
    perform pg_temp.reject_pay_input('payroll.preview',work||jsonb_build_object('conversion_worker_ids',
      (select jsonb_agg(id) from conversion_workers where employee_id=staff)),'Review Daily Work');
    -- After review, 1,500 + 830 is paid once and covers the full 2,000 target.
    declare revised uuid; corrected jsonb; verified jsonb;
    begin
      revised:=(public.erp_execute('daily_target.upsert',jsonb_build_object('id',saved,'company_id',company,
        'employee_id',staff,'work_date',d,'scheduled_shift','day','attendance_choice','present','is_absent',false,
        'in_time','08:00','out_time','17:00','target_hours',8,'target_percent',100,'production_total',2330,
        'production_cover',2000,'attendance_reason','Confirm both conversions'),'resolve-'||actor)->>'id')::uuid;
      corrected:=work||jsonb_build_object('daily_target_ids',jsonb_build_array(revised),'conversion_worker_ids',
        (select jsonb_agg(id) from conversion_workers where employee_id=staff));
      verified:=public.erp_execute('payroll.preview',corrected,'recheck-'||actor);
      perform public.erp_execute('payroll.post',corrected||jsonb_build_object('expected_totals',verified->'totals'),'resolved-'||actor);
      assert (verified#>>'{totals,net}')::numeric=62330;
      assert not exists(select from employee_open_earnings where employee_id=staff);
    end;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  begin
    preview:=public.erp_execute('payroll.preview',work,'before-change-'||actor);
    update employees set ot_rate=ot_rate+1 where id=staff;
    perform pg_temp.reject_pay_input('payroll.post',work||jsonb_build_object('expected_totals',preview->'totals'),'verification');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  for attempt in 1..2 loop
    preview:=public.erp_execute('payroll.preview',work,'verify-'||actor||attempt);
    if (preview#>>'{totals,net}')::numeric is distinct from 62250 then raise exception 'Unexpected production net %',preview; end if;
    posted:=public.erp_execute('payroll.post',work||jsonb_build_object('expected_totals',preview->'totals'),'claim-'||actor||attempt);
    if exists(select from employee_open_earnings where source_id=worker) then raise exception 'Production earnings still available'; end if;
    perform pg_temp.reject_pay_input('conversion.post',allocation,'Payroll already posted');
    if attempt=1 then
      perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id','reason','QA production reversal'),'undo-'||actor);
      if not exists(select from employee_open_earnings where source_id=worker and amount=1500) then raise exception 'Production release failed'; end if;
    end if;
  end loop;
  perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id','reason','Release fixture'),'reset-'||actor);
  -- Piecework is based on the worker's allocated kg. Reversing releases the input
  -- and removes the unclaimed earning without affecting the daily-pay batch.
  batch:=(public.erp_execute('conversion.post',jsonb_build_object('machine_id',fixture_machine,'company_id',company,'conversion_date',d,
    'source_item_id',material,'chip_name','Chip '||actor,'chip_type','Grinding','input_kg',100,'output_kg',90,
    'workers',jsonb_build_array(jsonb_build_object('employee_id',staff,'task','Grinding','quantity_kg',80,
      'rate_per_kg',12.50))),'piece-'||actor)->>'id')::uuid;
  assert exists(select from employee_open_earnings where employee_id=staff and quantity=80 and amount=1000);
  perform public.erp_execute('conversion.reverse',jsonb_build_object('company_id',company,'id',batch,'reason','Test reversal'),'undo-batch-'||actor);
  assert not exists(select from employee_open_earnings where employee_id=staff and amount=1000);
  assert exists(select from company_inventory_position where company_id=company and item_id=material and quantity_on_hand=100 and shared_quantity_on_hand=100);
  end loop;
end $$;
rollback;
