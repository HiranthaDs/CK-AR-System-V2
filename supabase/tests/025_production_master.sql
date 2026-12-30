begin;
do $$
declare
  d date:=current_date;
  actor uuid := gen_random_uuid();
  company uuid;
  event jsonb;
  payload jsonb;
  fixture_machine uuid;
  fixture_product uuid;
  material uuid;
  worker uuid;
  receipt jsonb;
  previous_name text;
  other_company uuid;
  other_machine uuid;
  open_event uuid;
  repair jsonb;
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

  payload:=jsonb_build_object('company_id',company,'name','','kind','Injection Molding Machine',
    'category','Production','location','Block A','status','Active');
  fixture_machine:=(public.erp_execute('machine.save',payload,'master-'||actor)->>'id')::uuid;
  assert (public.erp_execute('machine.save',payload,'master-'||actor)->>'id')::uuid=fixture_machine;
  select name into strict previous_name from public.machines where id=fixture_machine;
  payload:=jsonb_build_object('company_id',company,'machine_id',fixture_machine,'kind','Breakdown',
    'started','2026-12-01 11:00','description','Fixture jam','cost',200,'status','Open');
  event:=public.erp_execute('service.save',payload,'open-'||actor);
  perform public.erp_execute('service.save',payload,'open2-'||actor);
  assert (select status='Under Repair' from public.machines where id=fixture_machine);
  payload:=payload||jsonb_build_object('status','Fixed','completed','2026-12-01 12:00');
  perform public.erp_execute('service.save',payload||jsonb_build_object('event_id',event->>'id'),'fixed-'||actor);
  assert (select status='Under Repair' from public.machines where id=fixture_machine);
  perform public.erp_execute('service.save',payload||jsonb_build_object('event_id',
    (select id from public.machine_events where machine_id=fixture_machine and status='Open')),'fixed2-'||actor);
  assert (select status='Active' from public.machines where id=fixture_machine);
  -- A disabled machine stays disabled throughout service and repair.
  perform public.erp_execute('machine.save',jsonb_build_object('company_id',company,'machine_id',fixture_machine,
    'name',previous_name,'kind','Injection Molding Machine','category','Production','location','Block A','status','Inactive'),'inactive-'||actor);
  open_event:=(public.erp_execute('service.save',(payload-'completed')||'{"status":"Open"}','inactive-event-'||actor)->>'id')::uuid;
  perform public.erp_execute('service.save',payload||jsonb_build_object('event_id',open_event),'inactive-fixed-'||actor);
  assert (select status='Inactive' from public.machines where id=fixture_machine);
  repair:=jsonb_build_object('company_id',company,'machine_id',fixture_machine,'kind','Maintenance',
     'started','2026-12-20','completed','2026-12-21','provider','Fixture','description','Bearing','cost',150,'status','Serviced');
  perform public.erp_execute('service.save',repair,'maintenance-'||actor);
  begin
    perform public.erp_execute('service.save',repair||'{"cost":-50}','negative-'||actor);
    raise exception 'Negative cost accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.erp_execute('service.save',repair||'{"completed":"2026-12-19"}','date-'||actor);
    raise exception 'Invalid date accepted';
  exception when check_violation then null;
  end;
  perform public.erp_execute('machine.save',jsonb_build_object('company_id',company,'machine_id',fixture_machine,
    'name',previous_name,'kind','Injection Molding Machine','category','Production','location','Block A','status','Active'),'resume-'||actor);
  select id into strict other_company from public.companies where id<>company and is_active limit 1;
  other_machine:=(public.erp_execute('machine.save',jsonb_build_object('company_id',other_company,'name','',
    'kind','Injection Molding Machine','category','Production','location','Block A','status','Active'),'other-'||actor)->>'id')::uuid;
  assert (select name=previous_name from machines where id=other_machine);
  begin
    perform public.erp_execute('service.save',repair||jsonb_build_object('machine_id',other_machine),'foreign-'||actor);
    raise exception 'Cross-company service allowed';
  exception when no_data_found then null;
  end;
  perform set_config('app.current_company_id',company::text,true);
  payload:=jsonb_build_object('company_id',company,'name','Test '||actor,'product_category','Custom',
    'product_type','Manual '||actor,'selling_price',78.50,'is_active',true);
  fixture_product:=(public.erp_execute('product.upsert',payload,'product-'||actor)->>'id')::uuid;
  -- Type-only edits must learn the new option and reject an inactive choice.
  perform public.erp_execute('product.upsert',payload||jsonb_build_object(
    'id',fixture_product,'product_type','Edited '||actor),'edit-type-'||actor);
  assert exists(select from production_options where company_id=company and field='product_type'
    and parent='Custom' and label='Edited '||actor), 'Edited product type missing from suggestions';
  update production_options set active=false where company_id=company and field='product_type'
    and parent='Custom' and label='Manual '||actor;
  begin
    perform public.erp_execute('product.upsert',payload||jsonb_build_object('id',fixture_product),'disabled-'||actor);
    raise exception 'Inactive product type accepted';
  exception when raise_exception then
    if sqlerrm not like 'Inactive option%' then raise; end if;
  end;
  update production_options set active=true where company_id=company and field='product_type'
    and parent='Custom' and label='Manual '||actor;
  perform public.erp_execute('product.upsert',payload||jsonb_build_object('id',fixture_product),'reset-type-'||actor);
  -- Changing category, type and size must never conflict with an intermediate
  -- configuration (the other product occupies the new type at the old size).
  perform public.erp_execute('product.upsert',payload||jsonb_build_object(
    'name','Other '||actor,'product_type','Edited '||actor),'other-product-'||actor);
  perform public.erp_execute('product.upsert',payload||jsonb_build_object(
    'id',fixture_product,'product_category','Frame Stand','size_inches',24,
    'product_type','Edited '||actor),'reclassify-'||actor);
  assert exists(select from inventory_items where id=fixture_product and product_category='Frame Stand'
    and size_inches=24 and product_type='Edited '||actor);
  perform public.erp_execute('product.upsert',payload||jsonb_build_object('id',fixture_product),'reset-category-'||actor);
  perform public.erp_execute('product.delete',jsonb_build_object('company_id',company,'id',fixture_product,
    'confirmation','delete'),'reverse-'||actor);
  assert exists(select from inventory_items where id=fixture_product and not is_active);
  begin
    perform public.erp_execute('product.upsert',payload||jsonb_build_object('name','Duplicate '||actor,
      'product_type',' MANUAL   '||actor||' '),'duplicate-'||actor);
    raise exception 'Duplicate inactive product allowed';
  exception when unique_violation then null;
  end;
  perform public.erp_execute('product.upsert',payload||jsonb_build_object('id',fixture_product),'restore-'||actor);
  assert exists(select from inventory_items where id=fixture_product and is_active);

  insert into employees(employee_no,name,joined_date,company_id) values('M'||left(actor::text,8),'Fixture employee',d,company)
    returning id into worker;
  material:=private.resolve_inventory_item(null,'Fixture chip '||actor,'chip',actor);
  update inventory_balances set quantity_on_hand=100,inventory_value=1000 where item_id=material;
  insert into company_inventory_balances(company_id,item_id,quantity_on_hand,inventory_value)
    values(company,material,100,1000) on conflict(company_id,item_id) do update set quantity_on_hand=100,inventory_value=1000;
  payload:=jsonb_build_object('company_id',company,'machine_id',fixture_machine,'production_date',d,'shift','Day',
    'operator_employee_id',worker,'chip_item_id',material,'finished_item_id',fixture_product,'product_category','Custom',
    'product_type','Manual '||actor,'selling_price',78.50,'input_kg',10,'output_quantity',50,'overhead_cost',0,'working_hours',8);
  begin
    perform public.erp_execute('production.post',payload||'{"selling_price":99}','stale-price-'||actor);
    raise exception 'Stale price accepted';
  exception when raise_exception then
    if sqlerrm not like 'Refresh product%' then raise; end if;
  end;
  begin
    perform public.erp_execute('production.post',payload||jsonb_build_object('machine_id',other_machine),'cross-company-'||actor);
    raise exception 'Cross-company posting allowed';
  exception when raise_exception then
    if sqlerrm not like 'Machine unavailable%' then raise; end if;
  end;
  begin
    perform public.erp_execute('conversion.post',payload,'unrelated-'||actor);
    raise exception 'Production machine accepted for conversion';
  exception when raise_exception then
    if sqlerrm not like 'Machine unavailable%' then raise; end if;
  end;
  payload:=payload||'{"start_time":"23:50","end_time":"00:20"}';
  receipt:=public.erp_execute('production.post',payload,'run-'||actor);
  assert exists(select from machine_postings where machine_id=fixture_machine and start_time='23:50' and crew='Fixture employee');
  assert exists(select from employee_production_activity where employee_id=worker and machine=previous_name and input_kg=10 and end_time='00:20');
  begin
    perform public.erp_execute('production.post',payload||jsonb_build_object('production_date',d+1,'start_time','00:15','end_time','01:00'),'overlap-'||actor);
    raise exception 'Expected a timing conflict';
  exception when unique_violation then
    if sqlerrm not like 'Another posted run%' then raise;end if;
  end;
  assert exists(select from machine_postings where machine_id=fixture_machine and quantity=50 and input_kg=10);
  assert exists(select from production_runs where id=(receipt->>'id')::uuid and machine=previous_name and selling_price_snapshot=78.50);
  assert (select quantity_on_hand=90 from company_inventory_balances where company_id=company and item_id=material);
  assert (select quantity_on_hand=50 from company_inventory_balances where company_id=company and item_id=fixture_product);
  perform public.erp_execute('production.replace',jsonb_build_object('company_id',company,
    'target',jsonb_build_object('id',receipt->>'id'),'replacement',payload||jsonb_build_object('input_kg',8)),
    'correction-'||actor);
  assert (select total=50 and unpacked=50 and packed=0 and unclassified=0 from finished_packing where company_id=company and item_id=fixture_product);
  assert (select quantity_on_hand=92 from company_inventory_balances where company_id=company and item_id=material);
  assert (select count(*)=2 from production_runs where machine_id=fixture_machine and machine=previous_name);
  assert (select batches=1 and input_kg=8 and output=50 from machine_output_yearly where machine_id=fixture_machine and activity='Production');
  perform public.erp_execute('machine.save',jsonb_build_object('company_id',company,'machine_id',fixture_machine,
    'name','Renamed '||actor,'kind','Injection Molding Machine','category','Production','location','Block B','status','Inactive'),'stop-'||actor);
  assert exists(select from production_runs where id=(receipt->>'id')::uuid and machine=previous_name);
  begin
    perform public.erp_execute('production.post',payload,'stale-'||actor);
    raise exception 'Inactive machine accepted';
  exception when raise_exception then
    if sqlerrm not like 'Machine unavailable%' then raise; end if;
  end;
end $$;
rollback;
