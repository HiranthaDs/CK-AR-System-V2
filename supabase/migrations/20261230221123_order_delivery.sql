begin;
alter table public.customer_orders add column order_date date,add column customer_po text,add column payment_terms text;
alter table public.order_dispatches drop constraint order_dispatches_pkey,
 add primary key(sale_id,line_id),add column unpacked numeric(20,6) not null default 0 check(unpacked>=0 and unpacked<=quantity);
create view public.order_deliveries with(security_invoker=true) as
 select l.order_id,d.company_id,d.sale_id::text||'-'||d.line_id id,d.line_id,d.sale_id,l.product_name,d.quantity,d.unpacked,d.reversed,
 s.invoice_no,s.sale_date,s.total_amount,s.paid_amount,s.balance_due,s.payment_status,s.created_at
 from public.order_dispatches d join public.customer_order_items l on l.id=d.line_id and l.company_id=d.company_id
 join public.sales s on s.id=d.sale_id and s.company_id=d.company_id;
create view public.order_products with(security_invoker=true) as
 select i.company_id,i.id,i.name,i.sku,i.selling_price,i.product_category,
 coalesce(p.ready,0) ready,coalesce(p.unpacked,0) unpacked,coalesce(p.verified,false) verified
 from public.production_products i left join public.finished_packing p on p.item_id=i.id and p.company_id=i.company_id
 where i.is_active and i.selling_price>0 and i.product_category is not null;
revoke all on public.order_deliveries,public.order_products from public,anon,authenticated;
grant select on public.order_deliveries,public.order_products to authenticated;

-- One reversal movement per SKU restores only the matching order line.
do $m$
declare f text:=pg_get_functiondef('private.packing_movement()'::regprocedure);
begin
 f:=replace(f,'and not reversed returning * into d;', 'and not reversed and line_id in (select id from public.customer_order_items where item_id=new.item_id) returning * into d;');
 f:=replace(f,'if q>s.ready then',$$
     du:=-coalesce((nullif(current_setting('app.direct_units',true),'')::jsonb->>new.item_id::text)::numeric,0);
     if -du>s.unpacked or q+du<0 or q+du>s.ready then$$);
 f:=replace(f,'dp:=-q;','dp:=-q-du;');
 if f not like '%line_id in (select%' or f not like '%app.direct_units%' or f not like '%dp:=-q-du%' then raise exception 'Review packing guard';end if;
 execute f;
end $m$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_delivery;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare target_timezone text; c uuid:=private.current_company_id();b jsonb:=p_payload;d date;due date;ord public.customer_orders;
 product public.order_products;l public.customer_order_items;p public.order_progress;stock public.finished_packing;
 x jsonb;q numeric;price numeric;total numeric:=0;hold numeric;direct numeric;items jsonb:='[]';directs jsonb:='{}';res jsonb;
begin
 if p_operation='sale.reverse' then
   target_timezone:=current_setting('TimeZone');perform set_config('TimeZone','Asia/Colombo',true);
   res:=private.perform_before_delivery(p_operation,b,p_actor);perform set_config('TimeZone',target_timezone,true);return res;
 end if;
 -- The reservation shortcut and the order profile share one delivery path.
 if p_operation='order.fulfil' and b->>'action'='dispatch' then
   select * into strict l from public.customer_order_items where id=(b->>'line_id')::bigint and company_id=c;
   if not exists(select from public.order_progress where id=l.id and reserved>=(b->>'quantity')::numeric) then
     raise exception 'Check reserved quantity';
   end if;
   return private.perform_operation_v2('order.deliver',jsonb_build_object('company_id',b->'company_id','order_id',l.order_id,
     'date',(now() at time zone 'Asia/Colombo')::date,'confirm',b->'invoice_confirmation','direct_confirmed',false,
     'items',jsonb_build_array(jsonb_build_object('item_id',l.item_id,'qty',b->'quantity','revision',b->'revision','unpacked',0))),p_actor);
 end if;
 if p_operation not in ('order.create','order.deliver') then return private.perform_before_delivery(p_operation,b,p_actor);end if;
 if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
   or (b->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company';end if;
 perform private.assert_permission('sales.write');
 d:=(b->>'date')::date;due:=(b->>'due')::date;
 if d is null or d>(now() at time zone 'Asia/Colombo')::date or due<d or coalesce(jsonb_array_length(b->'items'),0) not between 1 and 100 then raise exception 'Check dates and order lines';end if;
 if p_operation='order.create' then
   insert into public.customer_orders(company_id,order_no,source,status,request_key,customer_name,customer_phone,customer_address,notes,order_date,customer_po,payment_terms,updated_by)
   values(c,private.new_reference('ORD'),'staff','confirmed',gen_random_uuid()::text,trim(b->>'customer'),trim(b->>'phone'),b->>'address',b->>'notes',d,left(b->>'po',100),left(b->>'terms',500),p_actor) returning * into ord;
   for x in select value from jsonb_array_elements(b->'items') loop
     select * into strict product from public.order_products where company_id=c and id=(x->>'item_id')::uuid;
     q:=(x->>'qty')::numeric;price:=(x->>'price')::numeric;
     if price is null or price<=0 or price>=1e12 or price<>round(price,2) or q<>trunc(q) then raise exception 'Check price and whole units';end if;
     insert into public.customer_order_items(company_id,order_id,item_id,product_name,product_category,quantity,unit_price)
     values(c,ord.id,product.id,product.name,product.product_category,q,price) returning * into l;
     insert into public.order_progress(id,company_id,item_id,due_date,revision) values(l.id,c,l.item_id,due,1);
     total:=total+l.line_total;
   end loop;
   update public.customer_orders set subtotal=total,total_amount=total where id=ord.id;
   return jsonb_build_object('id',ord.id,'order_no',ord.order_no,'operation',p_operation);
 end if;
 select * into strict ord from public.customer_orders where id=(b->>'order_id')::uuid and company_id=c for update;
 if ord.status not in ('confirmed','ready','in_progress') or d<coalesce(ord.order_date,(ord.created_at at time zone 'Asia/Colombo')::date)
 or b->>'confirm' is distinct from 'true' then raise exception 'Check order, delivery date and confirmation';end if;
 for x in select value from jsonb_array_elements(b->'items') order by value->>'item_id' loop
   select * into strict l from public.customer_order_items where company_id=c and order_id=ord.id and item_id=(x->>'item_id')::uuid;
   select * into strict p from public.order_progress where company_id=c and id=l.id for update;
   q:=(x->>'qty')::numeric;direct:=coalesce((x->>'unpacked')::numeric,0);
   if q is null or q<=0 or q<>trunc(q) or q>l.quantity-p.fulfilled or direct<0 or direct>q or direct<>trunc(direct)
     or (direct>0 and b->>'direct_confirmed' is distinct from 'true') or p.revision is distinct from (x->>'revision')::bigint
     or directs ? l.item_id::text then raise exception 'Check quantities, duplicate lines and latest delivery status';end if;
   perform private.lock_inventory(array[l.item_id]);perform private.lock_company_inventory(c,array[l.item_id]);
   select * into strict stock from public.finished_packing where company_id=c and item_id=l.item_id;
   if not stock.verified or direct>stock.unpacked or q-direct>stock.ready+p.reserved then raise exception 'Verify the opening count and available stock';end if;
   hold:=least(q,p.reserved);
   if hold>0 then perform private.packing_delta(c,l.item_id,'dispatch',0,0,-hold,l.id::text,'Released for delivery');end if;
   update public.order_progress set reserved=reserved-hold,fulfilled=fulfilled+q,revision=revision+1 where id=l.id;
   directs:=directs||jsonb_build_object(l.item_id::text,direct);
   items:=items||jsonb_build_array(jsonb_build_object('item_id',l.item_id,'quantity',q,'unit_price',l.unit_price,'discount',0));
 end loop;
 perform set_config('app.direct_units',directs::text,true);
 res:=private.perform_before_delivery('sale.post',jsonb_build_object('company_id',c,'sale_date',d,'payment_method','credit','document_status','delivered','amount_paid',0,
  'customer_name',ord.customer_name,'customer_phone',ord.customer_phone,'items',items),p_actor);
 perform set_config('app.direct_units','',true);
 insert into public.order_dispatches(company_id,line_id,sale_id,quantity,unpacked)
 select c,i.id,(res->>'id')::uuid,(a->>'quantity')::numeric,(directs->>i.item_id::text)::numeric
 from jsonb_array_elements(items) a join public.customer_order_items i on i.item_id=(a->>'item_id')::uuid where i.order_id=ord.id and i.company_id=c;
 update public.customer_orders set status=case when exists(select from public.customer_order_items i left join public.order_progress z on z.id=i.id
   where i.order_id=ord.id and i.quantity is distinct from z.fulfilled) then 'in_progress' else 'completed' end,
   updated_by=p_actor,status_updated_at=clock_timestamp(),updated_at=clock_timestamp() where id=ord.id;
 return jsonb_build_object('id',ord.id,'operation',p_operation,'invoice',res);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
