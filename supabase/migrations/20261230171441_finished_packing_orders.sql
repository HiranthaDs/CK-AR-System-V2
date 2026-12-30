begin;
-- Existing company balances remain the only source of physical quantities and value.
-- Partial classification is explicit: the difference is unclassified.
create table public.packing_state(
 company_id uuid not null references public.companies on delete cascade,
 item_id uuid not null references public.inventory_items on delete cascade,
 packed numeric(20,6) not null default 0, unpacked numeric(20,6) not null default 0,
 reserved numeric(20,6) not null default 0, verified boolean not null default false,
 revision bigint not null default 0,primary key(company_id,item_id),
 check(packed>=reserved and reserved>=0 and unpacked>=0 and packed<'Infinity' and unpacked<'Infinity'));
create table public.packing_events(
 id uuid primary key default gen_random_uuid(),company_id uuid not null,item_id uuid not null,
 action text not null,packed_change numeric(20,6) not null,unpacked_change numeric(20,6) not null,
 reserved_change numeric(20,6) not null,source_id text,reason text not null,actor uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 foreign key(company_id,item_id) references public.packing_state on delete cascade);
create index packing_history on public.packing_events(company_id,item_id,created_at);
create index packing_sale_source on public.packing_events(company_id,source_id,item_id) where action in ('sale','sale.reversal','production');
create table public.order_progress(
 id bigint primary key references public.customer_order_items on delete cascade,
 company_id uuid not null, item_id uuid not null, due_date date,
 fulfilled numeric(20,6) not null default 0, reserved numeric(20,6) not null default 0,
 revision bigint not null default 0,check(fulfilled>=0 and reserved>=0));
create index order_progress_item on public.order_progress(company_id,item_id);
create table public.order_dispatches(
 sale_id uuid primary key references public.sales on delete cascade,
 company_id uuid not null,line_id bigint not null references public.order_progress on delete cascade,
 quantity numeric(20,6) not null check(quantity>0),reversed boolean not null default false);
create index dispatch_line on public.order_dispatches(company_id,line_id);
alter table public.packing_state enable row level security;
alter table public.packing_events enable row level security;
alter table public.order_progress enable row level security;
alter table public.order_dispatches enable row level security;
revoke all on public.packing_state,public.packing_events,public.order_progress,public.order_dispatches from public,anon,authenticated;
grant select on public.packing_state,public.packing_events,public.order_progress,public.order_dispatches to authenticated;
create policy packing_read on public.packing_state for select to authenticated using(private.has_company_any_permission(company_id,array['inventory.read','sales.read']));
create policy packing_history on public.packing_events for select to authenticated using(private.has_company_permission(company_id,'inventory.read'));
create policy progress_read on public.order_progress for select to authenticated using(private.has_company_permission(company_id,'sales.read'));
create policy dispatch_read on public.order_dispatches for select to authenticated using(private.has_company_permission(company_id,'sales.read'));

create view public.finished_packing with(security_invoker=true) as
select b.company_id,b.item_id,i.name,i.sku,b.quantity_on_hand total,
 coalesce(s.packed,0) packed,coalesce(s.unpacked,0) unpacked,coalesce(s.reserved,0) reserved,
 b.quantity_on_hand-coalesce(s.packed+s.unpacked,0) unclassified,
 coalesce(s.packed-s.reserved,0) ready,coalesce(s.revision,0) revision,coalesce(s.verified,false) verified
from public.company_inventory_balances b join public.inventory_items i on i.id=b.item_id
left join public.packing_state s using(company_id,item_id) where i.stage='finished';

-- Oldest first is a display forecast only. No order is automatically reserved.
create view public.order_shortages with(security_invoker=true) as
with lines as (
 select l.id,l.company_id,l.item_id,l.product_name,i.sku,l.unit_price,l.quantity ordered,
 o.order_no,o.customer_name,o.status,o.created_at,p.due_date,p.id is not null reviewed,
 coalesce(p.revision,0) revision,coalesce(p.fulfilled,0) fulfilled,coalesce(p.reserved,0) reserved,
 case when o.status in ('completed','cancelled') then 0 else l.quantity-coalesce(p.fulfilled,0) end outstanding,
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
revoke all on public.finished_packing,public.order_shortages from public,anon,authenticated;
grant select on public.finished_packing,public.order_shortages to authenticated;

create function private.packing_delta(c uuid,item uuid,action text,dp numeric,du numeric,dr numeric,source text,note text,verify boolean default false)
returns void language plpgsql set search_path='' as $$
declare total numeric; s public.packing_state;
begin
 select quantity_on_hand into strict total from public.company_inventory_balances where company_id=c and item_id=item for update;
 insert into public.packing_state(company_id,item_id) values(c,item) on conflict do nothing;
 update public.packing_state set packed=packed+dp,unpacked=unpacked+du,reserved=reserved+dr,
   verified=verified or verify,revision=revision+1 where company_id=c and item_id=item returning * into s;
 if s.packed+s.unpacked>total then raise exception 'Packing exceeds company stock';end if;
 insert into public.packing_events(company_id,item_id,action,packed_change,unpacked_change,reserved_change,source_id,reason,actor)
 values(c,item,action,dp,du,dr,source,coalesce(note,action),auth.uid());
end $$;

create function private.packing_movement() returns trigger language plpgsql set search_path='' as $$
declare s public.finished_packing; q numeric; dp numeric:=0; du numeric:=0; d public.order_dispatches;
begin
 select * into s from public.finished_packing where company_id=new.company_id and item_id=new.item_id;
 if not found then return new; end if;
 q:=-new.quantity_delta;
 if new.source_type='production' and q<0 then du:=-q;
 elsif new.source_type='sale.reversal' then
   select coalesce(-sum(packed_change),0),coalesce(-sum(unpacked_change),0) into dp,du
   from public.packing_events where company_id=new.company_id and item_id=new.item_id and source_id=new.source_id::text and action='sale';
   -- A sale can have multiple lines for a single SKU. Restore at most this issue,
   -- accounting for earlier reversal lines of the same invoice.
   select greatest(0,dp-coalesce(sum(packed_change),0)),greatest(0,du-coalesce(sum(unpacked_change),0)) into dp,du
   from public.packing_events where company_id=new.company_id and item_id=new.item_id and source_id=new.source_id::text and action='sale.reversal';
   dp:=least(-q,dp);du:=least(-q-dp,du);
   update public.order_dispatches set reversed=true where sale_id=new.source_id and company_id=new.company_id and not reversed returning * into d;
   if found then
     update public.order_progress set fulfilled=fulfilled-d.quantity,revision=revision+1 where id=d.line_id and company_id=d.company_id;
     update public.customer_orders o set status='in_progress',updated_at=clock_timestamp(),status_updated_at=clock_timestamp(),updated_by=auth.uid()
       from public.customer_order_items l where l.id=d.line_id and l.order_id=o.id and o.company_id=d.company_id and o.status='completed';
   end if;
 elsif new.source_type='production.reversal' and q>0 and exists(
   select from public.packing_events where company_id=new.company_id and item_id=new.item_id
   and source_id=new.source_id::text and action='production') then
   if q>s.unpacked then raise exception 'Review packed units before reversing production';end if;
   du:=-q;
 elsif q>0 then
   if new.source_type='sale' and s.verified then
     if q>s.ready then raise exception using errcode='23514',message='Not enough unreserved packed units. Check packing and reservations.';end if;
     dp:=-q;
   else
     -- Unverified legacy sales and adjustments consume unclassified units first.
     -- A production reversal cannot silently unpack verified stock.
     du:=-least(s.unpacked,greatest(0,-s.unclassified));
     dp:=-greatest(0,-s.unclassified+du);
     if dp<0 and new.source_type='production.reversal' then raise exception 'Review packed units before reversing production';end if;
   end if;
 end if;
 perform private.packing_delta(new.company_id,new.item_id,new.source_type,dp,du,0,new.source_id::text,new.reason);
 return new;
end $$;
create trigger track_finished_stock after insert on public.stock_movements for each row execute function private.packing_movement();

create function private.transfer_pack_state() returns trigger language plpgsql set search_path='' as $$
declare s public.finished_packing; dp numeric; du numeric;
begin
 select * into s from public.finished_packing where company_id=new.from_company_id and item_id=new.item_id;
 if not found then return new;end if;
 du:=-least(s.unpacked,greatest(0,-s.unclassified));
 dp:=-greatest(0,-s.unclassified+du);
 if -dp>s.ready then raise exception 'Cannot transfer reserved stock';end if;
 perform private.packing_delta(new.from_company_id,new.item_id,'transfer out',dp,du,0,new.id::text,new.notes);
 perform private.packing_delta(new.to_company_id,new.item_id,'transfer in',-dp,-du,0,new.id::text,new.notes);
 return new;
end $$;
create trigger transfer_pack_state after insert on public.inventory_ownership_transfers for each row execute function private.transfer_pack_state();

create function private.release_order_stock() returns trigger language plpgsql set search_path='' as $$
declare rec record;
begin
 if new.status=old.status then return new;end if;
 if new.status='completed' and exists(select from public.customer_order_items l left join public.order_progress p on l.id=p.id
   where l.order_id=new.id and (p.fulfilled is distinct from l.quantity)) and exists(
   select from public.customer_order_items l join public.order_progress p on l.id=p.id where l.order_id=new.id) then
   raise exception 'Review and fulfil every order line before completion';
 end if;
 if new.status in ('pending','cancelled') then
  for rec in select p.* from public.order_progress p join public.customer_order_items l on l.id=p.id
   where l.order_id=new.id and p.reserved>0 order by p.item_id,p.id for update of p loop
    perform private.packing_delta(new.company_id,rec.item_id,'release',0,0,-rec.reserved,rec.id::text,'Order '||new.status);
    update public.order_progress set reserved=0,revision=revision+1 where id=rec.id;
  end loop;
 end if;
 return new;
end $$;
create trigger release_order_stock before update of status on public.customer_orders for each row execute function private.release_order_stock();

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_packing;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c uuid:=private.current_company_id(); item uuid; line public.customer_order_items; ord public.customer_orders;
 s public.finished_packing; progress public.order_progress; op text; q numeric; rev bigint; amount numeric; result jsonb;
begin
 if p_operation='sale.replace' and exists(select from public.order_dispatches where company_id=c
   and sale_id=(p_payload#>>'{target,id}')::uuid) then raise exception 'Reverse this linked invoice and dispatch again to retain order history';end if;
 if p_operation not in ('inventory.packing','order.fulfil') then return private.perform_before_packing(p_operation,p_payload,p_actor);end if;
 if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
    or (p_payload->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company';end if;
 op:=p_payload->>'action'; q:=(p_payload->>'quantity')::numeric;rev:=(p_payload->>'revision')::bigint;
 if q is null or q<0 or q>=1e14 or q<>round(q,6) or rev is null then raise exception 'Check quantity and revision';end if;
 if p_operation='inventory.packing' then
   perform private.assert_permission('inventory.write');
   item:=(p_payload->>'item_id')::uuid;
 else
   perform private.assert_permission('sales.write');
   select * into strict line from public.customer_order_items where id=(p_payload->>'line_id')::bigint and company_id=c;
   item:=line.item_id;
   select * into strict ord from public.customer_orders where id=line.order_id and company_id=c for update;
   if ord.status in ('completed','cancelled') then raise exception 'Order is closed';end if;
   select * into progress from public.order_progress where id=line.id and company_id=c for update;
   if op='review' then
     if progress.id is not null or rev<>0 or q>line.quantity then raise exception 'Check the previously fulfilled quantity';end if;
     insert into public.order_progress(id,company_id,item_id,due_date,fulfilled,revision)
      values(line.id,c,item,(p_payload->>'due_date')::date,q,1);
     return jsonb_build_object('id',line.id,'operation',p_operation,'action',op,'opening_fulfilled',q,'due_date',p_payload->>'due_date');
   end if;
   if progress.id is null or rev<>progress.revision then raise exception 'Review the latest order quantities first';end if;
   if op='schedule' then
     update public.order_progress set due_date=(p_payload->>'due_date')::date,revision=revision+1 where id=line.id;
     return jsonb_build_object('id',line.id,'operation',p_operation,'action',op,'due_date',p_payload->>'due_date');
   end if;
   if ord.status='pending' then raise exception 'Confirm the order first';end if;
 end if;
 if not exists(select from public.inventory_items where id=item and stage='finished' and (catalogue_company=c or catalogue_company is null)) then raise exception 'Invalid finished product';end if;
 perform private.lock_inventory(array[item]);
 perform private.lock_company_inventory(c,array[item]);
 select * into strict s from public.finished_packing where company_id=c and item_id=item;
 if p_operation='inventory.packing' then
   if rev<>s.revision or (p_payload->>'total')::numeric is distinct from s.total then raise exception 'Stock changed. Refresh and recount.';end if;
   if op='classify' and q<=s.unclassified and (not s.verified or s.unclassified>0) then
     perform private.packing_delta(c,item,op,q,s.unclassified-q,0,null,'Verified opening count',true);
   elsif op='pack' and q>0 and q<=s.unpacked and s.verified and s.unclassified=0 then
     perform private.packing_delta(c,item,op,q,-q,0,null,'Packing transfer');
   else raise exception 'Verify stock and check unpacked quantity';end if;
   return jsonb_build_object('operation',p_operation,'id',item,'quantity',q,'action',op);
 end if;
 if q<=0 then raise exception 'Enter a positive quantity';end if;
 if op='reserve' and s.verified and q<=s.ready and q<=line.quantity-progress.fulfilled-progress.reserved
    and p_payload->>'manual_confirmation'='true' then
    perform private.packing_delta(c,item,op,0,0,q,line.id::text,'Manual reservation');
    update public.order_progress set reserved=reserved+q,revision=revision+1 where id=line.id;
 elsif op='release' and q<=progress.reserved then
    perform private.packing_delta(c,item,op,0,0,-q,line.id::text,'Manual release');
    update public.order_progress set reserved=reserved-q,revision=revision+1 where id=line.id;
 elsif op='dispatch' and q<=progress.reserved and p_payload->>'invoice_confirmation'='true' then
    perform private.packing_delta(c,item,'dispatch',0,0,-q,line.id::text,'Release to linked invoice');
    result:=private.perform_before_packing('sale.post',jsonb_build_object(
       'company_id',c,'customer_name',ord.customer_name,'customer_phone',ord.customer_phone,
       'sale_date',(now() at time zone 'Asia/Colombo')::date,'payment_method','credit','document_status','delivered','amount_paid',0,
       'items',jsonb_build_array(jsonb_build_object('item_id',item,'quantity',q,'unit_price',line.unit_price,'discount',0))),p_actor);
    insert into public.order_dispatches(sale_id,company_id,line_id,quantity) values((result->>'id')::uuid,c,line.id,q);
    update public.order_progress set reserved=reserved-q,fulfilled=fulfilled+q,revision=revision+1 where id=line.id;
 else raise exception 'Check reservation, packed stock and outstanding quantity';end if;
 return jsonb_build_object('id',line.id,'operation',p_operation,'action',op,'quantity',q,'invoice',result);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.packing_movement(),private.transfer_pack_state(),
 private.release_order_stock(),private.packing_delta(uuid,uuid,text,numeric,numeric,numeric,text,text,boolean) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
