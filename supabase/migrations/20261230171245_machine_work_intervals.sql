begin;
-- Local wall times, like daily_work. Earlier end means the following day.
alter table public.production_runs add column start_time time, add column end_time time;
alter table public.conversions add column start_time time, add column end_time time;
create index machine_run_day on public.production_runs(company_id,machine_id,production_date) where status='posted';
create index machine_batch_day on public.conversions(company_id,machine_id,conversion_date) where status='posted';

create function private.capture_work_interval() returns trigger language plpgsql set search_path='' as $$
declare
  d date;
  during tsrange;
  times jsonb:=nullif(current_setting('app.work_interval',true),'')::jsonb;
begin
  if times is null or (times->>'start_time' is null and times->>'end_time' is null) then return new; end if;
  if coalesce(times->>'start_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or coalesce(times->>'end_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     or times->>'start_time'=times->>'end_time' then
    raise exception using errcode='22023',message='Enter two different start and end times';
  end if;
  new.start_time:=(times->>'start_time')::time;
  new.end_time:=(times->>'end_time')::time;
  if tg_table_name='production_runs' then d:=new.production_date; else d:=new.conversion_date; end if;
  during:=tsrange(d+new.start_time,(d+(new.end_time<new.start_time)::int)+new.end_time,'[)');
  perform from public.machines where id=new.machine_id and company_id=new.company_id for update;
  if exists(select from (
    select production_date as day,start_time,end_time from public.production_runs
      where company_id=new.company_id and machine_id=new.machine_id and status='posted' and production_date between d-1 and d+1
    union all select conversion_date,start_time,end_time from public.conversions
      where company_id=new.company_id and machine_id=new.machine_id and status='posted' and conversion_date between d-1 and d+1
  ) x where x.start_time is not null and tsrange(x.day+x.start_time,(x.day+(x.end_time<x.start_time)::int)+x.end_time,'[)') && during) then
    raise exception using errcode='23505',message='Another posted run uses this machine during the selected time';
  end if;
  return new;
end $$;
create trigger zzz_run_clock before insert on public.production_runs for each row execute function private.capture_work_interval();
create trigger zzz_batch_clock before insert on public.conversions for each row execute function private.capture_work_interval();

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_work_interval;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare body jsonb; result jsonb;
begin
  if p_operation not in ('production.post','production.replace','conversion.post','conversion.replace') then
    return private.perform_before_work_interval(p_operation,p_payload,p_actor);
  end if;
  body:=case when p_operation like '%.replace' then p_payload->'replacement' else p_payload end;
  perform set_config('app.work_interval',jsonb_build_object('start_time',body->>'start_time','end_time',body->>'end_time')::text,true);
  result:=private.perform_before_work_interval(p_operation,p_payload,p_actor);
  perform set_config('app.work_interval','',true);
  return result;
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.capture_work_interval() from public,anon,authenticated;

create or replace view public.machine_postings with(security_invoker=true) as
 select p.id,p.company_id,p.machine_id,p.machine,p.reference_no,p.production_date activity_date,
 'Production'::text activity,p.output_quantity quantity,p.status::text status,p.input_kg,
 p.start_time,p.end_time,e.name::text crew,i.name::text product
 from public.production_runs p left join public.employees e on e.id=p.operator_employee_id and e.company_id=p.company_id
 left join public.inventory_items i on i.id=p.finished_item_id where p.machine_id is not null
 union all
 select c.id,c.company_id,c.machine_id,c.machine,c.reference_no,c.conversion_date,'Conversion',c.output_kg,c.status::text,c.input_kg,
 c.start_time,c.end_time,(select string_agg(s.name,', ' order by s.name) from
   (select distinct e.id,e.name from public.conversion_workers w join public.employees e on e.id=w.employee_id and e.company_id=w.company_id
    where w.company_id=c.company_id and w.conversion_id=c.id) s),i.name::text
 from public.conversions c left join public.inventory_items i on i.id=c.output_item_id where c.machine_id is not null;

create or replace view public.employee_production_activity with(security_invoker=true) as
 select p.company_id,p.operator_employee_id employee_id,p.production_date work_date,
 'production:'||p.id id,p.reference_no,'Production'::text activity,p.status::text status,p.output_quantity quantity,'pieces'::text unit,
 p.machine,p.start_time,p.end_time,p.input_kg,p.output_quantity batch_output
 from public.production_runs p
 union all
 select c.company_id,w.employee_id,w.work_date,'conversion:'||w.id,c.reference_no,
 'Conversion · '||w.task,c.status::text,w.quantity_kg,'kg',c.machine,c.start_time,c.end_time,c.input_kg,c.output_kg
 from public.conversion_workers w join public.conversions c on c.id=w.conversion_id and c.company_id=w.company_id;
notify pgrst,'reload schema';
commit;
