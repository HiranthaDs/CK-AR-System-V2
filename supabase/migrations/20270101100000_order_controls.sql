begin;
alter table public.customer_orders drop constraint customer_orders_status_valid,
 add constraint customer_orders_status_valid check(status in ('pending','confirmed','in_progress','ready','waiting','completed','cancelled'));
alter table public.order_dispatches add column exception_reason text;
create table public.order_activity(
 id bigint generated always as identity primary key, company_id uuid not null references public.companies,
 order_id uuid not null references public.customer_orders on delete cascade,
 actor uuid not null, recorded_at timestamptz not null default clock_timestamp(),
 status text not null, reason text
);
create index order_activity_order on public.order_activity(company_id,order_id,recorded_at);
alter table public.order_activity enable row level security;
create policy order_activity_read on public.order_activity for select to authenticated using(private.has_company_permission(company_id,'sales.read'));
revoke all on public.order_activity from public,anon,authenticated;
grant select on public.order_activity to authenticated;

create function private.order_transition() returns trigger language plpgsql set search_path='' as $$
declare note text:=nullif(trim(current_setting('app.order_reason',true)),'');
begin
 if old.status=new.status then return new;end if;
 if new.status in ('waiting','cancelled') and (
   note is null or length(note)>500 or old.status in ('cancelled','completed')) then
   raise exception 'Check order status and supply a reason for holding or rejecting';end if;
 if new.status in ('pending','cancelled') and (
   exists(select from public.customer_order_items i join public.order_progress p on i.id=p.id
     where i.order_id=new.id and p.fulfilled>0)
   or exists(select from public.sales where company_id=new.company_id and order_id=new.id and status='posted')) then
   raise exception 'Reconcile deliveries, invoices and receipts before rejecting this order';end if;
 if new.status='completed' and (not exists(select from public.customer_order_items where order_id=new.id)
   or exists(select from public.customer_order_items i left join public.order_progress p on i.id=p.id
     where i.order_id=new.id and i.quantity is distinct from p.fulfilled)) then
   raise exception 'Review and fulfil every order line before completion';end if;
 insert into public.order_activity(company_id,order_id,actor,status,reason) values(new.company_id,new.id,auth.uid(),new.status,note);
 return new;
end $$;
revoke all on function private.order_transition() from public,anon,authenticated;
create trigger order_transition before update of status on public.customer_orders for each row execute function private.order_transition();

-- Planned amounts are advisory. Only a posted invoice receipt changes a balance.
create table public.order_installments(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 order_id uuid not null references public.customer_orders on delete cascade,
 due_date date not null,amount numeric(18,2) not null check(amount>0 and amount<'Infinity'),
 actor uuid not null,created_at timestamptz not null default clock_timestamp(),
 cancelled_at timestamptz,cancelled_by uuid
);
create index order_installments_order on public.order_installments(company_id,order_id,due_date);
alter table public.order_installments enable row level security;
create policy installment_read on public.order_installments for select to authenticated using(private.has_company_permission(company_id,'sales.read'));
revoke all on public.order_installments from public,anon,authenticated;
grant select on public.order_installments to authenticated;

create view public.order_workspace with(security_invoker=true) as
select o.*,l.customer_order_items,l.delivered,l.ordered,
 case when o.status='waiting' then 'waiting' when o.status='cancelled' then 'rejected'
 when o.status='completed' then 'completed' when l.delivered>0 then 'partial' else 'pending' end as stage,
 (select jsonb_agg(jsonb_build_object('status',a.status,'recorded_at',a.recorded_at,'reason',a.reason) order by a.id desc)
   from public.order_activity a where a.order_id=o.id and a.company_id=o.company_id) as activity,
 (select jsonb_agg(jsonb_build_object('id',i.id,'due_date',i.due_date,'amount',i.amount,'cancelled_at',i.cancelled_at) order by i.due_date,i.id)
   from public.order_installments i where i.order_id=o.id and i.company_id=o.company_id) as installments
from public.customer_orders o cross join lateral (
 select jsonb_agg(to_jsonb(i) order by i.id) customer_order_items,coalesce(sum(p.fulfilled),0) delivered,sum(i.quantity) ordered
 from public.customer_order_items i left join public.order_progress p on p.id=i.id and p.company_id=i.company_id
 where i.order_id=o.id and i.company_id=o.company_id
) l;
revoke all on public.order_workspace from public,anon,authenticated;
grant select on public.order_workspace to authenticated;

do $patch$
declare f text; prior text;
begin
 f:=pg_get_functiondef('private.perform_operation_v2_before_bulk_rm_consignments(text,jsonb,uuid)'::regprocedure);
 prior:=f;
 f:=replace(f,$$'ready', 'completed', 'cancelled'$$,$$'ready', 'waiting', 'completed', 'cancelled'$$);
 if f=prior then raise exception 'Review status dispatcher';end if;execute f;
 f:=pg_get_functiondef('private.release_order_stock()'::regprocedure);
 prior:=f;
 f:=replace(f,$$'pending','cancelled'$$,$$'pending','waiting','cancelled'$$);
 if f=prior then raise exception 'Review reservation release';end if;execute f;
 f:=pg_get_functiondef('private.perform_before_short_leave(text,jsonb,uuid)'::regprocedure);
 prior:=f;
 f:=replace(f,$$if ord.status in ('completed','cancelled')$$,$$if ord.status in ('completed','cancelled','waiting')$$);
 if f=prior then raise exception 'Review order shortcut';end if;execute f;
 f:=pg_get_functiondef('private.perform_before_molds(text,jsonb,uuid)'::regprocedure);
 f:=replace(f,'hold:=least(q,p.reserved);',$$
   -- Consume holds for packed units only, releasing any excess over remaining demand.
   hold:=greatest(least(q-direct,p.reserved),p.reserved-(l.quantity-p.fulfilled-q));
   if direct>0 and length(trim(coalesce(b->>'reason',''))) not between 1 and 500 then raise exception 'Explain unpacked delivery';end if;$$);
 f:=replace(f,$$'payment_method','credit','document_status','delivered','amount_paid',0$$,
 $$'payment_method',coalesce(b->>'method','credit'),'document_status','delivered','amount_paid',coalesce((b->>'paid')::numeric,0)$$);
 f:=replace(f,'sale_id,quantity,unpacked)','sale_id,quantity,unpacked,exception_reason)');
 f:=replace(f,$$(directs->>i.item_id::text)::numeric
 from$$,$$(directs->>i.item_id::text)::numeric,case when (directs->>i.item_id::text)::numeric>0 then trim(b->>'reason') end
 from$$);
 if f not like '%hold:=greatest%' or f not like '%exception_reason%' or f not like '%then trim(b->>''reason'')%' or f not like '%b->>''paid''%' then raise exception 'Review order delivery';end if;
 execute f;
end $patch$;
create or replace view public.order_shortages with(security_invoker=true) as
with lines as (
 select l.id,l.company_id,l.item_id,l.product_name,i.sku,l.unit_price,l.quantity ordered,
 o.order_no,o.customer_name,o.status,o.created_at,p.due_date,p.id is not null reviewed,
 coalesce(p.revision,0) revision,coalesce(p.fulfilled,0) fulfilled,coalesce(p.reserved,0) reserved,
 case when o.status in ('completed','cancelled','waiting') then 0 else l.quantity-coalesce(p.fulfilled,0) end outstanding,
 coalesce(s.packed,0) packed,coalesce(s.unpacked,0) unpacked,coalesce(s.unclassified,0) unclassified,
 coalesce(s.ready,0) ready,coalesce(s.reserved,0) item_reserved,coalesce(s.verified,false) verified
 from public.customer_order_items l join public.customer_orders o on o.id=l.order_id and o.company_id=l.company_id
 left join public.inventory_items i on i.id=l.item_id
 left join public.order_progress p on p.id=l.id and p.company_id=l.company_id
 left join public.finished_packing s on s.company_id=l.company_id and s.item_id=l.item_id
), queue as (
 select *, coalesce(sum(outstanding-reserved) over(partition by company_id,item_id
   order by created_at,id rows between unbounded preceding and 1 preceding),0) ahead from lines
), forecast as (
 select *,reserved+least(outstanding-reserved,greatest(0,ready-ahead)) packed_cover,
 reserved+least(outstanding-reserved,greatest(0,ready+unpacked-ahead)) available,
 reserved+least(outstanding-reserved,greatest(0,ready+unpacked+unclassified-ahead)) physical_cover
 from queue
) select *, outstanding-physical_cover shortage,available-packed_cover packing_pending,
 physical_cover-available review_qty from forecast;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_order_controls;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c uuid:=private.current_company_id(); b jsonb:=p_payload; o public.customer_orders; v numeric; item uuid; r jsonb;
begin
 if p_operation='order.installment' then
   if c is null or c is distinct from (b->>'company_id')::uuid or p_actor is null or p_actor is distinct from auth.uid()
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then raise exception 'Invalid actor or company';end if;
   perform private.assert_permission('sales.write');
   select * into strict o from public.customer_orders where id=(b->>'order_id')::uuid and company_id=c for update;
   if b ? 'cancel_id' then
     update public.order_installments set cancelled_at=clock_timestamp(),cancelled_by=p_actor
     where id=(b->>'cancel_id')::uuid and order_id=o.id and company_id=c and cancelled_at is null returning id into strict item;
   else
     v:=(b->>'amount')::numeric;
     if o.status='cancelled' or v is null or v<=0 or v<>round(v,2) or b->>'due_date' is null
        or (b->>'due_date')::date<coalesce(o.order_date,(o.created_at at time zone 'Asia/Colombo')::date)
        or v+coalesce((select sum(amount) from public.order_installments where order_id=o.id and cancelled_at is null),0)>o.total_amount
     then raise exception 'Check installment date and total scheduled against order value';end if;
     insert into public.order_installments(company_id,order_id,due_date,amount,actor)
       values(c,o.id,(b->>'due_date')::date,v,p_actor) returning id into item;
   end if;
   return jsonb_build_object('id',item,'operation',p_operation);
 elsif p_operation='order.deliver' then
   v:=coalesce((b->>'paid')::numeric,0);
   if v<0 or v<>round(v,2) or (v>0 and coalesce(b->>'method','') not in ('cash','bank_transfer'))
     or (v=0 and coalesce(b->>'method','credit')<>'credit') then raise exception 'Check received amount and settlement method';end if;
 elsif p_operation='order.create' and exists(select from jsonb_array_elements(b->'items') x group by (x->>'item_id')::uuid having count(*)>1)
   then raise exception 'Combine repeated products on the order';
 elsif p_operation='customer_order.status' then
   perform set_config('app.order_reason',coalesce(b->>'reason',''),true);
   r:=private.perform_before_order_controls(p_operation,b,p_actor);
   perform set_config('app.order_reason','',true);return r;
 end if;
 return private.perform_before_order_controls(p_operation,b,p_actor);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_order_controls(text,jsonb,uuid) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
