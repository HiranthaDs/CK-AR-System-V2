-- Verify the existing journal-backed daily wage and payroll claim operations.
begin;
do $$
declare
  actor uuid := gen_random_uuid();
  expected_balance integer;
  settlement uuid;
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
  -- Also exercise manual piecework plus discretionary lines in a subtransaction.
  declare
    piece uuid;
    draft jsonb;
    receipt jsonb;
  begin
    receipt:=public.erp_execute('daily_work.upsert',payload||'{"manual_piecework":[{"task":"Packing","quantity_kg":10,"rate_per_kg":25}]}',
      'with-piece-'||worker);
    select id into strict piece from daily_work_piecework where daily_work_id=(receipt->>'id')::uuid;
    draft:=jsonb_build_object('company_id',company,'employee_id',worker,'salary_month',to_char(work_day,'YYYY-MM'),
      'payroll_date',work_day,'status','payable','daily_work_ids',jsonb_build_array(receipt->>'id'),
      'manual_piecework_ids',jsonb_build_array(piece),
      'earnings','[{"type":"allowance","description":"Travel","quantity":1,"rate":150,"amount":150,"account_code":"WAGES_EXPENSE"}]'::jsonb,
      'deductions','[{"type":"other","description":"Club","amount":50,"account_code":"PAYROLL_DEDUCTIONS_PAYABLE"}]'::jsonb);
    for attempt in 1..2 loop
      preview:=public.erp_execute('payroll.preview',draft,'piece-preview-'||worker||attempt);
      if (preview#>>'{totals,net}')::numeric is distinct from 1600 then raise exception 'Expected 1250 + 250 + 150 - 50, got %',preview; end if;
      receipt:=public.erp_execute('payroll.post',draft||jsonb_build_object('expected_totals',preview->'totals'),'piece-post-'||worker||attempt);
      if (select count(*) from payroll_details where source_manual_piecework_id=piece and is_active)<>1
        then raise exception 'Expected one piecework claim'; end if;
      if attempt=1 then
        perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',receipt->>'id',
          'reason','Verify manual piecework release'),'undo-piece-'||worker);
        if not exists(select from employee_open_earnings where source_id=piece and amount=250)
          then raise exception 'Manual piecework remained claimed'; end if;
      end if;
    end loop;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null;
  end;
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
  perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id',
    'reason','Test unpaid reversal'),'reverse-unpaid-'||worker);
  if not exists(select from public.employee_open_earnings where source_id=(wage->>'id')::uuid and amount=1250)
    or exists(select from payroll_salary_advance_claims where payroll_id=(posted->>'id')::uuid and is_active)
    then raise exception 'Wage or advance remained claimed'; end if;
  preview:=public.erp_execute('payroll.preview',payload,'verify-again-'||worker);
  if (preview#>>'{totals,net}')::numeric is distinct from 1000 then raise exception 'Replacement net incorrect'; end if;
  posted:=public.erp_execute('payroll.post',payload||jsonb_build_object('expected_totals',preview->'totals'),'repost-'||worker);
  perform public.erp_execute('payroll_payment.post',jsonb_build_object('company_id',company,'payroll_id',posted->>'id',
    'payment_date',work_day,'amount',400,'method','cash'),'casual-payment-'||worker);
  if not exists(select 1 from public.payrolls where id=(posted->>'id')::uuid and balance_due=600) then
    raise exception 'Partial settlement did not update balance';
  end if;
  foreach expected_balance in array array[600,0] loop
    if expected_balance=0 then
      perform public.erp_execute('payroll_payment.post',jsonb_build_object('company_id',company,'payroll_id',posted->>'id',
        'payment_date',work_day,'amount',600,'method','cash'),'settle-'||worker);
    end if;
    begin
      perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id',
        'reason','Must reconcile first'),'blocked-'||worker||expected_balance);
      raise exception 'Paid reversal accepted';
    exception when unique_violation then if sqlerrm not like 'Reconcile posted payroll%' then raise; end if; end;
    if not exists(select from payrolls where id=(posted->>'id')::uuid and balance_due=expected_balance and status='posted')
      then raise exception 'Settlement changed'; end if;
  end loop;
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
  for settlement in select id from payroll_payments where payroll_id=(posted->>'id')::uuid and status='posted' loop
    perform public.erp_execute('payroll_payment.reverse',jsonb_build_object('company_id',company,'id',settlement,
      'reason','Separate reconciliation test'),'reconcile-'||settlement);
    if not exists(select from payroll_payments where id=settlement and status='reversed' and reversal_journal_entry_id is not null)
      then raise exception 'Missing payment reversal journal'; end if;
  end loop;
  perform public.erp_execute('payroll.reverse',jsonb_build_object('company_id',company,'id',posted->>'id',
    'reason','Reconciled test'),'reconciled-'||worker);
  if not exists(select from payrolls where id=(posted->>'id')::uuid and status='reversed' and paid_amount=0)
    then raise exception 'Reconciled payroll reversal failed'; end if;
  perform public.erp_execute('employee.delete',jsonb_build_object('company_id',company,'id',worker),'archive-test-'||worker);
  if not exists(select from private.staff_archive where company_id=company and employee_id=worker and archived_by=actor and profile->>'status'='active')
    or not exists(select from public.employees where id=worker and status='inactive')
    or not exists(select from public.payrolls where employee_id=worker and employee_snapshot->>'name'='Test casual worker') then
    raise exception 'Archiving failed to preserve the original profile and paysheet';
  end if;
end $$;
rollback;
