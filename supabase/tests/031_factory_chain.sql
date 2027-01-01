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
  b jsonb;kind text;machine_kind text;fund uuid;rate uuid;mid uuid;bin uuid;run uuid;cat uuid;ord uuid;inv uuid;result jsonb; nextproduct uuid;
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
 rate:=(public.erp_execute('bulk_rm_rate.upsert',jsonb_build_object('company_id',company,
    'material_type','ABS '||actor,'effective_from',d,'rate_per_kg',10),'abs-'||actor)->>'id')::uuid;
 cat:=(public.erp_execute('bulk_rm_rate.upsert',jsonb_build_object('company_id',company,
    'material_type','PP '||actor,'effective_from',d,'rate_per_kg',15),'pp-'||actor)->>'id')::uuid;
 result:=public.erp_execute('rm_purchase.post',jsonb_build_object('company_id',company,
    'purchase_date',d,'supplier_name','QA supplier','payment_method','credit','items',jsonb_build_array(
     jsonb_build_object('bulk_rm_rate_id',rate,'quantity_kg',500,'rate_per_kg',10),
     jsonb_build_object('bulk_rm_rate_id',cat,'quantity_kg',200,'rate_per_kg',15))),'purchase-'||actor);
 select item_id into strict material from raw_material_purchases where consignment_id=(result->>'id')::uuid and bulk_rm_rate_id=rate;
 payload:=jsonb_build_object('company_id',company,'purchase_id',result->>'id','date',d,'method','bank_transfer','amount',1000);
 result:=public.erp_execute('supplier.settle',payload,'supplier-'||actor);
 assert exists(select from supplier_payables where id=(payload->>'purchase_id')::uuid and outstanding=7000);
 perform public.erp_execute('supplier.settle',payload||jsonb_build_object('reverse_id',result->>'id','reason','QA reversal'),'rev-supplier-'||actor);
 assert exists(select from supplier_payables where id=(payload->>'purchase_id')::uuid and outstanding=8000);
 assert exists(select from factory_stores where store='Bulk RM' and id=material and qty=500);
 assert exists(select from factory_stores where store='Bulk RM' and id<>material and qty=200 and rm_type='PP '||actor);
 b:=jsonb_build_object('company_id',company,'date',d,'crew',jsonb_build_array(worker));
 perform public.erp_execute('factory.post',b||'{"action":"enable","confirm":true}','activate-'||actor);
 cat:=(public.erp_execute('factory.post',b||'{"action":"label","kind":"Waste","name":"Metal"}','metal-'||actor)->>'id')::uuid;
 perform public.erp_execute('factory.post',b||jsonb_build_object('source',material,'action','sort','confirm',true,'qty',500,'output',400,
   'waste',jsonb_build_array(jsonb_build_object('category',cat,'kg',90,'value',200))),'sort-'||actor);
 assert (select sum(inventory_value)=5000 from company_inventory_balances b1 join factory_bins fb on fb.id=b1.item_id and b1.company_id=fb.company_id where fb.rm_id=material);
 assert (select loss=10 from factory_events where rm_id=material and process='sort');
 select id into strict bin from factory_stores where rm_id=material and store='Waste';
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','material_sale','source',bin,'customer','Test','qty',45,'price',4,'paid',0,'method','credit'),'waste-sale-'||actor);
 select id into strict bin from factory_stores where rm_id=material and store='Pure';
 foreach kind in array array['Shredder','Crusher','Hopper Dryer'] loop
   mid:=(public.erp_execute('machine.save',jsonb_build_object('company_id',company,'kind',case when kind='Pellet' then 'Pelletizer Machine' else kind||' Machine' end,'name','','category','Conversions','location','Block B','status','Active'),'machine-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   cat:=(public.erp_execute('conversion_type.upsert',jsonb_build_object('company_id',company,'name',kind,'default_chip_name',kind,'status','active'),'type-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   rate:=(public.erp_execute('piecework_rate.upsert',jsonb_build_object('company_id',company,'conversion_type_id',cat,'work_type',kind,'effective_from',d,'rate_per_kg',5,'status','active'),'rate-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   result:=public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','process','process',kind,'type_id',cat,'machine',mid,'qty',100,'output',100,
     'workers',jsonb_build_array(jsonb_build_object('employee_id',worker,'rate_id',rate,'task',kind,'quantity_kg',100,'rate_per_kg',5))),'convert-'||replace(kind,' ','-')||actor);
   select output_id into strict bin from factory_events where id=(result->>'id')::uuid;
   if kind='Crusher' then
     begin
       perform public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','run','product',fixture_product,'machine',fixture_machine,'qty',1,'output',1,'hours',1,'shift','Day'),'bypass-'||kind||actor);
       assert false,'Bypassed hopper';
     exception when raise_exception then assert sqlerrm like 'Choose production-ready%';end;
   end if;
 end loop;
 assert (select sum(amount)=1500 from conversion_workers where employee_id=worker);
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
 payload:=b||jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'reason','Test collection','items',jsonb_build_array(jsonb_build_object('item_id',fixture_product,'qty',30,'unpacked',10,'revision',1)));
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
 result:=public.erp_execute('order.deliver',b||jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'reason','Test collection','items',jsonb_build_array(jsonb_build_object('item_id',fixture_product,'qty',20,'unpacked',20,'revision',2))),'final-'||actor);
 assert (select status='completed' from customer_orders where id=ord);
 assert (select count(*)=2 and count(distinct order_no)=1 from sales where order_id=ord);
 assert (select count(*)=2 from sales_outstanding where order_id=ord);
 perform public.erp_execute('sale_payment.post',b||jsonb_build_object('sale_id',inv,'payment_date',d,'amount',1000,'method','cash'),'pay1-'||actor);
 perform public.erp_execute('sale_payment.post',b||jsonb_build_object('sale_id',inv,'payment_date',d,'amount',500,'method','bank_transfer'),'pay2-'||actor);
 assert (select balance_due=1500 from sales where id=inv);
 -- Recycle the measured damage into pellets through the optional wash route.
 select id into strict bin from factory_stores where rm_id=material and store='Damaged';
 foreach kind in array array['Crusher','Washing','Dryer','Hopper Dryer','Pellet'] loop
   if kind in ('Crusher','Hopper Dryer') then
     machine_kind:=kind||' Machine';
     select id into strict mid from machines m where company_id=company and m.kind=machine_kind and location='Block B';
     select id into strict cat from conversion_types where name=kind;
     select id into strict rate from piecework_rates where conversion_type_id=cat;
   else
     mid:=(public.erp_execute('machine.save',jsonb_build_object('company_id',company,'kind',case when kind='Pellet' then 'Pelletizer Machine' else kind||' Machine' end,'name','','category','Conversions','location','Block B','status','Active'),'machine-'||replace(kind,' ','-')||actor)->>'id')::uuid;
     cat:=(public.erp_execute('conversion_type.upsert',jsonb_build_object('company_id',company,'name',kind,'default_chip_name',kind,'status','active'),'type-'||replace(kind,' ','-')||actor)->>'id')::uuid;
     rate:=(public.erp_execute('piecework_rate.upsert',jsonb_build_object('company_id',company,'conversion_type_id',cat,'work_type',kind,'effective_from',d,'rate_per_kg',5,'status','active'),'rate-'||replace(kind,' ','-')||actor)->>'id')::uuid;
   end if;
   if kind in ('Washing','Dryer') then
     perform public.erp_execute('factory.post',b||jsonb_build_object('action','rate_method','rate_id',rate,'method','Machine','enabled',true),'approve-machine-'||kind||actor);
   end if;
   result:=public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','process','process',kind,'type_id',cat,'machine',mid,'qty',5,'output',5,
     'workers',jsonb_build_array(jsonb_build_object('employee_id',worker,'rate_id',rate,'task',kind,'quantity_kg',5,'rate_per_kg',5))),'recycle-'||replace(kind,' ','-')||actor);
   select output_id into strict bin from factory_events where id=(result->>'id')::uuid;
   if kind in ('Crusher','Dryer') then
     begin
       perform public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','run','product',fixture_product,'machine',fixture_machine,'qty',1,'output',1,'hours',1,'shift','Day'),'bypass-'||kind||actor);
       assert false,'Bypassed hopper';
     exception when raise_exception then assert sqlerrm like 'Choose production-ready%';end;
   end if;
   if kind='Dryer' then
     begin
       perform public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','process','process','Pellet','qty',1,'output',1,'workers',jsonb_build_array(jsonb_build_object('employee_id',worker))),'bypass-pellet-'||actor);
       assert false,'Dried fed pelletizer';
     exception when raise_exception then assert sqlerrm like 'Invalid store%';end;
   end if;
 end loop;
 assert (select qty=0 from factory_stores where rm_id=material and store='Damaged');
 assert (select qty=5 from factory_stores where rm_id=material and store='Pellet');
 assert (select sum(amount)=1625 from conversion_workers where employee_id=worker);
 assert (select sum(amount)=1625 and count(*)=8 from employee_open_earnings
   where employee_id=worker and source_type='conversion_piecework' and company_id=company);
 begin
   perform public.erp_execute('factory.post',b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',1,'output',1),'excess-qc-'||actor);
   raise exception 'QC exceeded run quantity';
 exception when raise_exception then if sqlerrm not like 'Check QC date%' then raise;end if;end;
 begin
   perform public.erp_execute('factory.post',b||jsonb_build_object('action','material_sale','source',bin,'customer','Test','qty',3,'price',100,'paid',0,'method','credit'),'loose-'||actor);
   raise exception 'Sold loose pellets';
 exception when raise_exception then if sqlerrm not like 'Check material%' then raise;end if;end;
 payload:=b||jsonb_build_object('action','pellet_pack','source',bin,'qty',3,'method','Bag');
 result:=public.erp_execute('factory.post',payload,'bag-'||actor);
 assert public.erp_execute('factory.post',payload,'bag-'||actor)->>'id'=result->>'id';
 assert (select qty=2 from factory_stores where id=bin);
 select id into strict bin from factory_stores where rm_id=material and store='Packed pellet' and qty=3;
 result:=public.erp_execute('factory.post',b||jsonb_build_object('action','material_sale','source',bin,'customer','Test','qty',3,'price',100,'paid',80,'method','cash'),'pellet-sale-'||actor);
 assert (select qty=0 from factory_stores where id=bin);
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
 payload:=b||jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'reason','Test collection','items',jsonb_build_array(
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
 -- A loose delivery must not consume packed holds needed by the balance.
 payload:=b||jsonb_build_object('order_id',ord,'amount',125,'due_date',d);
 result:=public.erp_execute('order.installment',payload,'plan-'||actor);
 assert exists(select from order_installments where order_id=ord and amount=125);
 perform public.erp_execute('order.installment',payload||jsonb_build_object('cancel_id',result->>'id'),'cancel-plan-'||actor);
 assert not exists(select from order_installments where order_id=ord and cancelled_at is null);
 select jsonb_build_object('line_id',id,'revision',revision) into strict payload from order_shortages where item_id=nextproduct;
 perform public.erp_execute('order.fulfil',b||payload||jsonb_build_object('action','reserve','quantity',4,'manual_confirmation',true),'hold-stock-'||actor);
 select jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',true,'reason','Customer collection','method','cash','paid',25,'items',
  jsonb_build_array(jsonb_build_object('item_id',nextproduct,'qty',2,'unpacked',2,'revision',revision))) into strict payload from order_shortages where item_id=nextproduct;
 -- Finance policy is enabled only inside this rolled-back test.
 insert into private.customer_funds_policy values(company,'Test only');
 insert into accounts(code,name,category,normal_side,is_control,allow_manual_posting) values('CUSTOMER_ADVANCES','Customer advances','liability','credit',true,false);
 result:=public.erp_execute('customer.fund',b||jsonb_build_object('action','receive','order_id',ord,'method','cheque','amount',50,'bank','QA bank','cheque_no',actor,'cheque_date',d),'prepaid-'||actor);
 fund:=(result->>'id')::uuid;
 assert exists(select from customer_fund_balances where id=fund and state='pending' and remaining=0 and journal_id is null);
 perform public.erp_execute('customer.fund',b||jsonb_build_object('action','clear','id',fund),'clear-'||actor);
 assert exists(select from customer_fund_balances where id=fund and state='cleared' and remaining=50 and journal_id is not null);
 result:=public.erp_execute('order.deliver',b||payload,'partial-cash-'||actor);
 assert exists(select from order_shortages where item_id=nextproduct and reserved=4 and outstanding=6);
 inv:=(result#>>'{invoice,id}')::uuid;
 assert exists(select from sales where id=inv and total_amount=50 and paid_amount=50 and balance_due=0);
 assert exists(select from customer_fund_balances where id=fund and allocated=25 and remaining=25);
 perform public.erp_execute('customer.fund',b||jsonb_build_object('action','bounce','id',fund,'reason','Returned by bank'),'bounce-'||actor);
 assert exists(select from customer_fund_balances where id=fund and state='bounced' and reversal_id is not null and remaining=0);
 assert exists(select from sales where id=inv and paid_amount=25 and balance_due=25);
 result:=public.erp_execute('customer.fund',b||jsonb_build_object('action','receive','sale_id',inv,'method','cheque','amount',25,'bank','QA bank','cheque_no','B'||actor,'cheque_date',d),'invoice-cheque-'||actor);
 fund:=(result->>'id')::uuid;
 assert exists(select from sales where id=inv and balance_due=25);
 perform public.erp_execute('customer.fund',b||jsonb_build_object('action','clear','id',fund),'clear-inv-'||actor);
 assert exists(select from sales where id=inv and balance_due=0);
 perform public.erp_execute('customer.fund',b||jsonb_build_object('action','bounce','id',fund,'reason','Returned by bank'),'bounce-inv-'||actor);
 assert exists(select from sales where id=inv and balance_due=25);
 assert (select count(*)=1 from sale_payments where sale_id=inv and status='posted');
 -- A cheque at release is registered in the same transaction and settles nothing.
 select jsonb_build_object('order_id',ord,'confirm',true,'direct_confirmed',false,
  'cheque',jsonb_build_object('bank','QA bank','cheque_no','release-'||actor,'cheque_date',d,'amount',25),
  'items',jsonb_build_array(jsonb_build_object('item_id',nextproduct,'qty',1,'unpacked',0,'revision',revision)))
  into strict payload from order_shortages where item_id=nextproduct;
 result:=public.erp_execute('order.deliver',b||payload,'ship-cheque-'||actor);
 fund:=(result#>>'{pending_cheque,id}')::uuid;
 assert exists(select from customer_funds where id=fund and state='pending' and journal_id is null);
 assert exists(select from sales where id=(result#>>'{invoice,id}')::uuid and balance_due=25);
 perform public.erp_execute('customer.fund',b||jsonb_build_object('action','cancel','id',fund,'reason','Customer requested'),'cancel-cheque-'||actor);
 assert exists(select from customer_funds where id=fund and state='cancelled' and journal_id is null);
 -- Exercise optional routes on the remaining stock after the original reconciliation.
 select id into strict bin from factory_stores where rm_id=material and store='Pellet';
 result:=public.erp_execute('factory.post',b||jsonb_build_object('source',bin,'action','run','product',fixture_product,'machine',fixture_machine,'qty',1,'output',4,'hours',1,'shift','Day'),'pellet-run-'||actor);
 run:=(result#>>'{result,id}')::uuid;
 payload:=b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',1,'output',1,'confirmed',true,'destination','pack','method','Bag','reason','Collection');
 begin
   perform public.erp_execute('factory.post',payload-'reason','missing-reason-'||actor);
   assert false,'Packed without exception reason';
 exception when raise_exception then assert sqlerrm like 'Verify stock%';end;
 assert (select pending=4 from factory_qc where id=run);
 perform public.erp_execute('factory.post',payload,'pack-direct-'||actor);
 assert (select packed=1 and unpacked=0 from finished_packing where item_id=fixture_product);
 result:=public.erp_execute('factory.post',payload||'{"destination":"sale","price":100,"customer":"Buyer"}','sell-direct-'||actor);
 assert (select packed=1 and unpacked=0 from finished_packing where item_id=fixture_product);
 assert (select total_amount=100 and balance_due=100 from sales where id=(result#>>'{result,id}')::uuid);
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',1,'output',0,'damage_kg',0.2),'default-damage-'||actor);
 perform public.erp_execute('factory.post',b||jsonb_build_object('action','qc','run',run,'checker',worker,'qty',1,'output',0,'route','Shredder','damage_kg',0.1),'shred-damage-'||actor);
 assert exists(select from factory_stores where rm_id=material and store='Damaged' and detail='Shredder' and qty=0.1);
 select id into strict bin from factory_stores where rm_id=material and store='Damaged' and detail='Crusher' and qty=0.2;
 foreach kind in array array['Crusher','Washing','Dryer','Hopper Dryer','Pellet'] loop
   machine_kind:=case when kind='Pellet' then 'Pelletizer Machine' else kind||' Machine' end;
   select id into strict mid from machines m where company_id=company and m.kind=machine_kind and location='Block B';
   select id into strict cat from conversion_types where name=kind;
   select id into strict rate from piecework_rates where conversion_type_id=cat;
   payload:=b||jsonb_build_object('source',bin,'action','process','process',kind,'type_id',cat,'qty',0.2,'output',0.2,
     'workers',jsonb_build_array(jsonb_build_object('employee_id',worker,'rate_id',rate,'task',kind,'quantity_kg',0.2,'rate_per_kg',5)));
   if kind in ('Washing','Dryer') then
     payload:=payload||'{"method":"Manual"}';
     begin
       perform public.erp_execute('factory.post',payload,'no-rate-'||kind||actor);
       assert false,'Missing manual approval';
     exception when raise_exception then assert sqlerrm like 'No approved company rate%';end;
     perform public.erp_execute('factory.post',b||jsonb_build_object('action','rate_method','rate_id',rate,'method','Manual','enabled',true),'approve-manual-'||kind||actor);
   else payload:=payload||jsonb_build_object('machine',mid);end if;
   result:=public.erp_execute('factory.post',payload,'extra-'||replace(kind,' ','-')||actor);
   select output_id into strict bin from factory_events where id=(result->>'id')::uuid and rm_id=material;
   if kind in ('Washing','Dryer') then
     assert exists(select from conversions where id=(result#>>'{result,id}')::uuid and machine_id is null and machine='Manual');
   end if;
 end loop;
 -- Use the remaining loose stock to check unpacking and direct chip pelletizing.
 payload:=b||jsonb_build_object('source',bin,'action','pellet_pack','qty',1,'method','Bag');
 result:=public.erp_execute('factory.post',payload,'bag-more-'||actor);
 select output_id into strict bin from factory_events where id=(result->>'id')::uuid;
 perform public.erp_execute('factory.post',payload||jsonb_build_object('source',bin,'action','pellet_unpack'),'unbag-'||actor);
 select id into strict bin from factory_stores where store='Pure' and rm_id=material;
 foreach kind in array array['Shredder','Crusher','Pellet'] loop
   machine_kind:=case when kind='Pellet' then 'Pelletizer Machine' else kind||' Machine' end;
   select id into strict mid from machines m where company_id=company and m.kind=machine_kind and location='Block B';
   select id into strict cat from conversion_types where name=kind;
   select id into strict rate from piecework_rates where conversion_type_id=cat;
   payload:=b||jsonb_build_object('source',bin,'action','process','process',kind,'type_id',cat,'qty',1,'output',1,'machine',mid,
     'workers',jsonb_build_array(jsonb_build_object('employee_id',worker,'rate_id',rate,'task',kind,'quantity_kg',1,'rate_per_kg',5)));
   result:=public.erp_execute('factory.post',payload,'direct-'||kind||actor);
   select output_id into strict bin from factory_events where id=(result->>'id')::uuid and rm_id=material;
 end loop;
 assert exists(select from factory_stores where id=bin and rm_id=material and store='Pellet' and qty=2.2);
 assert not exists(select from journal_lines jl join journal_entries je on je.id=jl.journal_entry_id where je.created_by=actor
    group by je.id having sum(jl.debit)<>sum(jl.credit));
 assert not has_function_privilege('authenticated','private.customer_fund(jsonb,uuid)','EXECUTE');
 perform set_config('test.factory_worker',worker::text,true);
 perform set_config('test.factory_order',ord::text,true);
end $$;
set local role authenticated;
do $$
begin
 assert exists(select from public.order_workspace where id=current_setting('test.factory_order')::uuid and stage='partial');
 assert exists(select from public.customer_fund_balances where order_id=current_setting('test.factory_order')::uuid and state='bounced');
 assert not has_table_privilege('authenticated','public.customer_funds','INSERT');
 assert exists(select from public.factory_crew where id=current_setting('test.factory_worker')::uuid);
 assert exists(select from public.order_deliveries where order_id=current_setting('test.factory_order')::uuid and reversed);
 assert exists(select from public.factory_stores where store='Pellet' and qty=2.2);
 assert exists(select from public.factory_qc where produced=55 and pending=0);
 assert exists(select from jsonb_array_elements(public.owner_operations((select id from public.companies where code='CK'),current_date,current_date)->'products') x
    where x @> '{"produced":59,"waiting":0,"sold":51,"orders":[]}'::jsonb);
 begin
   perform public.owner_operations(gen_random_uuid(),current_date,current_date);
   raise exception 'Unexpected owner access';
 exception when insufficient_privilege then null;end;
end $$;
rollback;
