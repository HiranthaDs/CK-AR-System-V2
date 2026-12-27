begin;
-- Production already assigns company numbers on insert. Install the equivalent
-- for older databases where employee.upsert still generates a global CKP ID.
-- Existing employees and explicitly imported non-CKP identifiers are untouched.
do $migration$
begin
  if exists (select from pg_trigger where tgrelid='public.employees'::regclass
      and tgname='employees_company_number') then
    return;
  end if;

  create function private.assign_company_employee_number() returns trigger
    language plpgsql set search_path='' as $function$
  declare
    prefix text;
    next_number text;
  begin
    select upper(code)||'-EMP-' into strict prefix from public.companies where id=new.company_id;
    perform pg_advisory_xact_lock(hashtextextended('employee-number:'||new.company_id::text,0));
    select (coalesce(max(substring(e.employee_no from length(prefix)+1)::bigint),0)+1)::text
      into next_number from public.employees e
      where e.company_id=new.company_id and starts_with(e.employee_no,prefix)
        and substring(e.employee_no from length(prefix)+1) ~ '^[0-9]+$';
    new.employee_no:=prefix||lpad(next_number,greatest(3,length(next_number)),'0');
    return new;
  end;
  $function$;
  revoke all on function private.assign_company_employee_number() from public,anon,authenticated;
  create trigger employees_company_number before insert on public.employees
    for each row when (new.employee_no ~ '^CKP [0-9]+$')
    execute function private.assign_company_employee_number();
end
$migration$;
commit;
