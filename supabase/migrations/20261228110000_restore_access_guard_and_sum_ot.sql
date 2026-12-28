begin;

-- Preserve intervening dispatcher checks, ownership, ACL and search path.
do $$
declare
  body text := pg_get_functiondef('public.erp_execute(text,jsonb,text)'::regprocedure);
  anchor text := 'if p_operation = ''system.purge_business_data'' and not private.is_group_super_admin() then';
begin
  if array_length(string_to_array(body,anchor),1) <> 2
    or strpos(body,'admin.user_access.set') <> 0 then
    raise exception 'Unexpected company dispatcher';
  end if;
  execute replace(body,anchor,$guard$if p_operation = 'admin.user_access.set' then
    raise exception using errcode = '42501', message = 'User access management is disabled';
  end if;
  $guard$ || anchor);
end $$;

-- Retain the saved historical columns and aggregate posted revisions per day.
do $$
declare
  definition text := pg_get_viewdef('public.daily_target_work_view'::regclass,true);
  columns_sql text;
  boundary text := E' SELECT s.id,';
begin
  if array_length(string_to_array(definition,boundary),1) <> 2
     or strpos(definition,'LEFT JOIN overtime_work_view o')=0 then
    raise exception 'Unexpected target projection definition';
  end if;
  -- API field selection alone cannot protect direct authenticated SELECTs.
  select string_agg(case when attname in ('ot_pay_rate','ot_pay_amount','hourly_target',
      'daily_target','target_percent','target_amount','ot_target_rate','extra_allowance','allowance_items')
    then format('case when access.can_view then s.%I end::%s as %I',attname,format_type(atttypid,atttypmod),attname)
    else format('s.%I',attname) end, ', ' order by attnum)
  into columns_sql from pg_attribute
  where attrelid='public.daily_target_work_view'::regclass and attnum>0 and not attisdropped
    and attnum < (select attnum from pg_attribute where attrelid='public.daily_target_work_view'::regclass
      and attname='ot_target_amount');
  execute 'create or replace view public.daily_target_work_view with (security_invoker=true) as '
    || split_part(definition,boundary,1) || ' select ' || columns_sql || $projection$, t.ot_target_amount, s.target_amount+t.ot_target_amount as total_target_amount,
      case when s.status='reversed' then 'Reversed'
        when o.claimed then 'Claimed'
        when o.employee_id is not null then 'Posted'
        when a.claimed_payroll_id is not null then 'Claimed'
        when a.ot_approved then 'Approved'
        when a.ot_reviewed then 'Rejected'
        else 'Projected' end as ot_target_status,
      case when not access.can_view then null when o.employee_id is not null then o.amount
        when a.ot_reviewed and not a.ot_approved then 0
        else s.ot_pay_amount end as display_ot_pay,
      coalesce(s.ot_pay_rate>0 and (s.ot_pay_amount>0 or (s.ot_pay_amount is null and s.night_ot_hours>0)),false)
        as ot_pay_available
    from saved s
    left join public.attendance_register a on a.company_id=s.company_id and a.id=s.attendance_day_id
    left join (
      select company_id, employee_id, work_date, sum(amount) amount,
        sum(target_amount) target_amount, bool_or(claimed_payroll_id is not null) claimed
      from public.overtime_work_view where status='posted'
      group by company_id, employee_id, work_date
    ) o on o.company_id=s.company_id and o.employee_id=s.employee_id
      and o.work_date=s.work_date and s.status='posted'
    cross join lateral (select private.has_company_any_permission(s.company_id,
      array['payroll.read','attendance.supervise','employees.manage','system.admin']) can_view) access
    cross join lateral (select case
      when not access.can_view then null
      when o.employee_id is not null then o.target_amount
      when a.ot_approved or a.ot_reviewed or a.claimed_payroll_id is not null then a.ot_target_amount
      when a.id is not null and s.day_type is not null then round(s.ot_target_rate*a.ot_minutes/60,2)
      else 0::numeric end as ot_target_amount) t$projection$;
end $$;
notify pgrst,'reload schema';
commit;
