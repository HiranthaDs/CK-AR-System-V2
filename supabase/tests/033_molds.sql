begin;
create function pg_temp.reject_command(op text,p jsonb,reason text) returns void language plpgsql as $$
begin
 begin
   perform public.erp_execute(op,p,gen_random_uuid()::text);
 exception when others then
   if position(reason in sqlerrm)=0 then raise; end if;
   return;
 end;
 raise exception 'Expected failure %',reason;
end $$;
do $$
declare
 actor uuid:=gen_random_uuid();
 c uuid:=(select id from companies where code='CK');
 other uuid:=(select id from companies where code='AR');
 mid uuid;
 base jsonb;
 cmd jsonb;
 pid uuid; pid2 uuid; m1 uuid; m2 uuid; press2 uuid; pack uuid; plan uuid; result jsonb;
begin
 insert into auth.users(id,email,raw_user_meta_data) values(actor,actor||'@example.invalid','{}');
 insert into profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Machine QA',true,true)
 on conflict(user_id) do update set is_active=true,is_super_admin=true;
 insert into company_memberships(company_id,user_id,is_active,is_primary) values(c,actor,true,true) on conflict do nothing;
 insert into company_user_roles(company_id,user_id,role_id) select c,actor,id from roles where code='operations' on conflict do nothing;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('app.current_company_id',c::text,true);
 perform set_config('app.erp_rpc_guard','enabled',true);
 assert not has_table_privilege('authenticated','public.molds','insert');
 assert not has_table_privilege('authenticated','public.production_plans','update');
 assert not has_table_privilege('anon','public.molds','select');
 base:=jsonb_build_object('company_id',c,'name','','category','Production','kind','Injection Molding Machine','status','Active','location','Block A');
 mid:=(public.erp_execute('machine.save',base,gen_random_uuid()::text)->>'id')::uuid;
 press2:=(public.erp_execute('machine.save',base,gen_random_uuid()::text)->>'id')::uuid;
 pack:=(public.erp_execute('machine.save',base||'{"kind":"Packing Machine"}',gen_random_uuid()::text)->>'id')::uuid;
 base:=jsonb_build_object('company_id',c,'product_category','Frame Stand','product_type','Double Side Stand',
 'selling_price',100,'is_active',true,'name','24" Double Side Stand','size_inches',24);
 pid:=(public.erp_execute('product.upsert',base,gen_random_uuid()::text)->>'id')::uuid;
 pid2:=(public.erp_execute('product.upsert',base||jsonb_build_object('name','25" Double Side Stand','size_inches',25),gen_random_uuid()::text)->>'id')::uuid;
 assert exists(select from mold_catalog where company_id=c and id=pid and mold_name='24" Double Side Mold' and prefix='24DS');
 base:=jsonb_build_object('company_id',c,'product_id',pid,'acquired_on','2026-01-01','status','Active','quantity',3,'location','Block A','notes','');
 result:=public.erp_execute('mold.create',base,'batch-'||actor);
 assert result->>'code'='24DS-M03';
 perform public.erp_execute('mold.create',base,'batch-'||actor);
 assert (select count(*)=3 from molds where product_id=pid);
 select id into strict m1 from molds where product_id=pid and code='24DS-M01';
 select id into strict m2 from molds where product_id=pid and code='24DS-M02';
 perform pg_temp.reject_command('mold.create',base||'{"quantity":0}','quantity');
 cmd:=jsonb_build_object('company_id',c,'machine_id',mid,'product_id',pid,'mold_id',m1,'units',100,
 'starts_at','2026-01-01T09:00:00+05:30','ends_at','2026-01-01T11:00:00+05:30');
 perform pg_temp.reject_command('plan.save',cmd-'mold_id','active mold');
 perform pg_temp.reject_command('plan.save',cmd||jsonb_build_object('product_id',pid2),'active mold');
 perform pg_temp.reject_command('plan.save',cmd||jsonb_build_object('machine_id',pack),'Only injection');
 perform public.erp_execute('plan.save',(cmd-'mold_id')||jsonb_build_object('machine_id',pack),gen_random_uuid()::text);
 plan:=(public.erp_execute('plan.save',cmd,gen_random_uuid()::text)->>'id')::uuid;
 perform pg_temp.reject_command('plan.save',cmd||jsonb_build_object('machine_id',press2,'starts_at','2026-01-01T10:30:00+05:30'),'mold is already booked');
 perform pg_temp.reject_command('plan.save',cmd||jsonb_build_object('mold_id',m2),'machine is already booked');
 perform public.erp_execute('plan.save',cmd||jsonb_build_object('machine_id',press2,'mold_id',m2),gen_random_uuid()::text);
 perform public.erp_execute('plan.save',cmd||jsonb_build_object('starts_at','2026-01-01T11:00:00+05:30','ends_at','2026-01-01T12:00:00+05:30'),gen_random_uuid()::text);
 perform public.erp_execute('plan.cancel',jsonb_build_object('company_id',c,'id',plan,'revision',0),gen_random_uuid()::text);
 perform public.erp_execute('plan.save',cmd,gen_random_uuid()::text);
 base:=(base-'product_id'-'quantity')||jsonb_build_object('id',m1,'revision',0,'status','Maintenance');
 perform public.erp_execute('mold.update',base,gen_random_uuid()::text);
 perform pg_temp.reject_command('mold.update',base,'Mold changed');
 perform pg_temp.reject_command('plan.save',cmd,'active mold');
 perform pg_temp.reject_command('plan.save',cmd||jsonb_build_object('company_id',other),'company');
end $$;
rollback;
