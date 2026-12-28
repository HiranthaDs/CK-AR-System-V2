begin;
do $$
declare
  actor uuid:=gen_random_uuid();

  d date:=date_trunc('week',date_trunc('month',current_date)-interval '1 month'+interval '6 days')::date;
  worker jsonb;
  c record;
  start_no bigint;
  first_id uuid;
  next_id uuid;
begin
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Employee number test',true,true)
    on conflict(user_id) do update set is_active=true,is_super_admin=true;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);

  worker:=jsonb_build_object('name','Number test','joined_date',d,
    'pay_model','monthly','monthly_rate',60000,'ot_rate',350,'status','active','employment_type','Permanent','shift','Day',
    'monthly_incentive',5000);
  for c in select id,code from public.companies where code in ('CK','AR') loop
    select coalesce(max(substring(employee_no from '[0-9]+$')::numeric),
      case when c.code='AR' then 500 else 0 end) into start_no
    from public.employees where company_id=c.id and employee_no ~ ('^'||c.code||'-EMP-[0-9]+$')
      and substring(employee_no from '[0-9]+$')::numeric between
        (case when c.code='AR' then 501 else 1 end) and (case when c.code='AR' then 1000 else 500 end);
    insert into public.company_memberships(company_id,user_id,is_active,is_primary) values(c.id,actor,true,c.code='CK') on conflict do nothing;
    insert into public.company_user_roles(company_id,user_id,role_id) select c.id,actor,id from public.roles where code='admin' on conflict do nothing;
    perform set_config('app.current_company_id',c.id::text,true);
    first_id:=(public.erp_execute('employee.upsert',worker||jsonb_build_object('company_id',c.id),'first-'||c.code||actor)->>'id')::uuid;
    next_id:=(public.erp_execute('employee.upsert',worker||jsonb_build_object('company_id',c.id),'second-'||c.code||actor)->>'id')::uuid;
    if not exists(select from public.employees where id=first_id and employee_no=c.code||'-EMP-'||lpad((start_no+1)::text,greatest(3,length((start_no+1)::text)),'0'))
      or not exists(select from public.employees where id=next_id and employee_no=c.code||'-EMP-'||lpad((start_no+2)::text,greatest(3,length((start_no+2)::text)),'0'))
      then raise exception 'Number mismatch for %',c.code; end if;
    raise notice '% verified',c.code;
  end loop;
end $$;
rollback;
