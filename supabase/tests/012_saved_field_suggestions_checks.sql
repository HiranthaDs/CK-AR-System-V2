begin;
do $$
declare
  actor uuid := gen_random_uuid();
  reader uuid := gen_random_uuid();
  company uuid;
  other_company uuid;
  staff uuid;
  conversion_type uuid := gen_random_uuid();
  payload jsonb;
  label text := 'Test Role '||left(gen_random_uuid()::text,8);
  other_label text := 'Other role '||left(gen_random_uuid()::text,8);
  category text := 'Test category '||left(gen_random_uuid()::text,8);
  blocked boolean := false;
begin
  select id into company from public.companies where code='CK';
  select id into other_company from public.companies where code='AR';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'suggestion-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Suggestions test admin',true,true)
    on conflict(user_id) do update set is_active=true,is_super_admin=true;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary)
    values(company,actor,true,true),(other_company,actor,true,false) on conflict(company_id,user_id) do update set is_active=true;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select c.id,actor,r.id from public.companies c cross join public.roles r where c.id in (company,other_company) and r.code='admin' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.current_company_id',company::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);
  payload := jsonb_build_object('company_id',company,'name','Suggestion fixture','joined_date',current_date,
    'pay_model','daily','daily_rate',2500,'status','active','employment_type','Casual',
    'job_role',label,'department','Test Department','bank_details',
    jsonb_build_object('bank_name','Test Bank','branch','Test Branch','account_number','PRIVATE-ACCOUNT'));
  staff := (public.erp_execute('employee.upsert',payload,'suggestion-create-'||actor)->>'id')::uuid;
  if not exists(select 1 from public.saved_field_suggestions where company_id=company and field_key='job_role' and value=label) then
    raise exception 'New employee role was not saved';
  end if;
  perform public.erp_execute('employee.upsert',payload||jsonb_build_object('id',staff,'job_role',upper(replace(label,' ','  '))),
    'suggestion-edit-'||actor);
  if (select count(*) from public.saved_field_suggestions where company_id=company and field_key='job_role' and normalized_value=lower(label))<>1 then
    raise exception 'Case or spacing duplicate was saved';
  end if;
  perform public.erp_execute('employee.upsert',payload||jsonb_build_object('id',staff,'job_role','Replacement role'),
    'suggestion-replace-'||actor);
  if not exists(select 1 from public.saved_field_suggestions where company_id=company and field_key='job_role' and value=label) then
    raise exception 'Previous role was lost when its original record was edited';
  end if;
  if not exists(select 1 from public.saved_field_suggestions where company_id=company and field_key='bank_branch'
    and context_key='test bank' and value='Test Branch') then raise exception 'Branch was not scoped to its bank'; end if;
  if exists(select 1 from public.saved_field_suggestions where value='PRIVATE-ACCOUNT') then raise exception 'Private account data was captured'; end if;
  begin
    perform public.erp_execute('employee.upsert',payload||jsonb_build_object('id',staff,'job_role','Rolled back role '||actor),
      'suggestion-rollback-'||actor);
    raise exception 'Roll back fixture';
  exception when raise_exception then null;
  end;
  if exists(select 1 from public.saved_field_suggestions where value='Rolled back role '||actor) then raise exception 'Rolled-back suggestion persisted'; end if;
  perform public.erp_execute('product.upsert',jsonb_build_object('company_id',company,'name','Test product '||actor,
    'product_category',category,'product_type','Test type '||actor,'selling_price',100,'is_active',true),'suggestion-product-'||actor);
  if not exists(select 1 from public.saved_field_suggestions where company_id is null and field_key='product_category' and value=category) then
    raise exception 'Shared product category was not saved'; end if;
  perform public.erp_execute('bulk_rm_rate.upsert',jsonb_build_object('company_id',company,'material_type','Test material '||actor,
    'rate_per_kg',50,'effective_from',current_date,'status','active'),'suggestion-bulk-'||actor);
  if not exists(select 1 from public.saved_field_suggestions where company_id=company and field_key='bulk_rm_type' and value='Test material '||actor) then
    raise exception 'Company material suggestion missing'; end if;
  perform public.erp_execute('conversion_type.upsert',jsonb_build_object('company_id',company,'id',conversion_type,
    'name','Test conversion '||actor,'default_chip_name','Test chip '||actor,'status','active'),'suggestion-conversion-'||actor);
  perform public.erp_execute('piecework_rate.upsert',jsonb_build_object('company_id',company,'conversion_type_id',conversion_type,
    'work_type','Test work type '||actor,'rate_per_kg',10,'effective_from',current_date,'status','active'),'suggestion-work-type-'||actor);
  if not exists(select 1 from public.saved_field_suggestions where company_id is null and field_key='conversion_work_type' and value='Test work type '||actor) then
    raise exception 'Shared work type suggestion missing'; end if;
  perform public.erp_execute('employee.upsert',(payload-'bank_details')||jsonb_build_object('company_id',other_company,'job_role',other_label),
    'suggestion-other-'||actor);
  insert into auth.users(id,email,raw_user_meta_data) values(reader,'suggestion-reader-'||reader||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(reader,'Suggestion reader',true,false)
    on conflict(user_id) do update set is_active=true,is_super_admin=false;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary) values(company,reader,true,true)
    on conflict(company_id,user_id) do update set is_active=true;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select company,reader,id from public.roles where code='admin' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',reader::text,true);
  perform set_config('app.current_company_id',company::text,true);
  execute 'set local role authenticated';
  if not exists(select 1 from public.company_field_suggestions where company_id=company and value=label) then
    raise exception 'Authorized user could not read saved role'; end if;
  if exists(select 1 from public.company_field_suggestions where company_id=other_company or value=other_label) then
    raise exception 'Company suggestion isolation failed'; end if;
  if not exists(select 1 from public.company_field_suggestions where company_id=company and value=category) then
    raise exception 'Shared category unavailable to authorized user'; end if;
  begin
    insert into public.saved_field_suggestions(company_id,field_key,value) values(company,'job_role','Unauthorized');
  exception when insufficient_privilege then blocked:=true;
  end;
  if not blocked then raise exception 'Direct suggestion writes were allowed'; end if;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.current_company_id',company::text,true);
  perform public.erp_execute('system.purge_business_data',jsonb_build_object('company_id',company,'company_code','CK',
    'confirmation','DELETE ALL BUSINESS DATA','acknowledge_irreversible',true),'suggestion-purge-'||actor);
  if exists(select 1 from public.saved_field_suggestions where company_id=company) then raise exception 'Company suggestions survived purge'; end if;
  if not exists(select 1 from public.saved_field_suggestions where company_id=other_company and value=other_label)
    or not exists(select 1 from public.saved_field_suggestions where company_id is null and value=category) then
    raise exception 'Purge removed other company or shared setup suggestions'; end if;
end $$;
rollback;
