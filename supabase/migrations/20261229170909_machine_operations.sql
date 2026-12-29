begin;
-- Registry eligibility stays compatible with the existing production dispatcher.
alter table public.machines add column operational_state text
 check (operational_state in ('Operational','Idle','Breakdown','Maintenance','Testing','Decommissioned'));

-- Every ticket revision is a complete snapshot. The same per-machine sequence
-- serializes lifecycle changes and ticket edits, including recurrence creation.
create table public.machine_activity (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null, machine_id uuid not null, revision integer not null check(revision>0),
 machine_name text not null, actor uuid not null, recorded_at timestamptz not null default clock_timestamp(),
 state text check(state in ('Operational','Idle','Breakdown','Maintenance','Testing','Decommissioned')),
 ticket_id uuid, ticket_status text check(ticket_status in
 ('Open','Assigned','In Progress','Waiting for Spare Parts','Resolved','Closed','Cancelled')),
 details jsonb not null,
 foreign key(company_id,machine_id) references public.machines(company_id,id),
 unique(company_id,machine_id,revision),
 check((state is null) = (ticket_status is not null)),
 check(ticket_status is null or ticket_id is not null)
);
create index machine_ticket_versions on public.machine_activity(company_id,machine_id,ticket_id,revision desc)
 where ticket_status is not null;
create unique index machine_occurrence on public.machine_activity(company_id,machine_id,
 (details->>'series'),(details->>'due')) where ticket_status='Open' and details ? 'series';
alter table public.machine_activity enable row level security;
revoke all on public.machine_activity from public,anon,authenticated;
grant select on public.machine_activity to authenticated;
create policy machine_activity_read on public.machine_activity for select to authenticated
 using(private.has_company_permission(company_id,'production.read'));

create view private.current_machine_tickets as
 select distinct on(company_id,machine_id,ticket_id) * from public.machine_activity
 where ticket_status is not null order by company_id,machine_id,ticket_id,revision desc;
revoke all on private.current_machine_tickets from public,anon,authenticated;

-- Legacy profile saves and auto-repair cannot reactivate a tracked outage.
create function private.guard_machine_eligibility() returns trigger language plpgsql set search_path='' as $$
begin
 if new.operational_state='Decommissioned' then
   new.status:='Inactive';
   new.auto_repair:=false;
 elsif new.operational_state in ('Breakdown','Maintenance','Testing') then
   if new.status<>'Inactive' then new.status:='Under Repair'; end if;
   new.auto_repair:=false;
 elsif new.operational_state='Operational' and new.status<>'Active' then
   raise exception 'Change the operational state before taking this machine out of service';
 end if;
 return new;
end $$;
create trigger guard_machine_eligibility before update on public.machines
 for each row execute function private.guard_machine_eligibility();

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_machine_operations;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 c uuid;
 m public.machines;
 rev integer;
 dest text;
 tid uuid;
 t public.machine_activity;
 previous public.machine_activity;
 d jsonb;
 tech text;
 due date;
 recurrence int;
 note text;
 cost numeric(16,2);
 result uuid;
begin
 if p_operation not in ('machine.transition','machine.ticket','machine.decommission') then
   return private.perform_before_machine_operations(p_operation,p_payload,p_actor);
 end if;
 c:=private.current_company_id();
 if c is null or c is distinct from (p_payload->>'company_id')::uuid or p_actor is null
   or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
   or not private.has_company_permission(c,'production.write') then
   raise exception using errcode='42501',message='Machine write permission required';
 end if;
 select * into strict m from public.machines where company_id=c and id=(p_payload->>'machine_id')::uuid for update;
 select coalesce(max(revision),0) into rev from public.machine_activity where company_id=c and machine_id=m.id;
 if rev is distinct from (p_payload->>'revision')::int then raise exception 'Machine changed. Refresh and retry.'; end if;
 if m.operational_state='Decommissioned' then raise exception 'Machine retired'; end if;
 select * into previous from public.machine_activity where company_id=c and machine_id=m.id and state is not null
 order by revision desc limit 1;
 dest:=p_payload->>'target';
 note:=nullif(btrim(p_payload->>'note'),'');
 if note is null or length(p_payload::text)>12000 then raise exception 'Provide a concise description'; end if;
 d:=jsonb_build_object('note',note);
 if nullif(p_payload->>'document','') is not null then
   if p_payload->>'document' !~ '^https://[^[:space:]]+$' then raise exception 'Use an HTTPS document link'; end if;
   d:=d||jsonb_build_object('document',p_payload->>'document');
 end if;
 tid:=(p_payload->>'ticket_id')::uuid;
 if tid is not null then
   select * into strict t from private.current_machine_tickets where company_id=c and machine_id=m.id and ticket_id=tid;
 end if;
 if p_operation='machine.ticket' then
   if tid is null then
     if dest is distinct from 'Open' or coalesce(p_payload->>'kind','') not in ('Corrective','Preventive','Inspection')
       or coalesce(p_payload->>'priority','') not in ('Low','Normal','High','Critical') then raise exception 'Invalid new ticket'; end if;
     tid:=gen_random_uuid();
     due:=(p_payload->>'due')::date;
     recurrence:=(p_payload->>'repeat')::int;
     if due is not null and not isfinite(due) or recurrence is not null and (due is null or recurrence not between 1 and 3650)
       then raise exception 'Check schedule and recurrence'; end if;
     if due is not null and exists(select from private.current_machine_tickets x where x.company_id=c and x.machine_id=m.id
       and x.ticket_status not in ('Closed','Cancelled') and x.details->>'due'=due::text
       and lower(x.details->>'title')=lower(note) and x.details->>'kind'=p_payload->>'kind')
       then raise exception 'Already scheduled'; end if;
     d:=d||jsonb_strip_nulls(jsonb_build_object('title',note,'kind',p_payload->>'kind','priority',p_payload->>'priority',
       'due',due,'repeat',recurrence,'series',case when recurrence is not null then tid end));
   else
     if not coalesce(case t.ticket_status
       when 'Open' then dest in ('Assigned','Cancelled')
       when 'Assigned' then dest in ('In Progress','Cancelled')
       when 'In Progress' then dest in ('Waiting for Spare Parts','Resolved')
       when 'Waiting for Spare Parts' then dest='In Progress'
       when 'Resolved' then dest='Closed' end,false) then raise exception 'Invalid ticket transition'; end if;
     d:=t.details||d;
     if dest='Assigned' then
       select name into strict tech from public.employees where company_id=c and status='active'
         and id=(p_payload->>'technician_id')::uuid for share;
       d:=d||jsonb_build_object('technician',tech,'technician_id',p_payload->>'technician_id');
     elsif dest='Resolved' then
       d:=d||jsonb_build_object('resolution',note);
     end if;
   end if;
   insert into public.machine_activity(company_id,machine_id,machine_name,revision,actor,ticket_id,ticket_status,details)
   values(c,m.id,m.name,rev+1,p_actor,tid,dest,d) returning id into result;
   if dest='Closed' and d ? 'repeat' then
     due:=(d->>'due')::date+(d->>'repeat')::int;
     insert into public.machine_activity(company_id,machine_id,machine_name,revision,actor,ticket_id,ticket_status,details)
     values(c,m.id,m.name,rev+2,p_actor,gen_random_uuid(),'Open',
       (d-array['technician','technician_id','resolution','document'])||jsonb_build_object('due',due,'note',d->>'title'));
   end if;
 else
   if p_operation='machine.decommission' then
     if not private.has_company_permission(c,'system.admin') or dest is distinct from 'Decommissioned' then
       raise exception using errcode='42501',message='Administrator required';
     end if;
   elsif not coalesce(case coalesce(m.operational_state,'Unknown')
     when 'Unknown' then dest in ('Operational','Idle','Breakdown','Maintenance')
     when 'Operational' then dest in ('Breakdown','Maintenance','Idle')
     when 'Idle' then dest in ('Operational','Maintenance')
     when 'Breakdown' then dest='Maintenance'
     when 'Maintenance' then dest='Testing'
     when 'Testing' then dest in ('Operational','Maintenance') end,false) then raise exception 'Invalid machine transition';
   end if;
   if dest in ('Operational','Decommissioned') and (
      exists(select from private.current_machine_tickets x where x.company_id=c and x.machine_id=m.id
       and x.ticket_status not in ('Closed','Cancelled','Resolved') and
       (dest='Decommissioned' or x.details->>'kind'='Corrective' or x.ticket_status<>'Open'
        or (x.details->>'due')::date<= (clock_timestamp() at time zone 'Asia/Colombo')::date))
      or exists(select from public.machine_events where company_id=c and machine_id=m.id and status in ('Open','In Progress')))
      then raise exception 'Resolve outstanding work first'; end if;
   if dest='Operational' then
     if m.status='Inactive' or (m.status='Under Repair' and m.operational_state is distinct from 'Testing')
       then raise exception 'Check registry eligibility and complete repairs first'; end if;
     if m.operational_state='Testing' then
       if not private.has_company_permission(c,'system.admin') or p_payload->>'inspection' is distinct from 'Passed'
         then raise exception 'Administrator approval and passed inspection required'; end if;
       d:=d||jsonb_build_object('inspection','Passed','approved_by',p_actor);
     end if;
   elsif dest='Breakdown' then
     if coalesce(btrim(p_payload->>'reason'),'')='' or coalesce(p_payload->>'priority','') not in ('Low','Normal','High','Critical')
       then raise exception 'Reason and severity required'; end if;
     d:=d||jsonb_build_object('reason',p_payload->>'reason','priority',p_payload->>'priority','impact',p_payload->>'impact');
   elsif dest='Maintenance' then
     if t.ticket_status is distinct from 'In Progress' or not coalesce(isfinite((p_payload->>'expected')::timestamptz)
       and (p_payload->>'expected')::timestamptz>clock_timestamp(),false) then raise exception 'Select work in progress and a future completion time'; end if;
     d:=d||jsonb_build_object('kind',t.details->>'kind','technician',t.details->>'technician','expected',(p_payload->>'expected')::timestamptz);
     if m.operational_state='Testing' then d:=d||jsonb_build_object('inspection','Failed'); end if;
   elsif dest='Testing' then
     cost:=coalesce((p_payload->>'cost')::numeric,0);
     if previous.ticket_id is distinct from tid or coalesce(t.ticket_status,'') not in ('Resolved','Closed')
       or coalesce(btrim(p_payload->>'requirements'),'')='' or cost<0 or cost::text='NaN'
       then raise exception 'Resolve the linked ticket and enter testing requirements and valid cost'; end if;
     d:=d||jsonb_build_object('cost',cost,'parts',p_payload->>'parts','requirements',p_payload->>'requirements');
   end if;
   update public.machines set operational_state=dest,status=case when dest='Operational' then 'Active' else status end
     where company_id=c and id=m.id;
   insert into public.machine_activity(company_id,machine_id,machine_name,revision,actor,state,ticket_id,details)
   values(c,m.id,m.name,rev+1,p_actor,dest,case when dest in ('Maintenance','Testing') then tid end,d) returning id into result;
 end if;
 return jsonb_build_object('ok',true,'operation',p_operation,'id',result);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.guard_machine_eligibility() from public,anon,authenticated;
commit;
