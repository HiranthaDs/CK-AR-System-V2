begin;

lock table public.fingerprint_sync_settings in access exclusive mode;
do $$
begin
  if (select count(distinct (device_id, auto_sync)) from public.fingerprint_sync_settings) > 1 then
    raise exception 'Fingerprint settings differ between companies; reconcile them before migrating';
  end if;
end;
$$;

create table public.shared_fingerprint_configuration (
  singleton boolean primary key default true check (singleton),
  device_id text not null references public.attendance_devices(id),
  auto_sync boolean not null default false
);

insert into public.shared_fingerprint_configuration(device_id, auto_sync)
select distinct device_id, auto_sync from public.fingerprint_sync_settings;

alter table public.shared_fingerprint_configuration enable row level security;
revoke all on public.shared_fingerprint_configuration from public, anon, authenticated;
grant select on public.shared_fingerprint_configuration to authenticated, service_role;
create policy shared_fingerprint_configuration_read on public.shared_fingerprint_configuration
for select to authenticated using (
  exists (
    select 1 from public.companies c
    where c.code in ('CK','AR')
      and private.has_company_any_permission(c.id,array['employees.read','employees.write'])
  )
);

drop table public.fingerprint_sync_settings;

-- Preserve company-scoped reads for the API and collector.
grant execute on function private.has_company_any_permission(uuid,text[]) to service_role;
create view public.fingerprint_sync_settings with (security_invoker=true) as
select c.id as company_id, s.device_id, s.auto_sync
from public.shared_fingerprint_configuration s
cross join public.companies c
where c.code in ('CK','AR')
  and case when current_user = 'authenticated' then
    private.has_company_any_permission(c.id,array['employees.read','employees.write'])
  else true end;

revoke all on public.fingerprint_sync_settings from public, anon, authenticated;
grant select on public.fingerprint_sync_settings to authenticated, service_role;

create or replace function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  company uuid := private.current_company_id();
  selected_device text;
  employee uuid;
  job uuid;
  result jsonb;
begin
  if p_operation not in ('fingerprint.settings','fingerprint.queue','employee.upsert','attendance.assign','system.purge_business_data') then
    return private.perform_operation_before_fingerprint_sync(p_operation,p_payload,p_actor);
  end if;
  if p_actor is null or p_actor is distinct from (select auth.uid()) or company is null
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Fingerprint sync requires an authenticated company operation';
  end if;
  if p_operation = 'system.purge_business_data' then
    delete from public.fingerprint_sync_jobs where company_id=company;
  elsif p_operation = 'attendance.assign' then
    perform private.assert_permission('system.admin');
    perform 1 from public.attendance_devices d where d.id=p_payload->>'device_id' for update;
    if exists (select 1 from public.fingerprint_sync_jobs j where j.device_id=p_payload->>'device_id'
        and ((j.status in ('checking','creating') and j.employee_id=(p_payload->>'employee_id')::uuid)
          or (j.employee_id<>(p_payload->>'employee_id')::uuid and j.device_user_id=(p_payload->>'device_user_id')::int))) then
      raise exception using errcode='23505',message='The fingerprint ID or employee has an active machine reservation';
    end if;
  elsif p_operation = 'fingerprint.settings' then
    perform private.assert_permission('system.admin');
    if not private.is_group_super_admin() then
      raise exception using errcode='42501',message='Shared fingerprint setup requires a group administrator';
    end if;
    selected_device := p_payload->>'device_id';
    if not exists (select 1 from public.attendance_devices d where d.id=selected_device and d.secret_hash is not null) then
      raise exception using errcode='22023',message='Register an active collector before configuring employee sync';
    end if;
    insert into public.shared_fingerprint_configuration(singleton,device_id,auto_sync)
    values(true,selected_device,coalesce((p_payload->>'auto_sync')::boolean,false))
    on conflict(singleton) do update set device_id=excluded.device_id,auto_sync=excluded.auto_sync;
    return jsonb_build_object('ok',true,'id',company);
  elsif p_operation = 'fingerprint.queue' then
    perform private.assert_permission('employees.write');
    select s.device_id into selected_device from public.fingerprint_sync_settings s where s.company_id=company;
    if selected_device is null then
      raise exception using errcode='22023',message='Select the fingerprint machine in Staff & payroll → Attendance → Setup';
    end if;
    employee := (p_payload->>'employee_id')::uuid;
    if not exists(select 1 from public.employees e where e.id=employee and e.company_id=company and e.status='active') then
      raise exception using errcode='22023',message='Active employee is unavailable';
    end if;
    job := private.enqueue_fingerprint_employee(company,employee,selected_device);
    return jsonb_build_object('ok',true,'id',job);
  end if;

  result := private.perform_operation_before_fingerprint_sync(p_operation,p_payload,p_actor);
  if p_operation = 'employee.upsert' and p_payload->>'id' is null then
    select s.device_id into selected_device from public.fingerprint_sync_settings s
    where s.company_id=company and s.auto_sync;
    if selected_device is not null then
      perform private.enqueue_fingerprint_employee(company,(result->>'id')::uuid,selected_device);
    end if;
  end if;
  return result;
end;
$$;

notify pgrst, 'reload schema';
commit;
