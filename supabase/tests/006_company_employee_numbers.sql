-- Read-only production check after the company employee number migration.
select
  exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'public.employees'::pg_catalog.regclass
      and tgname = 'employees_company_number' and not tgisinternal
  ) as trigger_present,
  not exists (
    select 1 from public.employees e
    join public.companies c on c.id = e.company_id
    where c.code in ('CK', 'AR')
      and e.employee_no !~ ('^' || c.code || '-EMP-[0-9]+$')
  ) as all_numbers_match_company,
  not exists (
    select 1 from public.employees e
    join public.companies c on c.id = e.company_id
    where (c.code = 'CK' and e.employee_no like 'AR-EMP-%')
       or (c.code = 'AR' and e.employee_no like 'CK-EMP-%')
  ) as no_cross_company_prefixes;
