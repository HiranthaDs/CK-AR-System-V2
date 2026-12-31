begin;

alter table public.sales
  add constraint sales_company_sale_id_key unique (company_id, id);

create table public.sale_installments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  sale_id uuid not null,
  installment_no smallint not null check (installment_no between 1 and 36),
  due_date date not null,
  amount numeric(20,2) not null check (amount > 0 and amount < 'Infinity'),
  paid_amount numeric(20,2) not null default 0 check (paid_amount >= 0 and paid_amount <= amount),
  balance_due numeric(20,2) generated always as (amount - paid_amount) stored,
  status text generated always as (
    case when paid_amount = amount then 'paid' when paid_amount > 0 then 'partial' else 'pending' end
  ) stored,
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid not null references auth.users(id) on delete restrict,
  constraint sale_installments_sale_company_fkey
    foreign key (company_id, sale_id) references public.sales(company_id, id) on delete cascade,
  constraint sale_installments_company_sale_number_key unique (company_id, sale_id, installment_no),
  constraint sale_installments_company_sale_id_key unique (company_id, sale_id, id)
);

create unique index sale_installments_one_plan_idx
  on public.sale_installments(company_id, sale_id) where installment_no = 1;
create index sale_installments_created_by_idx on public.sale_installments(created_by);
create index sale_installments_updated_by_idx on public.sale_installments(updated_by);

alter table public.sale_payments add column installment_id uuid;
alter table public.sale_payments
  add constraint sale_payments_installment_parent_fkey
  foreign key (company_id, sale_id, installment_id)
  references public.sale_installments(company_id, sale_id, id)
  on delete restrict;
create index sale_payments_installment_idx
  on public.sale_payments(company_id, sale_id, installment_id) where installment_id is not null;

alter table public.sale_installments enable row level security;
revoke all on public.sale_installments from public, anon, authenticated;
grant select on public.sale_installments to authenticated;
create policy sale_installments_read
  on public.sale_installments for select to authenticated
  using (private.has_company_permission(company_id, 'sales.read'));

alter function private.perform_operation_v2(text,jsonb,uuid)
  rename to perform_before_installment_schedules;

create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
declare
  v_company_id uuid := private.current_company_id();
  v_sale public.sales%rowtype;
  v_payment public.sale_payments%rowtype;
  v_installment public.sale_installments%rowtype;
  v_item jsonb;
  v_result jsonb;
  v_amount numeric;
  v_total numeric := 0;
  v_due_date date;
  v_number integer := 0;
  v_has_plan boolean;
begin
  if p_operation = 'sale.installments.post' then
    if p_actor is null or p_actor is distinct from auth.uid()
       or coalesce(current_setting('app.erp_rpc_guard',true),'') is distinct from 'enabled'
       or v_company_id is null then
      raise exception using errcode='42501',message='A valid authenticated actor and company are required';
    end if;
    perform private.assert_permission('sales.write');
    select * into strict v_sale
      from public.sales
      where id=(p_payload->>'sale_id')::uuid and company_id=v_company_id
      for update;
    if v_sale.status <> 'posted' or v_sale.balance_due <= 0 then
      raise exception using errcode='23514',message='Only an unpaid posted invoice can receive an installment schedule';
    end if;
    if exists(select 1 from public.sale_installments where company_id=v_company_id and sale_id=v_sale.id) then
      raise exception using errcode='23505',message='This invoice already has an installment schedule';
    end if;
    if jsonb_typeof(p_payload->'installments') is distinct from 'array'
       or jsonb_array_length(p_payload->'installments') not between 2 and 36 then
      raise exception using errcode='22023',message='A schedule requires between 2 and 36 installments';
    end if;
    for v_item in select value from jsonb_array_elements(p_payload->'installments') loop
      v_number:=v_number+1;
      v_due_date:=(v_item->>'due_date')::date;
      v_amount:=(v_item->>'amount')::numeric;
      if v_due_date is null or v_due_date < v_sale.sale_date or
         (v_number>1 and v_due_date <= (
           select (prior.value->>'due_date')::date
           from jsonb_array_elements(p_payload->'installments') with ordinality prior(value,ordinality)
           where prior.ordinality=v_number-1
         )) or
         v_amount is null or v_amount <= 0 or v_amount >= 'Infinity' or v_amount <> round(v_amount,2) then
        raise exception using errcode='23514',message='Installment dates must be ordered and amounts must be positive currency values';
      end if;
      v_total:=v_total+v_amount;
      insert into public.sale_installments(
        company_id,sale_id,installment_no,due_date,amount,created_by,updated_by
      ) values (
        v_company_id,v_sale.id,v_number,v_due_date,v_amount,p_actor,p_actor
      );
    end loop;
    if v_total <> v_sale.balance_due then
      raise exception using errcode='23514',message='Installment amounts must equal the invoice outstanding balance';
    end if;
    return jsonb_build_object('id',v_sale.id,'operation',p_operation,'installments',v_number);
  elsif p_operation = 'sale_payment.post' then
    select * into v_sale
      from public.sales
      where id=(p_payload->>'sale_id')::uuid and company_id=v_company_id
      for update;
    if not found then
      return private.perform_before_installment_schedules(p_operation,p_payload,p_actor);
    end if;
    select exists(
      select 1 from public.sale_installments
      where company_id=v_company_id and sale_id=v_sale.id
    ) into v_has_plan;
    if v_has_plan then
      if nullif(p_payload->>'installment_id','') is null then
        raise exception using errcode='23514',message='Select the installment this receipt settles';
      end if;
      select * into strict v_installment
        from public.sale_installments
        where id=(p_payload->>'installment_id')::uuid and company_id=v_company_id and sale_id=v_sale.id
        for update;
      v_amount:=(p_payload->>'amount')::numeric;
      if v_amount is null or v_amount <> round(v_amount,2) or v_amount > v_installment.balance_due then
        raise exception using errcode='23514',message='Receipt amount exceeds the selected installment balance';
      end if;
    elsif nullif(p_payload->>'installment_id','') is not null then
      raise exception using errcode='23514',message='The selected installment does not belong to this invoice';
    end if;
    v_result:=private.perform_before_installment_schedules(p_operation,p_payload-'installment_id',p_actor);
    if v_has_plan then
      update public.sale_installments
        set paid_amount=paid_amount+v_amount,updated_at=clock_timestamp(),updated_by=p_actor
        where id=v_installment.id and company_id=v_company_id and sale_id=v_sale.id;
      update public.sale_payments
        set installment_id=v_installment.id
        where id=(v_result->>'id')::uuid and company_id=v_company_id and sale_id=v_sale.id;
      if not found then
        raise exception using errcode='P0001',message='Receipt could not be linked to its installment';
      end if;
    end if;
    return v_result;
  elsif p_operation = 'sale_payment.reverse' then
    select * into v_payment
      from public.sale_payments
      where id=(p_payload->>'id')::uuid and company_id=v_company_id
      for update;
    if not found then
      return private.perform_before_installment_schedules(p_operation,p_payload,p_actor);
    end if;
    select * into strict v_sale
      from public.sales
      where id=v_payment.sale_id and company_id=v_company_id
      for update;
    if v_payment.installment_id is not null then
      select * into strict v_installment
        from public.sale_installments
        where id=v_payment.installment_id and company_id=v_company_id and sale_id=v_payment.sale_id
        for update;
      if v_payment.status <> 'posted' or v_installment.paid_amount < v_payment.amount then
        raise exception using errcode='23514',message='Installment allocation is inconsistent; receipt reversal was not posted';
      end if;
    elsif v_payment.status='posted' and exists(
      select 1 from public.sale_installments
      where company_id=v_company_id and sale_id=v_payment.sale_id
    ) then
      select * into strict v_installment
        from public.sale_installments
        where company_id=v_company_id and sale_id=v_payment.sale_id
        order by installment_no desc
        limit 1
        for update;
    end if;
    v_result:=private.perform_before_installment_schedules(p_operation,p_payload,p_actor);
    if v_payment.installment_id is not null then
      update public.sale_installments
        set paid_amount=paid_amount-v_payment.amount,updated_at=clock_timestamp(),updated_by=p_actor
        where id=v_payment.installment_id and company_id=v_company_id and sale_id=v_payment.sale_id;
    elsif v_payment.status='posted' and v_installment.id is not null then
      update public.sale_installments
        set amount=amount+v_payment.amount,updated_at=clock_timestamp(),updated_by=p_actor
        where id=v_installment.id and company_id=v_company_id and sale_id=v_payment.sale_id;
    end if;
    return v_result;
  end if;
  return private.perform_before_installment_schedules(p_operation,p_payload,p_actor);
end
$function$;

revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
revoke all on function private.perform_before_installment_schedules(text,jsonb,uuid) from public,anon,authenticated;

notify pgrst,'reload schema';
commit;