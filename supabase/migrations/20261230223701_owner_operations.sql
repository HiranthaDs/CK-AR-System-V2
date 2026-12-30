begin;
-- All operational panels use the same read snapshot. Only posted activity uses the date window.
create function public.owner_operations(p_company_id uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  today date := (statement_timestamp() at time zone 'Asia/Colombo')::date;
  result jsonb;
begin
  if not exists (
    select from public.current_user_access u cross join lateral jsonb_array_elements(u.companies) c
    where u.user_id=auth.uid() and u.is_active and c->>'company_id'=p_company_id::text
      and (c->'permission_codes' ? 'system.admin' or c->'permission_codes' ?&
        array['dashboard.read','reports.read','sales.read','inventory.read','production.read'])
  ) then
    raise exception using errcode='42501',message='Owner dashboard access required for this company';
  end if;
  if p_from is null or p_to is null or p_from>p_to or p_to>today or p_to-p_from>365 then
    raise exception using errcode='22023',message='Choose up to 366 days through today';
  end if;
  with
  runs as (
    select finished_item_id id,sum(input_kg) input,sum(output_quantity) produced
    from public.production_runs where company_id=p_company_id and status='posted' and production_date between p_from and p_to
    group by finished_item_id
  ), checks as (
    select q.product_id id,sum(q.pending) waiting,min(q.production_date) filter(where q.pending>0) oldest_qc
    from public.factory_qc q where q.company_id=p_company_id group by q.product_id
  ), inspected as (
    select output_id id,sum(output_qty) passed,sum(input_qty-output_qty) damaged
    from public.factory_events where company_id=p_company_id and process='QC' and work_date between p_from and p_to
    group by output_id
  ), sold as (
    select i.item_id id,sum(i.quantity) sold from public.sales s
    join public.sale_items i on i.sale_id=s.id and i.company_id=s.company_id
    where s.company_id=p_company_id and s.status='posted' and s.sale_date between p_from and p_to
    group by i.item_id
  ), demand as (
    select item_id id,jsonb_agg(jsonb_build_object('no',order_no,'customer',customer_name,
      'due',due_date,'units',outstanding,'status',status,'reviewed',reviewed,'reserved',reserved,'price',unit_price)
      order by due_date nulls last,created_at,id) orders
    from public.order_shortages where company_id=p_company_id and outstanding>0 group by item_id
  ), products as (
    select i.id,i.sku,i.name,i.is_active active,coalesce(p.verified,false) verified,
      coalesce(p.total,0) total,coalesce(p.packed,0) packed,coalesce(p.reserved,0) reserved,
      coalesce(p.unpacked,0) unpacked,coalesce(p.unclassified,0) unclassified,
      coalesce(m.minimum,0) minimum,coalesce(d.orders,'[]') orders,coalesce(q.waiting,0) waiting,q.oldest_qc,
      coalesce(r.input,0) input,coalesce(r.produced,0) produced,coalesce(x.passed,0) passed,
      coalesce(x.damaged,0) damaged,coalesce(s.sold,0) sold
    from public.production_products i
    left join public.finished_packing p on p.company_id=p_company_id and p.item_id=i.id
    left join public.stock_minimums m on m.company_id=p_company_id and m.item_id=i.id
    left join demand d using(id) left join checks q using(id) left join runs r using(id)
    left join inspected x using(id) left join sold s using(id)
    where i.company_id=p_company_id and (i.is_active or p.total>0 or d.id is not null or q.waiting>0
      or r.id is not null or x.id is not null or s.id is not null)
  ), batches as (
    select machine_id,activity,count(*) batches,sum(input_kg) input,sum(quantity) output,max(activity_date) last_used
    from public.machine_postings where company_id=p_company_id and status='posted' and activity_date between p_from and p_to
    group by machine_id,activity
  ), equipment as (
    select m.id,m.name,m.location,m.status,m.operational_state state,m.category,
      b.activity,b.batches,b.input,b.output,b.last_used
    from public.machines m left join batches b on b.machine_id=m.id where m.company_id=p_company_id
  ), materials as (
    select s.id,s.rm_id,s.rm_type,s.detail,s.store,s.qty,coalesce(m.minimum,0) minimum
    from public.factory_stores s left join public.stock_minimums m on m.company_id=s.company_id and m.item_id=s.id
    where s.company_id=p_company_id and (s.qty>0 or m.minimum>0)
  ), processes as (
    select coalesce(e.process,v.chip_type,'Conversion') process,count(*) batches,sum(v.input_kg) input,
      sum(v.output_kg) output,sum(v.input_kg-v.output_kg) loss
    from public.conversions v left join public.factory_events e on e.company_id=v.company_id and e.conversion_id=v.id
    where v.company_id=p_company_id and v.status='posted' and v.conversion_date between p_from and p_to
    group by 1
  ), daily as (
    select production_date as day,sum(input_kg) input,sum(output_quantity) output
    from public.production_runs where company_id=p_company_id and status='posted' and production_date between p_from and p_to
    group by production_date
  )
  select jsonb_build_object('company',p_company_id,'today',today,'generated',statement_timestamp(),
    'staged',exists(select from public.factory_labels where company_id=p_company_id and kind='Workflow'),
    'products',coalesce((select jsonb_agg(p order by name,id) from products p),'[]'),
    'materials',coalesce((select jsonb_agg(s order by rm_type,store,detail) from materials s),'[]'),
    'machines',coalesce((select jsonb_agg(m order by name,id) from equipment m),'[]'),
    'processes',coalesce((select jsonb_agg(p order by process) from processes p),'[]'),
    'daily',coalesce((select jsonb_agg(d order by d.day) from daily d),'[]')
  ) into result;
  return result;
end $$;
revoke all on function public.owner_operations(uuid,date,date) from public,anon;
grant execute on function public.owner_operations(uuid,date,date) to authenticated;
notify pgrst,'reload schema';
commit;
