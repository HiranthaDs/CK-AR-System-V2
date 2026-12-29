begin;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('machine-images','machine-images',false,5242880,array['image/jpeg','image/png','image/webp']);
create policy machine_photo_add on storage.objects for insert to authenticated
with check(bucket_id='machine-images' and private.has_company_permission(((storage.foldername(name))[1])::uuid,'production.write'));
create policy machine_photo_view on storage.objects for select to authenticated
using(bucket_id='machine-images' and private.has_company_any_permission(((storage.foldername(name))[1])::uuid,array['production.read','inventory.read']));
alter table public.inventory_items add product_category text, add size_inches numeric,
 add catalogue_company uuid references public.companies;
-- The former trigger saved the old free-form type as a category.
-- Keep existing saved suggestions, capture only explicitly classified categories from here on.
drop trigger product_saved_suggestions on public.inventory_items;
create function private.save_product_category() returns trigger language plpgsql set search_path='' as $$
begin
  perform private.remember_field_suggestion(null,'product_category',new.product_category);
  return new;
end $$;
create trigger product_saved_suggestions after insert or update of product_category on public.inventory_items
for each row when(new.product_category is not null) execute function private.save_product_category();

create unique index finished_configuration on public.inventory_items
(catalogue_company,lower(regexp_replace(trim(product_category),'[[:space:]]+',' ','g')),
lower(regexp_replace(trim(product_type),'[[:space:]]+',' ','g')),coalesce(size_inches,0))
where product_category is not null;
create policy scoped_finished_items on public.inventory_items as restrictive for select to authenticated
using(catalogue_company is null or private.has_company_any_permission(catalogue_company,array['inventory.read','production.read','sales.read','reports.read','dashboard.read']));
create view public.production_products with (security_invoker=true) as
 select c.id company_id,i.* from public.inventory_items i join public.companies c
 on i.catalogue_company is null or i.catalogue_company=c.id where i.stage='finished';
grant select on public.production_products to authenticated;

create table public.machines(
 id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies,
 name text not null check(length(trim(name)) between 1 and 100),
 category text not null check(trim(category)<>''), kind text not null check(trim(kind)<>''),
 location text not null check(trim(location)<>''), status text not null check(status in ('Active','Inactive','Under Repair')),
 model text, capacity text, notes text, image_url text check(coalesce(image_url,'')='' or (split_part(image_url,'/',1)=company_id::text
   and image_url ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](jpg|png|webp)$')), auto_repair boolean default false not null,
 unique(company_id,id));
create unique index machine_names on public.machines(company_id,lower(trim(name)));
create table private.machine_numbers(company_id uuid,kind text,last_number bigint,primary key(company_id,kind));
create table private.machine_identities(company_id uuid, display_name text, machine_id uuid not null, primary key(company_id,display_name));
create table public.machine_events(
 id uuid primary key default gen_random_uuid(),company_id uuid not null,machine_id uuid not null,
 kind text not null check(kind in ('Maintenance','Breakdown')), started timestamp not null,
 completed timestamp, provider text, description text not null check(trim(description)<>''),
 cost numeric(16,2) not null default 0 check(cost>=0 and cost::text<>'NaN'),
 status text not null check(status in ('Open','In Progress','Fixed','Serviced')),
 foreign key(company_id,machine_id) references public.machines(company_id,id),
 check(completed>=started),
 check(case when kind='Maintenance' then status='Serviced' and completed is not null and coalesce(trim(provider),'')<>''
 else status<>'Serviced' and (status='Fixed')=(completed is not null) end));
create index service_history on public.machine_events(company_id,machine_id,started);
alter table public.production_runs add selling_price_snapshot numeric, add product_category_snapshot text, add product_type_snapshot text, add machine_id uuid,add foreign key(company_id,machine_id) references public.machines(company_id,id);
alter table public.conversions add machine_id uuid,add machine text,add foreign key(company_id,machine_id) references public.machines(company_id,id);
create index run_machine on public.production_runs(company_id,machine_id,production_date);
create index conversion_machine on public.conversions(company_id,machine_id,conversion_date);
-- Explicit projections omit operator, worker and earning records.
create view public.machine_postings with (security_invoker=true) as
 select id,company_id,machine_id,machine,reference_no,production_date as activity_date,
   'Production'::text as activity, output_quantity as quantity,status::text as status
 from public.production_runs where machine_id is not null
 union all
 select id,company_id,machine_id,machine,reference_no,conversion_date,'Conversion',output_kg,status::text
 from public.conversions where machine_id is not null;
grant select on public.machine_postings to authenticated;

alter table public.machines enable row level security;
alter table public.machine_events enable row level security;
revoke all on public.machines,public.machine_events from public,anon,authenticated;
grant select on public.machines,public.machine_events to authenticated;
create policy machine_read on public.machines for select to authenticated using(private.has_company_any_permission(company_id,array['production.read','inventory.read']));
create policy service_read on public.machine_events for select to authenticated using(private.has_company_any_permission(company_id,array['production.read']));
create table private.machine_audit(actor uuid,changed_at timestamptz default now(),previous jsonb,current_record jsonb);
create function private.audit_machine() returns trigger language plpgsql set search_path='' as $$
begin
 insert into private.machine_audit(actor,previous,current_record) values(auth.uid(),to_jsonb(old),to_jsonb(new));
 return new;
end $$;
create trigger machine_log after insert or update on public.machines for each row execute function private.audit_machine();
create trigger service_log after insert or update on public.machine_events for each row execute function private.audit_machine();

-- Existing operations, stock journals and wage calculations stay in the current dispatcher.
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_machine_master;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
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
 if p_operation in ('machine.save','service.save','product.delete','product.upsert','product.reverse','production.post','conversion.post') then
   if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
     raise exception 'Invalid company or actor';
   end if;
 else
   return private.perform_before_machine_master(p_operation,p_payload,p_actor);
 end if;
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
   result:=private.perform_before_machine_master(p_operation,p_payload,p_actor);
   update public.inventory_items set product_category=cat,size_inches=case when lower(cat)='frame stand' then sz end,
   catalogue_company=c where id=(result->>'id')::uuid;
   return result;
 end if;
 select * into m from public.machines where company_id=c and id=mid for update;
 if not found or m.status<>'Active' or
 (p_operation='production.post' and (m.category<>'Production' or m.kind<>'Injection Molding Machine')) or
 (p_operation='conversion.post' and m.category<>'Conversions') then raise exception 'Machine unavailable. Refresh and select an active eligible machine.'; end if;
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
revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
create function private.snapshot_machine() returns trigger language plpgsql set search_path='' as $$
begin
 new.machine_id:=nullif(current_setting('app.post_machine',true),'')::uuid;
 select name into strict new.machine from public.machines where company_id=new.company_id and id=new.machine_id
 and status='Active' and case when tg_table_name='production_runs' then category='Production' and kind='Injection Molding Machine' else category='Conversions' end for update;
 if tg_table_name='production_runs' then
   select selling_price,product_category,product_type into strict new.selling_price_snapshot,new.product_category_snapshot,new.product_type_snapshot
   from public.inventory_items where id=new.finished_item_id and catalogue_company=new.company_id and is_active;
 end if;
 return new;
end $$;
create trigger zz_run_machine before insert on public.production_runs for each row execute function private.snapshot_machine();
create trigger zz_conversion_machine before insert on public.conversions for each row execute function private.snapshot_machine();
commit;
