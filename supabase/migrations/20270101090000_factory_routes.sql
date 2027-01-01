begin;
-- Preserve historical Pellet bins as loose stock. Packing moves cost between
-- company-owned bins without changing total kg or creating another RM type.
alter table public.factory_bins drop constraint factory_bins_store_check,
 add constraint factory_bins_store_check check(store in ('Pure','Waste','Shredded','Crushed','Washed','Dried','Hopper dried','Pellet','Packed pellet','Damaged'));

-- Bind an effective master rate explicitly to the approved company and method.
create table public.factory_rate_methods(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 rate_id uuid not null references public.piecework_rates,
 method text not null check(method in ('Machine','Manual')),enabled boolean not null,
 actor uuid not null,updated_at timestamptz not null default clock_timestamp(),
 unique(company_id,rate_id,method)
);
alter table public.factory_rate_methods enable row level security;
revoke all on public.factory_rate_methods from public,anon,authenticated;
grant select on public.factory_rate_methods to authenticated;
create policy factory_method_read on public.factory_rate_methods for select to authenticated
 using(private.has_company_any_permission(company_id,array['inventory.read','production.read','system.admin']));

create or replace view public.inventory_watch with(security_invoker=true) as
select p.*,coalesce(t.minimum,0) as minimum, i.catalogue_company,i.product_category,
 s.packed,s.unpacked,s.reserved,s.ready,s.unclassified,s.verified
from public.company_inventory_position p
join public.inventory_items i on i.id=p.item_id
left join public.stock_minimums t using(company_id,item_id)
left join public.finished_packing s on s.company_id=p.company_id and s.item_id=p.item_id;

-- Abort if a preceding dispatcher has changed. Keep existing posting, locking,
-- rate snapshots and accounting functions as the only financial write path.
create function pg_temp.patch_factory(fn regprocedure, anchor text, replacement text)
returns void language plpgsql as $$
declare body text:=pg_get_functiondef(fn);
begin
 if array_length(string_to_array(body,anchor),1)<>2 then raise exception 'Review % before applying %',fn,anchor;end if;
 execute replace(body,anchor,replacement);
end $$;

do $patch$
declare f regprocedure:='private.perform_before_delivery(text,jsonb,uuid)';
 m regprocedure:='private.perform_before_employee_period(text,jsonb,uuid)';
 s regprocedure:='private.snapshot_machine()';
begin
 perform pg_temp.patch_factory(f,$$if op in ('enable','label') then$$,$$
 if op='rate_method' then
   perform private.assert_permission('system.admin');
   if not exists(select from public.piecework_rates pr join public.conversion_types ct on ct.id=pr.conversion_type_id
     where pr.id=(b->>'rate_id')::uuid and lower(ct.name) in ('washing','dryer')) then raise exception 'Choose a washing or dryer rate';end if;
   insert into public.factory_rate_methods(company_id,rate_id,method,enabled,actor)
    values(c,(b->>'rate_id')::uuid,b->>'method',(b->>'enabled')::boolean,p_actor)
    on conflict(company_id,rate_id,method) do update set enabled=excluded.enabled,actor=excluded.actor,updated_at=clock_timestamp()
    returning id into item;
   return jsonb_build_object('id',item,'operation',p_operation);
 end if;
 if op in ('enable','label') then$$);
 perform pg_temp.patch_factory(f,$$when 'Hopper Dryer' then src.store='Dried'$$,$$when 'Hopper Dryer' then src.store in ('Crushed','Dried')$$);
 perform pg_temp.patch_factory(f,$$src.store not in ('Crushed','Dried','Hopper dried')$$,$$src.store not in ('Hopper dried','Pellet')$$);
 perform pg_temp.patch_factory(f,$$else src.store in ('Crushed','Dried','Hopper dried')$$,$$else src.store in ('Crushed','Hopper dried')$$);
 perform pg_temp.patch_factory(f,$$src.store not in ('Pellet','Waste')$$,$$src.store not in ('Packed pellet','Waste')$$);
 perform pg_temp.patch_factory(f,$$when 'pack' then 'inventory.write'$$,$$when 'pack' then 'inventory.write' when 'pellet_pack' then 'inventory.write' when 'pellet_unpack' then 'inventory.write'$$);
 perform pg_temp.patch_factory(f,$$'run','material_sale','opening'$$,$$'run','material_sale','opening','pellet_pack','pellet_unpack'$$);
 perform pg_temp.patch_factory(f,$$elsif op='process' then$$,$$
 elsif op in ('pellet_pack','pellet_unpack') then
   if src.store<>(case when op='pellet_pack' then 'Pellet' else 'Packed pellet' end)
      or length(trim(coalesce(b->>'method',''))) not between 1 and 100 then
     raise exception 'Check pellet source and packing method';
   end if;
   target:=case when op='pellet_pack' then 'Packed pellet' else 'Pellet' end;
   dst:=private.factory_bin(c,ev.rm_id,target,'',p_actor);
   perform private.lock_inventory(array[src.id,dst]);
   perform private.lock_company_inventory(c,array[src.id,dst]);
   cost:=private.company_inventory_cost(c,src.id,qty);
   if cost is null or cost<=0 then raise exception 'Review pellet inventory value';end if;
   ev.output_id:=dst;ev.output_qty:=qty;ev.details:=jsonb_build_object('method',trim(b->>'method'),'value',cost);
   j:=private.post_journal(d,'Pellet packing change','factory',ev.id,jsonb_build_array(
     jsonb_build_object('account_code','CHIP_INVENTORY','description',target,'debit',cost,'credit',0),
     jsonb_build_object('account_code','CHIP_INVENTORY','description',src.store,'credit',cost,'debit',0)),p_actor);
   perform private.apply_stock(src.id,-qty,-cost,d,'factory',ev.id,j,src.store,p_actor);
   perform private.apply_stock(dst,qty,cost,d,'factory',ev.id,j,target,p_actor);
 elsif op='process' then$$);
 perform pg_temp.patch_factory(f,$$target:='Pure';$$,$$
     if outq=qty or jsonb_typeof(b->'waste') is distinct from 'array'
       or exists(select 1 from jsonb_array_elements(b->'waste') w group by (w->>'category')::uuid having count(*)>1)
     then raise exception 'Check pure weight and combine duplicate waste categories';end if;
     target:='Pure';$$);
 perform pg_temp.patch_factory(f,$$ev.crew:=workers;$$,$$
 if op not in ('qc','process','opening','material_sale') and cardinality(workers)<>jsonb_array_length(b->'crew')
 then raise exception 'Choose each employee once';end if;
 ev.crew:=workers;$$);
 perform pg_temp.patch_factory(f,$$when 'Dryer' then m.kind ilike '%dryer%'$$,$$when 'Dryer' then m.kind ilike '%dryer%' and m.kind not ilike '%hopper%'$$);
 perform pg_temp.patch_factory(f,$$if not exists(select from public.machines m where m.company_id=c$$,$$
   if ev.process in ('Washing','Dryer') and exists(
     select from jsonb_array_elements(b->'workers') w where not exists(
       select from public.factory_rate_methods a where a.company_id=c and a.rate_id=(w->>'rate_id')::uuid
       and a.enabled and a.method=coalesce(b->>'method','Machine')))
   then raise exception 'No approved company rate for this processing method';end if;
   if coalesce(b->>'method','Machine') not in ('Manual','Machine') then raise exception 'Unknown processing method';end if;
   if b->>'method'='Manual' then
     if ev.process not in ('Washing','Dryer') or b->>'machine' is not null then raise exception 'Manual work is only available for washing and drying without a machine';end if;
     ev.details:=jsonb_build_object('method','Manual');
   elsif not exists(select from public.machines m where m.company_id=c$$);
 perform pg_temp.patch_factory(f,$$ev.loss:=qty-outq;$$,$$ev.loss:=qty-outq;
   perform set_config('app.manual_process',case when b->>'method'='Manual' then ev.process else '' end,true);$$);
 perform pg_temp.patch_factory(f,$$ev.conversion_id:=(res->>'id')::uuid;$$,$$
   perform set_config('app.manual_process','',true);
   ev.conversion_id:=(res->>'id')::uuid;$$);
 perform pg_temp.patch_factory(m,$$if not found or m.status<>'Active' or$$,$$
 if p_operation='conversion.post' and current_setting('app.factory',true)='process'
   and current_setting('app.manual_process',true) in ('Washing','Dryer') and mid is null then
   return private.perform_before_machine_master(p_operation,p_payload,p_actor);
 end if;
 if not found or m.status<>'Active' or (current_setting('app.factory',true) in ('process','run') and coalesce(m.operational_state,'Operational')<>'Operational') or$$);
 perform pg_temp.patch_factory(s,$$new.machine_id:=nullif$$,$$
 if tg_table_name='conversions' and current_setting('app.factory',true)='process'
    and current_setting('app.manual_process',true) in ('Washing','Dryer') then
   new.machine_id:=null;new.machine:='Manual';return new;
 end if;
 new.machine_id:=nullif$$);
 perform pg_temp.patch_factory(f,$$kg:=(b->>'damage_kg')::numeric;$$,$$
     if not b ? 'route' then b:=b||'{"route":"Crusher"}'::jsonb;end if;
     kg:=(b->>'damage_kg')::numeric;$$);
 perform pg_temp.patch_factory(f,$$elsif op='pack' then$$,$$
   if coalesce(b->>'destination','inventory')<>'inventory' then
     if b->>'confirmed' is distinct from 'true' or outq<=0 or length(trim(coalesce(b->>'reason',''))) not between 1 and 500
       or not exists(select from public.finished_packing where company_id=c and item_id=ev.output_id and verified and unclassified=0)
       then raise exception 'Verify stock, approved units and exception reason';end if;
     ev.details:=ev.details||jsonb_build_object('destination',b->>'destination','reason',trim(b->>'reason'));
     if b->>'destination'='pack' then
       perform private.assert_permission('inventory.write');
       if length(trim(coalesce(b->>'method',''))) not between 1 and 100 then raise exception 'Enter packing method';end if;
       ev.details:=ev.details||jsonb_build_object('method',trim(b->>'method'));
       perform private.packing_delta(c,ev.output_id,'pack',outq,-outq,0,ev.id::text,b->>'reason');
     elsif b->>'destination'='sale' then
       perform private.assert_permission('sales.write');
       if length(trim(coalesce(b->>'customer',''))) not between 1 and 160 or coalesce((b->>'price')::numeric,0)<=0
         or (b->>'price')::numeric<>round((b->>'price')::numeric,2) then raise exception 'Enter customer and unit price';end if;
       perform set_config('app.direct_units',jsonb_build_object(ev.output_id::text,outq)::text,true);
       res:=private.perform_before_factory('sale.post',jsonb_build_object('company_id',c,'customer_name',b->>'customer',
        'sale_date',d,'payment_method','credit','document_status','delivered','amount_paid',0,
        'items',jsonb_build_array(jsonb_build_object('item_id',ev.output_id,'quantity',outq,'unit_price',b->'price','discount',0))),p_actor);
       perform set_config('app.direct_units','',true);
       ev.sale_id:=(res->>'id')::uuid;
     else raise exception 'Invalid QC destination';end if;
   end if;
 elsif op='pack' then$$);
end $patch$;
notify pgrst,'reload schema';
commit;
