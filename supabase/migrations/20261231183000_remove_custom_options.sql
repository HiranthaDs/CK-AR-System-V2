begin;

-- A shared work type may be hidden by one company without changing another's list.
create table public.hidden_work_suggestions (
  company_id uuid not null references public.companies on delete cascade,
  suggestion_id uuid not null references public.saved_field_suggestions on delete cascade,
  primary key (company_id, suggestion_id)
);
alter table public.hidden_work_suggestions enable row level security;
revoke all on public.hidden_work_suggestions from public, anon, authenticated;
grant select on public.hidden_work_suggestions to authenticated;
create policy hidden_work_read on public.hidden_work_suggestions for select to authenticated
  using (private.has_company_any_permission(company_id,private.suggestion_permissions('conversion_work_type')));

create or replace view public.company_field_suggestions with (security_invoker=true) as
select s.id,c.id as company_id,s.field_key,s.context_key,s.value,s.normalized_value,s.created_at
from public.companies c join public.saved_field_suggestions s on s.company_id=c.id or s.company_id is null
where c.is_active and private.has_company_any_permission(c.id,private.suggestion_permissions(s.field_key))
  and not exists (select from public.hidden_work_suggestions h where h.company_id=c.id and h.suggestion_id=s.id);

-- Relearn a removed value only when it is entered again, not on unrelated edits.
create or replace function private.capture_field_suggestions() returns trigger
language plpgsql set search_path='' as $$
begin
  case tg_table_name
    when 'employees' then
      if tg_op='INSERT' or new.job_role is distinct from old.job_role then
        perform private.remember_field_suggestion(new.company_id,'job_role',new.job_role);
      end if;
      if tg_op='INSERT' or new.department is distinct from old.department then
        perform private.remember_field_suggestion(new.company_id,'department',new.department);
      end if;
      if tg_op='INSERT' or new.bank_details->>'bank_name' is distinct from old.bank_details->>'bank_name' then
        perform private.remember_field_suggestion(new.company_id,'bank_name',new.bank_details->>'bank_name');
      end if;
      if tg_op='INSERT' or new.bank_details->>'bank_name' is distinct from old.bank_details->>'bank_name'
        or new.bank_details->>'branch' is distinct from old.bank_details->>'branch' then
        perform private.remember_field_suggestion(new.company_id,'bank_branch',new.bank_details->>'branch',new.bank_details->>'bank_name');
      end if;
    when 'production_runs' then
      perform private.remember_field_suggestion(new.company_id,'machine',new.machine);
    when 'bulk_rm_rates' then
      if tg_op='INSERT' or new.material_type is distinct from old.material_type then
        perform private.remember_field_suggestion(new.company_id,'bulk_rm_type',new.material_type);
      end if;
    when 'inventory_items' then
      if new.stage='finished' then
        perform private.remember_field_suggestion(null,'product_category',new.product_type);
      end if;
    when 'piecework_rates' then
      if tg_op='INSERT' or new.work_type is distinct from old.work_type then
        perform private.remember_field_suggestion(null,'conversion_work_type',new.work_type);
        delete from public.hidden_work_suggestions h using public.saved_field_suggestions s
          where h.company_id=private.current_company_id() and h.suggestion_id=s.id
          and s.field_key='conversion_work_type' and s.normalized_value=lower(private.clean_suggestion(new.work_type));
      end if;
    else raise exception 'Unsupported field suggestion source';
  end case;
  return new;
end $$;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_option_removal;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  c uuid := private.current_company_id();
  target uuid;
  label public.factory_labels;
  suggestion public.saved_field_suggestions;
  result jsonb;
begin
  if p_operation <> 'suggestion.remove' then
    result := private.perform_before_option_removal(p_operation,p_payload,p_actor);
    if p_operation='system.purge_business_data' then
      delete from public.hidden_work_suggestions where company_id=c;
    end if;
    return result;
  end if;
  if c is null or p_actor is null or p_actor is distinct from auth.uid()
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
    or (p_payload->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company'; end if;
  target := (p_payload->>'id')::uuid;
  if p_payload->>'source'='factory' then
    perform private.assert_permission('production.write');
    perform pg_advisory_xact_lock(hashtextextended('factory:'||c,0));
    delete from public.factory_labels where company_id=c and id=target and kind in ('RM','Waste')
      returning * into strict label;
    if label.kind='RM' then
      delete from public.saved_field_suggestions where company_id=c and field_key='bulk_rm_type'
        and normalized_value=lower(label.name);
    end if;
  elsif p_payload->>'source'='saved' then
    select * into strict suggestion from public.saved_field_suggestions
      where id=target and (company_id=c or (company_id is null and field_key='conversion_work_type')) for update;
    if not private.has_company_any_permission(c,case
      when suggestion.field_key in ('department','job_role','bank_name','bank_branch')
        then array['employees.write','employees.manage','system.admin']
      when suggestion.field_key='bulk_rm_type' then array['production.write','inventory.write','system.admin']
      when suggestion.field_key='conversion_work_type' then array['employees.write','production.write','inventory.write','system.admin']
      else array[]::text[] end) then raise exception 'Not allowed to remove this option'; end if;
    if suggestion.field_key='conversion_work_type' then
      insert into public.hidden_work_suggestions values(c,target) on conflict do nothing;
    else
      delete from public.saved_field_suggestions where id=target and company_id=c;
    end if;
  else
    raise exception 'Invalid option source';
  end if;
  return jsonb_build_object('id',target,'operation',p_operation);
end $$;
revoke all on function private.perform_before_option_removal(text,jsonb,uuid),
  private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
commit;
