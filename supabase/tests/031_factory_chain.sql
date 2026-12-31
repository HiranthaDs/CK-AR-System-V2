begin;
do $$
declare
  d date:=current_date;
  actor uuid := gen_random_uuid();
  company uuid;
  second uuid; sku uuid;
  payload jsonb;
  fixture_machine uuid;
  fixture_product uuid;
  material uuid;
  worker uuid;
  b jsonb;kind text;rate uuid;mid uuid;bin uuid;run uuid;cat uuid;ord uuid;inv uuid;result jsonb; nextproduct uuid;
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
  payload:=jsonb_build_object('company_id',company,'name','Test '||actor,'product_category','Custom',
    'product_type','Manual '||actor,'selling_price',78.50,'is_active',true);
  fixture_product:=(public.erp_execute('product.upsert',payload,'product-'||actor)->>'id')::uuid;
  insert into employees(employee_no,name,joined_date,company_id) values('M'||left(actor::text,8),'Fixture employee',d,company)
    returning id into worker;
 material:=private.resolve_inventory_item(null,'ABS '||actor,'bulk',actor);
 update inventory_balances set quantity_on_hand=500,inventory_value=5000 where item_id=material;
 insert into company_inventory_balances(company_id,item_id,quantity_on_hand,inventory_value) values(company,material,500,5000)
 on conflict(company_id,item_id) do update set quantity_on_hand=500,inventory_value=5000;
 b:=jsonb_build_object('company_id',company,'date',d,'crew',jsonb_build_array(worker));
 perform public.erp_execute('factory.post',b||'{"action":"enable","confirm":true}','activate-'||actor);
 cat:=(public.erp_execute('factory.post',b||'{"action":"label","kind":"Waste","name":"Metal"}','metal-'||actor)->>'id')::uuid;
 perform public.erp_execute('factory.post',b||jsonb_build_object('source',material,'action','sort','confirm',true,'qty',500,'output',400,
   'waste',jsonb_build_array(jsonb_build_object('category',cat,'kg',90,'value',200))),'sort-'||actor);
 assert (select loss=10 from factory_events where rm_id=material and process='sort');
 select id into strict bin from factory_stores where rm_id=material and store='Waste';
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','material_sale','source',bin,'customer','Test','qty',45,'price',4,'paid',0,'method','credit'),'waste-sale-'||actor);
 select id into strict bin from factory_stores where rm_id=material and store='Pure';
 foreach kind in array array['Shredder','Crusher'] loop
   mid:=(public.erp_execute('machine.save',jsonb_build_object('company_id',company,'kind',case when kind='Pellet' then 'Pelletizer Machine' else kind||' Machine' end,'name','','category','Conversions','location','Block B','status','Active'),'machine-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   cat:=(public.erp_execute('conversion_type.upsert',jsonb_build_object('company_id',company,'name',kind,'default_chip_name',kind,'status','active'),'type-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   rate:=(public.erp_execute('piecework_rate.upsert',jsonb_build_object('company_id',company,'conversion_type_id',cat,'work_type',kind,'effective_from',d,'rate_per_kg',5,'status','active'),'rate-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   result:=public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','process','process',kind,'type_id',cat,'machine',mid,'qty',100,'output',100,
     'workers',jsonb_build_array(jsonb_build_object('employee_id',worker,'rate_id',rate,'task',kind,'quantity_kg',100,'rate_per_kg',5))),'convert-'||replace(kind,' ','-')||actor);
   select output_id into strict bin from factory_events where id=(result->>'id')::uuid;
 end loop;
 assert (select sum(amount)=1000 from conversion_workers where employee_id=worker);
 result:=public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','run','product',fixture_product,'machine',fixture_machine,'qty',100,'output',55,'hours',8,'shift','Day'),'run-test-'||actor);
 run:=(result#>>'{result,id}')::uuid;
 assert (select pending=55 from factory_qc where id=run);
 assert not exists(select from finished_packing where item_id=fixture_product and total>0);
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',35,'output',30,'damage_kg',5,'route','Crusher'),'check-'||actor);
 assert (select qty=5 from factory_stores where rm_id=material and store='Damaged');
 assert (select unpacked=30 and total=30 from finished_packing where item_id=fixture_product);
 assert (select verified from finished_packing where item_id=fixture_product);
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','pack','product',fixture_product,'qty',20,'output',20,'revision',2,'total',30,'method','Carton'),'pack-'||actor);
 ord:=(public.erp_execute('order.create',b||jsonb_build_object('customer','Buyer','phone','123','items',jsonb_build_array(jsonb_build_object('item_id',fixture_product,'qty',50,'price',100))),'order-'||actor)->>'id')::uuid;
 payload:=b||jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'items',jsonb_build_array(jsonb_build_object('item_id',fixture_product,'qty',30,'unpacked',10,'revision',1)));
 result:=public.erp_execute('order.deliver',payload,'release-'||actor);
 inv:=(result#>>'{invoice,id}')::uuid;
 assert exists(select from sales where id=inv and total_amount=3000 and order_id=ord and order_no=(select order_no from customer_orders where id=ord));
 assert (select outstanding=20 from order_shortages where item_id=fixture_product);
 -- Only the undelivered amount belongs in the work plan. Pending QC is separate.
 select x into strict payload from jsonb_array_elements(public.owner_operations(company,d,d)->'products') x
 where x->>'id'=fixture_product::text;
 assert payload @> '{"total":0,"sold":30,"passed":30,"damaged":5,"waiting":20,"produced":55,"input":100,"orders":[{"units":20,"status":"in_progress"}]}'::jsonb;
 begin
   perform public.owner_operations((select id from companies where code='AR'),d,d);
   raise exception 'CK-only user could read AR';
 exception when insufficient_privilege then null;end;
 assert (select total=0 from finished_packing where item_id=fixture_product);
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',20,'output',20),'check2-'||actor);
 result:=public.erp_execute('order.deliver',b||jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'items',jsonb_build_array(jsonb_build_object('item_id',fixture_product,'qty',20,'unpacked',20,'revision',2))),'final-'||actor);
 assert (select status='completed' from customer_orders where id=ord);
 assert (select count(*)=2 and count(distinct order_no)=1 from sales where order_id=ord);
 assert (select count(*)=2 from sales_outstanding where order_id=ord);
 perform public.erp_execute('sale_payment.post',b||jsonb_build_object('sale_id',inv,'payment_date',d,'amount',1000,'method','cash'),'pay1-'||actor);
 perform public.erp_execute('sale_payment.post',b||jsonb_build_object('sale_id',inv,'payment_date',d,'amount',500,'method','cheque'),'pay2-'||actor);
 assert (select balance_due=1500 from sales where id=inv);
 -- Recycle the measured damage into pellets through the optional wash route.
 select id into strict bin from factory_stores where rm_id=material and store='Damaged';
 foreach kind in array array['Crusher','Washing','Dryer','Hopper Dryer','Pellet'] loop
   if kind='Crusher' then
     select id into strict mid from machines m where company_id=company and m.kind='Crusher Machine' and location='Block B';
     select id into strict cat from conversion_types where name=kind;
     select id into strict rate from piecework_rates where conversion_type_id=cat;
   else
     mid:=(public.erp_execute('machine.save',jsonb_build_object('company_id',company,'kind',case when kind='Pellet' then 'Pelletizer Machine' else kind||' Machine' end,'name','','category','Conversions','location','Block B','status','Active'),'machine-'||replace(kind,' ','-')||actor)->>'id')::uuid;
     cat:=(public.erp_execute('conversion_type.upsert',jsonb_build_object('company_id',company,'name',kind,'default_chip_name',kind,'status','active'),'type-'||replace(kind,' ','-')||actor)->>'id')::uuid;
     rate:=(public.erp_execute('piecework_rate.upsert',jsonb_build_object('company_id',company,'conversion_type_id',cat,'work_type',kind,'effective_from',d,'rate_per_kg',5,'status','active'),'rate-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   end if;
   result:=public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','process','process',kind,'type_id',cat,'machine',mid,'qty',5,'output',5,
     'workers',jsonb_build_array(jsonb_build_object('employee_id',worker,'rate_id',rate,'task',kind,'quantity_kg',5,'rate_per_kg',5))),'recycle-'||replace(kind,' ','-')||actor);
   select output_id into strict bin from factory_events where id=(result->>'id')::uuid;
 end loop;
 assert (select qty=0 from factory_stores where rm_id=material and store='Damaged');
 assert (select qty=5 from factory_stores where rm_id=material and store='Pellet');
 assert (select sum(amount)=1125 from conversion_workers where employee_id=worker);
 assert (select sum(amount)=1125 and count(*)=7 from employee_open_earnings
   where employee_id=worker and source_type='conversion_piecework' and company_id=company);
 begin
   perform public.erp_execute('factory.post',b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',1,'output',1),'excess-qc-'||actor);
   raise exception 'QC exceeded run quantity';
 exception when raise_exception then if sqlerrm not like 'Check QC date%' then raise;end if;end;
 result:=public.erp_execute('factory.post',b||jsonb_build_object('action','material_sale','source',bin,'customer','Test','qty',3,'price',100,'paid',80,'method','cash'),'pellet-sale-'||actor);
 assert (select qty=2 from factory_stores where id=bin);
 assert (select balance_due=220 from sales where id=(result#>>'{result,id}')::uuid);
 perform public.erp_execute('sale.reverse',jsonb_build_object('company_id',company,'id',(select sale_id from factory_events where process='Waste sale' and rm_id=material),'reason','Check waste reversal'),'revsale-'||actor);
 assert (select qty=90 from factory_stores where rm_id=material and store='Waste');
 -- One invoice, two SKUs. Each line must reverse to the correct packing state.
 foreach kind in array array['First','Second'] loop
   payload:=jsonb_build_object('company_id',company,'name',kind||actor,'product_category','Custom',
    'product_type',kind||actor,'selling_price',25,'is_active',true);
   sku:=(public.erp_execute('product.upsert',payload,'product-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   if kind='First' then nextproduct:=sku;else second:=sku;end if;
   update inventory_balances set quantity_on_hand=10,inventory_value=100 where item_id=sku;
   insert into company_inventory_balances(company_id,item_id,quantity_on_hand,inventory_value) values(company,sku,10,100)
     on conflict(company_id,item_id) do update set quantity_on_hand=10,inventory_value=100;
   perform public.erp_execute('inventory.packing',b||jsonb_build_object('item_id',sku,'action','classify','quantity',6,'revision',0,'total',10),'verify-'||replace(kind,' ','-')||actor);
 end loop;
 ord:=(public.erp_execute('order.create',b||jsonb_build_object('customer','Buyer','phone','123','items',jsonb_build_array(
 jsonb_build_object('item_id',nextproduct,'qty',8,'price',25),jsonb_build_object('item_id',second,'qty',4,'price',25))),'multi-'||actor)->>'id')::uuid;
 payload:=b||jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'items',jsonb_build_array(
 jsonb_build_object('item_id',nextproduct,'qty',8,'unpacked',2,'revision',1),jsonb_build_object('item_id',second,'qty',4,'unpacked',1,'revision',1)));
 begin
   perform public.erp_execute('order.deliver',jsonb_set(payload,'{items,0,unpacked}','0'),'over-'||actor);
   raise exception 'Oversold packed units';
 exception when raise_exception then if sqlerrm not like 'Verify the opening%' then raise;end if;end;
 result:=public.erp_execute('order.deliver',payload,'multi-release-'||actor);
 inv:=(result#>>'{invoice,id}')::uuid;
 assert (public.erp_execute('order.deliver',payload,'multi-release-'||actor)#>>'{invoice,id}')::uuid=inv;
 assert (select count(*)=2 and sum(quantity)=12 from order_deliveries where sale_id=inv);
 assert (select total_amount=300 from sales where id=inv);
 perform public.erp_execute('sale.reverse',jsonb_build_object('company_id',company,'id',inv,'reason','Test multi-line reversal'),'reverse-'||actor);
 assert (select count(*)=2 from finished_packing where item_id in(nextproduct,second) and packed=6 and unpacked=4);
 assert exists(select from sales where id=inv and status='reversed' and order_id=ord);
 assert (select sum(outstanding)=12 from order_shortages where item_id in(nextproduct,second));
 perform set_config('test.factory_worker',worker::text,true);
 perform set_config('test.factory_order',ord::text,true);
end $$;
set local role authenticated;
do $$
begin
 assert exists(select from public.factory_crew where id=current_setting('test.factory_worker')::uuid);
 assert exists(select from public.order_deliveries where order_id=current_setting('test.factory_order')::uuid and reversed);
 assert exists(select from public.factory_stores where store='Pellet' and qty=2);
 assert exists(select from public.factory_qc where produced=55 and pending=0);
 assert exists(select from jsonb_array_elements(public.owner_operations((select id from public.companies where code='CK'),current_date,current_date)->'products') x
    where x @> '{"produced":55,"waiting":0,"sold":50,"orders":[]}'::jsonb);
 begin
   perform public.owner_operations(gen_random_uuid(),current_date,current_date);
   raise exception 'Unexpected owner access';
 exception when insufficient_privilege then null;end;
end $$;
rollback;
