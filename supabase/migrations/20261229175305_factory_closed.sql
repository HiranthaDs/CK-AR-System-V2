begin;

-- One closure per company/date. Keep both OT assignments intact underneath it.
alter table public.attendance_holidays drop constraint attendance_holidays_scheduled_shift_check,
  add constraint attendance_holidays_scheduled_shift_check check (
    (scheduled_shift in ('day','night') and template_key <> 'factory-closed')
    or (scheduled_shift='all' and template_key='factory-closed' and active and cardinality(employee_ids)=0)
  );

do $$
declare
  body text:=pg_get_functiondef('private.perform_before_casual_agency(text,jsonb,uuid)'::regprocedure);
  anchor text:='if p_payload->>''template_key'' in (''full-1'',''full-2'') then';
begin
  if strpos(body,anchor)=0 then raise exception 'Holiday dispatcher changed'; end if;
  execute replace(body,anchor,$patch$
      if policy_shift='all' then
        if p_payload->>'template_key' is distinct from 'factory-closed'
          or (p_payload->>'active')::boolean is not true or p_payload->'employee_ids' is distinct from '[]'::jsonb
        then raise exception using errcode='22023',message='A factory closure must cover all employees'; end if;

        -- Serialize closing against concurrent work, including casual check-ins.
        perform pg_advisory_xact_lock(hashtext(company::text),policy_date-date '2000-01-01');
        if exists(select from public.daily_target_entries where company_id=company and work_date=policy_date and status='posted')
          or exists(select from public.attendance_days where company_id=company and work_date=policy_date and active)
          or exists(select from public.daily_work where company_id=company and work_date=policy_date and status='posted')
          or exists(select from public.overtime_entries where company_id=company and work_date=policy_date and status='posted')
          or exists(select from public.casual_shifts where company_id=company and work_date=policy_date and cancelled_at is null)
          or exists(select from public.production_runs where company_id=company and production_date=policy_date and status='posted')
          or exists(select from public.conversion_workers w join public.conversions c on c.id=w.conversion_id
            where w.company_id=company and w.work_date=policy_date and c.status='posted')
          or exists(select from public.attendance_punches where company_id=company and system_work_date=policy_date)
        then raise exception using errcode='22023',message='Resolve existing work or attendance records before closing the factory'; end if;
        insert into public.attendance_holidays(company_id,work_date,scheduled_shift,template_key,template,active,updated_by)
          values(company,policy_date,'all','factory-closed','{"name":"Factory Closed - Full Day"}',true,p_actor)
          on conflict(company_id,work_date,scheduled_shift) do nothing;
        return jsonb_build_object('ok',true,'work_date',policy_date);
      end if;
  $patch$||anchor);
end $$;

-- The off assignment also covers default shifts and employees hired later.
create or replace view public.effective_attendance_roster with (security_invoker=true) as
with holidays as (
  select h.company_id,e.id employee_id,h.work_date,
    case when h.scheduled_shift='all' then 'off' else h.scheduled_shift end scheduled_shift,
    case when h.scheduled_shift<>'all' then h.template_key end template_key,
    case when h.scheduled_shift<>'all' then h.template end holiday_template
  from public.attendance_holidays h join public.employees e on e.company_id=h.company_id
  left join public.employee_shift_roster r on r.company_id=h.company_id and r.work_date=h.work_date and r.employee_id=e.id
  where h.active and (h.scheduled_shift='all' or (
    (cardinality(h.employee_ids)=0 or e.id=any(h.employee_ids))
    and h.scheduled_shift=coalesce(nullif(r.scheduled_shift,'off'),case when lower(trim(e.shift))='night' then 'night' else 'day' end)
    and not exists(select from public.attendance_holidays c where c.company_id=h.company_id and c.work_date=h.work_date and c.scheduled_shift='all')
  ))
)
select company_id,employee_id,work_date,scheduled_shift,false scheduled_half,template_key,holiday_template from holidays
union all
select company_id,employee_id,work_date,scheduled_shift,scheduled_half,template_key,null::jsonb
from public.employee_shift_roster r where not exists (
  select from holidays h where h.company_id=r.company_id and h.employee_id=r.employee_id and h.work_date=r.work_date
);

-- Keep raw device scans for audit. Exclude closed work dates after overnight attribution.
do $$
declare
  body text:=pg_get_viewdef('public.attendance_punch_pairs'::regclass,true);
  anchor text:='WHERE roster_windows.work_date >=';
begin
  if strpos(body,anchor)=0 then raise exception 'Punch pairing changed'; end if;
  execute 'create or replace view public.attendance_punch_pairs with (security_invoker=true) as '||
    replace(body,anchor,'WHERE NOT EXISTS (select from public.attendance_holidays h
      where h.company_id=roster_windows.company_id and h.work_date=roster_windows.work_date and h.scheduled_shift=''all'')
      AND roster_windows.work_date >=');
end $$;

-- Guard writes even when attendance tracking is disabled or a caller specifies a shift manually.
create function private.guard_factory_closed() returns trigger language plpgsql set search_path='' as $$
declare
  work_day date;
begin
  if tg_table_name='production_runs' then work_day:=new.production_date;
  elsif tg_table_name='attendance_punches' then work_day:=new.system_work_date;
  else work_day:=new.work_date; end if;
  perform pg_advisory_xact_lock_shared(hashtext(new.company_id::text),work_day-date '2000-01-01');
  if exists(select from public.attendance_holidays h where h.company_id=new.company_id
      and h.work_date=work_day and h.scheduled_shift='all') then
    raise exception using errcode='22023',message='Factory closed on '||work_day||'. Day and Night shifts are unavailable for all employees.';
  end if;
  return new;
end $$;
revoke all on function private.guard_factory_closed() from public,anon,authenticated;

create trigger factory_closed before insert or update on public.employee_shift_roster
  for each row when (new.scheduled_shift<>'off') execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.daily_target_entries
  for each row when (new.status='posted') execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.attendance_days
  for each row when (new.active) execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.daily_work
  for each row when (new.status='posted') execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.overtime_entries
  for each row when (new.status='posted') execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.casual_shifts
  for each row when (new.cancelled_at is null) execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.production_runs
  for each row when (new.status='posted') execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.conversion_workers
  for each row execute function private.guard_factory_closed();
create trigger factory_closed before insert or update on public.attendance_punches
  for each row when (new.system_work_date is not null) execute function private.guard_factory_closed();
notify pgrst,'reload schema';
commit;
