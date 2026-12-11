-- Employee numbers belong to the legal company, including older CKP numbers.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';
set local app.erp_rpc_guard = 'enabled';

do $backfill$
declare
  v_company record;
begin
  for v_company in
    select id, code from public.companies where code in ('CK', 'AR')
  loop
    perform pg_catalog.set_config('app.current_company_id', v_company.id::text, true);
    update public.employees e
    set employee_no = v_company.code || '-EMP-' ||
      pg_catalog.substring(e.employee_no, '^CKP ([0-9]+)$')
    where e.company_id = v_company.id
      and e.employee_no ~ '^CKP [0-9]+$';
  end loop;
  perform pg_catalog.set_config('app.current_company_id', '', true);
end;
$backfill$;

create function private.assign_company_employee_number()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_code text;
  v_prefix text;
  v_next bigint;
begin
  select code into v_code from public.companies where id = new.company_id;
  if v_code not in ('CK', 'AR') or v_code is null then
    raise exception using errcode = '22023', message = 'Employee company must be CK or AR';
  end if;
  v_prefix := v_code || '-EMP-';
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('employee-number:' || new.company_id::text, 0)
  );
  select coalesce(pg_catalog.max(pg_catalog.substring(e.employee_no,
    '^' || v_prefix || '([0-9]+)$')::bigint), 0) + 1
    into v_next
  from public.employees e
  where e.company_id = new.company_id and e.employee_no like v_prefix || '%';
  new.employee_no := v_prefix || pg_catalog.lpad(v_next::text, 3, '0');
  return new;
end;
$function$;

create trigger employees_company_number
before insert on public.employees
for each row execute function private.assign_company_employee_number();

-- The prior dispatcher generates CKP numbers. The insert trigger owns the
-- final value; this wrapper returns the actual saved number to the client.
alter function private.perform_operation_v2(text, jsonb, uuid)
  rename to perform_operation_before_company_numbers;

create function private.perform_operation_v2(
  p_operation text, p_payload jsonb, p_actor uuid
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
declare
  v_result jsonb;
  v_employee_no text;
begin
  v_result := private.perform_operation_before_company_numbers(p_operation, p_payload, p_actor);
  if p_operation = 'employee.upsert' then
    select e.employee_no into v_employee_no
    from public.employees e
    where e.id = (v_result ->> 'id')::uuid
      and e.company_id = private.current_company_id();
    if v_employee_no is null then
      raise exception using errcode = 'P0001', message = 'Saved employee not found in company';
    end if;
    return v_result || pg_catalog.jsonb_build_object('reference_no', v_employee_no);
  end if;
  return v_result;
end;
$function$;

revoke all on function private.assign_company_employee_number() from public, anon, authenticated;
revoke all on function private.perform_operation_before_company_numbers(text, jsonb, uuid)
  from public, anon, authenticated;
revoke all on function private.perform_operation_v2(text, jsonb, uuid)
  from public, anon, authenticated;
commit;
