begin;
-- Subdivide existing company-owned chip balances, keeping one physical stock ledger.
create table public.factory_labels(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 kind text not null check(kind in ('RM','Waste','Workflow')),name text not null check(length(trim(name)) between 1 and 80),
 actor uuid not null,created_at timestamptz not null default now());
create unique index factory_label_key on public.factory_labels(company_id,kind,lower(name));
create table public.factory_bins(
 id uuid primary key references public.inventory_items,company_id uuid not null references public.companies,
 rm_id uuid not null references public.inventory_items,store text not null check(store in ('Pure','Waste','Shredded','Crushed','Washed','Dried','Hopper dried','Pellet','Damaged')),
 detail text not null default '',unique(company_id,rm_id,store,detail));
create table public.factory_events(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 work_date date not null,process text not null,rm_id uuid references public.inventory_items,
 source_id uuid references public.inventory_items,output_id uuid references public.inventory_items,
 input_qty numeric(20,6) not null,output_qty numeric(20,6) not null,loss numeric(20,6) not null default 0,
 run_id uuid references public.production_runs,conversion_id uuid references public.conversions,
 sale_id uuid references public.sales, crew uuid[] not null default '{}', details jsonb not null default '{}',
 notes text,actor uuid not null,created_at timestamptz not null default clock_timestamp(),
 check(input_qty>0 and output_qty>=0 and loss>=0 and input_qty<'Infinity' and output_qty<'Infinity' and loss<'Infinity'));
create index factory_log on public.factory_events(company_id,work_date desc);
create index factory_run on public.factory_events(run_id,process);
create index factory_conversion on public.factory_events(conversion_id);
create index factory_sale on public.factory_events(sale_id);
alter table public.factory_labels enable row level security;
alter table public.factory_bins enable row level security;
alter table public.factory_events enable row level security;
create policy factory_labels_read on public.factory_labels for select to authenticated using(private.has_company_any_permission(company_id,array['production.read','inventory.read','sales.read']));
create policy factory_bins_read on public.factory_bins for select to authenticated using(private.has_company_any_permission(company_id,array['production.read','inventory.read','sales.read']));
create policy factory_events_read on public.factory_events for select to authenticated using(private.has_company_any_permission(company_id,array['production.read','inventory.read']));
-- Restricted directory for inventory operators without access to HR records.
create view public.factory_crew with(security_barrier=true) as
 select company_id,id,name,employee_no,status from public.employees
 where private.has_company_any_permission(company_id,array['production.read','inventory.read']);
revoke all on public.factory_crew from public,anon,authenticated;
grant select on public.factory_crew to authenticated;
create view public.factory_stores with(security_invoker=true) as
 select b.company_id,i.id,i.name,coalesce(f.store,case i.stage when 'bulk' then 'Bulk RM' else 'Legacy chips' end) store,
 coalesce(f.rm_id,i.id) rm_id,coalesce(r.name,i.name) rm_type,f.detail,b.quantity_on_hand qty
 from public.company_inventory_balances b join public.inventory_items i on b.item_id=i.id
 left join public.factory_bins f on f.id=i.id and b.company_id=f.company_id
 left join public.inventory_items r on r.id=f.rm_id
 where i.stage in ('bulk','chip') and (i.stage='bulk' or f.id is not null or b.quantity_on_hand>0);
create view public.factory_qc with(security_invoker=true) as
 select r.company_id,r.id,r.reference_no,r.production_date,r.output_quantity produced,r.finished_item_id product_id,i.name product,
 f.rm_id,r.output_quantity-coalesce(sum(e.input_qty),0) pending,coalesce(sum(e.output_qty),0) passed,
 coalesce(sum(e.input_qty-e.output_qty),0) damaged
 from public.production_runs r join public.factory_bins f on f.id=r.chip_item_id and f.company_id=r.company_id
 join public.inventory_items i on i.id=r.finished_item_id left join public.factory_events e on e.run_id=r.id and e.process='QC'
 where r.status='posted' group by r.id,i.name,f.rm_id;
revoke all on public.factory_bins,public.factory_events,public.factory_labels,public.factory_stores,public.factory_qc from public,anon,authenticated;
grant select on public.factory_bins,public.factory_events,public.factory_labels,public.factory_stores,public.factory_qc to authenticated;

create function private.factory_bin(c uuid,rm uuid,s text,label text,actor uuid) returns uuid language plpgsql set search_path='' as $$
declare item uuid; mat text;
begin
 select id into item from public.factory_bins where company_id=c and rm_id=rm and store=s and detail=label;
 if found then return item;end if;
 select name into strict mat from public.inventory_items where id=rm and stage='bulk';
 item:=gen_random_uuid();
 insert into public.inventory_items(id,sku,name,stage,unit,created_by,updated_by)
 values(item,'WIP-'||item,left(concat_ws(' · ',s,mat,nullif(label,'')),136)||' · '||left(item::text,8),'chip','kg',actor,actor);
 insert into public.inventory_balances(item_id) values(item) on conflict do nothing;
 insert into public.factory_bins values(item,c,rm,s,label);
 return item;
end $$;

-- Only the dispatcher below can authorize a staged movement. Block adjustment and transfer shortcuts.
create function private.guard_factory_stock() returns trigger language plpgsql set search_path='' as $$
begin
 if new.source_type='adjustment' and exists(select from public.factory_labels where company_id=new.company_id and kind='Workflow')
    and exists(select from public.inventory_items where id=new.item_id and stage in ('bulk','chip','finished')) then
   raise exception 'Post the source transaction for staged stock';
 end if;
 if exists(select from public.factory_bins f where f.id=new.item_id and
    (f.company_id<>new.company_id or (new.source_type<>'sale.reversal' and
       nullif(current_setting('app.factory',true),'') is null))) then
  raise exception 'Use the corresponding production store form';
 end if;
 return new;
end $$;
create trigger factory_stock before insert on public.stock_movements for each row execute function private.guard_factory_stock();

-- Retain the existing cost, worker, invoice and period checks. Fail installation on schema drift.
do $m$
declare f text; prior text;
begin
 f:=pg_get_functiondef('private.post_company_conversion(jsonb,uuid)'::regprocedure);
 f:=replace(f,$$'source_material_name', 'bulk', p_actor$$,$$'source_material_name',case when current_setting('app.factory',true)='process' then 'chip' else 'bulk' end,p_actor$$);
 f:=replace(f,$$'account_code','RAW_MATERIAL_INVENTORY'$$,$$'account_code',case when current_setting('app.factory',true)='process' then 'CHIP_INVENTORY' else 'RAW_MATERIAL_INVENTORY' end$$);
 if f not like '%app.factory%source%' or f not like '%else ''RAW_MATERIAL_INVENTORY''%' then raise exception 'Check conversion definition';end if;
 execute f;
 f:=pg_get_functiondef('private.post_company_production(jsonb,uuid)'::regprocedure);
 prior:=$$perform private.apply_stock(
    v_finished_item_id,v_output,v_total,v_date,'production',v_id,
    v_journal_id,'Finished goods received',p_actor
  );$$;
 if position(prior in f)=0 then raise exception 'Check production definition';end if;
 f:=replace(f,prior,$$if current_setting('app.factory',true) is distinct from 'run' then $$||prior||' end if;');
 f:=replace(f,$$'account_code','FINISHED_GOODS_INVENTORY','description','Finished goods received'$$,
 $$'account_code',case when current_setting('app.factory',true)='run' then 'CHIP_INVENTORY' else 'FINISHED_GOODS_INVENTORY' end,
 'description',case when current_setting('app.factory',true)='run' then 'Production pending QC' else 'Finished goods received' end$$);
 if f not like '%Production pending QC%' then raise exception 'Check production journal';end if;
 execute f;
 f:=pg_get_functiondef('private.post_company_sale(jsonb,uuid)'::regprocedure);
 f:=replace(f,$$'item_name', 'finished', p_actor$$,$$'item_name',case when current_setting('app.factory',true)='material_sale' then 'chip' else 'finished' end,p_actor$$);
 f:=replace(f,$$'account_code','FINISHED_GOODS_INVENTORY'$$,$$'account_code',case when current_setting('app.factory',true)='material_sale' then 'CHIP_INVENTORY' else 'FINISHED_GOODS_INVENTORY' end$$);
 if f not like '%else ''finished''%' or f not like '%else ''FINISHED_GOODS_INVENTORY''%' then raise exception 'Check material sale definition';end if;
 execute f;
end $m$;

-- The legacy dispatcher still contains its original pooled costing branches.
-- Route staged operations only through the owner-specific implementations.
do $m$
declare f text;
begin
 f:=pg_get_functiondef('private.perform_operation_before_customer_orders(text,jsonb,uuid)'::regprocedure);
 f:=replace(f,$$elsif p_operation = 'conversion.post' then$$,$$elsif p_operation = 'conversion.post' then
   if current_setting('app.factory',true)='process' then return private.post_company_conversion(v_payload,p_actor);end if;$$);
 f:=replace(f,$$elsif p_operation = 'production.post' then$$,$$elsif p_operation = 'production.post' then
   if current_setting('app.factory',true)='run' then return private.post_company_production(v_payload,p_actor);end if;$$);
 if f not like '%post_company_conversion%' or f not like '%post_company_production%' then raise exception 'Check posting routes';end if;
 execute f;
 f:=pg_get_functiondef('private.perform_operation_v2_before_employee_profiles(text,jsonb,uuid)'::regprocedure);
 f:=replace(f,$$elsif p_operation = 'sale.post' then$$,$$elsif p_operation = 'sale.post' then
   if current_setting('app.factory',true)='material_sale' or nullif(current_setting('app.direct_units',true),'') is not null then
     return private.post_company_sale(p_payload,p_actor);
   end if;$$);
 if f not like '%post_company_sale%' then raise exception 'Check sale route';end if;
 execute f;
end $m$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_factory;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 c uuid:=private.current_company_id();b jsonb:=p_payload;op text;ev public.factory_events;src public.factory_stores;
 d date;qty numeric;outq numeric;cost numeric;val numeric;waste numeric:=0;leftcost numeric;
 dst uuid;item uuid;j uuid;line jsonb;lines jsonb:='[]';res jsonb;name text;target text;
 r public.production_runs;qc public.factory_qc;kg numeric;workers uuid[];checker uuid;
begin
 if p_operation<>'factory.post' then
   if p_operation='inventory.packing' and b->>'action'='pack' and exists(select from public.factory_labels where company_id=c and kind='Workflow') then
     raise exception 'Record the packing method and crew in Inventory';
   end if;
   if p_operation in ('production.post','conversion.post','conversion.replace','production.replace')
      and exists(select from public.factory_labels where company_id=c and kind='Workflow') then
      raise exception 'Use staged production or conversions';
   end if;
   if p_operation in ('conversion.reverse','production.reverse','sale.replace') and exists(
    select from public.factory_events where company_id=c and
     case p_operation when 'sale.replace' then sale_id=(b#>>'{target,id}')::uuid
      when 'production.reverse' then run_id=(b->>'id')::uuid else conversion_id=(b->>'id')::uuid end)
      then raise exception 'Linked factory record. Review downstream stock before correction';end if;
   if p_operation='inventory.transfer' and exists(select from public.factory_bins where id=(b->>'item_id')::uuid) then raise exception 'Staged material cannot change owner';end if;
   return private.perform_before_factory(p_operation,b,p_actor);
 end if;
 if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
   or (b->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company';end if;
 op:=b->>'action';
 perform private.assert_permission(case op when 'enable' then 'system.admin' when 'material_sale' then 'sales.write'
   when 'process' then 'inventory.write' when 'pack' then 'inventory.write' else 'production.write' end);
 perform pg_advisory_xact_lock(hashtextextended('factory:'||c,0));
 if op in ('enable','label') then
   if op='enable' and b->>'confirm' is distinct from 'true' then raise exception 'Confirm the switch to staged production';end if;
   if op='label' and coalesce(b->>'kind','') not in ('RM','Waste') then raise exception 'Invalid master';end if;
   insert into public.factory_labels(company_id,kind,name,actor) values(c,case when op='enable' then 'Workflow' else b->>'kind' end,
    case when op='enable' then 'Staged' else regexp_replace(trim(b->>'name'),'[[:space:]]+',' ','g') end,p_actor) returning id into item;
   if op='enable' then
     insert into public.production_options(company_id,field,parent,label,conversion,created_by)
       select c,'machine_type','Conversions',v,true,p_actor from unnest(array['Washing Machine','Dryer Machine','Hopper Dryer Machine']) v
       on conflict do nothing;
   end if;
   if b->>'kind'='RM' and op='label' then perform private.remember_field_suggestion(c,'bulk_rm_type',b->>'name');end if;
   return jsonb_build_object('id',item,'operation',p_operation);
 end if;
 if op not in ('pack','material_sale') and not exists(select from public.factory_labels where company_id=c and kind='Workflow')
 then raise exception 'Enable staged production in Master first';end if;
 d:=(b->>'date')::date;qty:=(b->>'qty')::numeric;outq:=(b->>'output')::numeric;
 if d is null or d>(now() at time zone 'Asia/Colombo')::date or qty is null or qty<=0 or qty>=1e14 or qty<>round(qty,6)
    or outq<0 or outq>=1e14 or outq<>round(outq,6) then raise exception 'Check date and quantities';end if;
 perform private.assert_open_period(c,d);
 perform set_config('app.factory',op,true);
 ev.id:=gen_random_uuid();ev.company_id:=c;ev.actor:=p_actor;ev.work_date:=d;ev.created_at:=clock_timestamp();
 ev.input_qty:=qty;ev.output_qty:=outq;ev.loss:=0;ev.notes:=left(b->>'notes',1000);ev.details:='{}';ev.process:=op;
 select array(select distinct x::uuid from jsonb_array_elements_text(b->'crew') x) into workers;
 if op='process' then select array(select distinct (x->>'employee_id')::uuid from jsonb_array_elements(b->'workers') x) into workers;end if;
 if op='qc' then workers:=array[(b->>'checker')::uuid];end if;
 if op not in ('material_sale','opening') and (cardinality(workers)=0 or cardinality(workers)<>(select count(*) from public.employees where id=any(workers)
   and company_id=c and status='active' and joined_date<=d and (left_date is null or left_date>=d))) then raise exception 'Select active employees in this company';end if;
 ev.crew:=workers;
 if op in ('sort','process','run','material_sale','opening') then
   select * into strict src from public.factory_stores where id=(b->>'source')::uuid and company_id=c;
   ev.source_id:=src.id;ev.rm_id:=src.rm_id;
   if qty>src.qty then raise exception 'Insufficient store stock';end if;
 end if;
 if op in ('sort','opening') then
   if op='opening' then
     if src.store<>'Legacy chips' or coalesce(b->>'store','') not in ('Crushed','Dried') or b->>'confirm' is distinct from 'true'
     then raise exception 'Verify the legacy chip classification';end if;
     ev.rm_id:=(b->>'rm_id')::uuid;
     if not exists(select from public.company_inventory_balances where item_id=ev.rm_id and company_id=c) then raise exception 'Check RM ownership';end if;
     target:=b->>'store';ev.output_qty:=qty;outq:=qty;
   else
     if src.store<>'Bulk RM' or b->>'confirm' is distinct from 'true' or outq is null or outq<=0 or outq>qty then raise exception 'Confirm input and pure material';end if;
     target:='Pure';
   end if;
   dst:=private.factory_bin(c,ev.rm_id,target,'',p_actor);
   perform private.lock_inventory(array[src.id,dst]);
   cost:=private.company_inventory_cost(c,src.id,qty);leftcost:=cost;
   if cost<=0 then raise exception 'Missing material value';end if;
   j:=private.post_journal(d,'Store classification', 'factory',ev.id,jsonb_build_array(
     jsonb_build_object('account_code','CHIP_INVENTORY','description',target,'debit',cost,'credit',0),
     jsonb_build_object('account_code',case when op='sort' then 'RAW_MATERIAL_INVENTORY' else 'CHIP_INVENTORY' end,'description',src.name,'credit',cost,'debit',0)),p_actor);
   perform private.apply_stock(src.id,-qty,-cost,d,'factory',ev.id,j,'Material issued',p_actor);
   if op='sort' then
     for line in select value from jsonb_array_elements(b->'waste') loop
       select l.name into strict name from public.factory_labels l where l.company_id=c and l.id=(line->>'category')::uuid and l.kind='Waste';
       kg:=(line->>'kg')::numeric; val:=(line->>'value')::numeric;
       if kg is null or kg<=0 or kg<>round(kg,6) or val is null or val<=0 or val<>round(val,2) or val>=leftcost then raise exception 'Specify waste kg and approved stock value below remaining cost';end if;
       waste:=waste+kg;leftcost:=leftcost-val;
       item:=private.factory_bin(c,ev.rm_id,'Waste',name,p_actor);
       perform private.apply_stock(item,kg,val,d,'factory',ev.id,j,'Sorted waste',p_actor);
       lines:=lines||jsonb_build_array(jsonb_build_object('category',name,'kg',kg,'value',val));
     end loop;
     ev.details:=jsonb_build_object('waste',lines);ev.loss:=qty-outq-waste;
     if ev.loss<0 then raise exception 'Pure plus waste exceeds input';end if;
   end if;
   perform private.apply_stock(dst,outq,leftcost,d,'factory',ev.id,j,'Classified material',p_actor);
   ev.output_id:=dst;
 elsif op='process' then
   ev.process:=b->>'process';
   target:=case ev.process when 'Shredder' then 'Shredded' when 'Crusher' then 'Crushed' when 'Washing' then 'Washed'
     when 'Dryer' then 'Dried' when 'Hopper Dryer' then 'Hopper dried' when 'Pellet' then 'Pellet' end;
   if target is null or not(case ev.process when 'Shredder' then src.store='Pure' or (src.store='Damaged' and src.detail='Shredder')
     when 'Crusher' then src.store='Shredded' or (src.store='Damaged' and src.detail='Crusher')
     when 'Washing' then src.store='Crushed' when 'Dryer' then src.store='Washed' when 'Hopper Dryer' then src.store='Dried'
     else src.store in ('Crushed','Dried','Hopper dried') end) then raise exception 'Invalid store for process';end if;
   if outq is null or outq<=0 or outq>qty then raise exception 'Check output and loss';end if;
   if not exists(select from public.machines m where m.company_id=c and m.id=(b->>'machine')::uuid and m.category='Conversions'
     and case ev.process when 'Pellet' then m.kind ilike '%pellet%' when 'Dryer' then m.kind ilike '%dryer%'
     when 'Hopper Dryer' then m.kind ilike '%hopper%' when 'Washing' then m.kind ilike '%wash%' else m.kind ilike '%'||ev.process||'%' end)
     then raise exception 'Choose an active machine for this process';end if;
   if (select sum((w->>'quantity_kg')::numeric) from jsonb_array_elements(b->'workers') w) is distinct from qty
     or cardinality(workers)<>jsonb_array_length(b->'workers') or exists(select from jsonb_array_elements(b->'workers') w
     left join public.piecework_rates pr on pr.id=(w->>'rate_id')::uuid left join public.conversion_types ct on ct.id=pr.conversion_type_id
     where pr.id is null or pr.status<>'active' or ct.status<>'active' or d<pr.effective_from or d>pr.effective_to
       or (w->>'quantity_kg')::numeric<=0 or pr.conversion_type_id is distinct from (b->>'type_id')::uuid or lower(coalesce(ct.name,''))<>lower(ev.process)
       or (w->>'rate_per_kg')::numeric is distinct from pr.rate_per_kg or w->>'task' is distinct from ev.process
       or (w->>'quantity_kg')::numeric<>round((w->>'quantity_kg')::numeric,6) or w ?| array['daily_pay','daily_target_kg','amount']) then
     raise exception 'Use matching Rate Master entries and split input kg once';end if;
   ev.output_id:=private.factory_bin(c,ev.rm_id,target,'',p_actor);ev.loss:=qty-outq;
   res:=private.perform_before_factory('conversion.post',jsonb_build_object('company_id',c,'machine_id',b->'machine','conversion_date',d,'conversion_type_id',b->'type_id',
     'source_item_id',src.id,'output_item_id',ev.output_id,'chip_type',ev.process,'input_kg',qty,'output_kg',outq,'workers',b->'workers',
     'overhead_cost',coalesce((b->>'overhead')::numeric,0),'start_time',b->'start','end_time',b->'end'),p_actor);
   ev.conversion_id:=(res->>'id')::uuid;
 elsif op='run' then
   if src.store not in ('Crushed','Dried','Hopper dried') or outq is null or outq<=0 or outq<>trunc(outq) then raise exception 'Choose production-ready stock and whole pieces';end if;
   ev.output_id:=(b->>'product')::uuid;
   select jsonb_build_object('company_id',c,'machine_id',b->'machine','production_date',d,'operator_employee_id',b#>>'{crew,0}',
    'chip_item_id',src.id,'finished_item_id',i.id,'product_category',i.product_category,'product_type',i.product_type,'selling_price',i.selling_price,
    'input_kg',qty,'output_quantity',outq,'working_hours',b->'hours','shift',b->'shift','notes',ev.notes,'overhead_cost',coalesce((b->>'overhead')::numeric,0),
    'start_time',b->'start','end_time',b->'end') into strict line from public.inventory_items i where i.id=ev.output_id and (i.catalogue_company=c or i.catalogue_company is null) and i.stage='finished' and i.is_active;
   res:=private.perform_before_factory('production.post',line,p_actor);
   ev.run_id:=(res->>'id')::uuid;
 elsif op='qc' then
   ev.process:='QC';ev.run_id:=(b->>'run')::uuid;
   select * into strict r from public.production_runs where company_id=c and id=ev.run_id for update;
   select * into strict qc from public.factory_qc where company_id=c and id=ev.run_id;
   if qty>qc.pending or outq is null or outq>qty or qty<>trunc(qty) or outq<>trunc(outq) or d<r.production_date then raise exception 'Check QC date, pass and remaining quantity';end if;
   ev.rm_id:=qc.rm_id;ev.output_id:=qc.product_id;
   cost:=round(r.total_cost*(qc.produced-qc.pending+qty)/qc.produced,2)-round(r.total_cost*(qc.produced-qc.pending)/qc.produced,2);
   val:=round(cost*outq/qty,2);
   if qty>outq then
     kg:=(b->>'damage_kg')::numeric;
     if kg is null or kg<=0 or kg<>round(kg,6) or coalesce(b->>'route','') not in ('Crusher','Shredder') or cost<=val
       or kg+coalesce((select sum((details->>'damage_kg')::numeric) from public.factory_events where run_id=r.id),0)>r.input_kg then raise exception 'Check measured damaged weight and recycling route';end if;
     dst:=private.factory_bin(c,ev.rm_id,'Damaged',b->>'route',p_actor);
     ev.details:=jsonb_build_object('damage_kg',kg,'route',b->>'route','pieces',qty-outq);
   end if;
   if outq>0 and val<=0 then raise exception 'Review QC allocation rounding';end if;
   perform private.lock_inventory(array_remove(array[dst,ev.output_id],null));
   j:=private.post_journal(d,'Quality release '||r.reference_no,'factory',ev.id,jsonb_build_array(
    jsonb_build_object('account_code',case when outq=0 then 'CHIP_INVENTORY' else 'FINISHED_GOODS_INVENTORY' end,'description','Quality release','debit',case when outq=0 then cost else val end,'credit',0),
    jsonb_build_object('account_code','CHIP_INVENTORY','description','QC pending','credit',case when outq=0 then cost else val end,'debit',0)),p_actor);
   if outq>0 then
     perform private.apply_stock(ev.output_id,outq,val,d,'quality',ev.id,j,'QC passed',p_actor);
     perform private.packing_delta(c,ev.output_id,'QC passed',0,outq,0,ev.id::text,'Unpacked after QC',
       exists(select from public.finished_packing where company_id=c and item_id=ev.output_id and total=outq));
   end if;
   if qty>outq then perform private.apply_stock(dst,kg,cost-val,d,'factory',ev.id,j,'QC damaged',p_actor);end if;
 elsif op='pack' then
   ev.source_id:=(b->>'product')::uuid;
   if qty<>trunc(qty) or outq<>trunc(outq) or outq is null or outq<=0 or outq>qty or length(trim(coalesce(b->>'method','')))=0 then raise exception 'Check packing quantities and method';end if;
   perform private.lock_inventory(array[ev.source_id]);perform private.lock_company_inventory(c,array[ev.source_id]);
   if not exists(select from public.finished_packing where item_id=ev.source_id and company_id=c and unpacked>=qty) then raise exception 'Insufficient unpacked stock';end if;
   res:=private.perform_before_factory('inventory.packing',jsonb_build_object('company_id',c,'item_id',ev.source_id,'revision',b->'revision','total',b->'total','quantity',outq,'action','pack'),p_actor);
   ev.details:=jsonb_build_object('method',b->>'method');
 elsif op='material_sale' then
   if src.store not in ('Pellet','Waste') or coalesce(trim(b->>'customer'),'')='' or coalesce((b->>'price')::numeric,0)<=0 then raise exception 'Check material, customer and price';end if;
   res:=private.perform_before_factory('sale.post',jsonb_build_object('company_id',c,'customer_name',b->>'customer','sale_date',d,'payment_method',b->>'method',
   'document_status','delivered','amount_paid',b->'paid','items',jsonb_build_array(jsonb_build_object('item_id',src.id,'quantity',qty,'unit_price',b->'price','discount',0))),p_actor);
   ev.sale_id:=(res->>'id')::uuid;ev.output_qty:=qty;ev.process:=src.store||' sale';
 else raise exception 'Unknown factory action';end if;
 insert into public.factory_events select ev.*;
 perform set_config('app.factory','',true);
 return jsonb_build_object('id',ev.id,'operation',p_operation,'result',res);
end $$;
revoke all on function private.factory_bin(uuid,uuid,text,text,uuid),private.guard_factory_stock(),private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
