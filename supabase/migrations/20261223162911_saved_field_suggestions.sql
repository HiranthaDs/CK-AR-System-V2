begin;

create table public.saved_field_suggestions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id),
  field_key text not null,
  context_key text not null default '',
  value text not null check (length(value) between 1 and 160),
  normalized_value text generated always as (lower(value)) stored,
  created_at timestamptz not null default now(),
  unique nulls not distinct (company_id,field_key,context_key,normalized_value),
  check (
    (company_id is not null and field_key in ('job_role','department','bank_name','bank_branch','machine','bulk_rm_type'))
    or (company_id is null and field_key in ('product_category','conversion_work_type'))
  ),
  check ((field_key='bank_branch' and context_key<>'') or (field_key<>'bank_branch' and context_key=''))
);

create function private.suggestion_permissions(field_key text) returns text[]
language sql immutable set search_path='' as $$
  select case
    when field_key in ('job_role','department','bank_name','bank_branch') then array['employees.read','employees.write','employees.manage','system.admin']
    when field_key='machine' then array['production.read','production.write','system.admin']
    when field_key='bulk_rm_type' then array['inventory.read','inventory.write','production.read','system.admin']
    when field_key='product_category' then array['inventory.read','production.read','production.write','sales.read','system.admin']
    when field_key='conversion_work_type' then array['employees.read','inventory.read','production.read','production.write','system.admin']
    else array[]::text[]
  end;
$$;
revoke all on function private.suggestion_permissions(text) from public,anon,authenticated,service_role;
grant execute on function private.suggestion_permissions(text) to authenticated;

alter table public.saved_field_suggestions enable row level security;
revoke all on public.saved_field_suggestions from public,anon,authenticated;
grant select on public.saved_field_suggestions to authenticated;
create policy saved_field_suggestions_read on public.saved_field_suggestions for select to authenticated using (
  case when company_id is null
    then private.has_any_permission(private.suggestion_permissions(field_key))
    else private.has_company_any_permission(company_id,private.suggestion_permissions(field_key))
  end
);

-- The API always scopes the view to its verified company. Shared product and
-- piecework setup labels follow the same permissions as their existing masters.
create view public.company_field_suggestions with (security_invoker=true) as
select s.id,c.id as company_id,s.field_key,s.context_key,s.value,s.normalized_value,s.created_at
from public.companies c join public.saved_field_suggestions s on s.company_id=c.id or s.company_id is null
where c.is_active and private.has_company_any_permission(c.id,private.suggestion_permissions(s.field_key));
revoke all on public.company_field_suggestions from public,anon,authenticated;
grant select on public.company_field_suggestions to authenticated;

create function private.clean_suggestion(value text) returns text
language sql immutable set search_path='' as $$
  select nullif(btrim(regexp_replace(value,'[[:space:]]+',' ','g')),'');
$$;
revoke all on function private.clean_suggestion(text) from public,anon,authenticated,service_role;

create function private.remember_field_suggestion(company uuid, field text, raw_value text, raw_context text default '')
returns void language plpgsql set search_path='' as $$
declare
  cleaned text := private.clean_suggestion(raw_value);
  context text := coalesce(lower(private.clean_suggestion(raw_context)),'');
begin
  if cleaned is null or length(cleaned)>160 or (field='bank_branch' and context='') then return; end if;
  insert into public.saved_field_suggestions(company_id,field_key,context_key,value)
  values(company,field,context,cleaned)
  on conflict(company_id,field_key,context_key,normalized_value) do nothing;
end $$;
revoke all on function private.remember_field_suggestion(uuid,text,text,text) from public,anon,authenticated,service_role;

-- Capture only successful database saves, including writes from existing API
-- operations. Editing a record preserves its previously saved label.
create function private.capture_field_suggestions() returns trigger
language plpgsql set search_path='' as $$
begin
  case tg_table_name
    when 'employees' then
      perform private.remember_field_suggestion(new.company_id,'job_role',new.job_role);
      perform private.remember_field_suggestion(new.company_id,'department',new.department);
      perform private.remember_field_suggestion(new.company_id,'bank_name',new.bank_details->>'bank_name');
      perform private.remember_field_suggestion(new.company_id,'bank_branch',new.bank_details->>'branch',new.bank_details->>'bank_name');
    when 'production_runs' then
      perform private.remember_field_suggestion(new.company_id,'machine',new.machine);
    when 'bulk_rm_rates' then
      perform private.remember_field_suggestion(new.company_id,'bulk_rm_type',new.material_type);
    when 'inventory_items' then
      if new.stage='finished' then
        perform private.remember_field_suggestion(null,'product_category',new.product_type);
      end if;
    when 'piecework_rates' then
      perform private.remember_field_suggestion(null,'conversion_work_type',new.work_type);
    else
      raise exception 'Unsupported field suggestion source';
  end case;
  return new;
end $$;
revoke all on function private.capture_field_suggestions() from public,anon,authenticated,service_role;

create trigger employees_saved_suggestions after insert or update of job_role,department,bank_details on public.employees
for each row execute function private.capture_field_suggestions();
create trigger production_saved_suggestions after insert or update of machine on public.production_runs
for each row execute function private.capture_field_suggestions();
create trigger bulk_rm_saved_suggestions after insert or update of material_type on public.bulk_rm_rates
for each row execute function private.capture_field_suggestions();
create trigger product_saved_suggestions after insert or update of product_type,stage on public.inventory_items
for each row execute function private.capture_field_suggestions();
create trigger piecework_saved_suggestions after insert or update of work_type on public.piecework_rates
for each row execute function private.capture_field_suggestions();

-- Import previously saved labels, including inactive and historical records.
with source_values(company_id,field_key,value,context_key) as (
  select company_id,'job_role',job_role,'' from public.employees
  union all select company_id,'department',department,'' from public.employees
  union all select company_id,'bank_name',bank_details->>'bank_name','' from public.employees
  union all select company_id,'bank_branch',bank_details->>'branch',bank_details->>'bank_name' from public.employees
  union all select company_id,'machine',machine,'' from public.production_runs
  union all select company_id,'bulk_rm_type',material_type,'' from public.bulk_rm_rates
  union all select null::uuid,'product_category',product_type,'' from public.inventory_items where stage='finished'
  union all select null::uuid,'conversion_work_type',work_type,'' from public.piecework_rates
), cleaned as (
  select company_id,field_key,private.clean_suggestion(value) as value,
    coalesce(lower(private.clean_suggestion(context_key)),'') as context_key
  from source_values
)
insert into public.saved_field_suggestions(company_id,field_key,context_key,value)
select distinct on(company_id,field_key,context_key,lower(value)) company_id,field_key,context_key,value
from cleaned where value is not null and length(value)<=160 and (field_key<>'bank_branch' or context_key<>'')
order by company_id,field_key,context_key,lower(value),value
on conflict(company_id,field_key,context_key,normalized_value) do nothing;

-- Company data purge clears company-owned labels but preserves shared setup.
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_field_suggestions;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare result jsonb;
begin
  result := private.perform_before_field_suggestions(p_operation,p_payload,p_actor);
  if p_operation='system.purge_business_data' then
    delete from public.saved_field_suggestions where company_id=private.current_company_id();
  end if;
  return result;
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid),private.perform_before_field_suggestions(text,jsonb,uuid)
from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
