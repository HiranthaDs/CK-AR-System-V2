begin;

create table public.manpower_agencies (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(trim(name)) between 1 and 160),
  phone text,
  contact_name text,
  default_daily_rate numeric(20,2) not null check (default_daily_rate > 0 and default_daily_rate <= 100000000),
  status text not null default 'active' check (status in ('active','inactive')),
  created_at timestamptz not null default now(),
  unique(company_id,id)
);
create unique index manpower_agencies_name_idx on public.manpower_agencies(company_id,lower(trim(name)));

create table public.manpower_workers (
  id uuid primary key references public.employees(id),
  company_id uuid not null references public.companies(id),
  agency_id uuid not null,
  daily_rate numeric(20,2) check (daily_rate > 0 and daily_rate <= 100000000),
  updated_at timestamptz not null default now(),
  foreign key(company_id,agency_id) references public.manpower_agencies(company_id,id)
);
create index manpower_workers_agency_idx on public.manpower_workers(company_id,agency_id);

create table public.manpower_invoices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  agency_id uuid not null,
  reference_no text not null check (length(trim(reference_no)) between 1 and 100),
  invoice_date date not null,
  total numeric(20,2) not null check (total > 0),
  paid_amount numeric(20,2) not null default 0 check (paid_amount >= 0 and paid_amount <= total),
  balance_due numeric(20,2) generated always as (total-paid_amount) stored,
  status text not null default 'posted' check (status in ('posted','reversed')),
  journal_id uuid not null references public.journal_entries(id),
  reversal_journal_id uuid references public.journal_entries(id),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key(company_id,agency_id) references public.manpower_agencies(company_id,id),
  unique(company_id,id)
);
create unique index manpower_invoice_reference_idx on public.manpower_invoices(company_id,agency_id,lower(trim(reference_no))) where status='posted';
create index manpower_invoice_date_idx on public.manpower_invoices(company_id,invoice_date);

create table public.casual_shifts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  employee_id uuid not null references public.employees(id),
  work_date date not null,
  checked_in_at timestamptz not null,
  checked_out_at timestamptz,
  standard_hours numeric(6,2) not null check (standard_hours > 0 and standard_hours <= 24),
  daily_rate numeric(20,2) not null check (daily_rate > 0 and daily_rate <= 100000000),
  work_units numeric(6,4) check (work_units > 0 and work_units <= 1),
  amount numeric(20,2) generated always as (round(work_units*daily_rate,2)) stored,
  agency_id uuid,
  invoice_id uuid,
  daily_work_id uuid references public.daily_work(id),
  notes text,
  checked_in_by uuid not null references auth.users(id),
  checked_out_by uuid references auth.users(id),
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id),
  cancel_reason text,
  created_at timestamptz not null default now(),
  foreign key(company_id,agency_id) references public.manpower_agencies(company_id,id),
  foreign key(company_id,invoice_id) references public.manpower_invoices(company_id,id),
  check ((checked_out_at is null) = (work_units is null)),
  check (checked_out_at is null or (checked_out_at > checked_in_at and checked_out_at <= checked_in_at + interval '24 hours')),
  check (invoice_id is null or (agency_id is not null and checked_out_at is not null and cancelled_at is null)),
  check (daily_work_id is null or (agency_id is null and checked_out_at is not null and cancelled_at is null))
);
create unique index casual_shift_worker_date_idx on public.casual_shifts(company_id,employee_id,work_date) where cancelled_at is null;
create unique index casual_shift_open_worker_idx on public.casual_shifts(company_id,employee_id) where checked_out_at is null and cancelled_at is null;
create unique index casual_shift_daily_work_idx on public.casual_shifts(daily_work_id) where daily_work_id is not null;
create index casual_shift_date_idx on public.casual_shifts(company_id,work_date);
create index casual_shift_agency_idx on public.casual_shifts(company_id,agency_id,work_date) where agency_id is not null;
create index casual_shift_invoice_idx on public.casual_shifts(invoice_id) where invoice_id is not null;

create table public.manpower_invoice_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  invoice_id uuid not null,
  shift_id uuid not null references public.casual_shifts(id),
  employee_id uuid not null references public.employees(id),
  work_date date not null,
  work_units numeric(6,4) not null,
  daily_rate numeric(20,2) not null,
  amount numeric(20,2) not null,
  foreign key(company_id,invoice_id) references public.manpower_invoices(company_id,id),
  unique(invoice_id,shift_id)
);
create index manpower_invoice_lines_company_idx on public.manpower_invoice_lines(company_id,invoice_id);

create table public.manpower_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  invoice_id uuid not null,
  payment_date date not null,
  amount numeric(20,2) not null check (amount > 0),
  method text not null check (method in ('cash','bank_transfer','cheque')),
  notes text,
  status text not null default 'posted' check (status in ('posted','reversed')),
  journal_id uuid not null references public.journal_entries(id),
  reversal_journal_id uuid references public.journal_entries(id),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  foreign key(company_id,invoice_id) references public.manpower_invoices(company_id,id)
);
create index manpower_payments_invoice_idx on public.manpower_payments(company_id,invoice_id,payment_date);

do $$
declare relation text;
begin
  foreach relation in array array['manpower_agencies','manpower_workers','casual_shifts','manpower_invoices','manpower_payments','manpower_invoice_lines'] loop
    execute format('alter table public.%I enable row level security',relation);
    execute format('revoke all on public.%I from public,anon,authenticated',relation);
    execute format('grant select on public.%I to authenticated',relation);
    execute format('create policy erp_read on public.%I for select to authenticated using (private.has_company_any_permission(company_id,array[''payroll.read'',''payroll.write'',''system.admin'']::text[]))',relation);
    execute format('create trigger rpc_guard before insert or update or delete on public.%I for each row execute function private.require_rpc_guard()',relation);
    execute format('create trigger company_context before insert or update on public.%I for each row execute function private.enforce_company_context()',relation);
  end loop;
end $$;
create trigger manpower_worker_company_parent before insert or update on public.manpower_workers
  for each row execute function private.assert_company_parent('id','employees','id');
create trigger casual_shift_company_parent before insert or update on public.casual_shifts
  for each row execute function private.assert_company_parent('employee_id','employees','id');

-- Production-linked daily wage entries also use the shared daily_work table.
create function private.prevent_agency_daily_wage() returns trigger language plpgsql set search_path='' as $$
begin
  perform 1 from public.employees e where e.company_id=new.company_id and e.id=new.employee_id for update;
  if exists(select 1 from public.manpower_workers m where m.company_id=new.company_id and m.id=new.employee_id)
     or exists(select 1 from public.casual_shifts s where s.company_id=new.company_id and s.employee_id=new.employee_id
       and s.work_date=new.work_date and s.agency_id is not null and s.cancelled_at is null) then
    raise exception using errcode='23514',message='Agency work cannot create an individual wage';
  end if;
  return new;
end $$;
create trigger zz_prevent_agency_daily_wage before insert on public.daily_work
  for each row execute function private.prevent_agency_daily_wage();
revoke all on function private.prevent_agency_daily_wage() from public,anon,authenticated,service_role;

-- Keep the current dispatch chain and add the isolated casual operations.
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_casual_agency;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  company uuid := private.current_company_id();
  worker public.employees;
  agency public.manpower_agencies;
  membership public.manpower_workers;
  shift public.casual_shifts;
  invoice public.manpower_invoices;
  payment public.manpower_payments;
  staff uuid;
  record_id uuid;
  journal uuid;
  work_day date;
  stamp timestamptz;
  amount numeric;
  rate numeric;
  units numeric;
  ids uuid[];
  item_count integer;
  method text;
  reference text;
  result jsonb;
begin
  if p_operation not like 'casual.%' and p_operation not like 'manpower.%'
    and p_operation not in ('daily_work.upsert','daily_work.reverse','salary_advance.upsert','overtime.upsert','daily_target.upsert','payroll.post','system.purge_business_data') then
    return private.perform_before_casual_agency(p_operation,p_payload,p_actor);
  end if;
  if p_actor is null or p_actor is distinct from (select auth.uid()) or company is null
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Authenticated company operation required';
  end if;

  if p_operation='system.purge_business_data' then
    perform private.assert_permission('system.admin');
    if not private.is_group_super_admin() then raise exception using errcode='42501',message='Group administrator required'; end if;
    delete from public.manpower_payments where company_id=company;
    delete from public.manpower_invoice_lines where company_id=company;
    delete from public.casual_shifts where company_id=company;
    delete from public.manpower_invoices where company_id=company;
    delete from public.manpower_workers where company_id=company;
    delete from public.manpower_agencies where company_id=company;
    return private.perform_before_casual_agency(p_operation,p_payload,p_actor);
  end if;

  -- Agency hours are never eligible for individual payroll or salary advances.
  if p_operation in ('daily_work.upsert','salary_advance.upsert','overtime.upsert','daily_target.upsert','payroll.post') then
    staff := (p_payload->>'employee_id')::uuid;
    perform 1 from public.employees e where e.id=staff and e.company_id=company for update;
    if exists(select 1 from public.manpower_workers m where m.company_id=company and m.id=staff) then
      raise exception using errcode='23514',message='This worker is paid through a manpower agency';
    end if;
    if p_operation in ('daily_work.upsert','overtime.upsert','daily_target.upsert') then
      work_day := (p_payload->>'work_date')::date;
      if exists(select 1 from public.casual_shifts s where s.company_id=company and s.employee_id=staff and s.work_date=work_day
        and s.cancelled_at is null and s.agency_id is not null) then
        raise exception using errcode='23514',message='This work day belongs to a manpower agency';
      end if;
    end if;
    if p_operation='payroll.post' and exists(
      select 1 from public.casual_shifts s where s.company_id=company and s.employee_id=staff
        and to_char(s.work_date,'YYYY-MM')=p_payload->>'salary_month' and s.cancelled_at is null
        and s.agency_id is null and s.daily_work_id is null
    ) then raise exception 'Complete and record wages for all individual attendance shifts before posting payroll'; end if;
    if p_operation='daily_work.upsert' then
      select * into shift from public.casual_shifts s where s.company_id=company and s.employee_id=staff and s.work_date=work_day and s.cancelled_at is null for update;
      if found and shift.checked_out_at is null then
        raise exception using errcode='23514',message='Check out the worker before recording wages';
      end if;
      result := private.perform_before_casual_agency(p_operation,p_payload,p_actor);
      if shift.id is not null then
        update public.casual_shifts set daily_work_id=(result->>'id')::uuid where id=shift.id;
      end if;
      return result;
    end if;
    return private.perform_before_casual_agency(p_operation,p_payload,p_actor);
  elsif p_operation='daily_work.reverse' then
    result := private.perform_before_casual_agency(p_operation,p_payload,p_actor);
    update public.casual_shifts set daily_work_id=null where company_id=company and daily_work_id=(p_payload->>'id')::uuid;
    return result;
  end if;

  record_id := nullif(p_payload->>'id','')::uuid;
  if p_operation in ('manpower.agency','manpower.assign') then
    perform private.assert_permission('employees.manage');
    perform private.assert_permission('payroll.write');
  elsif p_operation in ('casual.check_in','casual.check_out','casual.cancel') then
    perform private.assert_permission('employees.write');
  else
    perform private.assert_permission('payroll.write');
  end if;

  if p_operation='manpower.agency' then
    rate := round((p_payload->>'default_daily_rate')::numeric,2);
    if rate is null or rate<=0 or rate>100000000 then raise exception using errcode='22023',message='Enter a positive agency rate'; end if;
    if record_id is null then
      insert into public.manpower_agencies(company_id,name,phone,contact_name,default_daily_rate)
        values(company,trim(p_payload->>'name'),nullif(trim(p_payload->>'phone'),''),nullif(trim(p_payload->>'contact_name'),''),rate)
        returning id into record_id;
    else
      update public.manpower_agencies set name=trim(p_payload->>'name'),phone=nullif(trim(p_payload->>'phone'),''),
        contact_name=nullif(trim(p_payload->>'contact_name'),''),default_daily_rate=rate,status=coalesce(p_payload->>'status','active')
        where id=record_id and company_id=company;
      if not found then raise exception 'Agency not found'; end if;
    end if;
  elsif p_operation='manpower.assign' then
    staff := (p_payload->>'employee_id')::uuid;
    select * into worker from public.employees e where e.id=staff and e.company_id=company for update;
    if not found then raise exception 'Worker not found'; end if;
    if exists(select 1 from public.casual_shifts s where s.company_id=company and s.employee_id=staff and s.checked_out_at is null and s.cancelled_at is null) then
      raise exception 'Check out the worker before changing their agency';
    end if;
    if nullif(p_payload->>'agency_id','') is null then
      delete from public.manpower_workers where company_id=company and id=staff;
    else
      if worker.status<>'active' or lower(trim(coalesce(worker.employment_type,'')))<>'manpower' then raise exception 'Select an active Manpower worker'; end if;
      select * into agency from public.manpower_agencies a where a.company_id=company and a.id=(p_payload->>'agency_id')::uuid and a.status='active';
      if not found then raise exception 'Active agency not found'; end if;
      if not exists(select 1 from public.manpower_workers where company_id=company and id=staff) and (
        exists(select 1 from public.employee_open_earnings e where e.company_id=company and e.employee_id=staff)
        or exists(select 1 from public.employee_salary_advance_view a where a.company_id=company and a.employee_id=staff and a.status='posted' and a.claimed_payroll_id is null)
        or exists(select 1 from public.daily_target_work_view w where w.company_id=company and w.employee_id=staff and w.status='posted' and w.claimed_payroll_id is null)
        or exists(select 1 from public.overtime_work_view o where o.company_id=company and o.employee_id=staff and o.status='posted' and o.claimed_payroll_id is null)
        or exists(select 1 from public.casual_shifts s where s.company_id=company and s.employee_id=staff and s.agency_id is null and s.cancelled_at is null and s.daily_work_id is null)
      ) then raise exception 'Settle existing individual work and advances before assigning an agency'; end if;
      rate := nullif(p_payload->>'daily_rate','')::numeric;
      insert into public.manpower_workers(id,company_id,agency_id,daily_rate) values(staff,company,agency.id,rate)
        on conflict(id) do update set agency_id=excluded.agency_id,daily_rate=excluded.daily_rate,updated_at=now();
    end if;
    record_id := staff;
  elsif p_operation='casual.check_in' then
    staff := (p_payload->>'employee_id')::uuid;
    work_day := (p_payload->>'work_date')::date;
    stamp := coalesce(nullif(p_payload->>'checked_in_at','')::timestamptz,clock_timestamp());
    if work_day is null or stamp at time zone 'Asia/Colombo' < work_day::timestamp
       or (stamp at time zone 'Asia/Colombo')::date<>work_day or stamp>clock_timestamp()+interval '5 minutes' then
      raise exception 'Check-in time must be on the work date and cannot be in the future';
    end if;
    select * into worker from public.employees e where e.company_id=company and e.id=staff and e.status='active' for update;
    if not found or lower(trim(coalesce(worker.employment_type,''))) not in ('casual','part time','part-time','temporary','manpower') then raise exception 'Active casual worker required'; end if;
    select * into membership from public.manpower_workers m where m.company_id=company and m.id=staff;
    if membership.id is not null then
      select * into agency from public.manpower_agencies a where a.company_id=company and a.id=membership.agency_id and a.status='active';
      if not found then raise exception 'The assigned agency is inactive'; end if;
      rate := coalesce(membership.daily_rate,agency.default_daily_rate);
    else
      rate := worker.daily_rate;
      if exists(select 1 from public.payrolls p where p.company_id=company and p.employee_id=staff and p.salary_month=to_char(work_day,'YYYY-MM') and p.status='posted') then
        raise exception 'Payroll for this worker and month has already been posted';
      end if;
    end if;
    if rate is null or rate<=0 then raise exception 'Set a daily rate first'; end if;
    if exists(select 1 from public.daily_work w where w.company_id=company and w.employee_id=staff and w.work_date=work_day and w.status='posted') then
      raise exception 'A wage is already recorded for this worker and day';
    end if;
    insert into public.casual_shifts(company_id,employee_id,work_date,checked_in_at,standard_hours,daily_rate,agency_id,notes,checked_in_by)
      values(company,staff,work_day,stamp,coalesce(nullif(worker.standard_hours_per_day,0),8),rate,membership.agency_id,nullif(trim(p_payload->>'notes'),''),p_actor)
      returning id into record_id;
  elsif p_operation in ('casual.check_out','casual.cancel') then
    select * into shift from public.casual_shifts s where s.company_id=company and s.id=record_id for update;
    if not found or shift.cancelled_at is not null then raise exception 'Active shift not found'; end if;
    if p_operation='casual.cancel' then
      if shift.invoice_id is not null or shift.daily_work_id is not null then raise exception 'Reverse the linked financial record before cancelling the shift'; end if;
      if nullif(trim(p_payload->>'reason'),'') is null then raise exception 'A cancellation reason is required'; end if;
      update public.casual_shifts set cancelled_at=now(),cancelled_by=p_actor,cancel_reason=trim(p_payload->>'reason') where id=record_id;
    else
      if shift.checked_out_at is not null then raise exception 'Worker has already checked out'; end if;
      stamp := coalesce(nullif(p_payload->>'checked_out_at','')::timestamptz,clock_timestamp());
      if stamp<=shift.checked_in_at or stamp>shift.checked_in_at+interval '24 hours' or stamp>clock_timestamp()+interval '5 minutes' then
        raise exception 'Check-out must follow check-in, within 24 hours, and cannot be in the future';
      end if;
      units := coalesce(nullif(p_payload->>'work_units','')::numeric,least(1,extract(epoch from stamp-shift.checked_in_at)/3600/shift.standard_hours));
      units := round(units,4);
      if units<=0 or units>1 or round(units*shift.daily_rate,2)<=0 then raise exception 'Enter valid paid work units'; end if;
      update public.casual_shifts set checked_out_at=stamp,checked_out_by=p_actor,work_units=units,
        notes=coalesce(nullif(trim(p_payload->>'notes'),''),notes) where id=record_id;
    end if;
  elsif p_operation='manpower.invoice' then
    select * into agency from public.manpower_agencies a where a.company_id=company and a.id=(p_payload->>'agency_id')::uuid for update;
    if not found then raise exception 'Agency not found'; end if;
    reference := trim(p_payload->>'reference_no');
    work_day := (p_payload->>'invoice_date')::date;
    select array_agg(distinct value::uuid) into ids from jsonb_array_elements_text(p_payload->'shift_ids');
    if coalesce(cardinality(ids),0)=0 or cardinality(ids)>500 or cardinality(ids)<>jsonb_array_length(p_payload->'shift_ids') then raise exception 'Select 1–500 unique shifts'; end if;
    perform 1 from public.casual_shifts s where s.id=any(ids) and s.company_id=company order by s.id for update;
    select count(*),sum(s.amount) into item_count,amount from public.casual_shifts s where s.company_id=company and s.id=any(ids)
      and s.agency_id=agency.id and s.checked_out_at is not null and s.cancelled_at is null and s.invoice_id is null and s.work_date<=work_day;
    if item_count<>cardinality(ids) or amount<=0 then raise exception 'One or more shifts are invalid, already invoiced, or later than the invoice date'; end if;
    record_id := gen_random_uuid();
    journal := private.post_journal(work_day,'Manpower invoice '||reference,'manpower_invoice',record_id,
      jsonb_build_array(jsonb_build_object('account_code','WAGES_EXPENSE','description','Agency labour','debit',amount,'credit',0),
        jsonb_build_object('account_code','WAGES_PAYABLE','description','Agency payable','debit',0,'credit',amount)),p_actor);
    insert into public.manpower_invoices(id,company_id,agency_id,reference_no,invoice_date,total,journal_id,created_by)
      values(record_id,company,agency.id,reference,work_day,amount,journal,p_actor);
    insert into public.manpower_invoice_lines(company_id,invoice_id,shift_id,employee_id,work_date,work_units,daily_rate,amount)
      select company,record_id,s.id,s.employee_id,s.work_date,s.work_units,s.daily_rate,s.amount
      from public.casual_shifts s where s.company_id=company and s.id=any(ids);
    update public.casual_shifts set invoice_id=record_id where company_id=company and id=any(ids);
  elsif p_operation='manpower.payment' then
    select * into invoice from public.manpower_invoices i where i.company_id=company and i.id=(p_payload->>'invoice_id')::uuid for update;
    amount := round((p_payload->>'amount')::numeric,2);
    work_day := (p_payload->>'payment_date')::date;
    method := p_payload->>'method';
    if invoice.id is null or invoice.status<>'posted' or amount is null or amount<=0 or amount>invoice.balance_due
      or work_day<invoice.invoice_date or method not in ('cash','bank_transfer','cheque') then raise exception 'Payment must be within the posted invoice balance, on or after the invoice date'; end if;
    record_id := gen_random_uuid();
    journal := private.post_journal(work_day,'Manpower settlement '||invoice.reference_no,'manpower_payment',record_id,
      jsonb_build_array(jsonb_build_object('account_code','WAGES_PAYABLE','description','Agency settled','debit',amount,'credit',0),
        jsonb_build_object('account_code',private.settlement_account_code(method),'description','Agency payment','debit',0,'credit',amount)),p_actor);
    insert into public.manpower_payments(id,company_id,invoice_id,payment_date,amount,method,notes,journal_id,created_by)
      values(record_id,company,invoice.id,work_day,amount,method,nullif(trim(p_payload->>'notes'),''),journal,p_actor);
    update public.manpower_invoices set paid_amount=paid_amount+amount where id=invoice.id;
  elsif p_operation='manpower.reverse_payment' then
    select * into payment from public.manpower_payments p where p.company_id=company and p.id=record_id;
    if not found then raise exception 'Payment not found'; end if;
    select * into invoice from public.manpower_invoices i where i.company_id=company and i.id=payment.invoice_id for update;
    select * into payment from public.manpower_payments p where p.company_id=company and p.id=record_id for update;
    if payment.status<>'posted' or invoice.status<>'posted' then raise exception 'Payment is already reversed'; end if;
    journal := private.reverse_journal(payment.journal_id,current_date,p_actor,coalesce(nullif(trim(p_payload->>'reason'),''),'Agency payment reversed'));
    update public.manpower_payments set status='reversed',reversal_journal_id=journal where id=record_id;
    update public.manpower_invoices set paid_amount=paid_amount-payment.amount where id=invoice.id;
  elsif p_operation='manpower.reverse_invoice' then
    select * into invoice from public.manpower_invoices i where i.company_id=company and i.id=record_id for update;
    if not found or invoice.status<>'posted' or invoice.paid_amount<>0 then raise exception 'Only an unpaid posted invoice may be reversed'; end if;
    journal := private.reverse_journal(invoice.journal_id,current_date,p_actor,coalesce(nullif(trim(p_payload->>'reason'),''),'Agency invoice reversed'));
    update public.casual_shifts set invoice_id=null where company_id=company and invoice_id=record_id;
    update public.manpower_invoices set status='reversed',reversal_journal_id=journal where id=record_id;
  else
    raise exception using errcode='22023',message='Unknown casual operation';
  end if;
  return jsonb_build_object('ok',true,'id',record_id,'operation',p_operation,'idempotent',false);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_casual_agency(text,jsonb,uuid) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
