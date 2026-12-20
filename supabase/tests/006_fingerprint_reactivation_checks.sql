-- Transactional lifecycle regression test. No fixture or device configuration is retained.
begin;
do $$
declare
  person public.employees%rowtype;
  selected text;
  job_id uuid;
  first_job uuid;
  test_company uuid;
  test_employee uuid:=gen_random_uuid();
begin
  select id into strict test_company from public.companies where code='CK';
  perform set_config('app.current_company_id',test_company::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);
  selected:='TEST-LIFECYCLE-'||test_employee::text;
  insert into public.attendance_devices(id) values(selected);
  insert into public.shared_fingerprint_configuration(singleton,device_id,auto_sync)
    values(true,selected,true) on conflict(singleton) do update set device_id=excluded.device_id,auto_sync=true;
  insert into public.employees(id,company_id,employee_no,name,joined_date,monthly_rate)
    values(test_employee,test_company,'TEST-'||left(test_employee::text,8),'Lifecycle test',current_date-10,50000)
    returning * into person;
  select private.enqueue_fingerprint_employee(person.company_id,person.id,selected) into first_job;
  if first_job is null then raise exception 'Job not queued'; end if;
  update public.fingerprint_sync_jobs set status='verified',write_started=true,profile_name='Previous profile'
    where id=first_job;
  select private.enqueue_fingerprint_employee(person.company_id,person.id,selected) into job_id;
  if job_id is distinct from first_job or not exists(select 1 from public.fingerprint_sync_jobs where id=job_id and status='queued' and profile_name<>'Previous profile') then
    raise exception 'Verified job was not requeued with current name';
  end if;
  update public.fingerprint_sync_jobs set status='verified' where id=job_id;
  update public.employees set status='inactive',left_date=current_date where id=person.id;
  if not exists(select 1 from public.fingerprint_sync_jobs where id=job_id and status='verified') then
    raise exception 'Inactive employee was unexpectedly queued';
  end if;
  update public.employees set status='active',left_date=null where id=person.id;
  if not exists(select 1 from public.fingerprint_sync_jobs where id=job_id and status='queued') then
    raise exception 'Reactivated employee was not queued';
  end if;
  update public.shared_fingerprint_configuration set auto_sync=false;
  update public.fingerprint_sync_jobs set status='verified' where id=job_id;
  update public.employees set status='inactive',left_date=current_date where id=person.id;
  update public.employees set status='active',left_date=null where id=person.id;
  if not exists(select 1 from public.fingerprint_sync_jobs where id=job_id and status='verified') then
    raise exception 'Auto-sync disabled but job queued';
  end if;
  raise notice 'Reactivation and verified retry checks passed';
end;
$$;
rollback;
