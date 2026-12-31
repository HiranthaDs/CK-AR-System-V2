begin;
do $$
declare actor uuid:=gen_random_uuid(); company uuid; payload jsonb; fixture_product uuid; result jsonb;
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

  payload:=jsonb_build_object('company_id',company,'name','Test '||actor,'product_category','Custom',
    'product_type','Manual '||actor,'selling_price',78.50,'is_active',true);
  fixture_product:=(public.erp_execute('product.upsert',payload,'product-'||actor)->>'id')::uuid;

 assert not has_function_privilege('authenticated','private.next_order_number(uuid)','execute');
 delete from private.order_numbers where company_id=company;
 payload:=jsonb_build_object('company_id',company,'date',current_date,'customer','QA  Customer','phone','077 123','address','Example Rd','terms','Delivery',
   'items',jsonb_build_array(jsonb_build_object('item_id',fixture_product,'qty',2,'price',100)));
 result:=public.erp_execute('order.create',payload,'new-order-'||actor);
 assert result->>'order_no'='0001';
 assert public.erp_execute('order.create',payload,'new-order-'||actor)->>'order_no'='0001';
 assert public.erp_execute('order.create',payload||'{"customer":"qa customer","phone":"077123"}','other-order-'||actor)->>'order_no'='0002';
 update private.order_numbers set last_number=9998 where company_id=company;
 payload:=jsonb_build_object('customer_name','QA Customer','customer_phone','077555','items',
 jsonb_build_array(jsonb_build_object('item_id',fixture_product,'quantity',3)));
 assert public.erp_submit_public_order(payload,'web-order-'||actor)->>'order_no'='9999';
 assert public.erp_submit_public_order(payload,'web-order-'||actor)->>'order_no'='9999';
 assert public.erp_submit_public_order(payload,'web-order2-'||actor)->>'order_no'='10000';
 update public.customer_orders set status='confirmed' where company_id=company and order_no='9999';
 assert (select count(*)=2 from public.sales_customer_directory where company_id=company and lower(name)='qa customer');
 assert (select count(*)=1 from public.operation_choices where company_id=company and label='Delivery');
 assert (select last_number=10000 from private.order_numbers where company_id=company);
end $$;
set local role authenticated;
do $$
begin
 assert (select count(*)=2 from public.sales_customer_directory where lower(name)='qa customer');
 assert not has_table_privilege('anon','public.sales_customer_directory','select');
end $$;
rollback;
