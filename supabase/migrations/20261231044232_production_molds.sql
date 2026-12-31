begin;
create extension if not exists btree_gist with schema extensions;
set local search_path = pg_catalog,public,extensions;

-- Each physical tool keeps its identity even when the product is renamed.
create table public.molds (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies,
 product_id uuid not null references public.inventory_items,
 prefix text not null check(length(prefix)>0),
 serial_no bigint not null check(serial_no>0),
 code text generated always as (prefix||'-M'||case when serial_no<10 then '0' else '' end||serial_no::text) stored,
 acquired_on date not null check(isfinite(acquired_on)),
 status text not null check(status in ('Active','Maintenance','Damaged','Retired')),
 location text not null check(length(trim(location)) between 1 and 120),
 notes text not null default '' check(length(notes)<=2000),
 revision integer not null default 0, updated_by uuid not null, updated_at timestamptz not null default now(),
 unique(company_id,code), unique(company_id,prefix,serial_no), unique(company_id,product_id,id)
);
create index molds_product on public.molds(product_id,company_id);
create table public.production_plans (
 id uuid primary key default gen_random_uuid(),
 company_id uuid not null references public.companies,
 product_id uuid not null references public.inventory_items,
 machine_id uuid not null, mold_id uuid,
 starts_at timestamptz not null, ends_at timestamptz not null,
 units integer not null check(units>0), notes text not null default '' check(length(notes)<=2000),
 cancelled boolean not null default false,
 revision integer not null default 0, updated_by uuid not null, updated_at timestamptz not null default now(),
 check(isfinite(starts_at) and isfinite(ends_at) and starts_at<ends_at),
 foreign key(company_id,machine_id) references public.machines(company_id,id),
 foreign key(company_id,product_id,mold_id) references public.molds(company_id,product_id,id),
 constraint mold_booking exclude using gist (mold_id with =, tstzrange(starts_at,ends_at,'[)') with &&)
   where (not cancelled and mold_id is not null),
 constraint machine_booking exclude using gist (machine_id with =, tstzrange(starts_at,ends_at,'[)') with &&)
   where (not cancelled)
);
create index production_plan_period on public.production_plans(company_id,starts_at);
create index production_plan_machine on public.production_plans(machine_id);
create index production_plan_mold on public.production_plans(mold_id);
create index production_plan_product on public.production_plans(product_id);

alter table public.molds enable row level security;
alter table public.production_plans enable row level security;
create policy molds_read on public.molds for select to authenticated
 using(private.has_company_any_permission(company_id,array['production.read']));
create policy plans_read on public.production_plans for select to authenticated
 using(private.has_company_any_permission(company_id,array['production.read']));

-- Use the same product-derived labels and suggested next number for the form and the command.
create view public.mold_catalog with(security_invoker=true) as
with products as (
 select p.company_id,p.id,p.name product_name,p.is_active,
 regexp_replace(trim(p.name),'[[:space:]]+(stand|mold)$','','i')||' Mold' mold_name,
 coalesce((select m.prefix from public.molds m where m.product_id=p.id and m.company_id=p.company_id limit 1),
   coalesce(trim_scale(p.size_inches::numeric)::text,'')||
   coalesce(nullif((select string_agg(upper(left(w,1)),'' order by n)
      from regexp_split_to_table(regexp_replace(trim(coalesce(p.product_type,p.name)),'[[:space:]]+stand$','','i'),
      '[^a-zA-Z0-9]+') with ordinality words(w,n)),''),'P')) prefix
 from public.production_products p
 where private.has_company_any_permission(p.company_id,array['production.read','production.write'])
)
select p.*,coalesce((select max(m.serial_no) from public.molds m where m.company_id=p.company_id and m.prefix=p.prefix),0)+1 next_no
 from products p;
revoke all on public.molds,public.production_plans,public.mold_catalog from public,anon,authenticated;
grant select on public.molds,public.production_plans,public.mold_catalog to authenticated;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_molds;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 c uuid:=private.current_company_id(); b jsonb:=p_payload;
 product uuid; tool public.molds; label public.mold_catalog; machine public.machines;
 booking public.production_plans; qty integer; stamp timestamptz; finish timestamptz;
 problem text; first_code text;
begin
 if p_operation not in ('mold.create','mold.update','plan.save','plan.cancel') then
   return private.perform_before_molds(p_operation,b,p_actor);
 end if;
 if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
    or (b->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company';end if;
 perform private.assert_permission('production.write');

 if p_operation='mold.update' then
   update public.molds set status=b->>'status',location=trim(b->>'location'),notes=coalesce(b->>'notes',''),
     acquired_on=(b->>'acquired_on')::date,revision=revision+1,updated_by=p_actor,updated_at=now()
   where company_id=c and id=(b->>'id')::uuid and revision=(b->>'revision')::int returning * into tool;
   if not found then raise exception 'Mold changed or unavailable. Refresh and try again.';end if;
   return jsonb_build_object('id',tool.id,'code',tool.code);
 end if;
 if p_operation='plan.cancel' then
   update public.production_plans set cancelled=true,revision=revision+1,updated_by=p_actor,updated_at=now()
   where company_id=c and id=(b->>'id')::uuid and revision=(b->>'revision')::int and not cancelled returning * into booking;
   if not found then raise exception 'Plan changed or unavailable. Refresh and try again.';end if;
   return jsonb_build_object('id',booking.id);
 end if;

 product:=(b->>'product_id')::uuid;
 perform 1 from public.inventory_items where id=product and stage='finished' and is_active
   and (catalogue_company is null or catalogue_company=c) for share;
 if not found then raise exception 'Choose an active product for this company';end if;
 if p_operation='mold.create' then
   qty:=(b->>'quantity')::int;
   if qty is null or qty not between 1 and 1000 then raise exception 'Enter a quantity from 1 to 1000';end if;
   -- Serialize the short numbering step, including products sharing the same initials.
   perform pg_advisory_xact_lock(hashtextextended('molds:'||c::text,0));
   select * into strict label from public.mold_catalog where id=product and company_id=c;
   for i in 1..qty loop
     insert into public.molds(company_id,product_id,prefix,serial_no,acquired_on,status,location,notes,updated_by)
     values(c,product,label.prefix,label.next_no+i-1,(b->>'acquired_on')::date,b->>'status',trim(b->>'location'),coalesce(b->>'notes',''),p_actor)
     returning * into tool;
     if i=1 then first_code:=tool.code;end if;
   end loop;
   return jsonb_build_object('id',tool.id,'first_code',first_code,'code',tool.code,'quantity',qty);
 end if;

 stamp:=(b->>'starts_at')::timestamptz;
 finish:=(b->>'ends_at')::timestamptz;
 if stamp is null or finish is null or stamp>=finish then raise exception 'End time must follow start time';end if;
 select * into machine from public.machines where id=(b->>'machine_id')::uuid and company_id=c
   and status='Active' and coalesce(operational_state,'Operational')='Operational'
   and private.option_key(category)='production' for share;
 if not found then raise exception 'Select an available production machine';end if;
 if private.option_key(machine.kind)='injection molding machine' then
   if not private.machine_eligible(c,machine.category,machine.kind,true) then raise exception 'Injection molding is disabled';end if;
   select * into tool from public.molds where id=(b->>'mold_id')::uuid and company_id=c and product_id=product
     and status='Active' and acquired_on <= (stamp at time zone 'Asia/Colombo')::date for share;
   if not found then raise exception 'Select an active mold for this product and date';end if;
 elsif b->>'mold_id' is not null then
   raise exception 'Only injection molding machines use molds';
 end if;

 if b->>'id' is null then
   insert into public.production_plans(company_id,product_id,machine_id,mold_id,starts_at,ends_at,units,notes,updated_by)
   values(c,product,machine.id,tool.id,stamp,finish,(b->>'units')::integer,coalesce(b->>'notes',''),p_actor)
   returning * into booking;
 else
   update public.production_plans set product_id=product,machine_id=machine.id,mold_id=tool.id,
     starts_at=stamp,ends_at=finish,units=(b->>'units')::integer,notes=coalesce(b->>'notes',''),
     revision=revision+1,updated_by=p_actor,updated_at=now()
   where company_id=c and id=(b->>'id')::uuid and revision=(b->>'revision')::int and not cancelled returning * into booking;
   if not found then raise exception 'Plan changed or unavailable. Refresh and try again.';end if;
 end if;
 return jsonb_build_object('id',booking.id);
exception when exclusion_violation then
 get stacked diagnostics problem=constraint_name;
 if problem='mold_booking' then raise exception 'This mold is already booked for that time. Choose another code or time.';
 elsif problem='machine_booking' then raise exception 'This machine is already booked for that time. Choose another machine or time.';
 else raise;end if;
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_molds(text,jsonb,uuid) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
