begin;
-- Explicit opt-in after finance approval. No balances or payment history are backfilled.
create table private.customer_funds_policy(
 company_id uuid primary key references public.companies, approval text not null check(length(trim(approval))>0)
);
revoke all on private.customer_funds_policy from public,anon,authenticated;
create table public.customer_funds(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 order_id uuid references public.customer_orders, sale_id uuid references public.sales,
 reference_no text not null,received_on date not null,amount numeric(18,2) not null check(amount>0 and amount<'Infinity'),
 method text not null check(method in ('cash','bank_transfer','cheque')),bank text,cheque_no text,cheque_date date,
 state text not null check(state in ('pending','cleared','bounced','cancelled')),
 cleared_on date,journal_id uuid references public.journal_entries,reversal_id uuid references public.journal_entries,
 actor uuid not null,created_at timestamptz not null default clock_timestamp(),resolved_by uuid,reason text,resolved_at timestamptz,
 unique(company_id,reference_no),check(order_id is not null or sale_id is not null),
 check(method<>'cheque' or (bank is not null and cheque_no is not null and cheque_date is not null))
);
create unique index customer_cheque_unique on public.customer_funds(company_id,lower(bank),lower(cheque_no)) where method='cheque';
create index funds_order on public.customer_funds(company_id,order_id,created_at);
create index funds_sale on public.customer_funds(company_id,sale_id);
alter table public.customer_funds enable row level security;
create policy funds_read on public.customer_funds for select to authenticated using(private.has_company_permission(company_id,'sales.read'));
alter table public.sale_payments add column fund_id uuid references public.customer_funds;
create index receipt_fund on public.sale_payments(fund_id) where fund_id is not null;
create view public.customer_fund_balances with(security_invoker=true) as
 select f.*,coalesce(a.used,0) allocated,
 case when f.state='cleared' and f.sale_id is null then f.amount-coalesce(a.used,0) else 0 end remaining,
 a.allocations from public.customer_funds f left join lateral (
  select sum(p.amount) filter(where p.status='posted') used,
   jsonb_agg(jsonb_build_object('invoice',s.invoice_no,'amount',p.amount,'status',p.status,'receipt',p.reference_no) order by p.created_at) allocations
   from public.sale_payments p join public.sales s on s.id=p.sale_id and s.company_id=p.company_id
   where p.fund_id=f.id and p.company_id=f.company_id
 ) a on true;
revoke all on public.customer_funds,public.customer_fund_balances from public,anon,authenticated;
grant select on public.customer_funds,public.customer_fund_balances to authenticated;

create function private.apply_order_credit(c uuid,oid uuid,invoice uuid,d date,actor uuid) returns void
language plpgsql set search_path='' as $$
declare f record;s public.sales;v numeric;pid uuid;j uuid;ref text;
begin
 select * into strict s from public.sales where company_id=c and order_id=oid and id=invoice and status='posted' for update;
 for f in select * from public.customer_fund_balances where company_id=c and order_id=oid and remaining>0
    order by cleared_on,created_at,id loop
   exit when s.balance_due<=0;
   if f.cleared_on>d then raise exception 'Release date precedes cleared advance';end if;
   v:=least(s.balance_due,f.remaining);pid:=gen_random_uuid();ref:=private.new_reference('RCP');
   j:=private.post_journal(d,'Apply '||f.reference_no||' to '||s.invoice_no,'sale_payment',pid,jsonb_build_array(
    jsonb_build_object('account_code','CUSTOMER_ADVANCES','description',f.reference_no,'debit',v,'credit',0),
    jsonb_build_object('account_code','ACCOUNTS_RECEIVABLE','description',s.invoice_no,'debit',0,'credit',v)),actor);
   insert into public.sale_payments(id,company_id,sale_id,fund_id,reference_no,payment_date,amount,method,notes,journal_entry_id,created_by,updated_by)
    values(pid,c,s.id,f.id,ref,d,v,'advance',f.reference_no,j,actor,actor);
   perform private.set_sale_payment_state(s.id,s.paid_amount+v,actor);
   select * into strict s from public.sales where id=invoice;
 end loop;
end $$;

create function private.guard_customer_funds() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_table_name='customer_orders' then
   if new.status in ('pending','cancelled') and new.status<>old.status and exists(
     select from public.customer_funds where company_id=new.company_id and order_id=new.id and state in ('cleared','pending'))
   then raise exception 'Reconcile customer funds before rejection';end if;
 elsif tg_table_name='sales' then
   if new.status='reversed' and exists(select from public.customer_funds where company_id=new.company_id and sale_id=new.id and state in ('pending','cleared'))
   then raise exception 'Resolve the linked cheque before reversing this invoice';end if;
 elsif tg_op='INSERT' then
   if lower(trim(new.method))='cheque' and nullif(current_setting('app.clearing',true),'') is null
    then raise exception 'Register the pending cheque separately and clear it before posting a receipt';end if;
   if new.method='cheque' then new.fund_id:=current_setting('app.clearing')::uuid;end if;
 elsif new.status='reversed' and old.status='posted' and old.method='cheque' and old.fund_id is not null
    and nullif(current_setting('app.clearing',true),'')::uuid is distinct from old.fund_id then
    raise exception 'Reverse the linked cheque through its clearance history';
 end if;
 return new;
end $$;
create trigger guard_customer_order_funds before update of status on public.customer_orders for each row execute function private.guard_customer_funds();
create trigger guard_customer_invoice_funds before update of status on public.sales for each row execute function private.guard_customer_funds();
create trigger guard_customer_receipts before insert or update of status on public.sale_payments for each row execute function private.guard_customer_funds();

create function private.customer_fund(b jsonb,actor uuid) returns jsonb language plpgsql set search_path='' as $$
declare c uuid:=private.current_company_id();f public.customer_funds;o public.customer_orders;s public.sales;
 op text:=b->>'action';d date:=(b->>'date')::date;today date:=(clock_timestamp() at time zone 'Asia/Colombo')::date;
 v numeric:=(b->>'amount')::numeric;reason text:=nullif(trim(b->>'reason'),'');p record;r jsonb;oid uuid;sid uuid;due numeric;
begin
 if c is null or c is distinct from (b->>'company_id')::uuid or actor is null or actor is distinct from auth.uid()
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then raise exception 'Invalid company or actor';end if;
 perform private.assert_permission('sales.write');
 if not exists(select from private.customer_funds_policy where company_id=c) then raise exception 'Finance approval is required to enable customer funds';end if;
 if d is null or d>today then raise exception 'Check settlement date';end if;
 if op='receive' then
   oid:=(b->>'order_id')::uuid;sid:=(b->>'sale_id')::uuid;
   if (sid is null)=(oid is null) or v is null or v<=0 or v<>round(v,2) or v>=1e16 then raise exception 'Choose one order or invoice and a positive amount';end if;
   if sid is not null then
     select order_id into strict oid from public.sales where company_id=c and id=sid;
   end if;
 else
   select order_id,sale_id into strict oid,sid from public.customer_funds where company_id=c and id=(b->>'id')::uuid;
 end if;
 if oid is not null then
   select * into strict o from public.customer_orders where company_id=c and id=oid for update;
   if o.status='cancelled' or d<coalesce(o.order_date,(o.created_at at time zone 'Asia/Colombo')::date) then raise exception 'Check order and receipt date';end if;
 end if;
 if sid is not null then
   select * into strict s from public.sales where id=sid and company_id=c and status='posted' for update;
   if d<s.sale_date then raise exception 'Receipt predates invoice';end if;
 end if;
 if op='receive' then
   if sid is null then
     select o.total_amount-coalesce(sum(paid_amount),0) into due from public.sales where company_id=c and order_id=oid and status='posted';
     due:=due-coalesce((select sum(remaining+case when state='pending' then amount else 0 end)
      from public.customer_fund_balances where company_id=c and order_id=oid),0);
     if exists(select from public.sales where company_id=c and order_id=oid and status='posted' and balance_due>0)
      then raise exception 'Settle outstanding invoices before recording another advance';end if;
   else
     if b->>'method' is distinct from 'cheque' then raise exception 'Use invoice receipts for cleared cash or bank payments';end if;
     due:=s.balance_due-coalesce((select sum(amount) from public.customer_funds where company_id=c and sale_id=sid and state='pending'),0);
   end if;
   if v>due then raise exception 'Payment exceeds remaining amount';end if;
   if b->>'method'='cheque' and (nullif(trim(b->>'bank'),'') is null or nullif(trim(b->>'cheque_no'),'') is null or b->>'cheque_date' is null)
    then raise exception 'Enter bank, cheque number and date';end if;
   insert into public.customer_funds(company_id,order_id,sale_id,reference_no,received_on,amount,method,bank,cheque_no,cheque_date,state,actor)
    values(c,oid,sid,private.new_reference('RCP'),d,v,b->>'method',trim(b->>'bank'),trim(b->>'cheque_no'),(b->>'cheque_date')::date,'pending',actor)
    returning * into f;
   if f.method='cheque' then return jsonb_build_object('id',f.id,'reference_no',f.reference_no,'state','pending');end if;
   op:='clear';
 else
   select * into strict f from public.customer_funds where id=(b->>'id')::uuid and company_id=c for update;
   if d<f.received_on or f.method<>'cheque' then raise exception 'Check cheque and date';end if;
 end if;
 if op='clear' and f.state='pending' then
   if d<f.cheque_date then raise exception 'Cheque cannot clear before its date';end if;
   if sid is null then
     if f.amount+coalesce((select sum(remaining) from public.customer_fund_balances where order_id=oid and company_id=c),0)
        +coalesce((select sum(paid_amount) from public.sales where company_id=c and order_id=oid and status='posted'),0)>o.total_amount
       then raise exception 'Clearance exceeds remaining order value';end if;
     if not exists(select from public.accounts where code='CUSTOMER_ADVANCES' and is_active and category='liability' and is_control)
       then raise exception 'Configure approved customer advance liability first';end if;
     f.journal_id:=private.post_journal(d,'Customer advance '||f.reference_no,'customer_advance',f.id,jsonb_build_array(
       jsonb_build_object('account_code',private.settlement_account_code(f.method),'description',f.reference_no,'debit',f.amount,'credit',0),
       jsonb_build_object('account_code','CUSTOMER_ADVANCES','description',o.order_no,'debit',0,'credit',f.amount)),actor);
   else
     perform set_config('app.clearing',f.id::text,true);
     r:=private.perform_before_order_controls('sale_payment.post',jsonb_build_object('company_id',c,'sale_id',sid,'method','cheque',
        'amount',f.amount,'payment_date',d,'reference_no',f.reference_no,'notes',f.cheque_no),actor);
     perform set_config('app.clearing','',true);
     select journal_entry_id into strict f.journal_id from public.sale_payments where id=(r->>'id')::uuid and fund_id=f.id;
   end if;
   update public.customer_funds set state='cleared',cleared_on=d,journal_id=f.journal_id,resolved_by=customer_fund.actor,resolved_at=clock_timestamp() where id=f.id;
   if sid is null then
     for p in select id from public.sales where company_id=c and order_id=oid and status='posted' and balance_due>0 order by sale_date,created_at,id loop
       perform private.apply_order_credit(c,oid,p.id,greatest(d,(select sale_date from public.sales where id=p.id)),actor);
     end loop;
   end if;
 elsif (op='bounce' and f.state in ('cleared','pending')) or (op='cancel' and f.state='pending') then
   if reason is null or d<>today or d<f.cleared_on then raise exception 'Enter a reason and use today for reversal';end if;
   if f.state='cleared' then
     perform set_config('app.clearing',f.id::text,true);
     for p in select id from public.sale_payments where company_id=c and fund_id=f.id and status='posted' order by sale_id loop
       perform private.perform_before_order_controls('sale_payment.reverse',jsonb_build_object('company_id',c,'id',p.id,'reason',reason),actor);
       if sid is not null then select reversal_journal_entry_id into f.reversal_id from public.sale_payments where id=p.id;end if;
     end loop;
     perform set_config('app.clearing','',true);
     if sid is null then f.reversal_id:=private.reverse_journal(f.journal_id,d,actor,reason);end if;
   end if;
   update public.customer_funds set state=case when op='bounce' then 'bounced' else 'cancelled' end,reason=trim(b->>'reason'),
     reversal_id=f.reversal_id,resolved_at=clock_timestamp(),resolved_by=customer_fund.actor where id=f.id;
 else raise exception 'Invalid cheque transition';end if;
 return jsonb_build_object('id',f.id,'reference_no',f.reference_no,'state',(select state from public.customer_funds where id=f.id));
end $$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_customer_funds;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c uuid:=private.current_company_id();b jsonb:=p_payload;r jsonb;oid uuid;d date;prior text;
begin
 if p_operation='customer.fund' then
   prior:=current_setting('TimeZone');perform set_config('TimeZone','Asia/Colombo',true);
   r:=private.customer_fund(b,p_actor);perform set_config('TimeZone',prior,true);return r;
 end if;
 if p_operation='sale.reverse' and not exists(select from public.sales where company_id=c and id=(b->>'id')::uuid)
   then raise exception 'Invoice not found in this company';end if;
 if p_operation='sale_payment.post' and not exists(select from public.sales where company_id=c and id=(b->>'sale_id')::uuid)
   then raise exception 'Invoice not found in this company';end if;
 if p_operation='sale_payment.reverse' and b ? 'sale_id' and not exists(
   select from public.sale_payments where company_id=c and id=(b->>'id')::uuid and sale_id=(b->>'sale_id')::uuid)
   then raise exception 'Receipt does not belong to this invoice';end if;
 if p_operation='sale_payment.reverse' and not exists(select from public.sale_payments where company_id=c and id=(b->>'id')::uuid)
   then raise exception 'Receipt not found in this company';end if;
 r:=private.perform_before_customer_funds(p_operation,b,p_actor);
 if p_operation='order.deliver' then
   oid:=(b->>'order_id')::uuid;d:=(b->>'date')::date;
   perform private.apply_order_credit(c,oid,(r#>>'{invoice,id}')::uuid,d,p_actor);
   -- Do not leave an unintended surplus when a release includes new funds.
   if exists(select from public.customer_orders o where o.id=oid and o.company_id=c
      and o.total_amount < coalesce((select sum(paid_amount) from public.sales where company_id=c and order_id=oid and status='posted'),0)
       + coalesce((select sum(remaining) from public.customer_fund_balances where company_id=c and order_id=oid),0))
    then raise exception 'Release payment exceeds remaining order value after advances';end if;
   if b ? 'cheque' then
     if b ? 'paid' or jsonb_typeof(b->'cheque') is distinct from 'object' then raise exception 'Select one release payment method';end if;
     r:=r||jsonb_build_object('pending_cheque',private.customer_fund(jsonb_build_object(
       'company_id',c,'action','receive','sale_id',r#>>'{invoice,id}','method','cheque',
       'amount',b#>'{cheque,amount}','bank',b#>>'{cheque,bank}','cheque_date',b#>>'{cheque,cheque_date}',
       'cheque_no',b#>>'{cheque,cheque_no}','date',d),p_actor));
   end if;
 end if;
 return r;
end $$;
revoke all on function private.customer_fund(jsonb,uuid),private.apply_order_credit(uuid,uuid,uuid,date,uuid),
 private.guard_customer_funds(),private.perform_before_customer_funds(text,jsonb,uuid),private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
