begin;

-- Keep large enrollment scans out of frequent health writes and status reads.
alter table public.attendance_devices add column if not exists collector_inventory jsonb;
grant select (collector_inventory), update (collector_inventory) on public.attendance_devices to service_role;
update public.attendance_devices
set collector_inventory = collector_health->'inventory', collector_health = collector_health - 'inventory'
where collector_health ? 'inventory';

-- Omitted inventory means reuse the acknowledged scan. Explicit null clears it.
-- A full health packet from an older collector remains a complete replacement.
create or replace function public.erp_collector_health(p_device text, p_hash text, p_health jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  result jsonb;
begin
  update public.attendance_devices d
  set collector_health = p_health - 'inventory',
    collector_inventory = case
      when p_health->>'inventorySync' = 'true' and not (p_health ? 'inventory')
        then d.collector_inventory
      when p_health->'inventory' = d.collector_inventory then d.collector_inventory
      else p_health->'inventory'
    end,
    reported_at = clock_timestamp()
  where d.id = p_device and d.secret_hash = p_hash
  returning jsonb_build_object(
    'paused', d.paused,
    'command', d.sync_command,
    'inventoryCheckedAt', d.collector_inventory->>'checkedAt'
  ) into result;
  if not found then
    raise exception using errcode = '42501', message = 'Invalid collector';
  end if;

  -- Only wake the claim worker. The existing claim operation still owns
  -- eligibility checks, reconciliation, locking and lease allocation.
  return result || jsonb_build_object('jobsPending', exists (
    select 1 from public.fingerprint_sync_jobs j
    join public.fingerprint_sync_settings s
      on s.company_id = j.company_id and s.device_id = j.device_id
    join public.employees e on e.company_id = j.company_id and e.id = j.employee_id
    where j.device_id = p_device and e.status = 'active'
      and (j.status = 'queued' or
        (j.status in ('checking', 'creating') and j.lease_until <= now()))
  ));
end;
$$;

revoke all on function public.erp_collector_health(text,text,jsonb) from public, anon, authenticated;
grant execute on function public.erp_collector_health(text,text,jsonb) to service_role;

create or replace function public.erp_collector_monitor(p_device text, p_action text, p_actor uuid)
returns jsonb language plpgsql set search_path = '' as $$
begin
  if p_action in ('pause', 'resume', 'sync') then
    update public.attendance_devices
    set paused = case when p_action = 'sync' then paused else p_action = 'pause' end,
      sync_command = gen_random_uuid(), controlled_by = p_actor, controlled_at = clock_timestamp()
    where id = p_device;
    if not found then raise exception 'Unknown device'; end if;
  end if;

  return coalesce((select jsonb_agg(jsonb_build_object(
    'device', id,
    'health', case
      when p_action = 'status' or collector_inventory is null then collector_health
      else collector_health || jsonb_build_object('inventory', collector_inventory)
    end,
    'reported', reported_at, 'paused', paused, 'controlled', controlled_at
  ) order by id)
  from public.attendance_devices
  where p_action <> 'status' or p_device is null or id = p_device), '[]'::jsonb);
end;
$$;

revoke all on function public.erp_collector_monitor(text,text,uuid) from public, anon, authenticated;
grant execute on function public.erp_collector_monitor(text,text,uuid) to service_role;
commit;
