begin;

-- Keep the attendance trigger aligned with save_attendance_daily_work's overnight timestamps.
do $$
declare
  target regprocedure := 'private.apply_attendance_rules()'::regprocedure;
  body text := pg_get_functiondef(target);
  old_part text := 'departure := new.work_date + work.out_time;';
begin
  if strpos(body,old_part)=0 then raise exception 'Attendance clock calculation changed'; end if;
  execute replace(body,old_part,$replacement$if new.shift_end < new.shift_start and work.in_time <= new.shift_end then
      arrival := arrival + interval '1 day';
    end if;
    departure := arrival::date + work.out_time;$replacement$);
end;
$$;

-- An edit may correct the clock time but must not move a linked scan to another day.
do $$
declare
  body text:=pg_get_functiondef('private.save_attendance_daily_work(jsonb,uuid,time,time,boolean)'::regprocedure);
  marker text:='if last_punch <= first_punch or last_punch - first_punch >= interval ''1 day''';
begin
  if strpos(body,marker)=0 then raise exception 'Fingerprint validation changed'; end if;
  execute replace(body,marker,marker || $replacement$
       or (p_shift_end < p_shift_start and (v_payload->>'in_time')::time <= p_shift_end)
       or (last_punch::date > first_punch::date) is distinct from
          ((v_payload->>'out_time')::time < (v_payload->>'in_time')::time)$replacement$);
end;
$$;

-- Use the same roster, local date and minute grouping as preparation, including
-- intermediate scans after midnight. Keep raw scan checks for unconfigured sites.
do $$
declare
  body text:=pg_get_functiondef('private.perform_operation_before_fingerprint_sync(text,jsonb,uuid)'::regprocedure);
  marker text:='select 1 from public.attendance_punches scan
        where scan.company_id = company and scan.employee_id = employee.id and scan.retained';
begin
  if strpos(body,marker)=0 then raise exception 'Payroll punch validation changed'; end if;
  execute replace(body,marker,$replacement$select 1 from public.attendance_punch_pairs pair
        where pair.company_id=company and pair.employee_id=employee.id
          and pair.work_date>=greatest(month_start,settings.effective_date) and pair.work_date<month_end
          and not exists (
            select 1 from public.attendance_days a where a.active and a.company_id=company
              and a.employee_id=employee.id and a.work_date=pair.work_date
          )
        union all
        select 1 from public.attendance_punches scan
        where scan.company_id = company and scan.employee_id = employee.id and scan.retained
          and not exists (select 1 from public.company_shift_settings s where s.company_id=company)$replacement$);
end;
$$;
commit;
