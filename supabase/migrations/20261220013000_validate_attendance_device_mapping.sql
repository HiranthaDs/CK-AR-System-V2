begin;

create or replace function public.erp_attendance_import(p_device text, p_secret_hash text, p_events jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  item jsonb;
  prior record;
  company uuid;
  mapped_company uuid;
  employee_id_match uuid;
  device_user integer;
  event_time timestamptz;
  company_code text;
  save_event boolean;
  inserted integer;
  mapping_count integer;
  results jsonb := '[]';
begin
  update public.attendance_devices set last_seen = clock_timestamp()
  where id = p_device and secret_hash = p_secret_hash;
  if not found then
    raise exception using errcode = '42501', message = 'Invalid attendance collector credentials';
  end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 100 then
    raise exception using errcode = '22023', message = 'Invalid attendance batch';
  end if;
  if jsonb_array_length(p_events)>0 and (select paused from public.attendance_devices where id=p_device) then
    raise exception 'Synchronization paused';
  end if;

  for item in select value from jsonb_array_elements(p_events)
  loop
    device_user := (item->>'device_user_id')::int;
    event_time := (item->>'punch_at')::timestamptz;

    select device_user_id,punch_at,employee_id,retained into prior
    from public.attendance_punches
    where device_id=p_device and event_id=item->>'event_id';
    if found then
      results := results || jsonb_build_array(jsonb_build_object(
        'event_id',item->>'event_id','status',
        case
          when prior.device_user_id<>device_user or prior.punch_at<>event_time or not prior.retained then 'needs_review'
          when prior.employee_id is null then 'unmapped'
          else 'duplicate'
        end
      ));
      continue;
    end if;

    if not isfinite(event_time) or event_time > clock_timestamp()+interval '10 minutes' then
      results := results || jsonb_build_array(jsonb_build_object(
        'event_id',item->>'event_id','status','needs_review','reason','invalid_timestamp'
      ));
      continue;
    end if;

    mapped_company := null;
    employee_id_match := null;
    select count(*) into mapping_count
    from (
      select distinct a.company_id,a.employee_id
      from public.attendance_assignments a
      join public.employees e
        on e.id=a.employee_id and e.company_id=a.company_id
      where a.device_id=p_device
        and a.device_user_id=device_user
        and a.starts_at<=event_time
        and (a.ends_at is null or a.ends_at>event_time)
        and e.joined_date<= (event_time at time zone 'Asia/Colombo')::date
        and (e.left_date is null or e.left_date>= (event_time at time zone 'Asia/Colombo')::date)
        and (e.status='active' or e.left_date>= (event_time at time zone 'Asia/Colombo')::date)
    ) mappings;
    if mapping_count>1 then
      results := results || jsonb_build_array(jsonb_build_object(
        'event_id',item->>'event_id','status','needs_review','reason','identity_conflict'
      ));
      continue;
    end if;
    if mapping_count=1 then
      select a.company_id,a.employee_id
      into mapped_company,employee_id_match
      from public.attendance_assignments a
      join public.employees e
        on e.id=a.employee_id and e.company_id=a.company_id
      where a.device_id=p_device
        and a.device_user_id=device_user
        and a.starts_at<=event_time
        and (a.ends_at is null or a.ends_at>event_time)
        and e.joined_date<= (event_time at time zone 'Asia/Colombo')::date
        and (e.left_date is null or e.left_date>= (event_time at time zone 'Asia/Colombo')::date)
        and (e.status='active' or e.left_date>= (event_time at time zone 'Asia/Colombo')::date)
      order by a.starts_at desc
      limit 1;
    end if;

    if mapped_company is not null then
      select c.code into company_code
      from public.companies c
      where c.id=mapped_company and c.is_active;
      if company_code is null
        or (company_code='CK' and (device_user<1 or device_user>500))
        or (company_code='AR' and (device_user<501 or device_user>1000))
        or (company_code not in ('CK','AR')) then
        results := results || jsonb_build_array(jsonb_build_object(
          'event_id',item->>'event_id','status','needs_review','reason','identity_conflict'
        ));
        continue;
      end if;
      company := mapped_company;
    else
      select c.id,c.code into company,company_code
      from public.companies c
      where c.is_active
        and c.code=case
          when device_user between 1 and 500 then 'CK'
          when device_user between 501 and 1000 then 'AR'
        end;
    end if;

    save_event := company is null or exists (
      select 1
      from public.company_attendance_settings s
      where s.company_id=company
        and s.mode<> 'off'
        and s.effective_date<= (event_time at time zone 'Asia/Colombo')::date
    );
    if not save_event then
      results := results || jsonb_build_array(jsonb_build_object(
        'event_id',item->>'event_id','status','skipped',
        'reason',case
          when exists(select 1 from public.company_attendance_settings where company_id=company and mode<> 'off')
            then 'before_effective_date'
          else 'company_off'
        end
      ));
      continue;
    end if;

    insert into public.attendance_punches(
      device_id,event_id,device_user_id,company_id,employee_id,punch_at,io_mode,verify_mode,retained
    )
    values(
      p_device,item->>'event_id',device_user,company,employee_id_match,event_time,
      (item->>'io_mode')::int,(item->>'verify_mode')::int,true
    )
    on conflict (device_id,event_id) do nothing;
    get diagnostics inserted=row_count;
    results := results || jsonb_build_array(jsonb_build_object(
      'event_id',item->>'event_id','status',case
        when inserted=0 then 'duplicate'
        when employee_id_match is null then 'unmapped'
        else 'saved'
      end
    ));
  end loop;

  return results;
end;
$$;

revoke all on function public.erp_attendance_import(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.erp_attendance_import(text,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
