begin;

-- Keep immutable versions even after a rehire changes the live profile.
create table private.staff_archive (
  archive_id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  employee_id uuid not null,
  archived_at timestamptz not null default clock_timestamp(),
  archived_by uuid,
  profile jsonb not null
);
create index staff_archive_history on private.staff_archive(company_id,employee_id,archived_at desc);
alter table private.staff_archive enable row level security;
revoke all on private.staff_archive from public,anon,authenticated;

create function private.archive_departing_staff() returns trigger
language plpgsql set search_path='' as $$
begin
  insert into private.staff_archive(company_id,employee_id,archived_by,profile)
    values(old.company_id,old.id,auth.uid(),to_jsonb(old));
  return new;
end $$;
revoke all on function private.archive_departing_staff() from public,anon,authenticated;
create trigger staff_archive_on_departure after update of status on public.employees
  for each row when(old.status='active' and new.status='inactive')
  execute function private.archive_departing_staff();

-- Capture only the employee fields required to reproduce a paysheet.
alter table public.payrolls add column employee_snapshot jsonb;
create function private.capture_paysheet_employee() returns trigger
language plpgsql set search_path='' as $$
begin
  select to_jsonb(s) into strict new.employee_snapshot from (
    select id,employee_no,name,nic,phone,address,epf_no,etf_ref,joined_date,job_role,
      employment_type,shift,pay_model,monthly_rate,daily_rate,ot_rate,monthly_incentive,bank_details,status
    from public.employees where id=new.employee_id and company_id=new.company_id
  ) s;
  return new;
end $$;
revoke all on function private.capture_paysheet_employee() from public,anon,authenticated;
create trigger snapshot_payroll_employee before insert on public.payrolls
  for each row execute function private.capture_paysheet_employee();

do $$
declare t text;
begin
  foreach t in array array['payrolls','payroll_details','payroll_payments','payroll_overtime_claims',
    'payroll_daily_target_claims','payroll_salary_advance_claims','employee_salary_advances','employee_compensation_history']
  loop
    execute format('alter policy erp_read on public.%I using (private.has_company_any_permission(company_id,array[''payroll.read'',''payroll.write'']))',t);
  end loop;
end $$;

-- Only trusted server receipts can authorize a matching post. A retry of
-- an already completed operation still goes through the original idempotency checks.
create table private.payroll_verifications(
  id uuid primary key default gen_random_uuid(),
  actor uuid not null, company_id uuid not null, draft jsonb not null, totals jsonb not null,
  expires_at timestamptz not null default (clock_timestamp()+interval '15 minutes')
);
alter table private.payroll_verifications enable row level security;
revoke all on private.payroll_verifications from public,anon,authenticated;
create index payroll_verification_actor on private.payroll_verifications(company_id,actor,expires_at);
create index payroll_verification_expiry on private.payroll_verifications(expires_at);
alter function private.erp_execute_before_company_scope(text,jsonb,text) rename to execute_before_staff_verification;
create function private.erp_execute_before_company_scope(p_operation text,p_payload jsonb,p_idempotency_key text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  actor_id uuid:=auth.uid();
  company uuid:=private.current_company_id();
  payroll_draft jsonb;
  expected jsonb;
  result jsonb;
  ticket uuid;
begin
  if p_operation not in ('payroll.preview','payroll.post','payroll.replace') then
    return private.execute_before_staff_verification(p_operation,p_payload,p_idempotency_key);
  end if;
  perform private.assert_permission('payroll.write');
  if exists(select from public.idempotency_keys k where k.actor_user_id=actor_id
    and k.idempotency_key=p_idempotency_key and k.expires_at>clock_timestamp() for update) then
    return private.execute_before_staff_verification(p_operation,p_payload,p_idempotency_key);
  end if;
  delete from private.payroll_verifications where expires_at<=clock_timestamp();
  if p_operation='payroll.preview' then
    result:=private.execute_before_staff_verification(p_operation,p_payload,p_idempotency_key);
    insert into private.payroll_verifications(actor,company_id,draft,totals)
      values(actor_id,company,p_payload-'expected_totals',result->'totals');
    return result;
  end if;
  if p_operation='payroll.replace' then
    payroll_draft:=((p_payload->'replacement')-'expected_totals')||jsonb_build_object('company_id',company,'replace_id',p_payload#>>'{target,id}');
    expected:=p_payload#>'{replacement,expected_totals}';
  else
    payroll_draft:=p_payload-'expected_totals';
    expected:=p_payload->'expected_totals';
    if payroll_draft ? 'replace_id' then raise exception 'Invalid replacement target'; end if;
  end if;
  select id into ticket from private.payroll_verifications where actor=actor_id and company_id=company
    and draft=payroll_draft and totals=expected and expires_at>clock_timestamp()
    order by expires_at desc limit 1 for update;
  if ticket is null then
    raise exception using errcode='23505',message='Payroll verification is missing or expired. Verify the current amounts again.';
  end if;
  delete from private.payroll_verifications where id=ticket;
  return private.execute_before_staff_verification(p_operation,p_payload,p_idempotency_key);
end $$;
revoke all on function private.erp_execute_before_company_scope(text,jsonb,text),private.execute_before_staff_verification(text,jsonb,text) from public,anon,authenticated;
notify pgrst, 'reload schema';
commit;
