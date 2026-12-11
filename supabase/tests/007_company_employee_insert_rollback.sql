-- Tests the insert trigger in both company contexts without retaining rows.
do $checks$
declare
  v_company record;
  v_number text;
begin
  perform pg_catalog.set_config('app.erp_rpc_guard', 'enabled', true);
  for v_company in
    select id, code from public.companies where code in ('CK', 'AR')
  loop
    perform pg_catalog.set_config('app.current_company_id', v_company.id::text, true);
    begin
      insert into public.employees (employee_no, company_id, name, joined_date)
      values ('IGNORED-BY-TRIGGER', v_company.id, 'Employee numbering transaction check', current_date)
      returning employee_no into v_number;
      raise exception 'rollback employee numbering test';
    exception when others then
      if sqlerrm <> 'rollback employee numbering test' then
        raise;
      end if;
    end;
    if v_number !~ ('^' || v_company.code || '-EMP-[0-9]+$') then
      raise exception 'Wrong employee number for %: %', v_company.code, v_number;
    end if;
  end loop;
end;
$checks$;
