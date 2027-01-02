begin;

-- Keep all new options with their source company. In particular, cheque banks
-- must never expose employee banking history to the sales team.
alter table public.saved_field_suggestions
  drop constraint saved_field_suggestions_check,
  drop constraint saved_field_suggestions_value_check,
  add constraint saved_field_suggestions_check check (
    (company_id is not null and field_key in ('job_role','department','bank_name','bank_branch','machine',
      'bulk_rm_type','catalog_colours','catalog_material','catalog_dimensions','catalog_packaging','mold_location','cheque_bank'))
    or (company_id is null and field_key in ('product_category','conversion_work_type'))
  ),
  add constraint saved_field_suggestions_value_check check (
    length(value) between 1 and case when field_key in ('catalog_colours','catalog_packaging') then 300 else 160 end
  );

create or replace function private.suggestion_permissions(field_key text) returns text[]
language sql immutable set search_path='' as $$
  select case
    when field_key in ('job_role','department','bank_name','bank_branch') then array['employees.read','employees.write','employees.manage','system.admin']
    when field_key in ('machine','mold_location','catalog_colours','catalog_material','catalog_dimensions','catalog_packaging')
      then array['production.read','production.write','system.admin']
    when field_key='cheque_bank' then array['sales.read','sales.write','system.admin']
    when field_key='bulk_rm_type' then array['inventory.read','inventory.write','production.read','system.admin']
    when field_key='product_category' then array['inventory.read','production.read','production.write','sales.read','system.admin']
    when field_key='conversion_work_type' then array['employees.read','inventory.read','production.read','production.write','system.admin']
    else array[]::text[]
  end;
$$;

create or replace function private.remember_field_suggestion(company uuid, field text, raw_value text, raw_context text default '')
returns void language plpgsql set search_path='' as $$
declare
  cleaned text := private.clean_suggestion(raw_value);
  context text := coalesce(lower(private.clean_suggestion(raw_context)),'');
  max_length int := case when field in ('catalog_colours','catalog_packaging') then 300 else 160 end;
begin
  if cleaned is null or length(cleaned)>max_length or (field='bank_branch' and context='') then return; end if;
  insert into public.saved_field_suggestions(company_id,field_key,context_key,value)
  values(company,field,context,cleaned)
  on conflict(company_id,field_key,context_key,normalized_value) do nothing;
end $$;

-- Skip unchanged values so unrelated edits cannot resurrect removed options.
create function private.capture_entry_suggestions() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_table_name='inventory_items' then
    if new.stage <> 'finished' or new.catalogue_company is null then return new; end if;
    if tg_op='INSERT' or new.catalog_colours is distinct from old.catalog_colours then
      perform private.remember_field_suggestion(new.catalogue_company,'catalog_colours',new.catalog_colours);
    end if;
    if tg_op='INSERT' or new.catalog_material is distinct from old.catalog_material then
      perform private.remember_field_suggestion(new.catalogue_company,'catalog_material',new.catalog_material);
    end if;
    if tg_op='INSERT' or new.catalog_dimensions is distinct from old.catalog_dimensions then
      perform private.remember_field_suggestion(new.catalogue_company,'catalog_dimensions',new.catalog_dimensions);
    end if;
    if tg_op='INSERT' or new.catalog_packaging is distinct from old.catalog_packaging then
      perform private.remember_field_suggestion(new.catalogue_company,'catalog_packaging',new.catalog_packaging);
    end if;
  elsif tg_table_name='molds' then
    if tg_op='INSERT' or new.location is distinct from old.location then
      perform private.remember_field_suggestion(new.company_id,'mold_location',new.location);
    end if;
  elsif tg_table_name='customer_funds' then
    if new.method='cheque' and (tg_op='INSERT' or new.bank is distinct from old.bank) then
      perform private.remember_field_suggestion(new.company_id,'cheque_bank',new.bank);
    end if;
  end if;
  return new;
end $$;
revoke all on function private.capture_entry_suggestions() from public,anon,authenticated,service_role;
create trigger catalog_entry_suggestions after insert or update of catalog_colours,catalog_material,catalog_dimensions,catalog_packaging
  on public.inventory_items for each row execute function private.capture_entry_suggestions();
create trigger mold_entry_suggestions after insert or update of location
  on public.molds for each row execute function private.capture_entry_suggestions();
create trigger cheque_entry_suggestions after insert or update of bank
  on public.customer_funds for each row execute function private.capture_entry_suggestions();

with history(company_id,field_key,label) as (
  select i.catalogue_company,o.field_key,o.label from public.inventory_items i
  cross join lateral (values ('catalog_colours',i.catalog_colours),('catalog_material',i.catalog_material),
    ('catalog_dimensions',i.catalog_dimensions),('catalog_packaging',i.catalog_packaging)) o(field_key,label)
  where i.stage='finished' and i.catalogue_company is not null
  union all select company_id,'mold_location',location from public.molds
  union all select company_id,'cheque_bank',bank from public.customer_funds where method='cheque'
)
select private.remember_field_suggestion(company_id,field_key,label)
from (select distinct * from history where label is not null) as labels;

-- Extend the existing guarded removal operation without replacing its company
-- checks, shared-option handling or purge behavior.
do $$
declare
  original text := pg_get_functiondef('private.perform_before_order_controls(text,jsonb,uuid)'::regprocedure);
  marker text := 'when suggestion.field_key=''bulk_rm_type'' then';
begin
  if strpos(original,marker)=0 then raise exception 'Suggestion removal has changed'; end if;
  execute replace(original,marker,$patch$
      when suggestion.field_key in ('mold_location','catalog_colours','catalog_material','catalog_dimensions','catalog_packaging')
        then array['production.write','system.admin']
      when suggestion.field_key='cheque_bank' then array['sales.write','system.admin']
      when suggestion.field_key='bulk_rm_type' then$patch$);
end $$;
commit;
