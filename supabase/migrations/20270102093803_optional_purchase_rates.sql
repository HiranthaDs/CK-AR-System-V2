begin;
-- Keep the original guarded posting, reversal and accounting dispatcher. Resolve
-- each material once, before the consignment and its child movements are written.
do $migration$
declare
  fn text := pg_get_functiondef('private.perform_operation_v2_before_catalog_integrations(text,jsonb,uuid)'::regprocedure);
  start_at int := strpos(fn,'      if v_rate_id = any(v_seen_rate_ids)');
  end_at int := strpos(fn,'      v_quantity := pg_catalog.round((v_line');
begin
  if start_at=0 or end_at<=start_at or strpos(fn,'select * into v_rate from public.bulk_rm_rates where id = v_rate_id;')=0
    or strpos(fn,'v_seen_rate_ids uuid[]')=0 then raise exception 'Unexpected purchase dispatcher'; end if;
  fn := overlay(fn placing $block$
      v_material_type := nullif(btrim(regexp_replace(v_line->>'material_type','[[:space:]]+',' ','g')),'');
      if v_rate_id is not null then
        if v_material_type is not null then raise exception 'Supply a rate ID or a material name'; end if;
        select r.material_type into v_material_type from public.bulk_rm_rates r
        where r.id=v_rate_id and r.company_id=v_company_id and r.status='active'
          and r.effective_from<=v_date and (r.effective_to is null or r.effective_to>=v_date) for share;
        if not found then raise exception 'An active Bulk RM rate was not found for the purchase date'; end if;
      end if;
      if v_material_type is null or length(v_material_type)>160 then raise exception 'Choose a valid material'; end if;
      if exists(select from unnest(v_materials) m where lower(regexp_replace(m,'[[:space:]]+',' ','g'))=lower(v_material_type)) then
        raise exception 'Each Bulk RM type may appear only once per consignment';
      end if;
      v_materials := array_append(v_materials,v_material_type);
$block$ from start_at for end_at-start_at);
  fn := replace(fn,'v_seen_rate_ids uuid[] := array[]::uuid[];', 'v_materials text[] := array[]::text[];');
  fn := replace(fn,'v_seen_rate_ids := array[]::uuid[];', '');
  fn := replace(fn,'select * into v_rate from public.bulk_rm_rates where id = v_rate_id;', $block$
      v_rate.material_type := v_materials[(v_line->>'_line_no')::integer];
      perform private.remember_field_suggestion(v_company_id,'bulk_rm_type',v_rate.material_type);
$block$);
  -- A bill total entered directly can differ from kg * rounded rate for large loads.
  fn := replace(fn,'v_line_total := pg_catalog.round(v_quantity * v_rate_value, 2);', $block$
      v_line_total := round(v_quantity * v_rate_value,2);
      if v_rate_id is null and v_line->>'total_cost' is not null then
        if round((v_line->>'total_cost')::numeric,2) <> v_line_total
           and round(round((v_line->>'total_cost')::numeric,2) / v_quantity,6) <> v_rate_value then
          raise exception 'Line total does not match quantity and rate';
        end if;
        v_line_total := round((v_line->>'total_cost')::numeric,2);
      end if;
      if v_line_total is null or v_line_total<=0 then raise exception 'Enter a positive purchase total'; end if;
$block$);
  execute fn;
end $migration$;
commit;
