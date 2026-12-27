begin;
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_product_delete;

create function private.perform_operation_v2(
  p_operation text,
  p_payload jsonb,
  p_actor uuid
)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
declare
  v_company_id uuid := private.current_company_id();
  v_id uuid;
begin
  if p_operation = 'product.delete' then
    if p_actor is null or p_actor <> (select auth.uid()) then
      raise exception using errcode = '42501', message = 'A valid authenticated actor is required';
    end if;
    if coalesce(pg_catalog.current_setting('app.erp_rpc_guard', true), '') <> 'enabled' then
      raise exception using errcode = '42501', message = 'ERP operation guard is not active';
    end if;
    if v_company_id is null then
      raise exception using errcode = '42501', message = 'A company context is required';
    end if;
    if p_payload is null or pg_catalog.jsonb_typeof(p_payload) <> 'object' then
      raise exception using errcode = '22023', message = 'Operation payload must be a JSON object';
    end if;
    perform private.assert_permission('production.write');
    v_id := (p_payload ->> 'id')::uuid;
    if p_payload ->> 'confirmation' is distinct from 'delete' then
      raise exception using errcode = '22023', message = 'Type delete to confirm';
    end if;
    begin
      delete from public.inventory_balances
      where item_id = v_id and quantity_on_hand = 0 and inventory_value = 0;

      delete from public.inventory_items where id = v_id and stage = 'finished';
      if not found then
        raise exception using errcode = 'P0001', message = 'Finished product not found';
      end if;
    exception when foreign_key_violation then
      raise exception using errcode = 'P0001', message = 'This product has stock or linked records. Set it to inactive instead.';
    end;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'operation', p_operation, 'id', v_id,
      'reference_no', v_id::text, 'idempotent', false
    );

  end if;

  return private.perform_before_product_delete(
    p_operation, p_payload, p_actor
  );
end;
$function$;

revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public, anon, authenticated, service_role;
commit;
