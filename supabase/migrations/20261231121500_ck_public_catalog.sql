begin;

alter table public.inventory_items
  add show_in_catalog boolean not null default false,
  add catalog_colours text,
  add catalog_dimensions text,
  add catalog_material text,
  add catalog_specs text,
  add catalog_packaging text,
  add catalog_images text[] not null default '{}',
  add constraint catalog_image_limit check (cardinality(catalog_images) <= 5);

-- Refresh the expanded i.* column list used by Product Master.
create or replace view public.production_products with (security_invoker=true) as
 select c.id company_id,i.* from public.inventory_items i join public.companies c
 on i.catalogue_company is null or i.catalogue_company=c.id where i.stage='finished';

-- Extend only the existing atomic product write, after its permission and ownership checks.
do $$
declare
  original text := pg_get_functiondef('private.perform_before_employee_period(text,jsonb,uuid)'::regprocedure);
  target text := 'catalogue_company=c where id=(result->>''id'')::uuid;';
begin
  if strpos(original,target)=0 then raise exception 'Product writer has changed'; end if;
  execute replace(original,target,$patch$
    show_in_catalog = exists(select from public.companies where id=c and code='CK')
      and coalesce((p_payload->>'show_in_catalog')::boolean,show_in_catalog),
    catalog_colours = coalesce(p_payload->>'catalog_colours',catalog_colours),
    catalog_dimensions = coalesce(p_payload->>'catalog_dimensions',catalog_dimensions),
    catalog_material = coalesce(p_payload->>'catalog_material',catalog_material),
    catalog_specs = coalesce(p_payload->>'catalog_specs',catalog_specs),
    catalog_packaging = coalesce(p_payload->>'catalog_packaging',catalog_packaging),
    catalog_images = case when p_payload ? 'catalog_images'
      then array(select jsonb_array_elements_text(p_payload->'catalog_images')) else catalog_images end,
    catalogue_company=c where id=(result->>'id')::uuid;
  $patch$);
end $$;

-- Return a single JSON array to avoid truncation by the PostgREST row limit.
-- Only publish ERP object URLs, never signed links, query strings or arbitrary embeds.
create function private.catalog_photo(url text) returns text
language sql immutable set search_path='' as $$
  select case when url ~ '^https://[a-z0-9.-]+/storage/v1/object/public/product-images/products/[a-f0-9-]+[.](png|jpe?g|webp)$' then url end;
$$;

drop function public.erp_public_catalog();
create function public.erp_public_catalog(p_company_id uuid default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'sku',i.sku,'name',i.name,'category',coalesce(i.product_category,i.product_type),
    'type',i.product_type,'description',i.description,'image_url',private.catalog_photo(i.image_url),
    'images',array(select private.catalog_photo(url) from unnest(i.catalog_images) url where private.catalog_photo(url) is not null),
    'colours',i.catalog_colours,'material',i.catalog_material,'specifications',i.catalog_specs,
    'dimensions',coalesce(nullif(i.catalog_dimensions,''),trim_scale(i.size_inches)::text || ' in'),
    'packaging',i.catalog_packaging
  ) order by i.product_category,i.name,i.id),'[]'::jsonb)
  from public.inventory_items i join public.companies c on i.catalogue_company=c.id
  where c.code='CK' and c.is_active and (p_company_id is null or c.id=p_company_id)
    and i.stage='finished' and i.is_active and i.show_in_catalog;
$$;

create or replace function public.erp_public_website_catalog(p_catalog_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('api_version','2.0','catalog_id',k.public_id,'generated_at',statement_timestamp(),
    'company',jsonb_build_object('code',c.code,'name',c.name),'items',public.erp_public_catalog(c.id))
  from public.catalog_api_credentials k join public.companies c on c.id=k.company_id
  where k.public_id=p_catalog_id and k.status='active' and c.code='CK' and c.is_active;
$$;

revoke all on function private.catalog_photo(text), public.erp_public_catalog(uuid),
  public.erp_public_website_catalog(uuid) from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.catalog_photo(text),public.erp_public_catalog(uuid),
  public.erp_public_website_catalog(uuid) to service_role;
grant select (id,code,name,is_active) on public.companies to service_role;
grant select (public_id,company_id,status) on public.catalog_api_credentials to service_role;
grant select (id,sku,name,product_category,product_type,description,image_url,catalog_images,
  catalog_colours,catalog_material,catalog_specs,catalog_dimensions,size_inches,catalog_packaging,
  catalogue_company,stage,is_active,show_in_catalog) on public.inventory_items to service_role;
commit;
