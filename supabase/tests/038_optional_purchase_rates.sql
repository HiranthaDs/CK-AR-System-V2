begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  payload jsonb;
  first_id uuid;
  second_id uuid;
  material text := 'Test Resin '||actor;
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
  payload := jsonb_build_object('company_id',company,'purchase_date',current_date,'payment_method','credit',
    'supplier_name','Test Supplier','items',jsonb_build_array(jsonb_build_object(
      'material_type',material,'quantity_kg',30000,'rate_per_kg',3.333333,'total_cost',100000)));
  first_id := (public.erp_execute('rm_purchase.post',payload,'first-'||actor)->>'id')::uuid;
  assert exists(select from public.raw_material_purchases where consignment_id=first_id and bulk_rm_rate_id is null
    and rate_per_kg=3.333333 and total_cost=100000);
  assert exists(select from public.saved_field_suggestions where company_id=company and field_key='bulk_rm_type' and value=material);
  payload := jsonb_set(jsonb_set(payload,'{items,0,rate_per_kg}','5'),'{items,0,total_cost}','150000');
  second_id := (public.erp_execute('rm_purchase.post',payload,'second-'||actor)->>'id')::uuid;
  assert exists(select from public.raw_material_purchase_consignments where id=second_id and grand_total=150000);
  assert exists(select from public.raw_material_purchase_consignments where id=first_id and grand_total=100000);
  assert not exists(select from public.bulk_rm_rates where company_id=company and material_type=material);
  begin
    perform public.erp_execute('rm_purchase.post',jsonb_set(payload,'{items}',(payload->'items')||(payload->'items')),'dup-'||actor);
    raise exception 'Duplicate accepted';
  exception when raise_exception then
    if sqlerrm not like '%only once%' then raise; end if;
  end;
  payload := jsonb_build_object('company_id',company,'target',jsonb_build_object('id',second_id),
    'replacement',jsonb_set(jsonb_set(payload,'{items,0,rate_per_kg}','6'),'{items,0,total_cost}','180000'));
  perform public.erp_execute('rm_purchase.replace',payload,'edit-'||actor);
  assert exists(select from public.raw_material_purchase_consignments where replaces_id=second_id and grand_total=180000);
  assert exists(select from public.raw_material_purchase_consignments where id=second_id and status='reversed');
end $$;
rollback;
