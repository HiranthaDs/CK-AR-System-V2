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
 tech uuid;
 base jsonb;
 ticket jsonb;
 cmd jsonb;
 replay jsonb;
begin
 insert into auth.users(id,email,raw_user_meta_data) values(actor,actor||'@example.invalid','{}');
 insert into profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Machine QA',true,true)
 on conflict(user_id) do update set is_active=true,is_super_admin=true;
 insert into company_memberships(company_id,user_id,is_active,is_primary) values(c,actor,true,true) on conflict do nothing;
 insert into company_user_roles(company_id,user_id,role_id) select c,actor,id from roles where code='operations' on conflict do nothing;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('app.current_company_id',c::text,true);
 perform set_config('app.erp_rpc_guard','enabled',true);
 insert into employees(employee_no,name,joined_date,company_id) values('M'||left(actor::text,8),'Fixture employee',current_date,c) returning id into tech;
 mid:=(public.erp_execute('machine.save',jsonb_build_object('company_id',c,'name','','category','Production',
 'kind','Injection Molding Machine','status','Active','location','Block A'),actor::text)->>'id')::uuid;
 assert (select operational_state is null from machines where id=mid);
 base:=jsonb_build_object('company_id',c,'machine_id',mid,'note','QA');
 cmd:=base||'{"target":"Operational","revision":0}';
 perform pg_temp.reject_command('machine.transition',cmd||jsonb_build_object('company_id',other),'no rows');
 replay:=public.erp_execute('machine.transition',cmd,'first-'||actor);
 assert replay->>'id'=public.erp_execute('machine.transition',cmd,'first-'||actor)->>'id';
 perform pg_temp.reject_command('machine.transition',cmd,'Machine changed');
 perform pg_temp.reject_command('machine.transition',base||'{"target":"Testing","revision":1}','Invalid machine transition');
 perform public.erp_execute('machine.transition',base||'{"target":"Breakdown","revision":1,"priority":"Critical","reason":"Jam"}',gen_random_uuid()::text);
 assert (select status='Under Repair' from machines where id=mid);
 perform public.erp_execute('machine.ticket',base||'{"target":"Open","revision":2,"kind":"Corrective","priority":"High","due":"2027-02-01","repeat":10}',gen_random_uuid()::text);
 ticket:=base||jsonb_build_object('ticket_id',(select ticket_id from machine_activity where machine_id=mid and revision=3));
 perform public.erp_execute('machine.ticket',ticket||jsonb_build_object('target','Assigned','revision',3,'technician_id',tech),gen_random_uuid()::text);
 perform public.erp_execute('machine.ticket',ticket||'{"target":"In Progress","revision":4}',gen_random_uuid()::text);
 perform public.erp_execute('machine.transition',ticket||jsonb_build_object('target','Maintenance','revision',5,'expected',now()+interval '1 day'),gen_random_uuid()::text);
 perform pg_temp.reject_command('machine.transition',ticket||'{"target":"Testing","revision":6,"requirements":"Check"}','Resolve the linked');
 perform public.erp_execute('machine.ticket',ticket||'{"target":"Resolved","revision":6}',gen_random_uuid()::text);
 perform public.erp_execute('machine.transition',ticket||'{"target":"Testing","revision":7,"requirements":"Check","cost":35}',gen_random_uuid()::text);
 perform pg_temp.reject_command('machine.transition',base||'{"target":"Operational","revision":8}','approval');
 cmd:=ticket||'{"target":"Closed","revision":8}';
 perform public.erp_execute('machine.ticket',cmd,'close-'||actor);
 perform public.erp_execute('machine.ticket',cmd,'close-'||actor);
 assert (select operational_state='Testing' and status='Under Repair' from machines where id=mid);
 assert (select count(*)=1 from machine_activity where machine_id=mid and details->>'due'='2027-02-11');
 cmd:=base||'{"target":"Operational","revision":10,"inspection":"Passed"}';
 perform pg_temp.reject_command('machine.transition',cmd,'outstanding work');
 perform public.erp_execute('machine.ticket',base||jsonb_build_object('target','Cancelled','revision',10,'ticket_id',
 (select ticket_id from machine_activity where machine_id=mid and revision=10)),gen_random_uuid()::text);
 update profiles set is_super_admin=false where user_id=actor;
 perform pg_temp.reject_command('machine.transition',cmd||'{"revision":11}','approval');
 perform pg_temp.reject_command('machine.decommission',base||'{"target":"Decommissioned","revision":11}','Administrator');
 update profiles set is_super_admin=true where user_id=actor;
 perform public.erp_execute('machine.transition',cmd||'{"revision":11}',gen_random_uuid()::text);
 assert (select operational_state='Operational' and status='Active' from machines where id=mid);
 perform public.erp_execute('machine.decommission',base||'{"target":"Decommissioned","revision":12}',gen_random_uuid()::text);
 assert (select status='Inactive' from machines where id=mid);
 perform pg_temp.reject_command('machine.transition',base||'{"target":"Idle","revision":13}','retired');
 -- A CK-only role cannot see AR history, even when reading the table directly.
 update profiles set is_super_admin=false where user_id=actor;
 insert into machines(company_id,name,category,kind,location,status)
 values(other,actor::text,'Production','Injection Molding Machine','Block A','Active') returning id into mid;
 insert into machine_activity(company_id,machine_id,machine_name,revision,actor,state,details)
 values(other,mid,'AR fixture',1,actor,'Idle','{}');
 execute 'set local role authenticated';
 assert exists(select from machine_activity where company_id=c and machine_id=(base->>'machine_id')::uuid);
 assert not exists(select from machine_activity where company_id=other and machine_id=mid);
 assert not has_table_privilege('authenticated','public.machine_activity','UPDATE,DELETE,INSERT');
 reset role;
end $$;
rollback;
