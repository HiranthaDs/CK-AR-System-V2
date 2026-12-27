-- Verify classification with synthetic punches, including the machine reporting IN for every scan.
begin;
do $$
declare
  company uuid;
  day_employee uuid := gen_random_uuid();
  night_employee uuid := gen_random_uuid();
  device text := 'TEST-SHIFT-' || day_employee::text;
  today date := (now() at time zone 'Asia/Colombo')::date;
  pair public.attendance_punch_pairs%rowtype;
  duplicate_ids uuid[];
  duplicate_rejected boolean := false;
begin
  select id into strict company from public.companies where code = 'CK';
  perform set_config('app.current_company_id', company::text, true);
  perform set_config('app.erp_rpc_guard', 'enabled', true);
  insert into public.company_attendance_settings(company_id, mode, effective_date)
    values (company, 'attendance', today - 30)
    on conflict (company_id) do update set mode = excluded.mode, effective_date = excluded.effective_date;
  insert into public.company_shift_settings(company_id, day_start, day_end, night_start, night_end)
    values (company, '08:30', '17:30', '17:30', '08:30')
    on conflict (company_id) do update set day_start = excluded.day_start, day_end = excluded.day_end,
      night_start = excluded.night_start, night_end = excluded.night_end;
  insert into public.attendance_devices(id) values (device);
  insert into public.employees(id, company_id, employee_no, name, joined_date, monthly_rate, shift)
    values (day_employee, company, 'TEST-' || left(day_employee::text, 8), 'Day shift test', today - 15, 50000, 'Day'),
           (night_employee, company, 'TEST-' || left(night_employee::text, 8), 'Night shift test', today - 15, 50000, 'Night');

  -- Insert the first scan last to emulate delayed delivery. Same-minute retries count once.
  insert into public.attendance_punches(device_id, event_id, device_user_id, company_id, employee_id, punch_at, io_mode, retained)
    select device, gen_random_uuid()::text, 1, company, day_employee,
      (today + day_offset + scan_time) at time zone 'Asia/Colombo', 1, true
    from (values
      (1, time '08:30'),
      (-7, time '08:35'),(-7,time '12:00'),(-7,time '18:00'),
      (-6, time '08:30'),
      (-5, time '17:45'), (-5, time '08:25:20'), (-5, time '08:25'),
      (-4, time '08:30'), (-4, time '12:00'), (-4, time '12:30'), (-4, time '17:30'),
      (-3, time '08:30'), (-3, time '12:00'), (-3, time '12:30'),
      (-2, time '18:00'),
      (-1, time '08:30'), (-1, time '16:00')
    ) as scans(day_offset, scan_time);
  insert into public.attendance_punches(device_id, event_id, device_user_id, company_id, employee_id, punch_at, io_mode, retained)
    select device, gen_random_uuid()::text, 2, company, night_employee,
      (today + day_offset + scan_time) at time zone 'Asia/Colombo', 1, true
    from (values (-6, time '17:20'), (-5, time '08:20'), (-3, time '08:30')) as scans(day_offset, scan_time);

  if not exists (select 1 from public.attendance_history where employee_id = day_employee and work_date = today + 1
    and fingerprint_status = 'waiting_out' and choice = 'present' and outcome = 'pending' and in_time = '08:30' and out_time is null) then
    raise exception 'First punch should show provisional attendance and wait for OUT';
  end if;
  if not exists (select 1 from public.attendance_punch_pairs where employee_id = day_employee and work_date = today - 6
    and status = 'missing_out' and in_at is not null and out_at is null) then
    raise exception 'Expired shift should show Missing OUT';
  end if;
  select * into strict pair from public.attendance_punch_pairs where employee_id = day_employee and work_date = today - 5;
  if pair.status <> 'ready' or jsonb_array_length(pair.scan_sequence) <> 2 or
    pair.scan_sequence->0->>'direction' <> 'in' or pair.scan_sequence->1->>'direction' <> 'out' or
    (pair.in_at at time zone 'Asia/Colombo')::time <> '08:25' or pair.worked_minutes <> 560 then
    raise exception 'Delayed delivery or duplicate punches corrupted the suggested IN/OUT pair';
  end if;
  select array_agg(id) into duplicate_ids from public.attendance_punches
    where employee_id = day_employee and (punch_at at time zone 'Asia/Colombo')::date = today - 5
      and date_trunc('minute', punch_at at time zone 'Asia/Colombo')::time = '08:25';
  begin
    perform private.save_attendance_daily_work(jsonb_build_object('attendance_choice', 'present', 'employee_id', day_employee,
      'punch_ids', duplicate_ids), null, '08:30', '17:30', false);
  exception when invalid_parameter_value then
    duplicate_rejected := sqlerrm = 'Repeated scans in the same minute cannot be used as an IN/OUT pair.';
  end;
  if not duplicate_rejected then
    raise exception 'Manual Daily Work must also reject same-minute IN/OUT pairs';
  end if;
  select * into strict pair from public.attendance_punch_pairs where employee_id = day_employee and work_date = today - 4;
  if pair.status <> 'ready' or pair.break_minutes is not null or pair.worked_minutes <> 540 or
    pair.pair_ids is null or pair.scan_sequence->1->>'direction' <> 'unclassified' then
    raise exception 'Intermediate scans must not reduce working time or require break review';
  end if;
  if not exists(select 1 from public.attendance_punch_pairs where employee_id=day_employee and work_date=today-7
    and status='ready' and worked_minutes=565 and late_minutes=case when extract(isodow from work_date)=7 then 0 else 5 end
    and ot_minutes=case extract(isodow from work_date) when 7 then 565 when 6 then 300 else 30 end and cardinality(pair_ids)=2) then
    raise exception 'Odd scan count must still produce first/last pair and shift-based calculations';
  end if;
  if not exists (select 1 from public.attendance_punch_pairs where employee_id = day_employee and work_date = today - 3
    and status = 'review' and out_at is not null and break_minutes is null) then
    raise exception 'An early last scan should require checkout review';
  end if;
  if not exists (select 1 from public.attendance_punch_pairs where employee_id = day_employee and work_date = today - 2
    and status = 'missing_in' and in_at is null and out_at is not null) then
    raise exception 'A lone scan after shift end should require IN review';
  end if;
  if not exists (select 1 from public.attendance_punch_pairs where employee_id = day_employee and work_date = today - 1
    and status = case when extract(isodow from work_date)=6 then 'ready' else 'review' end and in_at is not null and out_at is not null) then
    raise exception 'Early checkout should be visible and reviewed';
  end if;
  if not exists (select 1 from public.attendance_punch_pairs where employee_id = night_employee and work_date = today - 6
    and status = 'ready' and (out_at at time zone 'Asia/Colombo')::date = today - 5) then
    raise exception 'Night OUT must belong to the preceding work date';
  end if;
  if not exists (select 1 from public.attendance_punch_pairs where employee_id = night_employee and work_date = today - 4
    and status = 'missing_in' and in_at is null and out_at is not null) then
    raise exception 'Orphan morning OUT must not become a new IN';
  end if;
  if exists (select 1 from public.attendance_days where employee_id in (day_employee, night_employee)) then
    raise exception 'Punch classification must not create payroll attendance decisions';
  end if;
  raise notice 'Fingerprint first/last, duplicates, intermediate scans and shift checks passed';
end;
$$;
rollback;
