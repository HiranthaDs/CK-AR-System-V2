begin;

-- Preserve the installed trigger condition. Production numbers every insert,
-- while older installations only number CKP placeholders.
create or replace function private.assign_company_employee_number() returns trigger
  language plpgsql set search_path='' as $function$
declare
  company_code text;
  prefix text;
  first_no integer;
  last_no integer;
  next_no numeric;
begin
  select upper(code) into strict company_code from public.companies where id=new.company_id;
  if company_code is null or company_code not in ('CK','AR') then
    raise exception using errcode='22023', message='Employee company must be CK or AR';
  end if;
  prefix := company_code || '-EMP-';
  first_no := case when company_code='AR' then 501 else 1 end;
  last_no := case when company_code='AR' then 1000 else 500 end;

  perform pg_advisory_xact_lock(hashtextextended('employee-number:'||new.company_id::text,0));
  select coalesce(max(n)+1,first_no) into next_no
  from (
    select substring(substr(e.employee_no,length(prefix)+1) from '^[0-9]+$')::numeric as n
    from public.employees e
    where e.company_id=new.company_id and starts_with(e.employee_no,prefix)
  ) numbers
  where n between first_no and last_no;

  if next_no > last_no then
    raise exception using errcode='22023', message='Employee number limit reached for '||company_code;
  end if;
  new.employee_no := prefix || lpad(next_no::text,greatest(3,length(next_no::text)),'0');
  return new;
end;
$function$;

revoke all on function private.assign_company_employee_number() from public,anon,authenticated;

commit;
