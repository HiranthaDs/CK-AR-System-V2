begin;

create table public.attendance_collector_queue (
  device_id text not null references public.attendance_devices(id),
  event_id text not null,
  event jsonb,
  queued_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','saved','duplicate','unmapped','skipped','rejected','needs_review')),
  reason text,
  delivered_at timestamptz,
  primary key (device_id,event_id),
  check (status <> 'pending' or event is not null)
);
create index attendance_collector_pending on public.attendance_collector_queue(device_id,queued_at,event_id) where status='pending';
alter table public.attendance_collector_queue enable row level security;
revoke all on public.attendance_collector_queue from public,anon,authenticated;
grant select,insert,update on public.attendance_collector_queue to service_role;

create function public.erp_hosted_collector_queue(p_device text,p_hash text,p_action text,p_event jsonb default null)
returns jsonb language plpgsql set search_path='' as $$
declare
  is_paused boolean;
  batch jsonb;
  receipt jsonb;
begin
  -- Serialize delivery against other collectors and token rotation for this device.
  select paused into is_paused from public.attendance_devices
    where id=p_device and secret_hash=p_hash for update;
  if not found then raise exception using errcode='42501',message='Invalid collector'; end if;
  if p_action='enqueue' then
    insert into public.attendance_collector_queue(device_id,event_id,event)
      values(p_device,p_event->>'event_id',p_event) on conflict(device_id,event_id) do nothing;
    return '{}'::jsonb;
  elsif p_action='drain' then
    if not is_paused then
      select jsonb_agg(event) into batch from (
        select event from public.attendance_collector_queue where device_id=p_device and status='pending'
          order by queued_at,event_id limit 100
      ) q;
      if batch is not null then
        for receipt in select value from jsonb_array_elements(public.erp_attendance_import(p_device,p_hash,batch)) loop
          update public.attendance_collector_queue set status=receipt->>'status',reason=receipt->>'reason',delivered_at=clock_timestamp(),
            event=case when receipt->>'status' in ('saved','duplicate','unmapped') then null else event end
            where device_id=p_device and event_id=receipt->>'event_id' and status='pending';
        end loop;
      end if;
    end if;
    return '{}'::jsonb;
  elsif p_action<>'status' then
    raise exception using errcode='22023',message='Invalid queue action';
  end if;
  return (select jsonb_build_object(
    'received',count(*),'pending',count(*) filter(where status='pending'),
    'synced',count(*) filter(where status in ('saved','duplicate','unmapped')),
    'duplicate',count(*) filter(where status='duplicate'),'unmapped',count(*) filter(where status='unmapped'),
    'skipped',count(*) filter(where status='skipped'),'rejected',count(*) filter(where status='rejected'),
    'needs_review',count(*) filter(where status='needs_review'),
    'oldest',min(queued_at) filter(where status='pending'),'lastUpload',max(delivered_at) filter(where status='saved'),
    'paused',is_paused
  ) from public.attendance_collector_queue where device_id=p_device);
end;
$$;
revoke all on function public.erp_hosted_collector_queue(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.erp_hosted_collector_queue(text,text,text,jsonb) to service_role;
commit;
