begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  other_company uuid;
  payload jsonb;
  pid uuid;
  sid uuid; oid uuid;
  photo text := 'https://project.supabase.co/storage/v1/object/public/product-images/products/1234.png';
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
  select id into strict other_company from public.companies where code='AR';
  payload:=jsonb_build_object('company_id',company,'name','Test '||actor,'product_category','Custom',
    'product_type','Clip '||actor,'selling_price',78.50,'is_active',true,'image_url',photo);
  payload:=payload||jsonb_build_object('catalog_colours','Teal, Blue','catalog_material','  Test   Resin ',
    'catalog_dimensions','20 x 40 cm','catalog_packaging',repeat('A',300));
  pid:=(public.erp_execute('product.upsert',payload,'suggestion-product-'||actor)->>'id')::uuid;
  payload:=payload||jsonb_build_object('id',pid);
  perform public.erp_execute('product.upsert',payload||'{"catalog_material":"TEST RESIN"}','same-'||actor);
  perform public.erp_execute('product.upsert',payload||'{"catalog_material":"ABS"}','edit-'||actor);
  select id into strict sid from public.company_field_suggestions
    where company_id=company and field_key='catalog_material' and normalized_value='test resin';
  assert exists(select from public.saved_field_suggestions where id=sid and value='Test Resin');
  assert not exists(select from public.company_field_suggestions where company_id=other_company and id=sid);
  assert exists(select from public.company_field_suggestions where company_id=company and field_key='catalog_packaging' and length(value)=300);
  assert exists(select from public.company_field_suggestions where company_id=company and field_key='catalog_material' and value='ABS');
  begin
    update public.inventory_items set catalog_material='Failed material' where id=pid;
    raise exception 'cancel' using errcode='P1234';
  exception when sqlstate 'P1234' then null;
  end;
  assert not exists(select from public.saved_field_suggestions where company_id=company and value='Failed material');
  perform public.erp_execute('suggestion.remove',jsonb_build_object('company_id',company,'source','saved','id',sid),'remove-'||actor);
  assert not exists(select from public.saved_field_suggestions where id=sid);
  insert into public.customer_orders(company_id,order_no,request_key,customer_name,customer_phone)
    values(company,'TEST-'||actor,actor::text,'Test customer','0123456789') returning id into oid;
  insert into public.customer_funds(company_id,order_id,reference_no,received_on,amount,method,bank,cheque_no,cheque_date,state,actor)
    values(company,oid,actor::text,current_date,1,'cheque','Fixture Bank',actor::text,current_date,'pending',actor);
  assert exists(select from public.company_field_suggestions where company_id=company and field_key='cheque_bank' and value='Fixture Bank');
  assert not exists(select from public.saved_field_suggestions where company_id=company and value=actor::text);
  assert not ('sales.read'=any(private.suggestion_permissions('bank_name')));
  assert not ('employees.read'=any(private.suggestion_permissions('cheque_bank')));
  assert not has_table_privilege('authenticated','public.saved_field_suggestions','insert');
end $$;
rollback;
