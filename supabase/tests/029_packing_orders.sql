begin;
do $$
declare
 actor uuid:=gen_random_uuid();c uuid:=(select id from companies where code='CK');
 item uuid; o uuid; line bigint; l2 bigint; base jsonb; receipt jsonb; inv uuid;
begin
 insert into auth.users(id,email,raw_user_meta_data) values(actor,actor||'@example.invalid','{}');
 insert into profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Stock QA',true,true)
 on conflict(user_id) do update set is_active=true,is_super_admin=true;
 insert into company_memberships(company_id,user_id,is_active,is_primary) values(c,actor,true,true) on conflict do nothing;
 insert into company_user_roles(company_id,user_id,role_id) select c,actor,id from roles where code='admin' on conflict do nothing;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('app.current_company_id',c::text,true);
 perform set_config('app.erp_rpc_guard','enabled',true);
 item:=private.resolve_inventory_item(null,'QA '||actor,'finished',actor);
 update inventory_balances set quantity_on_hand=1000,inventory_value=10000 where item_id=item;
 insert into company_inventory_balances(company_id,item_id,quantity_on_hand,inventory_value) values(c,item,1000,10000)
 on conflict(company_id,item_id) do update set quantity_on_hand=1000,inventory_value=10000;
 assert exists(select from finished_packing where item_id=item and unclassified=1000 and packed=0);
 base:=jsonb_build_object('company_id',c,'item_id',item,'total',1000);
 perform public.erp_execute('inventory.packing',base||'{"revision":0,"action":"classify","quantity":500}','count-'||actor);
 perform public.erp_execute('inventory.packing',base||'{"revision":1,"action":"pack","quantity":200}','pack-'||actor);
 perform public.erp_execute('inventory.packing',base||'{"revision":1,"action":"pack","quantity":200}','pack-'||actor);
 assert exists(select from finished_packing where item_id=item and packed=700 and unpacked=300 and total=1000);
 assert not exists(select from stock_movements where item_id=item);
 begin
  perform public.erp_execute('inventory.packing',base||'{"revision":1,"action":"pack","quantity":20}','stale-'||actor);
  raise exception 'Replayed stale pack';
 exception when raise_exception then if sqlerrm not like 'Stock changed%' then raise; end if;end;
 for n in 1..2 loop
  insert into customer_orders(company_id,order_no,request_key,customer_name,customer_phone,status,created_at)
    values(c,'QA-'||n||actor,gen_random_uuid()::text,'Example','123456789','confirmed',clock_timestamp()) returning id into o;
  insert into customer_order_items(company_id,order_id,item_id,product_name,product_category,quantity,unit_price)
    values(c,o,item,'Example','Clip',800,25) returning id into l2;
  if n=1 then line:=l2;end if;
 end loop;
 assert (select sum(shortage)=600 and sum(packing_pending)=300 from order_shortages where item_id=item);
 base:=jsonb_build_object('company_id',c,'line_id',line);
 perform public.erp_execute('order.fulfil',base||'{"action":"review","quantity":100,"revision":0}','review-'||actor);
 perform public.erp_execute('order.fulfil',base||'{"action":"reserve","quantity":600,"revision":1,"manual_confirmation":true}','reserve-'||actor);
 assert exists(select from order_shortages where id=line and outstanding=700 and reserved=600);
 assert (select sum(shortage)=500 from order_shortages where item_id=item);
 begin
   perform public.erp_execute('sale.post',jsonb_build_object('company_id',c,'customer_name','External',
     'sale_date',current_date,'payment_method','credit','document_status','delivered','amount_paid',0,
     'items',jsonb_build_array(jsonb_build_object('item_id',item,'quantity',101,'unit_price',25,'discount',0))),'blocked-'||actor);
   assert false,'reserved stock was sold';
 exception when check_violation then assert sqlerrm like 'Not enough unreserved%';end;
 assert (select inventory_value=10000 from company_inventory_balances where company_id=c and item_id=item);
 receipt:=public.erp_execute('order.fulfil',base||'{"action":"dispatch","quantity":300,"revision":2,"invoice_confirmation":true}','dispatch-'||actor);
 inv:=(receipt#>>'{invoice,id}')::uuid;
 assert exists(select from sales where id=inv and total_amount=7500);
 assert exists(select from finished_packing where item_id=item and packed=400 and total=700 and reserved=300);
 assert exists(select from order_shortages where id=line and outstanding=400);
 perform public.erp_execute('sale.reverse',jsonb_build_object('company_id',c,'id',inv,'reason','QA reversal'),'reverse-'||actor);
 assert exists(select from finished_packing where item_id=item and packed=700 and total=1000 and reserved=300);
 assert exists(select from order_shortages where id=line and outstanding=700);
 base:=jsonb_build_object('company_id',c,'id',(select order_id from customer_order_items where id=line),'reason','Reconcile opening delivery');
 begin
   perform public.erp_execute('customer_order.status',base||'{"status":"cancelled"}','cancel-'||actor);
   assert false,'Rejected a partly delivered order';
 exception when raise_exception then assert sqlerrm like 'Reconcile deliveries%';end;
 assert exists(select from finished_packing where item_id=item and reserved=300);
 perform public.erp_execute('customer_order.status',base||'{"status":"waiting"}','hold-'||actor);
 assert exists(select from finished_packing where item_id=item and reserved=0);
 assert exists(select from order_shortages where id=line and outstanding=0 and shortage=0);
 assert exists(select from order_workspace where id=(base->>'id')::uuid and stage='waiting' and activity#>>'{0,status}'='waiting');
 perform public.erp_execute('customer_order.status',base||'{"status":"confirmed"}','resume-'||actor);
 assert exists(select from order_workspace where id=(base->>'id')::uuid and stage='partial' and delivered=100);
 perform public.erp_execute('customer_order.status',base||jsonb_build_object('id',o,'status','cancelled'),'reject-'||actor);
 assert exists(select from order_workspace where id=o and stage='rejected');
end $$;
rollback;
