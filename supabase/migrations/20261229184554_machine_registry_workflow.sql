begin;

-- Preserve company overrides, including disabled choices.
insert into public.production_options(company_id,field,parent,label,conversion,created_by)
select id,'machine_type','Conversions','Other',true,null from public.companies
on conflict do nothing;

create function private.seed_other_conversion_machine() returns trigger
language plpgsql set search_path='' as $$
begin
  insert into public.production_options(company_id,field,parent,label,conversion,created_by)
  values(new.id,'machine_type','Conversions','Other',true,null) on conflict do nothing;
  return new;
end $$;
revoke all on function private.seed_other_conversion_machine() from public,anon,authenticated;
create trigger seed_other_conversion_machine after insert on public.companies
for each row execute function private.seed_other_conversion_machine();

-- Both posting and replacement use this predicate under the machine row lock.
-- An option can narrow eligibility but cannot grant cross-category posting.
create or replace function private.machine_eligible(c uuid,category_name text,type_name text,is_run boolean)
returns boolean language sql stable set search_path='' as $$
  select exists(
    select from public.production_options t
    join public.production_options g on g.company_id=t.company_id
      and g.field='machine_category' and private.option_key(g.label)=private.option_key(t.parent)
    where t.company_id=c and t.field='machine_type' and t.active and g.active
      and private.option_key(t.parent)=private.option_key(category_name)
      and private.option_key(t.label)=private.option_key(type_name)
      and case when is_run then t.production and private.option_key(t.parent)='production'
        and private.option_key(t.label)='injection molding machine'
        else t.conversion and private.option_key(t.parent)='conversions' end
  )
$$;

-- The existing service.save dispatcher owns auto_repair. It restores only
-- previously active machines when the final open breakdown is fixed.
-- Registry holds do not change the independent, audited board workflow.
create or replace function private.guard_machine_eligibility() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.operational_state='Decommissioned' then
    new.status:='Inactive';
    new.auto_repair:=false;
  elsif new.operational_state in ('Breakdown','Maintenance','Testing') then
    if new.status<>'Inactive' then new.status:='Under Repair'; end if;
    new.auto_repair:=false;
  end if;
  return new;
end $$;

-- Protect machine identity even for direct ERP RPC calls. Existing labels
-- remain editable when an option is subsequently retired.
create function private.validate_registry_type() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='UPDATE' and new.category=old.category and new.kind=old.kind then return new; end if;
  if private.option_key(new.category) in ('production','conversions') and not exists(
    select from public.production_options o where o.company_id=new.company_id
    and o.field='machine_type' and o.active
    and private.option_key(o.parent)=private.option_key(new.category)
    and private.option_key(o.label)=private.option_key(new.kind)
  ) then
    raise exception 'Select an active machine type for this category';
  end if;
  return new;
end $$;
revoke all on function private.validate_registry_type() from public,anon,authenticated;
-- AFTER handles the update branch of INSERT ... ON CONFLICT without rejecting
-- unchanged historical labels in the attempted insert.
create trigger check_registry_type after insert or update of category,kind on public.machines
for each row execute function private.validate_registry_type();
commit;
