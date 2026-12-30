begin;

-- Restore suggestions missed by earlier type-only edits, respecting inactive choices.
insert into public.production_options(company_id,field,parent,label,created_by)
select distinct catalogue_company,'product_type',product_category,product_type,null::uuid
from public.inventory_items
where stage='finished' and catalogue_company is not null and product_category is not null
  and private.option_key(product_type) not in ('','_')
on conflict do nothing;

create or replace function private.perform_before_employee_period(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 c uuid:=private.current_company_id();
 mid uuid:=(p_payload->>'machine_id')::uuid;
 m public.machines;
 item public.inventory_items;
 result jsonb;
 eid uuid;
 seq bigint;
 unresolved boolean;
 cat text:=trim(p_payload->>'product_category');
 sz numeric:=(p_payload->>'size_inches')::numeric;
begin
 if p_operation in ('production.replace','conversion.replace') then
   if current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' or c is null or p_actor is null or p_actor is distinct from auth.uid() then
     raise exception 'Invalid company or actor';
   end if;
   if p_operation='production.replace' then
     select * into strict item from public.inventory_items where id=(p_payload#>>'{replacement,finished_item_id}')::uuid and product_category is not null
       and stage='finished' and is_active and catalogue_company=c for share;
     if item.product_category is distinct from p_payload#>>'{replacement,product_category}'
       or item.product_type is distinct from p_payload#>>'{replacement,product_type}'
       or item.selling_price is distinct from (p_payload#>>'{replacement,selling_price}')::numeric then
       raise exception 'Refresh product classification and selling price';
     end if;
   end if;
   -- Some older correction paths dispatch directly to the original posting function.
   mid:=(p_payload#>>'{replacement,machine_id}')::uuid;
   perform set_config('app.post_machine',mid::text,true);
   result:=private.perform_before_machine_master(p_operation,p_payload,p_actor);
   perform set_config('app.post_machine','',true);
   return result;
 end if;
 if p_operation in ('option.save','machine.save','service.save','product.delete','product.upsert','product.reverse','production.post','conversion.post') then
   if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
     raise exception 'Invalid company or actor';
   end if;
 else
   return private.perform_before_machine_master(p_operation,p_payload,p_actor);
 end if;
 if p_operation='option.save' then return private.save_production_option(c,p_payload); end if;
 if p_operation in ('machine.save','service.save') then
   perform private.assert_permission('production.write');
   if mid is not null then
     select * into strict m from public.machines where company_id=c and id=mid for update;
   end if;
   if p_operation='machine.save' then
     if coalesce(trim(p_payload->>'category'),'') in ('','_') or coalesce(trim(p_payload->>'location'),'') in ('','_')
       or coalesce(trim(p_payload->>'kind'),'') in ('','_') then raise exception 'Incomplete machine profile'; end if;
     if mid is null and nullif(trim(p_payload->>'name'),'') is null then
       loop
         insert into private.machine_numbers values(c,lower(trim(p_payload->>'kind')),1)
         on conflict(company_id,kind) do update set last_number=machine_numbers.last_number+1 returning last_number into seq;
         p_payload:=p_payload||jsonb_build_object('name',trim(p_payload->>'kind')||' '||lpad(seq::text,greatest(2,length(seq::text)),'0'));
         exit when not exists(select from private.machine_identities where company_id=c and display_name=lower(trim(p_payload->>'name')));
       end loop;
     end if;
     if exists(select from public.machine_events where machine_id=mid and status in ('Open','In Progress')) and p_payload->>'status'='Active' then
       raise exception 'Resolve outstanding breakdowns first';
     end if;
     insert into public.machines as target(id,company_id,name,category,kind,location,status,model,capacity,notes,image_url)
     values(coalesce(mid,gen_random_uuid()),c,trim(p_payload->>'name'),p_payload->>'category',p_payload->>'kind',p_payload->>'location',p_payload->>'status',p_payload->>'model',p_payload->>'capacity',p_payload->>'notes',p_payload->>'image_url')
     on conflict(id) do update set name=excluded.name,category=excluded.category,kind=excluded.kind,location=excluded.location,status=excluded.status,
     model=excluded.model,capacity=excluded.capacity,notes=excluded.notes,image_url=excluded.image_url,
     auto_repair=target.auto_repair and excluded.status='Under Repair' returning id into mid;
     insert into private.machine_identities values(c,lower(trim(p_payload->>'name')),mid)
     on conflict(company_id,display_name) do nothing;
     if not exists(select from private.machine_identities where company_id=c and display_name=lower(trim(p_payload->>'name')) and machine_id=mid) then
       raise exception 'Machine identity is already reserved';
     end if;
     return jsonb_build_object('ok',true,'operation',p_operation,'id',mid);
   end if;
   insert into public.machine_events as e(id,company_id,machine_id,kind,started,completed,provider,description,cost,status)
   values(coalesce((p_payload->>'event_id')::uuid,gen_random_uuid()),c,mid,p_payload->>'kind',(p_payload->>'started')::timestamp,
   (p_payload->>'completed')::timestamp,p_payload->>'provider',p_payload->>'description',(p_payload->>'cost')::numeric,p_payload->>'status')
   on conflict(id) do update set started=excluded.started,completed=excluded.completed,provider=excluded.provider,
   description=excluded.description,cost=excluded.cost,status=excluded.status
   where e.machine_id=mid and e.kind=excluded.kind returning id into strict eid;
   if p_payload->>'kind'='Breakdown' then
     select exists(select from public.machine_events where machine_id=mid and status in ('Open','In Progress')) into unresolved;
     if m.status<>'Inactive' and (unresolved or m.auto_repair) then
       update public.machines set status=case when unresolved then 'Under Repair' else 'Active' end,
       auto_repair=unresolved and (m.auto_repair or m.status='Active') where id=mid;
     end if;
   end if;
   return jsonb_build_object('ok',true,'operation',p_operation,'id',eid);
 end if;
 if p_operation like 'product.%' then
   if p_payload->>'id' is not null then
     select * into strict item from public.inventory_items where id=(p_payload->>'id')::uuid and stage='finished'
     and (catalogue_company=c or catalogue_company is null) for update;
   end if;
   if p_operation in ('product.delete','product.reverse') then
     if item.id is null then raise exception 'Product identity required'; end if;
     return private.perform_before_machine_master('product.reverse',p_payload,p_actor);
   end if;
   cat:=regexp_replace(cat,'[[:space:]]+',' ','g');
   if nullif(trim(p_payload->>'product_type'),'') is null then raise exception 'Product type is required'; end if;
   if coalesce(cat,'')='' or (lower(cat)='frame stand' and (sz is null or sz<=0 or sz::text in ('NaN','Infinity'))) then raise exception 'Check category and size'; end if;
   if p_payload->>'selling_price' is null or (p_payload->>'selling_price')::numeric<=0
      or (p_payload->>'selling_price')::numeric<>round((p_payload->>'selling_price')::numeric,2) then
     raise exception 'Enter a positive selling price with up to two decimals';
   end if;
   p_payload:=p_payload||jsonb_build_object('product_type',regexp_replace(trim(p_payload->>'product_type'),'[[:space:]]+',' ','g'));
   -- For classified edits the legacy writer must keep the previous type until
   -- the final update. Otherwise the unique index sees a mixed configuration
   -- and the option trigger cannot see the old type on a type-only edit.
   result:=private.perform_before_machine_master(p_operation,
     case when item.product_category is not null and nullif(trim(item.product_type),'') is not null
       then p_payload||jsonb_build_object('product_type',item.product_type)
       else p_payload end,p_actor);
   update public.inventory_items set product_category=cat,product_type=p_payload->>'product_type',size_inches=case when lower(cat)='frame stand' then sz end,
   catalogue_company=c where id=(result->>'id')::uuid;
   return result;
 end if;
 select * into m from public.machines where company_id=c and id=mid for update;
 if not found or m.status<>'Active' or
 not private.machine_eligible(c,m.category,m.kind,p_operation='production.post') then raise exception 'Machine unavailable. Refresh and select an active eligible machine.'; end if;
 if p_operation='production.post' then
   select * into item from public.inventory_items where id=(p_payload->>'finished_item_id')::uuid and stage='finished' and is_active and catalogue_company=c for share;
   if not found or item.product_category is null or item.product_category is distinct from p_payload->>'product_category' or item.product_type is distinct from p_payload->>'product_type' or item.selling_price is distinct from (p_payload->>'selling_price')::numeric then raise exception 'Refresh product classification and selling price'; end if;
   p_payload:=p_payload||jsonb_build_object('machine',m.name,'finished_item_name',item.name);
 end if;
 perform set_config('app.post_machine',mid::text,true);
 result:=private.perform_before_machine_master(p_operation,p_payload,p_actor);
 perform set_config('app.post_machine','',true);
 return result;
end $$;

commit;
