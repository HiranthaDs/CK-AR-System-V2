begin;

create function private.option_key(value text) returns text language sql immutable strict
set search_path='' as $$ select lower(trim(regexp_replace(value,'[[:space:]]+',' ','g'))) $$;

create table public.production_options (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies(id) on delete cascade,
 field text not null check(field in ('machine_category','machine_type','location','model','product_category','product_type','size')),
 parent text not null default '',
 label text not null check(private.option_key(label) not in ('','_')),
 active boolean not null default true,
 production boolean not null default false,
 conversion boolean not null default false,
 created_by uuid default auth.uid(),
 created_at timestamptz not null default now(),
 check((field in ('machine_type','product_type')) = (parent<>'')),
 check(field='machine_type' or not (production or conversion))
);
create unique index production_option_identity on public.production_options
 (company_id,field,private.option_key(parent),private.option_key(label));
alter table public.production_options enable row level security;
revoke all on public.production_options from public,anon,authenticated;
grant select on public.production_options to authenticated;
create policy production_option_read on public.production_options for select to authenticated
 using(private.has_company_any_permission(company_id,array['production.read','inventory.read','production.write']));
create trigger option_log after insert or update on public.production_options
 for each row execute function private.audit_machine();

create function private.seed_production_options(c uuid) returns void language plpgsql set search_path='' as $$
begin
 insert into public.production_options(company_id,field,parent,label,production,conversion,created_by)
 select c,field,parent,label,label='Injection Molding Machine',parent='Conversions',null::uuid
 from (values
 ('machine_category','','Production'),('machine_category','','Conversions'),
 ('machine_type','Production','Injection Molding Machine'),('machine_type','Production','Packing Machine'),
 ('machine_type','Production','Assembly Machine'),('machine_type','Conversions','Crusher Machine'),
 ('machine_type','Conversions','Grinder Machine'),('machine_type','Conversions','Shredder Machine'),
 ('machine_type','Conversions','Mixer Machine'),('machine_type','Conversions','Dryer / Hopper Dryer Machine'),
 ('machine_type','Conversions','Pelletizer Machine'),
 ('location','','Block A'),('location','','Block B'),('location','','Block C'),('location','','Block D'),('location','','Block E'),
 ('product_category','','Frame Stand'),('product_category','','Head Clip'),('product_category','','Hanger Clip'),
 ('product_type','Frame Stand','Double Side Stand'),('product_type','Frame Stand','Single Side Stand'),
 ('product_type','Frame Stand','Multi Side Stand'),('product_type','Frame Stand','Arrow Head Stand'),
 ('product_type','Head Clip','Head Clip Large'),('product_type','Head Clip','Head Clip Small'),('product_type','Head Clip','Arrow Head'),
 ('product_type','Hanger Clip','Crocodile Clip Large'),('product_type','Hanger Clip','Crocodile Clip Small'),
 ('product_type','Hanger Clip','Normal Hanger Clip')) presets(field,parent,label)
 on conflict do nothing;
end $$;
select private.seed_production_options(id) from public.companies;
create function private.seed_production_options() returns trigger language plpgsql set search_path='' as $$
begin
 perform private.seed_production_options(new.id);
 return new;
end $$;
create trigger seed_production_options after insert on public.companies for each row execute function private.seed_production_options();

-- Use one projection for legacy data and for checking references before renames.
create view private.production_labels as
 select m.company_id,v.* from public.machines m cross join lateral (values
 ('machine_category','',m.category),('machine_type',m.category,m.kind),
 ('location','',m.location),('model','',m.model)) v(field,parent,label)
 union all
 select i.catalogue_company,v.* from public.inventory_items i cross join lateral (values
 ('product_category','',i.product_category),('product_type',i.product_category,i.product_type),
 ('size','',trim_scale(i.size_inches)::text)) v(field,parent,label)
 where i.catalogue_company is not null and i.product_category is not null;

insert into public.production_options(company_id,field,parent,label,conversion,created_by)
 select company_id,field,parent,label,field='machine_type' and parent='Conversions',null
 from private.production_labels where private.option_key(label) not in ('','_') on conflict do nothing;

create function private.machine_eligible(c uuid,category_name text,type_name text,is_run boolean)
returns boolean language sql stable set search_path='' as $$
 select exists(select from public.production_options t join public.production_options g
 on g.company_id=t.company_id and g.field='machine_category' and private.option_key(g.label)=private.option_key(t.parent)
 where t.company_id=c and t.field='machine_type' and t.active and g.active
 and private.option_key(t.parent)=private.option_key(category_name)
 and private.option_key(t.label)=private.option_key(type_name)
 and case when is_run then t.production else t.conversion end)
$$;

-- Capture manual entries transactionally. Keep unchanged inactive labels on existing records.
create function private.capture_production_labels() returns trigger language plpgsql set search_path='' as $$
declare
 c uuid;
 v record;
 enabled boolean;
begin
 if tg_table_name='machines' then
   c:=new.company_id;
 else
   c:=new.catalogue_company;
   if c is null or new.product_category is null then return new; end if;
 end if;
 for v in select * from (values
 ('machine_category','',to_jsonb(new)->>'category',to_jsonb(old)->>'category',''),
 ('machine_type',to_jsonb(new)->>'category',to_jsonb(new)->>'kind',to_jsonb(old)->>'kind',to_jsonb(old)->>'category'),
 ('location','',to_jsonb(new)->>'location',to_jsonb(old)->>'location',''),
 ('model','',to_jsonb(new)->>'model',to_jsonb(old)->>'model',''),
 ('product_category','',to_jsonb(new)->>'product_category',to_jsonb(old)->>'product_category',''),
 ('product_type',to_jsonb(new)->>'product_category',to_jsonb(new)->>'product_type',to_jsonb(old)->>'product_type',to_jsonb(old)->>'product_category'),
 ('size','',trim_scale((to_jsonb(new)->>'size_inches')::numeric)::text,trim_scale((to_jsonb(old)->>'size_inches')::numeric)::text,'')
 ) x(field,parent,label,was,previous_parent)
 where private.option_key(label) not in ('','_') and parent is not null
 and (label is distinct from was or parent is distinct from previous_parent or to_jsonb(old)->>'catalogue_company' is distinct from to_jsonb(new)->>'catalogue_company')
 loop
   insert into public.production_options(company_id,field,parent,label,conversion)
   values(c,v.field,v.parent,trim(regexp_replace(v.label,'[[:space:]]+',' ','g')),v.field='machine_type' and v.parent='Conversions')
   on conflict do nothing;
   select active into strict enabled from public.production_options where company_id=c and field=v.field
    and private.option_key(parent)=private.option_key(v.parent) and private.option_key(label)=private.option_key(v.label) for share;
   if not enabled then raise exception 'Inactive option. Select another value or reactivate it in Master Settings.'; end if;
 end loop;
 return new;
end $$;
create trigger machine_options after insert or update of category,kind,location,model on public.machines
 for each row execute function private.capture_production_labels();
create trigger product_options after insert or update of product_category,size_inches,catalogue_company on public.inventory_items
 for each row execute function private.capture_production_labels();

create function private.save_production_option(c uuid,p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare
 f text:=p->>'field';
 par text:=coalesce(p->>'parent','');
 val text:=trim(regexp_replace(p->>'label','[[:space:]]+',' ','g'));
 oid uuid:=(p->>'option_id')::uuid;
 prior public.production_options;
begin
 perform private.assert_permission('production.write');
 if val is null or val in ('','_') or length(val)>100 then raise exception 'Invalid option'; end if;
 if f='size' then
   if val !~ '^[0-9]+([.][0-9]+)?$' or val::numeric<=0 then raise exception 'Enter a positive size in inches'; end if;
   val:=trim_scale(val::numeric)::text;
 end if;
 if oid is not null then
   select * into strict prior from public.production_options where company_id=c and id=oid and field=f and parent=par for update;
   if prior.label<>val and (exists(select from private.production_labels l where l.company_id=c and l.field=f
      and private.option_key(l.parent)=private.option_key(par) and private.option_key(l.label)=private.option_key(prior.label))
     or exists(select from public.production_options t where t.company_id=c and t.field=replace(f,'_category','_type')
       and private.option_key(t.parent)=private.option_key(prior.label) and f in ('product_category','machine_category'))
     or (f='product_category' and private.option_key(prior.label)='frame stand'))
   then raise exception 'This label is in use. Add a new option and deactivate the old one.'; end if;
 elsif f in ('machine_type','product_type') then
   select label into strict par from public.production_options where company_id=c and field=replace(f,'_type','_category')
     and private.option_key(label)=private.option_key(par) and active for share;
 end if;
 if oid is null then
   insert into public.production_options(company_id,field,parent,label,production,conversion)
    values(c,f,par,val,coalesce((p->>'production')::boolean,false),coalesce((p->>'conversion')::boolean,false)) returning id into oid;
 else
   update public.production_options set label=val,active=(p->>'active')::boolean,
    production=(p->>'production')::boolean,conversion=(p->>'conversion')::boolean where id=oid;
 end if;
 return jsonb_build_object('id',oid,'label',val);
exception when unique_violation then raise exception 'Option already exists. Check inactive options in Master Settings.';
end $$;

-- The employee-period migration renamed the production dispatcher. Keep the outer employee wrapper.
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
   result:=private.perform_before_machine_master(p_operation,p_payload,p_actor);
   update public.inventory_items set product_category=cat,size_inches=case when lower(cat)='frame stand' then sz end,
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

create or replace function private.snapshot_machine() returns trigger language plpgsql set search_path='' as $$
begin
 new.machine_id:=nullif(current_setting('app.post_machine',true),'')::uuid;
 select name into strict new.machine from public.machines where company_id=new.company_id and id=new.machine_id
 and status='Active' and private.machine_eligible(company_id,category,kind,tg_table_name='production_runs') for update;
 if tg_table_name='production_runs' then
   select selling_price,product_category,product_type into strict new.selling_price_snapshot,new.product_category_snapshot,new.product_type_snapshot
   from public.inventory_items where id=new.finished_item_id and catalogue_company=new.company_id and is_active;
 end if;
 return new;
end $$;

revoke execute on function private.seed_production_options(uuid),private.seed_production_options(),
 private.machine_eligible(uuid,text,text,boolean),private.capture_production_labels(),
 private.save_production_option(uuid,jsonb) from public,anon,authenticated;
commit;
