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
begin
 insert into auth.users(id,email,raw_user_meta_data) values(actor,actor||'@example.invalid','{}');
 insert into profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Machine QA',true,true)
 on conflict(user_id) do update set is_active=true,is_super_admin=true;
 insert into company_memberships(company_id,user_id,is_active,is_primary) values(c,actor,true,true) on conflict do nothing;
 insert into company_user_roles(company_id,user_id,role_id) select c,actor,id from roles where code='operations' on conflict do nothing;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('app.current_company_id',c::text,true);
 perform set_config('app.erp_rpc_guard','enabled',true);
 assert private.machine_eligible(c,'Conversions','Other',false);
 assert private.machine_eligible(other,'Conversions','Other',false);
 assert private.machine_eligible(c,'Production','Injection Molding Machine',true);
 -- A misconfigured option must not authorize posting outside the exact allowed categories.
 update production_options set production=true,conversion=true where company_id=c and field='machine_type';
 assert not private.machine_eligible(c,'Production','Packing Machine',true);
 assert not private.machine_eligible(c,'Production','Injection Molding Machine',false);
 assert not private.machine_eligible(c,'Conversions','Crusher Machine',true);
 base:=jsonb_build_object('company_id',c,'name','','category','Production','kind','Injection Molding Machine','status','Active','location','Workshop 7');
 perform pg_temp.reject_command('machine.save',base||'{"kind":"Grinder Machine"}','active machine type');
 assert not exists(select from production_options where company_id=c and field='machine_type' and parent='Production' and label='Grinder Machine');
 mid:=(public.erp_execute('machine.save',base,gen_random_uuid()::text)->>'id')::uuid;
 assert exists(select from machines where id=mid and name='Injection Molding Machine 01');
 assert exists(select from production_options where company_id=c and field='location' and label='Workshop 7');
 assert not exists(select from production_options where company_id=other and field='location' and label='Workshop 7');
 perform public.erp_execute('machine.save',base||'{"category":"Conversions","kind":"Other"}',gen_random_uuid()::text);
 assert exists(select from machines where company_id=c and name='Other 01');
 perform pg_temp.reject_command('machine.save',base||'{"category":"Utilities","kind":"Fan"}','Select Production or Conversions');
 perform pg_temp.reject_command('option.save',jsonb_build_object('company_id',c,'field','machine_category','label','Misc'),'Select Production or Conversions');
 perform public.erp_execute('option.save',jsonb_build_object('company_id',c,'field','machine_type','parent','Conversions','label','New mill','conversion',true),gen_random_uuid()::text);
 perform public.erp_execute('machine.save',base||'{"category":"Conversions","kind":"New mill","location":"  Workshop   7  "}',gen_random_uuid()::text);
 assert (select count(*)=1 from production_options where company_id=c and field='location' and private.option_key(label)='workshop 7');
 assert private.machine_eligible(c,'Conversions','New mill',false);
 assert not private.machine_eligible(other,'Conversions','New mill',false);
 perform public.erp_execute('machine.transition',jsonb_build_object('company_id',c,'machine_id',mid,'revision',0,'target','Operational','note','Initial check'),gen_random_uuid()::text);
 cmd:=jsonb_build_object('company_id',c,'machine_id',mid,'kind','Breakdown','started','2026-12-01 09:15','description','Jam','cost',0,'status','Open');
 cmd:=cmd||jsonb_build_object('event_id',public.erp_execute('service.save',cmd,gen_random_uuid()::text)->>'id');
 assert (select status='Under Repair' and auto_repair from machines where id=mid);
 perform public.erp_execute('service.save',cmd||'{"status":"In Progress"}',gen_random_uuid()::text);
 assert (select status='Under Repair' from machines where id=mid);
 perform public.erp_execute('service.save',cmd||'{"status":"Fixed","provider":"Repair team","completed":"2026-12-01 11:00","cost":750}',gen_random_uuid()::text);
 assert (select status='Active' and not auto_repair from machines where id=mid);
 perform public.erp_execute('machine.save',base||jsonb_build_object('machine_id',mid,'status','Inactive','name','Injection Molding Machine 01'),gen_random_uuid()::text);
 assert (select status='Inactive' from machines where id=mid);
 assert not has_table_privilege('authenticated','public.machines','DELETE');
end $$;
rollback;
