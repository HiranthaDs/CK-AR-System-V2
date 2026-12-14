begin;

alter function private.save_attendance_daily_work(jsonb, uuid, time, time, boolean)
  rename to save_attendance_daily_work_before_punch_window;

create function private.save_attendance_daily_work(
  v_payload jsonb, p_actor uuid, p_shift_start time, p_shift_end time, p_night boolean
)
returns jsonb language plpgsql set search_path = '' as $$
declare
  first_punch timestamp;
  last_punch timestamp;
begin
  if v_payload->>'attendance_choice' = 'present' and v_payload ? 'punch_ids' then
    select min(punch_at at time zone 'Asia/Colombo'), max(punch_at at time zone 'Asia/Colombo')
    into first_punch, last_punch
    from public.attendance_punches
    where company_id = private.current_company_id()
      and employee_id = (v_payload->>'employee_id')::uuid
      and id in (select value::uuid from jsonb_array_elements_text(v_payload->'punch_ids'));

    if last_punch <= first_punch or last_punch - first_punch >= interval '1 day'
       or (last_punch::date > first_punch::date and (p_shift_end > p_shift_start or last_punch::time >= p_shift_start))
       or (p_shift_end > p_shift_start and (v_payload->>'out_time')::time < (v_payload->>'in_time')::time) then
      raise exception using errcode = '22023',
        message = 'The selected OUT does not belong to this shift. Select the actual OUT or verify the times manually.';
    end if;
  end if;

  return private.save_attendance_daily_work_before_punch_window(v_payload, p_actor, p_shift_start, p_shift_end, p_night);
end;
$$;

revoke all on function private.save_attendance_daily_work(jsonb, uuid, time, time, boolean),
  private.save_attendance_daily_work_before_punch_window(jsonb, uuid, time, time, boolean)
  from public, anon, authenticated, service_role;

commit;
