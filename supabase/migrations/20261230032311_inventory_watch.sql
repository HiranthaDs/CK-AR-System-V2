begin;
create table public.stock_minimums(
 company_id uuid not null references public.companies(id) on delete cascade,
 item_id uuid not null references public.inventory_items(id) on delete cascade,
 minimum numeric(20,6) not null check(minimum>=0 and minimum<'Infinity'::numeric),
 updated_by uuid not null references auth.users(id),
 updated_at timestamptz not null default now(),
 primary key(company_id,item_id)
);
alter table public.stock_minimums enable row level security;
revoke all on public.stock_minimums from public,anon,authenticated;
grant select on public.stock_minimums to authenticated;
create policy minimum_read on public.stock_minimums for select to authenticated
 using(private.has_company_permission(company_id,'inventory.read'));

create view public.inventory_watch with(security_invoker=true) as
select p.*,coalesce(t.minimum,0) as minimum, i.catalogue_company
from public.company_inventory_position p
join public.inventory_items i on i.id=p.item_id
left join public.stock_minimums t using(company_id,item_id);

-- Walk backwards from today's owned quantity so migrated opening stock is preserved.
create view public.inventory_ledger with(security_invoker=true) as
select m.id,m.company_id,m.item_id,m.movement_date,m.created_at,m.reason,m.quantity_delta,m.value_delta,
 m.source_type,m.source_id,i.name as item_name,i.unit,i.stage,i.sku,
 coalesce(b.quantity_on_hand,0)-coalesce(sum(m.quantity_delta) over
  (partition by m.company_id,m.item_id order by m.id desc rows between unbounded preceding and 1 preceding),0) as balance,
 coalesce(p.reference_no,c.reference_no,r.reference_no,s.invoice_no,s.reference_no,a.reference_no) as reference_no,
 coalesce(p.machine,c.machine) as machine, e.name as operator_name, u.display_name as actor
from public.stock_movements m
join public.inventory_items i on i.id=m.item_id
left join public.company_inventory_balances b using(company_id,item_id)
left join public.production_runs p on p.id=m.source_id and p.company_id=m.company_id
left join public.conversions c on c.id=m.source_id and c.company_id=m.company_id
left join public.raw_material_purchases r on r.id=m.source_id and r.company_id=m.company_id
left join public.sales s on s.id=m.source_id and s.company_id=m.company_id
left join public.stock_adjustments a on a.id=m.source_id and a.company_id=m.company_id
left join public.employees e on e.company_id=m.company_id and e.id=p.operator_employee_id
left join public.profiles u on u.user_id=m.created_by;
revoke all on public.inventory_watch,public.inventory_ledger from public,anon,authenticated;
grant select on public.inventory_watch,public.inventory_ledger to authenticated;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_stock_minimum;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c uuid; item uuid; amount numeric;
begin
 if p_operation is distinct from 'inventory.minimum' then
   return private.perform_before_stock_minimum(p_operation,p_payload,p_actor);
 end if;
 c:=private.current_company_id();
 if c is null or c is distinct from (p_payload->>'company_id')::uuid or p_actor is null
   or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
   or not private.has_company_permission(c,'inventory.write') then
   raise exception using errcode='42501',message='Inventory write permission required';
 end if;
 item:=(p_payload->>'item_id')::uuid;
 amount:=(p_payload->>'minimum')::numeric;
 if amount is null or amount<0 or amount>=1e14 or amount<>round(amount,6)
 or not exists(select from public.inventory_items where id=item and (catalogue_company is null or catalogue_company=c))
 then raise exception 'Check the item and minimum quantity'; end if;
 insert into public.stock_minimums(company_id,item_id,minimum,updated_by) values(c,item,amount,p_actor)
 on conflict(company_id,item_id) do update set minimum=excluded.minimum,updated_by=p_actor,updated_at=now();
 return jsonb_build_object('ok',true,'id',item,'operation',p_operation);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
commit;
