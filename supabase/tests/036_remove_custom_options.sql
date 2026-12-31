begin;
do $$
declare
  actor uuid := gen_random_uuid();
  company uuid;
  target uuid; base jsonb; other uuid;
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

  select id into strict other from public.companies where code='AR';
  base:=jsonb_build_object('company_id',company);
  target:=(public.erp_execute('factory.post',base||'{"action":"label","kind":"Waste","name":"Fixture waste"}','add-'||actor)->>'id')::uuid;
  perform public.erp_execute('suggestion.remove',base||jsonb_build_object('source','factory','id',target),'remove-'||actor);
  assert not exists(select from public.factory_labels where id=target);

  insert into public.saved_field_suggestions(company_id,field_key,value) values(other,'department','Fixture dept') returning id into target;
  begin
    perform public.erp_execute('suggestion.remove',base||jsonb_build_object('source','saved','id',target),'deny-'||actor);
    raise exception 'Unexpected removal across companies';
  exception when no_data_found then null;
  end;
  assert exists(select from public.saved_field_suggestions where id=target);

  insert into public.employees(employee_no,name,joined_date,company_id,department)
    values('R'||left(actor::text,8),'Fixture employee',current_date,company,'Fixture dept');
  select id into strict target from public.saved_field_suggestions
    where company_id=company and field_key='department' and value='Fixture dept';
  perform public.erp_execute('suggestion.remove',base||jsonb_build_object('source','saved','id',target),'dept-'||actor);
  update public.employees set department=department,job_role='Fixture job'
    where employee_no='R'||left(actor::text,8) and company_id=company;
  assert exists(select from public.employees where department='Fixture dept' and company_id=company);
  assert not exists(select from public.saved_field_suggestions where company_id=company and field_key='department' and value='Fixture dept');

  insert into public.saved_field_suggestions(field_key,value) values('conversion_work_type','Fixture shared') returning id into target;
  assert exists(select from public.company_field_suggestions where company_id=company and id=target);
  perform public.erp_execute('suggestion.remove',base||jsonb_build_object('source','saved','id',target),'shared-'||actor);
  assert not exists(select from public.company_field_suggestions where company_id=company and id=target);
  assert exists(select from public.saved_field_suggestions where id=target);
  assert not exists(select from public.hidden_work_suggestions where company_id=other and suggestion_id=target);
end $$;
rollback;
