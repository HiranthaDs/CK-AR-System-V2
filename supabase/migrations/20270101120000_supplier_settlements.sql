begin;
-- Existing payables may already have been settled outside this workflow.
alter table public.raw_material_purchase_consignments add column settlement_tracking boolean not null default false;
alter table public.raw_material_purchase_consignments alter column settlement_tracking set default true;

create table public.supplier_settlements(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 purchase_id uuid not null references public.raw_material_purchase_consignments,
 amount numeric(20,2) not null check(amount>0 and amount<'Infinity'),
 method text not null check(method in ('cash','bank_transfer')),payment_date date not null,
 reference_no text not null,journal_id uuid not null references public.journal_entries,
 actor uuid not null,created_at timestamptz not null default clock_timestamp(),
 reversal_id uuid references public.journal_entries,reversed_by uuid,reason text,
 unique(company_id,reference_no)
);
create index supplier_purchase on public.supplier_settlements(purchase_id);
alter table public.supplier_settlements enable row level security;
create policy settlement_read on public.supplier_settlements for select to authenticated
 using(private.has_company_permission(company_id,'finance.read'));
create view public.supplier_payables with(security_invoker=true) as
 select b.company_id,b.id,b.invoice_no,b.supplier_name,b.purchase_date,b.grand_total,
  b.grand_total-coalesce(a.paid,0) outstanding,a.history
 from public.raw_material_purchase_consignments b left join lateral (
  select sum(s.amount) filter(where s.reversal_id is null) paid,
   jsonb_agg(jsonb_build_object('id',s.id,'amount',s.amount,'reference_no',s.reference_no,'payment_date',s.payment_date,
     'method',s.method,'reversal_id',s.reversal_id) order by s.created_at desc) history
  from public.supplier_settlements s where s.purchase_id=b.id and s.company_id=b.company_id
 ) a on true where b.payment_method='credit' and b.status='posted' and b.settlement_tracking
 and private.has_company_permission(b.company_id,'finance.read');
revoke all on public.supplier_settlements,public.supplier_payables from public,anon,authenticated;
grant select on public.supplier_settlements,public.supplier_payables to authenticated;

create function private.guard_settled_purchase() returns trigger language plpgsql set search_path='' as $$
begin
 if new.status='reversed' and exists(select from public.supplier_settlements where purchase_id=old.id and reversal_id is null)
 then raise exception 'Reverse linked supplier settlements before changing this purchase';end if;
 return new;
end $$;
create trigger guard_settled_purchase before update of status on public.raw_material_purchase_consignments
 for each row execute function private.guard_settled_purchase();

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_supplier_settlements;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c uuid:=private.current_company_id(); b jsonb:=p_payload;bill public.raw_material_purchase_consignments;
 s public.supplier_settlements;v numeric;d date;today date:=(clock_timestamp() at time zone 'Asia/Colombo')::date;
begin
 if p_operation<>'supplier.settle' then return private.perform_before_supplier_settlements(p_operation,b,p_actor);end if;
 if c is null or c is distinct from (b->>'company_id')::uuid or p_actor is null or p_actor is distinct from auth.uid()
 or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then raise exception 'Invalid company or actor';end if;
 perform private.assert_permission('finance.write');
 perform private.assert_permission('finance.read');
 perform private.assert_permission('inventory.read');
 select * into strict bill from public.raw_material_purchase_consignments where company_id=c and id=(b->>'purchase_id')::uuid
   and payment_method='credit' and status='posted' and settlement_tracking for update;
 if b ? 'reverse_id' then
   select * into strict s from public.supplier_settlements where company_id=c and purchase_id=bill.id and id=(b->>'reverse_id')::uuid
     and reversal_id is null for update;
   if nullif(trim(b->>'reason'),'') is null then raise exception 'Enter a reversal reason';end if;
   update public.supplier_settlements set reversal_id=private.reverse_journal(s.journal_id,today,p_actor,b->>'reason'),
    reversed_by=p_actor,reason=b->>'reason' where id=s.id;
 else
   v:=(b->>'amount')::numeric;d:=(b->>'date')::date;
   if d is null or d<bill.purchase_date or d>today or v is null or v<=0 or v<>round(v,2)
      or coalesce(b->>'method','') not in ('cash','bank_transfer') or nullif(trim(bill.supplier_name),'') is null
      or v+coalesce((select sum(amount) from public.supplier_settlements where purchase_id=bill.id and reversal_id is null),0)>bill.grand_total
   then raise exception 'Check named supplier, payment date and unpaid purchase balance';end if;
   s.id:=gen_random_uuid();s.reference_no:=private.new_reference('SUP');
   s.journal_id:=private.post_journal(d,'Supplier payment '||bill.invoice_no,'supplier_settlement',s.id,jsonb_build_array(
     jsonb_build_object('account_code','ACCOUNTS_PAYABLE','description',bill.invoice_no,'debit',v,'credit',0),
     jsonb_build_object('account_code',private.settlement_account_code(b->>'method'),'description',s.reference_no,'debit',0,'credit',v)),p_actor);
   insert into public.supplier_settlements(id,company_id,purchase_id,amount,method,payment_date,reference_no,journal_id,actor)
    values(s.id,c,bill.id,v,b->>'method',d,s.reference_no,s.journal_id,p_actor);
 end if;
 return jsonb_build_object('operation',p_operation,'id',s.id,'reference_no',s.reference_no);
end $$;
revoke all on function private.perform_before_supplier_settlements(text,jsonb,uuid),private.perform_operation_v2(text,jsonb,uuid),
 private.guard_settled_purchase() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
