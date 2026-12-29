-- Run before 20261229120000. This script uses only columns in the previous release.
begin read only;
select i.id,i.sku,i.name,i.product_type as legacy_type,i.is_active,
  string_agg(distinct c.code,', ' order by c.code) as companies_with_balances
from public.inventory_items i
left join public.company_inventory_balances b on b.item_id=i.id
left join public.companies c on c.id=b.company_id
where i.stage='finished'
group by i.id order by i.name,i.id;

-- Review candidates only. A free-form legacy type does not determine size or configuration.
select lower(regexp_replace(trim(name),'[[:space:]]+',' ','g')) as normalized_name,
       lower(regexp_replace(trim(product_type),'[[:space:]]+',' ','g')) as normalized_type,
       count(*) as candidate_count,array_agg(id order by id) as inventory_ids
from public.inventory_items
where stage='finished'
group by 1,2 having count(*)>1 order by 1,2;

select c.code, r.machine as historical_label, count(*) as run_count,
       min(r.production_date) as first_run,max(r.production_date) as last_run
from public.production_runs r join public.companies c on c.id=r.company_id
group by c.code,r.machine order by c.code,r.machine;
commit;
