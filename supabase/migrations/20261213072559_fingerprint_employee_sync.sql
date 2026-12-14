begin;

create table public.fingerprint_sync_settings (
  company_id uuid primary key references public.companies(id),
  device_id text not null references public.attendance_devices(id),
  auto_sync boolean not null default false
);

create table public.fingerprint_sync_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  employee_id uuid not null references public.employees(id),
  device_id text not null references public.attendance_devices(id),
  profile_name text not null,
  device_user_id integer check (device_user_id between 1 and 1000),
  status text not null default 'queued' check (status in ('queued','checking','creating','verified','failed')),
  detail text,
  lease_id uuid,
  lease_until timestamptz,
  write_started boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique(device_id,employee_id),
  unique(device_id,device_user_id)
);
create index fingerprint_queue on public.fingerprint_sync_jobs(device_id,status,created_at);
create index fingerprint_company_jobs on public.fingerprint_sync_jobs(company_id,employee_id);
create index fingerprint_settings_device on public.fingerprint_sync_settings(device_id);

alter table public.fingerprint_sync_jobs enable row level security;
alter table public.fingerprint_sync_settings enable row level security;
revoke all on public.fingerprint_sync_jobs, public.fingerprint_sync_settings from public, anon, authenticated;
grant select (id,company_id,employee_id,device_id,profile_name,device_user_id,status,detail,updated_at)
  on public.fingerprint_sync_jobs to authenticated;
grant select on public.fingerprint_sync_settings to authenticated;
create policy fingerprint_jobs_read on public.fingerprint_sync_jobs for select to authenticated
  using (private.has_company_any_permission(company_id,array['employees.read','employees.write']));
create policy fingerprint_settings_read on public.fingerprint_sync_settings for select to authenticated
  using (private.has_company_any_permission(company_id,array['employees.read','employees.write']));

create function private.enqueue_fingerprint_employee(p_company uuid,p_employee uuid,p_device text)
returns uuid language plpgsql set search_path='' as $$
declare
  queued uuid;
begin
  insert into public.fingerprint_sync_jobs(company_id,employee_id,device_id,profile_name)
  select p_company,e.id,p_device,left(btrim(regexp_replace(e.name,'[[:cntrl:][:space:]]+',' ','g')),64)
  from public.employees e where e.company_id=p_company and e.id=p_employee and e.status='active'
  on conflict (device_id,employee_id) do update set
    profile_name = case when fingerprint_sync_jobs.write_started then fingerprint_sync_jobs.profile_name
      else excluded.profile_name end,
    status='queued',detail=null,lease_id=null,lease_until=null,updated_at=clock_timestamp()
  where fingerprint_sync_jobs.status='failed'
  returning id into queued;
  if queued is null then
    select j.id into queued from public.fingerprint_sync_jobs j
    where j.device_id=p_device and j.employee_id=p_employee and j.company_id=p_company;
  end if;
  return queued;
end;
$$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_operation_before_fingerprint_sync;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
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
    delete from public.fingerprint_sync_settings where company_id=company;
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
    selected_device := p_payload->>'device_id';
    if not exists (select 1 from public.attendance_devices d where d.id=selected_device and d.secret_hash is not null) then
      raise exception using errcode='22023',message='Register an active collector before configuring employee sync';
    end if;
    insert into public.fingerprint_sync_settings(company_id,device_id,auto_sync)
    values(company,selected_device,coalesce((p_payload->>'auto_sync')::boolean,false))
    on conflict(company_id) do update set device_id=excluded.device_id,auto_sync=excluded.auto_sync;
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

create function public.erp_fingerprint_sync(p_device text,p_secret_hash text,p_action text,p_data jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  job public.fingerprint_sync_jobs%rowtype;
  existing_id integer;
  candidate integer;
  occupied integer[];
  low_id integer;
  high_id integer;
  company_code text;
  present_on_device boolean;
  verified_at timestamptz;
begin
  perform 1 from public.attendance_devices d where d.id=p_device and d.secret_hash=p_secret_hash for update;
  if not found then raise exception using errcode='42501',message='Invalid fingerprint collector credentials'; end if;

  if p_action='claim' then
    if exists (select 1 from public.fingerprint_sync_jobs j where j.device_id=p_device
      and j.status in ('checking','creating') and j.lease_until>clock_timestamp()) then
      return '{}'::jsonb;
    end if;
    select j.* into job from public.fingerprint_sync_jobs j
    join public.fingerprint_sync_settings s on s.company_id=j.company_id and s.device_id=j.device_id
    join public.employees e on e.id=j.employee_id and e.company_id=j.company_id and e.status='active'
    where j.device_id=p_device and (j.status='queued' or (j.status in ('checking','creating') and j.lease_until<=clock_timestamp()))
    order by j.created_at,j.id limit 1 for update of j;
    if not found then return '{}'::jsonb; end if;
    update public.fingerprint_sync_jobs j set status='checking',lease_id=gen_random_uuid(),
      lease_until=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp()
    where j.id=job.id returning j.* into job;
    return jsonb_build_object('id',job.id,'lease_id',job.lease_id,'name',job.profile_name);
  end if;

  select j.* into job from public.fingerprint_sync_jobs j where j.id=(p_data->>'id')::uuid
    and j.lease_id=(p_data->>'lease_id')::uuid and j.device_id=p_device for update;
  if not found or job.lease_until<=clock_timestamp() or job.status not in ('checking','creating') then
    raise exception using errcode='23505',message='Fingerprint sync job expired or was already completed';
  end if;

  if p_action='fail' then
    update public.fingerprint_sync_jobs set status='failed',
      detail=left(coalesce(p_data->>'detail','Device did not verify the profile'),300),updated_at=clock_timestamp()
    where id=job.id;
    return jsonb_build_object('ok',true);
  end if;

  perform 1 from public.fingerprint_sync_settings s
  join public.employees e on e.company_id=s.company_id and e.id=job.employee_id and e.status='active'
  where s.company_id=job.company_id and s.device_id=p_device;
  if not found then raise exception using errcode='23505',message='Employee or fingerprint machine assignment changed'; end if;
  select device_user_id into existing_id from public.attendance_assignments
  where device_id=p_device and employee_id=job.employee_id and company_id=job.company_id and ends_at is null;

  if p_action='prepare' then
    if jsonb_typeof(p_data->'occupied') is distinct from 'array' or jsonb_array_length(p_data->'occupied')>5000 then
      raise exception using errcode='22023',message='A verified terminal inventory is required';
    end if;
    occupied := ARRAY(select value::integer from jsonb_array_elements_text(p_data->'occupied'));
    select code into company_code from public.companies where id=job.company_id;
    if company_code not in ('CK','AR') then raise exception using errcode='22023',message='No terminal ID range for this company'; end if;
    low_id := case when company_code='CK' then 1 else 501 end;
    high_id := low_id+499;
    -- A known assignment wins. A reserved ID that might have been written is
    -- verified on the terminal before any further create attempt.
    candidate := coalesce(existing_id,job.device_user_id);
    if candidate is null or (candidate=any(occupied) and existing_id is null and not job.write_started) then
      select n into candidate from generate_series(low_id,high_id) n
      where n<>all(occupied)
        and not exists (select 1 from public.attendance_assignments a where a.device_id=p_device and a.device_user_id=n and a.ends_at is null)
        and not exists (select 1 from public.fingerprint_sync_jobs j where j.device_id=p_device and j.id<>job.id and j.device_user_id=n)
      order by n limit 1;
    end if;
    if candidate is null or candidate not between low_id and high_id then
      raise exception using errcode='22023',message='No available fingerprint user IDs in this company range';
    end if;
    present_on_device := candidate=any(occupied);
    update public.fingerprint_sync_jobs set device_user_id=candidate,status='creating',
      write_started=write_started or not present_on_device,updated_at=clock_timestamp() where id=job.id;
    return jsonb_build_object('device_user_id',candidate,'create',not present_on_device,
      'already_linked',present_on_device and existing_id is not null);
  end if;

  if p_action<>'verify' or job.status<>'creating' or job.device_user_id is null
      or (p_data->>'device_user_id')::int is distinct from job.device_user_id then
    raise exception using errcode='22023',message='Fingerprint user verification does not match the reservation';
  end if;
  if existing_id is not null and existing_id<>job.device_user_id then
    raise exception using errcode='23505',message='Fingerprint assignment changed during verification';
  end if;
  if existing_id is null then
    verified_at := clock_timestamp();
    insert into public.attendance_assignments(company_id,employee_id,device_id,device_user_id,starts_at)
    values(job.company_id,job.employee_id,p_device,job.device_user_id,verified_at);
  end if;
  update public.fingerprint_sync_jobs set status='verified',
    detail=case when existing_id is null then 'User profile verified. Enroll the fingerprint at the machine.'
      else 'Assigned ID verified on the machine.' end,
    updated_at=clock_timestamp() where id=job.id;
  return jsonb_build_object('ok',true);
end;
$$;

revoke all on function private.enqueue_fingerprint_employee(uuid,uuid,text),
  private.perform_operation_v2(text,jsonb,uuid),private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)
  from public,anon,authenticated,service_role;
revoke all on function public.erp_fingerprint_sync(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.erp_fingerprint_sync(text,text,text,jsonb) to service_role;
grant select on public.fingerprint_sync_settings to service_role;
grant select,update on public.fingerprint_sync_jobs to service_role;
grant insert on public.attendance_assignments to service_role;
notify pgrst, 'reload schema';
commit;
