-- Verify the existing journal-backed daily wage and payroll claim operations.
begin;
do $$
declare
  actor uuid := gen_random_uuid();
  worker uuid := gen_random_uuid();
  company uuid;
  work_day date := current_date;
  wage jsonb;
  preview jsonb;
  payload jsonb;
  posted jsonb;
  blocked boolean := false;
begin
  select id into company from public.companies where code='CK';
  insert into auth.users(id,email,raw_user_meta_data) values(actor,'casual-test-'||actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin)
    values(actor,'Casual wage test',true,true) on conflict(user_id) do update set is_active=true,is_super_admin=true;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary) values(company,actor,true,true)
    on conflict(company_id,user_id) do update set is_active=true;
  insert into public.company_user_roles(company_id,user_id,role_id)
    select company,actor,id from public.roles where code='admin' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.current_company_id',company::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);
  insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,pay_model,daily_rate,employment_type,shift)
    values(worker,company,'TEST-'||left(worker::text,8),'Test casual worker',work_day,work_day,'daily',2500,'Casual','Day');
  payload := jsonb_build_object('company_id',company,'employee_id',worker,'work_date',work_day,'work_units',0.5,'daily_rate',2500);
  wage := public.erp_execute('daily_work.upsert',payload,'casual-wage-'||worker);
  if not exists(select 1 from public.employee_open_earnings where source_id=(wage->>'id')::uuid and amount=1250) then
    raise exception 'Half-day accrued wage is missing';
  end if;
  begin
    perform public.erp_execute('daily_work.upsert',payload,'casual-duplicate-'||worker);
  exception when unique_violation then blocked := true;
  end;
  if not blocked then raise exception 'Duplicate daily wage was accepted'; end if;
  perform public.erp_execute('salary_advance.upsert',jsonb_build_object('company_id',company,'employee_id',worker,
    'advance_date',work_day,'amount',250),'casual-advance-'||worker);
  payload := jsonb_build_object('company_id',company,'employee_id',worker,'salary_month',to_char(work_day,'YYYY-MM'),
    'payroll_date',work_day,'status','payable','daily_work_ids',jsonb_build_array(wage->>'id'),'earnings','[]'::jsonb);
  begin
    perform public.erp_execute('payroll.post',payload||'{"expected_totals":{"gross":1250,"deductions":250,"contributions":0,"net":1000}}'::jsonb,'no-preview-'||worker);
    raise exception 'A guessed total was accepted without verification';
  exception when unique_violation then
    if sqlerrm not like 'Payroll verification%' then raise; end if;
  end;
  preview := public.erp_execute('payroll.preview',payload,'casual-preview-'||worker);
  if (preview#>>'{totals,net}')::numeric <> 1000 then raise exception 'Unexpected payroll preview %',preview; end if;
  posted := public.erp_execute('payroll.post',payload||jsonb_build_object('expected_totals',preview->'totals'),'casual-post-'||worker);
  if not exists(select 1 from public.payrolls where id=(posted->>'id')::uuid and net_pay=1000) then
    raise exception 'Claimed wage was not included in payroll';
  end if;
  perform public.erp_execute('payroll_payment.post',jsonb_build_object('company_id',company,'payroll_id',posted->>'id',
    'payment_date',work_day,'amount',400,'method','cash'),'casual-payment-'||worker);
  if not exists(select 1 from public.payrolls where id=(posted->>'id')::uuid and balance_due=600) then
    raise exception 'Partial settlement did not update balance';
  end if;
  blocked := false;
  begin
    perform public.erp_execute('daily_work.reverse',jsonb_build_object('company_id',company,'id',wage->>'id',
      'reason','Test claimed wage protection'),'casual-reverse-claimed-'||worker);
  exception when raise_exception then blocked := true;
  end;
  if not blocked then raise exception 'Claimed wage could be reversed'; end if;
  if exists(select 1 from public.employee_open_earnings where source_id=(wage->>'id')::uuid) then
    raise exception 'Claimed wage remained open';
  end if;
  perform public.erp_execute('employee.delete',jsonb_build_object('company_id',company,'id',worker),'archive-test-'||worker);
  if not exists(select from private.staff_archive where company_id=company and employee_id=worker and archived_by=actor and profile->>'status'='active')
    or not exists(select from public.employees where id=worker and status='inactive')
    or not exists(select from public.payrolls where employee_id=worker and employee_snapshot->>'name'='Test casual worker') then
    raise exception 'Archiving failed to preserve the original profile and paysheet';
  end if;
end $$;
rollback;
