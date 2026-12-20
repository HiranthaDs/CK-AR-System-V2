begin;

-- A manual sync can recheck a verified profile, including a profile that was
-- removed from the device while the ERP employee was inactive.
create or replace function private.enqueue_fingerprint_employee(p_company uuid,p_employee uuid,p_device text)
returns uuid language plpgsql set search_path='' as $$
declare
  queued uuid;
begin
  insert into public.fingerprint_sync_jobs(company_id,employee_id,device_id,profile_name,priority_at)
  select p_company,e.id,p_device,left(btrim(regexp_replace(e.name,'[[:cntrl:][:space:]]+',' ','g')),64),clock_timestamp()
  from public.employees e where e.company_id=p_company and e.id=p_employee and e.status='active'
  on conflict (device_id,employee_id) do update set
    profile_name=case when fingerprint_sync_jobs.write_started and fingerprint_sync_jobs.status<>'verified'
      then fingerprint_sync_jobs.profile_name else excluded.profile_name end,
    priority_at=clock_timestamp(),status='queued',detail=null,lease_id=null,lease_until=null,updated_at=clock_timestamp()
  where fingerprint_sync_jobs.company_id=excluded.company_id
    and fingerprint_sync_jobs.status in ('failed','queued','verified')
  returning id into queued;
  if queued is null then
    select j.id into queued from public.fingerprint_sync_jobs j
    where j.device_id=p_device and j.employee_id=p_employee and j.company_id=p_company;
  end if;
  return queued;
end;
$$;

-- Queue restored staff in the same transaction as the employee status change.
-- Keep existing UID assignments and the complete attendance/payroll history.
create function private.queue_reactivated_fingerprint_employee()
returns trigger language plpgsql set search_path='' as $$
declare
  selected_device text;
begin
  select s.device_id into selected_device
  from public.fingerprint_sync_settings s
  where s.company_id=new.company_id and s.auto_sync;
  if selected_device is not null then
    perform private.enqueue_fingerprint_employee(new.company_id,new.id,selected_device);
  end if;
  return new;
end;
$$;

create trigger queue_reactivated_fingerprint_employee
after update of status on public.employees
for each row when (old.status='inactive' and new.status='active')
execute function private.queue_reactivated_fingerprint_employee();

revoke all on function private.queue_reactivated_fingerprint_employee() from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
