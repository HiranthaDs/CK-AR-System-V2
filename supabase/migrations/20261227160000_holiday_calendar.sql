begin;
-- Store a copy of the chosen template. Later edits to the template library
-- must not silently change a scheduled holiday or an existing attendance day.
create table public.attendance_holidays (
  company_id uuid not null references public.companies(id) on delete cascade,
  work_date date not null,
  scheduled_shift text not null check (scheduled_shift in ('day','night')),
  template_key text not null,
  template jsonb not null,
  employee_ids uuid[] not null default '{}',
  active boolean not null,
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  primary key(company_id,work_date,scheduled_shift)
);
alter table public.attendance_holidays enable row level security;
revoke all on public.attendance_holidays from public,anon,authenticated;
grant select on public.attendance_holidays to authenticated;
create policy holiday_read on public.attendance_holidays for select to authenticated using (
  private.has_company_any_permission(company_id,array['employees.read','employees.write','payroll.read','attendance.supervise','system.admin'])
);

-- Resolve at read time so new hires are included and disabling a date restores
-- the underlying roster. Never copy holiday overrides into a recurring week.
create view public.effective_attendance_roster with (security_invoker=true) as
with holidays as (
  select h.company_id,e.id employee_id,h.work_date,h.scheduled_shift,h.template_key::text template_key,h.template
  from public.attendance_holidays h join public.employees e on e.company_id=h.company_id
  left join public.employee_shift_roster r on r.company_id=h.company_id and r.work_date=h.work_date and r.employee_id=e.id
  where h.active and (cardinality(h.employee_ids)=0 or e.id=any(h.employee_ids))
    and h.scheduled_shift=coalesce(nullif(r.scheduled_shift,'off'),case when lower(trim(e.shift))='night' then 'night' else 'day' end)
)
select company_id,employee_id,work_date,scheduled_shift,false scheduled_half,template_key,template holiday_template from holidays
union all
select company_id,employee_id,work_date,scheduled_shift,scheduled_half,template_key,null::jsonb
from public.employee_shift_roster r where not exists (
  select from holidays h where h.company_id=r.company_id and h.employee_id=r.employee_id and h.work_date=r.work_date
);
revoke all on public.effective_attendance_roster from public,anon;
grant select on public.effective_attendance_roster to authenticated;

do $$
declare
  body text;
  relation text;
  anchor text:='elsif p_operation = ''attendance.roster'' then';
begin
  body:=pg_get_functiondef('private.perform_before_casual_agency(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,'''attendance.roster'',''attendance.bulk_absence''','''attendance.roster'',''attendance.holiday'',''attendance.bulk_absence''');
  body:=replace(body,'delete from public.employee_shift_roster where company_id=company;',
    'delete from public.attendance_holidays where company_id=company; delete from public.employee_shift_roster where company_id=company;');
  body:=replace(body,anchor,$patch$
  elsif p_operation='attendance.holiday' then
    perform private.assert_permission('system.admin');
    policy_date:=(p_payload->>'work_date')::date;
    policy_shift:=p_payload->>'scheduled_shift';
    if (p_payload->>'remove')::boolean then
      delete from public.attendance_holidays where company_id=company and work_date=policy_date and scheduled_shift=policy_shift;
    else
      if p_payload->>'template_key' in ('full-1','full-2') then
        if coalesce(length(trim(p_payload->>'name')),0) not between 1 and 80 then
          raise exception using errcode='22023',message='Enter a holiday name';
        end if;
        select * into strict shift_settings from public.company_shift_settings where company_id=company;
        start_time:=case when policy_shift='night' then shift_settings.night_start else shift_settings.day_start end;
        end_time:=case when policy_shift='night' then shift_settings.night_end else shift_settings.day_end end;
        template:=jsonb_build_object('name',trim(p_payload->>'name'),'shift',policy_shift,
          'start',to_char(start_time,'HH24:MI'),'end',to_char(end_time,'HH24:MI'),
          'policy',jsonb_build_object('half_day_cutoff',to_char(start_time+interval '4 hours','HH24:MI'),
            'half_day','half_pay','early_out','missing_hours','ot_enabled',true,'ot_rate',null,
            'ot_window_minutes',210,'sync_delay_minutes',15,'special_ot',jsonb_build_object(
              'mode','full','basis','employee','factor',case when p_payload->>'template_key'='full-2' then 2 else 1 end,'target',1)));
      else
        template_set:=(private.attendance_rules_on(company,policy_date)).shift_templates;
        template:=template_set->(p_payload->>'template_key');
      end if;
      if template->>'shift' is distinct from policy_shift or template#>'{policy,special_ot}' is null then
        raise exception using errcode='22023',message='Select an OT template effective on the holiday date';
      end if;
      if template#>>'{policy,special_ot,mode}'='half' and (extract(isodow from policy_date)=7 or exists(
        select from public.company_shift_settings where company_id=company and policy_date=any(ot_holidays))) then
        raise exception using errcode='22023',message='Sundays and existing full OT dates require a full OT template';
      end if;
      if jsonb_array_length(p_payload->'employee_ids')>100 or exists (
        select from jsonb_array_elements_text(p_payload->'employee_ids') i
        where not exists (select from public.employees e where e.company_id=company and e.id=i::uuid)
      ) then raise exception using errcode='22023',message='Check selected employees'; end if;
      insert into public.attendance_holidays(company_id,work_date,scheduled_shift,template_key,template,employee_ids,active,updated_by)
        values(company,policy_date,policy_shift,p_payload->>'template_key',template,
          array(select value::uuid from jsonb_array_elements_text(p_payload->'employee_ids')),(p_payload->>'active')::boolean,p_actor)
        on conflict(company_id,work_date,scheduled_shift) do update set template_key=excluded.template_key,template=excluded.template,
          employee_ids=excluded.employee_ids,active=excluded.active,updated_by=p_actor,updated_at=clock_timestamp();
    end if;
    return jsonb_build_object('ok',true,'work_date',policy_date);
  $patch$||anchor);
  if strpos(body,'insert into public.attendance_holidays')=0 then raise exception 'Holiday dispatcher changed'; end if;
  execute body;

  -- Only attendance reads use the overlay. Keep administrative roster writes separate.
  foreach relation in array array['private.apply_attendance_rules()',
    'private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)',
    'public.erp_daily_work_ot_rate(uuid,uuid,date,text,uuid)'] loop
    body:=pg_get_functiondef(relation::regprocedure);
    -- A manual minutes adjustment must use the original holiday rate, even
    -- if the calendar has since been cleared or a different type selected.
    body:=replace(body,'if prior.template_key is not null and prior.scheduled_shift=new.scheduled_shift then',
      $s$if tg_op='UPDATE' then prior:=old; end if;
      if prior.id is not null and prior.scheduled_shift=new.scheduled_shift then$s$);
    body:=replace(body,'employee_shift_roster','effective_attendance_roster');
    body:=replace(body,'(a.template_key IS NOT NULL)','(a.id IS NOT NULL)');
    body:=replace(body,'then previous.template_policy#>>''{special_ot,mode}'' end',
      'then coalesce(previous.template_policy#>>''{special_ot,mode}'',''normal'') end');
    body:=replace(body,'policy.shift_templates->r.template_key','coalesce(r.holiday_template,policy.shift_templates->r.template_key)');
    body:=replace(body,'(private.attendance_rules_on(company,work_day)).shift_templates->r.template_key',
      'coalesce(r.holiday_template,(private.attendance_rules_on(company,work_day)).shift_templates->r.template_key)');
    body:=replace(body,'rules.shift_templates -> r.template_key','coalesce(r.holiday_template,rules.shift_templates -> r.template_key)');
    if strpos(body,'r.holiday_template')=0 then raise exception 'Holiday resolution failed for %',relation; end if;
    execute body;
  end loop;
  foreach relation in array array['attendance_punch_pairs','attendance_history','attendance_clock'] loop
    body:=rtrim(pg_get_viewdef(('public.'||relation)::regclass,true),';');
    body:=replace(body,'employee_shift_roster','effective_attendance_roster');
    body:=regexp_replace(body,'([a-z_]+\.shift_templates) -> ([a-z_]+)\.template_key',
      'coalesce(\2.holiday_template,\1 -> \2.template_key)','g');
    if strpos(body,'holiday_template')=0 then raise exception 'Holiday projection failed for %',relation; end if;
    execute format('create or replace view public.%I with (security_invoker=true) as %s',relation,body);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
