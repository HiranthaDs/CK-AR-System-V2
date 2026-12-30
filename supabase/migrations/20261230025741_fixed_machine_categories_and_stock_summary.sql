begin;

-- Existing historical categories may remain on their original records.
create function private.check_fixed_machine_category() returns trigger
language plpgsql set search_path='' as $$
declare category_name text;
begin
  if tg_table_name='machines' then
    if tg_op='UPDATE' and new.category=old.category then return new; end if;
    category_name:=new.category;
  elsif new.field='machine_category' then
    if tg_op='UPDATE' then
      if old.label is distinct from new.label then raise exception 'Machine category names are fixed'; end if;
      return new;
    end if;
    category_name:=new.label;
  elsif new.field='machine_type' then
    if tg_op='UPDATE' and new.parent=old.parent then return new; end if;
    category_name:=new.parent;
  else
    return new;
  end if;
  if private.option_key(category_name) not in ('production','conversions') then
    raise exception 'Select Production or Conversions for the machine category';
  end if;
  return new;
end $$;
revoke all on function private.check_fixed_machine_category() from public,anon,authenticated;
create trigger fixed_registry_category after insert or update of category on public.machines
for each row execute function private.check_fixed_machine_category();
create trigger fixed_option_category after insert or update of label,parent,field on public.production_options
for each row when (new.field in ('machine_category','machine_type'))
execute function private.check_fixed_machine_category();

-- Retiring a catalogue entry must not make remaining physical stock or value disappear.
create or replace view public.company_inventory_stage_summary with (security_invoker=true) as
select company_id,stage,
  count(*) filter(where is_active) as item_count,
  coalesce(sum(quantity_on_hand),0)::numeric(20,6) as total_quantity,
  coalesce(sum(shared_quantity_on_hand),0)::numeric(20,6) as shared_total_quantity,
  coalesce(sum(inventory_value),0)::numeric(20,2) as total_value,
  count(*) filter(where quantity_on_hand>0) as in_stock,
  count(*) filter(where shared_quantity_on_hand>0) as shared_in_stock,
  count(*) as line_count
from public.company_inventory_position
group by company_id,stage;
commit;
