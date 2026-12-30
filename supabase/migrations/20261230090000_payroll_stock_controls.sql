begin;

-- The employee row is the common lock for previews, settlement and the writers
-- feeding payroll. Take it outside the preview's rollback subtransaction.
alter function private.erp_execute_before_company_scope(text,jsonb,text)
  rename to execute_before_payroll_locks;
create function private.erp_execute_before_company_scope(p_operation text,p_payload jsonb,p_idempotency_key text)
returns jsonb language plpgsql set search_path='' as $$
declare
  c uuid:=private.current_company_id();
  body jsonb:=case when p_operation in ('conversion.replace','payroll.replace','production.replace') then p_payload->'replacement' else p_payload end;
begin
  if p_operation in ('payroll.preview','payroll.post','payroll.replace') then
    perform private.assert_permission('payroll.write');
    perform from public.employees where company_id=c and id=(body->>'employee_id')::uuid for update;
  elsif p_operation in ('production.post','production.replace') then
    perform private.assert_permission('production.write');
    perform from public.employees where company_id=c and id=(body->>'operator_employee_id')::uuid for update;
  elsif p_operation in ('conversion.post','conversion.replace','conversion.reverse') then
    perform private.assert_permission('inventory.write');
    -- Acquire multi-worker batches in a deterministic order, including the old crew.
    perform from public.employees e where e.company_id=c and e.id in (
      select (w->>'employee_id')::uuid from jsonb_array_elements(body->'workers') w
      union
      select w.employee_id from public.conversion_workers w where w.company_id=c
        and w.conversion_id=coalesce(p_payload#>>'{target,id}',p_payload->>'id')::uuid
    ) order by e.id for update;
  end if;
  return private.execute_before_payroll_locks(p_operation,p_payload,p_idempotency_key);
end $$;

create index payroll_receipt_period on private.payroll_verifications
 (company_id,(draft->>'employee_id'),(draft->>'salary_month'));

create function private.pay_input_changed(c uuid,emp uuid,d date) returns void
language plpgsql set search_path='' as $$
declare period text:=to_char(d,'YYYY-MM');
begin
  perform from public.employees where company_id=c and id=emp for update;
  if not found or d is null then raise exception 'Check employee, company and work date'; end if;
  if exists(select from public.payrolls where company_id=c and employee_id=emp
      and salary_month=period and status='posted') then
    raise exception using errcode='23505',message='Payroll already posted for '||period||
      '. Request a payroll correction before changing work or pay. No changes saved.';
  end if;
  delete from private.payroll_verifications where company_id=c and draft->>'employee_id'=emp::text
    and draft->>'salary_month'=period;
end $$;

create function private.check_pay_input() returns trigger language plpgsql set search_path='' as $$
declare
  d date;
  raw_kg numeric;
  worker uuid;
begin
  if tg_table_name='conversions' then
    for worker in select distinct employee_id from public.conversion_workers
        where company_id=old.company_id and conversion_id=old.id order by employee_id loop
      perform private.pay_input_changed(old.company_id,worker,old.conversion_date);
    end loop;
    return new;
  end if;
  if tg_table_name='employee_salary_advances' then d:=new.advance_date;
  elsif tg_table_name='conversion_workers' then
    select conversion_date,input_kg into strict d,raw_kg from public.conversions
      where company_id=new.company_id and id=new.conversion_id;
    if new.work_date is distinct from d then raise exception 'Conversion dates do not match'; end if;
  else d:=new.work_date;
  end if;
  perform private.pay_input_changed(new.company_id,new.employee_id,d);
  if tg_table_name='conversion_workers' then
    if exists(select from public.conversion_workers w where w.company_id=new.company_id
        and w.conversion_id=new.conversion_id and w.employee_id=new.employee_id
        and private.option_key(w.task)=private.option_key(new.task)) then
      raise exception using errcode='22023',message='Combine the same worker and task into one allocation.';
    end if;
    if new.daily_target_kg is not null and exists(
      select from public.conversion_workers w join public.conversions b
        on b.company_id=w.company_id and b.id=w.conversion_id
      where w.company_id=new.company_id and w.employee_id=new.employee_id and w.work_date=d
        and w.daily_target_kg is not null and b.status='posted') then
      raise exception using errcode='23505',message='This worker already has a daily conversion payment on '||d||'. Review the existing allocation.';
    end if;
    if new.quantity_kg + coalesce((select sum(w.quantity_kg) from public.conversion_workers w
       where w.company_id=new.company_id and w.conversion_id=new.conversion_id
       and private.option_key(w.task)=private.option_key(new.task)),0)>raw_kg then
      raise exception using errcode='22023',message='Worker allocations for a task cannot exceed batch input kg.';
    end if;
  end if;
  return new;
end $$;

-- Run after the existing BEFORE triggers have filled company_id.
create trigger zz_check_worker_pay before insert on public.conversion_workers
 for each row execute function private.check_pay_input();
create trigger check_conversion_reversal before update of status on public.conversions
 for each row when (old.status='posted' and new.status='reversed') execute function private.check_pay_input();
do $$
declare t text;
begin
  foreach t in array array['daily_work','daily_target_entries','overtime_entries','employee_salary_advances','attendance_days'] loop
    execute format('create trigger zz_check_pay_period before insert or update on public.%I for each row execute function private.check_pay_input()',t);
  end loop;
end $$;

-- A pay revision invalidates open previews even when the resulting net is
-- unchanged. Reversing a posted salary also requires a fresh preview.
create function private.expire_pay_previews() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_table_name='employees' then
    delete from private.payroll_verifications where company_id=new.company_id
      and draft->>'employee_id'=new.id::text;
  else
    delete from private.payroll_verifications where company_id=new.company_id
      and draft->>'employee_id'=new.employee_id::text and draft->>'salary_month'=new.salary_month;
  end if;
  return new;
end $$;
create trigger expire_pay_previews after update of pay_model,monthly_rate,daily_rate,ot_rate,
  monthly_incentive,pay_effective_from,payroll_defaults,employee_epf_rate,employer_epf_rate,employer_etf_rate,
  standard_hours_per_day,standard_days_per_month,joined_date,left_date,status on public.employees
  for each row execute function private.expire_pay_previews();
create trigger expire_pay_previews after insert or update of status on public.payrolls
  for each row execute function private.expire_pay_previews();
revoke all on function private.expire_pay_previews() from public,anon,authenticated;

-- Run the same reconciliation on the real posting, the simulated posting
-- during preview, and the posting after a replacement releases the old claims.
create function private.check_payroll_sources(c uuid,emp uuid,period text) returns void
language plpgsql set search_path='' as $$
declare
  start_date date:=(period||'-01')::date;
  stop_date date:=(start_date+interval '1 month')::date;
  conflict_day date;
begin
  select min(w.work_date) into conflict_day from public.conversion_workers w
    join public.conversions b on b.id=w.conversion_id and b.company_id=w.company_id and b.status='posted'
    join public.daily_target_entries t on t.company_id=w.company_id and t.employee_id=w.employee_id
      and t.work_date=w.work_date and t.status='posted'
    where w.company_id=c and w.employee_id=emp and w.work_date>=start_date and w.work_date<stop_date
      and (t.is_absent or (t.day_type<>'ot' and not w.id=any(t.production_source_ids)));
  if conflict_day is not null then
    raise exception using errcode='23505',message='Review Daily Work on '||conflict_day||
      '. Reconcile attendance and production cover with the current conversions before payroll.';
  end if;
  -- Check pre-migration allocations too. Never rewrite historical earnings.
  if exists(
    select from public.conversion_workers w join public.conversions b
      on b.company_id=w.company_id and b.id=w.conversion_id and b.status='posted'
    where w.company_id=c and w.employee_id=emp and w.work_date>=start_date and w.work_date<stop_date
      and (select sum(s.quantity_kg)>b.input_kg or count(*) filter(where s.employee_id=emp)>1
        from public.conversion_workers s where s.company_id=c and s.conversion_id=w.conversion_id
          and private.option_key(s.task)=private.option_key(w.task))
  ) or exists(
    select from public.conversion_workers w join public.conversions b
      on b.company_id=w.company_id and b.id=w.conversion_id and b.status='posted'
    where w.company_id=c and w.employee_id=emp and w.work_date>=start_date and w.work_date<stop_date
      and w.daily_target_kg is not null group by w.work_date having count(*)>1
  ) then
    raise exception using errcode='23505',message='Review duplicate payments or excess task quantities in conversions for '||period;
  end if;
  select min(a.work_date) into conflict_day from public.attendance_days a
    where a.company_id=c and a.employee_id=emp and a.active and a.choice in ('absent','no_pay')
      and a.work_date>=start_date and a.work_date<stop_date and (
        exists(select from public.overtime_entries o where o.company_id=c and o.employee_id=emp
          and o.work_date=a.work_date and o.status='posted')
        or exists(select from public.production_runs r where r.company_id=c and r.operator_employee_id=emp
          and r.production_date=a.work_date and r.status='posted')
        or exists(select from public.daily_work w where w.company_id=c and w.employee_id=emp
          and w.work_date=a.work_date and w.status='posted' and w.work_units>0)
        or exists(select from public.conversion_workers w join public.conversions b
          on b.company_id=c and b.id=w.conversion_id and b.status='posted'
          where w.company_id=c and w.employee_id=emp and w.work_date=a.work_date));
  if conflict_day is not null then
    raise exception using errcode='23505',message='Work conflicts with absence on '||conflict_day||'. Review attendance before payroll.';
  end if;
  if exists(select from public.employee_open_earnings where company_id=c and employee_id=emp
      and work_date>=start_date and work_date<stop_date) then
    raise exception using errcode='23505',message='Unclaimed earnings remain. Reload all work and conversions and verify again.';
  end if;
  if exists(select from public.overtime_work_view where company_id=c and employee_id=emp
      and work_date>=start_date and work_date<stop_date and status='posted' and claimed_payroll_id is null) then
    raise exception using errcode='23505',message='Include all open overtime for this month and verify again.';
  end if;
  if exists(select from public.daily_target_entries t where t.company_id=c and t.employee_id=emp
      and t.work_date>=start_date and t.work_date<stop_date and t.status='posted' and t.target_amount>0
      and not exists(select from public.payroll_daily_target_claims q
         where q.company_id=c and q.daily_target_id=t.id and q.is_active)) then
    raise exception using errcode='23505',message='Include all unpaid daily targets for this month and verify again.';
  end if;
end $$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_payroll_reconciliation;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  c uuid:=private.current_company_id();
  result jsonb;
begin
  result:=private.perform_before_payroll_reconciliation(p_operation,p_payload,p_actor);
  if p_operation='payroll.post' then
    perform private.check_payroll_sources(c,(p_payload->>'employee_id')::uuid,p_payload->>'salary_month');
  elsif p_operation='daily_target.upsert' and p_payload ? 'production_cover' then
    if exists(select from public.daily_target_entries t where t.company_id=c and t.id=(result->>'id')::uuid
      and t.production_cover<least(t.production_total,t.target_amount+t.production_cover))
      and nullif(btrim(p_payload->>'attendance_reason'),'') is null then
      raise exception using errcode='22023',message='Enter a reason for reducing the automatic production cover.';
    end if;
  end if;
  return result;
end $$;

-- The snapshot trigger already locks the selected machine on insert,
-- including the legacy replacement paths.
create function private.check_machine_start() returns trigger language plpgsql set search_path='' as $$
begin
  if tg_table_name='production_runs' then
    perform from public.employees where company_id=new.company_id and id=new.operator_employee_id for update;
    if exists(select from public.attendance_days a where a.company_id=new.company_id
      and a.employee_id=new.operator_employee_id and a.work_date=new.production_date and a.active
      and a.choice in ('absent','no_pay')) then
      raise exception using errcode='23505',message='Operator marked absent. Check the work date and attendance.';
    end if;
  end if;
  if exists(select from public.machines m where m.company_id=new.company_id and m.id=new.machine_id
      and m.operational_state='Idle') then
    raise exception using errcode='22023',message='Machine is idle. Change it to Operational before recording work.';
  end if;
  return new;
end $$;
create trigger check_machine_start after insert on public.production_runs for each row execute function private.check_machine_start();
create trigger check_machine_start after insert on public.conversions for each row execute function private.check_machine_start();

-- apply_stock updates physical and owner balances under lock before logging.
create function private.reconcile_stock_movement() returns trigger language plpgsql set search_path='' as $$
begin
  if not exists(select from public.inventory_balances b
    where b.item_id=new.item_id and (b.quantity_on_hand,b.inventory_value)=
      (select sum(o.quantity_on_hand),sum(o.inventory_value)
       from public.company_inventory_balances o where o.item_id=new.item_id)) then
    raise exception using errcode='23505',message='Physical and company stock do not reconcile. Review opening quantities and values before posting.';
  end if;
  return new;
end $$;
create trigger reconcile_stock_movement after insert on public.stock_movements
 for each row execute function private.reconcile_stock_movement();

revoke all on function private.erp_execute_before_company_scope(text,jsonb,text),
 private.execute_before_payroll_locks(text,jsonb,text),private.pay_input_changed(uuid,uuid,date),
 private.check_pay_input(),private.check_payroll_sources(uuid,uuid,text),private.perform_operation_v2(text,jsonb,uuid),
 private.check_machine_start(),private.reconcile_stock_movement() from public,anon,authenticated;
commit;
