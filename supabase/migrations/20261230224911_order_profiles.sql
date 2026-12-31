begin;
-- Serialize allocations per company in the transaction that inserts the order.
lock table public.customer_orders in share row exclusive mode;
create table private.order_numbers(
 company_id uuid primary key references public.companies on delete cascade,
 last_number bigint not null check(last_number>0)
);
revoke all on private.order_numbers from public,anon,authenticated;
insert into private.order_numbers(company_id,last_number)
 select company_id,max(order_no::bigint) from public.customer_orders
 where order_no ~ '^[0-9]{1,18}$' group by company_id having max(order_no::bigint)>0;

create function private.next_order_number(c uuid) returns text language plpgsql set search_path='' as $$
declare n text;
begin
 insert into private.order_numbers as s values(c,1)
 on conflict(company_id) do update set last_number=s.last_number+1
 returning last_number::text into n;
 return lpad(n,greatest(4,length(n)),'0');
end $$;
revoke all on function private.next_order_number(uuid) from public,anon,authenticated;

-- Preserve catalogue validation, tracking tokens and idempotent replay before allocation.
do $$
declare a text:=pg_get_functiondef('public.erp_submit_public_order(jsonb,text)'::regprocedure);
 b text:=pg_get_functiondef('private.perform_operation_v2(text,jsonb,uuid)'::regprocedure);
begin
 if strpos(a,'private.new_reference(''ORD'')')=0 or strpos(b,'private.new_reference(''ORD'')')=0 then
   raise exception 'Check the catalogue and staff order generators';
 end if;
 execute replace(a,'private.new_reference(''ORD'')','private.next_order_number(v_company_id)');
 execute replace(b,'private.new_reference(''ORD'')','private.next_order_number(c)');
end $$;

-- Keep the invoice's order reference even after a reversal. Existing dispatches are authoritative.
alter table public.sales add column order_id uuid references public.customer_orders(id) deferrable initially deferred,
 add column order_no text, add constraint invoice_order_pair check((order_id is null)=(order_no is null));
create index sales_order_lookup on public.sales(order_id) where order_id is not null;
do $$
declare c uuid;
begin
 perform set_config('app.erp_rpc_guard','enabled',true);
 for c in select distinct company_id from public.order_dispatches loop
   perform set_config('app.current_company_id',c::text,true);
   update public.sales s set order_id=o.id,order_no=o.order_no
   from public.order_dispatches d join public.customer_order_items l on l.id=d.line_id and l.company_id=d.company_id
   join public.customer_orders o on o.id=l.order_id and o.company_id=l.company_id
   where s.id=d.sale_id and s.company_id=c and d.company_id=c;
 end loop;
 perform set_config('app.current_company_id','',true);
 perform set_config('app.erp_rpc_guard','',true);
end $$;

create function private.link_order_invoice() returns trigger language plpgsql set search_path='' as $$
declare oid uuid; label text;
begin
 select o.id,o.order_no into strict oid,label from public.customer_order_items i
 join public.customer_orders o on o.id=i.order_id and o.company_id=i.company_id
 where i.id=new.line_id and i.company_id=new.company_id;
 update public.sales set order_id=oid,order_no=label
 where company_id=new.company_id and id=new.sale_id and order_id is null;
 if not found and not exists(select from public.sales where id=new.sale_id and company_id=new.company_id and order_id=oid)
 then raise exception 'An invoice can belong to only one order in this company';end if;
 return new;
end $$;
revoke all on function private.link_order_invoice() from public,anon,authenticated;
create trigger link_order_invoice after insert on public.order_dispatches for each row execute function private.link_order_invoice();
create or replace view public.sales_outstanding with(security_invoker=true) as
 select s.id,s.reference_no,s.invoice_no,s.sale_date,s.customer_name,s.customer_phone,s.payment_method,
 s.total_amount,s.total_cogs,s.paid_amount,s.balance_due,s.payment_status,s.status,s.journal_entry_id,
 s.reversal_journal_entry_id,s.replaces_id,s.reversed_at,s.reversed_by,s.reversal_reason,s.created_at,
 s.updated_at,s.created_by,s.updated_by,s.company_id,s.order_id,s.order_no
 from public.sales s where s.status='posted' and s.balance_due>0;

-- Contact choices come from saved documents only. Do not merge different phone numbers.
create view public.sales_customer_directory with(security_invoker=true) as
 with documents as (
  select company_id,'order-'||id id,customer_name,customer_phone,customer_address,customer_email,created_at from public.customer_orders where status not in ('pending','cancelled')
  union all select company_id,'quote-'||id,customer_name,customer_phone,customer_address,customer_email,created_at from public.quotations
  union all select company_id,'sale-'||id,customer_name,customer_phone,null,null,created_at from public.sales
 ), contacts as (
  select company_id,id,regexp_replace(trim(customer_name),'[[:space:]]+',' ','g') name,
    nullif(trim(customer_phone),'') phone,nullif(trim(customer_address),'') address,nullif(trim(customer_email),'') email,created_at
  from documents where trim(customer_name)<>''
 ), ranked as (
  select *, row_number() over(partition by company_id,lower(name),coalesce(regexp_replace(phone,'[[:space:]()-]','','g'),'')
    order by (address is not null or email is not null) desc,created_at desc,id) position from contacts
 )
 select company_id,id,name,phone,address,email from ranked where position=1;

create view public.operation_choices with(security_invoker=true) as
 with saved as (
 select company_id,'terms' kind,payment_terms label from public.customer_orders
 union all select company_id,'packing',details->>'method' from public.factory_events where process='pack'
 ), labels as (
 select company_id,kind,regexp_replace(trim(label),'[[:space:]]+',' ','g') label from saved where trim(label)<>''
 )
 select company_id,kind,kind||'-'||lower(label) id,min(label) label from labels group by company_id,kind,lower(label);
revoke all on public.sales_customer_directory,public.operation_choices from public,anon,authenticated;
grant select on public.sales_customer_directory,public.operation_choices to authenticated;
notify pgrst,'reload schema';
commit;
