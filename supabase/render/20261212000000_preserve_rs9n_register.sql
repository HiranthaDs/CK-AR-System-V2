-- Render already has the earlier RS9n register and employee-number dispatcher.
-- Keep the original payroll functions on their own register.
begin;
do $bridge$
declare
  routine regprocedure;
  definition text;
begin
  if to_regclass('public.attendance_register') is null
     or to_regclass('public.biometric_devices') is null
     or to_regclass('public.attendance_devices') is not null then
    raise exception 'Expected the original RS9n schema before the attendance upgrade';
  end if;

  if exists (select 1 from public.biometric_devices)
     or exists (select 1 from public.attendance_events)
     or exists (select 1 from public.attendance_daily)
     or exists (select 1 from public.attendance_terms)
     or exists (select 1 from public.attendance_payroll_days)
     or exists (select 1 from public.attendance_pay_reviews) then
    raise exception 'Reconcile existing RS9n activity before switching registers';
  end if;

  alter view public.attendance_register rename to rs9n_attendance_register;
  foreach routine in array array[
    'public.attendance_pay_preview(uuid,uuid,date)'::regprocedure,
    'private.perform_operation_before_company_numbers(text,jsonb,uuid)'::regprocedure
  ] loop
    definition := pg_get_functiondef(routine);
    if position('public.attendance_register' in definition) = 0 then
      raise exception 'Unexpected legacy function definition for %', routine;
    end if;
    execute replace(definition, 'public.attendance_register', 'public.rs9n_attendance_register');
  end loop;
end;
$bridge$;
commit;
