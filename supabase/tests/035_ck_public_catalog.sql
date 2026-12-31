begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  other_company uuid;
  payload jsonb;
  pid uuid;
  partner uuid := gen_random_uuid();
  catalog jsonb;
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
  pid:=(public.erp_execute('product.upsert',payload,'catalog-create-'||actor)->>'id')::uuid;
  assert not public.erp_public_catalog() @> jsonb_build_array(jsonb_build_object('id',pid));
  payload:=payload||jsonb_build_object('id',pid,'show_in_catalog',true,'name','Published',
    'catalog_colours','Blue, Green','catalog_images',jsonb_build_array(photo,photo||'?secret=1'));
  perform public.erp_execute('product.upsert',payload,'catalog-publish-'||actor);
  select value into strict catalog from jsonb_array_elements(public.erp_public_catalog()) where value->>'id'=pid::text;
  assert catalog->>'name'='Published' and catalog->>'colours'='Blue, Green';
  assert catalog->'images'=jsonb_build_array(photo) and catalog->>'image_url'=photo;
  assert (catalog - array['id','name','sku','category','type','description','colours','images','image_url',
    'dimensions','material','specifications','packaging'])='{}'::jsonb;
  assert public.erp_public_catalog(other_company)='[]'::jsonb;
  insert into public.catalog_api_credentials(company_id,public_id,secret_hash,key_prefix)
    values(company,partner,repeat('0',64),'fixture')
    on conflict(company_id) do update set public_id=excluded.public_id,status='active';
  assert public.erp_public_website_catalog(partner)->'items'=public.erp_public_catalog();
  update public.catalog_api_credentials set status='revoked' where public_id=partner;
  assert public.erp_public_website_catalog(partner) is null;
  perform public.erp_execute('product.upsert',payload||'{"show_in_catalog":false}','catalog-hide-'||actor);
  assert not public.erp_public_catalog() @> jsonb_build_array(jsonb_build_object('id',pid));
  perform public.erp_execute('product.upsert',payload||'{"is_active":false}','catalog-disable-'||actor);
  assert not public.erp_public_catalog() @> jsonb_build_array(jsonb_build_object('id',pid));
  perform public.erp_execute('product.upsert',payload,'catalog-enable-'||actor);
  assert public.erp_public_catalog() @> jsonb_build_array(jsonb_build_object('id',pid));
  update public.inventory_items set catalogue_company=other_company where id=pid;
  assert not public.erp_public_catalog() @> jsonb_build_array(jsonb_build_object('id',pid));
  update public.inventory_items set catalogue_company=null where id=pid;
  assert not public.erp_public_catalog() @> jsonb_build_array(jsonb_build_object('id',pid));
  assert not has_function_privilege('anon','public.erp_public_catalog(uuid)','execute');
end $$;
rollback;
