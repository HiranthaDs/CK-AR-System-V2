begin;
set local lock_timeout='10s';

-- A daily agreement pays the entered amount. Keep an effective rate for
-- existing per-kg reports without rounding the agreed amount through that rate.
alter table public.conversion_workers
  add column daily_target_kg numeric(20,6),
  drop constraint conversion_workers_amount_matches,
  add constraint conversion_workers_amount_matches check (
    case when daily_target_kg is null then amount=round(quantity_kg*rate_per_kg,2)
    else daily_target_kg between 0.001 and 1000000000 and rate_id is null
      and amount between 0.01 and 1000000000 and rate_per_kg=greatest(0.000001,round(amount/quantity_kg,6)) end
  );

do $$
declare
  body text := pg_get_functiondef('private.perform_operation_before_overtime(text,jsonb,uuid)'::regprocedure);
  anchor text := $a$if nullif(v_worker ->> 'rate_id', '') is not null then$a$;
begin
  body := replace(body,anchor,$new$
    if v_worker ? 'daily_pay' or v_worker ? 'daily_target_kg' then
      if not coalesce((v_worker->>'daily_pay')::numeric between 0.01 and 1000000000
          and (v_worker->>'daily_target_kg')::numeric between 0.001 and 1000000000
          and (v_worker->>'quantity_kg')::numeric>0 and nullif(v_worker->>'rate_id','') is null
          and nullif(btrim(v_worker->>'task'),'') is not null,false) then
        raise exception using errcode='22023', message='Check the daily work quantity, task and pay';
      end if;
      v_worker := v_worker || jsonb_build_object('rate_per_kg',
        greatest(0.000001,round(round((v_worker->>'daily_pay')::numeric,2)/round((v_worker->>'quantity_kg')::numeric,6),6)),
        'amount',round((v_worker->>'daily_pay')::numeric,2));
    elsif nullif(v_worker ->> 'rate_id', '') is not null then$new$);
  if strpos(body,'daily_target_kg')=0 then raise exception 'Conversion normalization changed'; end if;
  execute body;

  body:=pg_get_functiondef('private.perform_operation_before_customer_orders(text,jsonb,uuid)'::regprocedure);
  body:=replace(body,$a$v_amount_2 := v_amount_2 + pg_catalog.round((v_json->>'quantity_kg')$a$,
    $b$v_amount_2 := v_amount_2 + pg_catalog.round(coalesce((v_json->>'daily_pay')::numeric,(v_json->>'quantity_kg')$b$);
  body:=replace(body,$a$*(v_json->>'rate_per_kg')::numeric,2);$a$,$b$*(v_json->>'rate_per_kg')::numeric),2);$b$);
  body:=replace(body,'quantity_kg,rate_per_kg,amount,created_by)',
    'quantity_kg,rate_per_kg,amount,daily_target_kg,created_by)');
  body:=replace(body,$a$pg_catalog.round((x.value->>'quantity_kg')::numeric*(x.value->>'rate_per_kg')::numeric,2),p_actor$a$,
    $b$round(coalesce((x.value->>'daily_pay')::numeric,(x.value->>'quantity_kg')::numeric*(x.value->>'rate_per_kg')::numeric),2),
      (x.value->>'daily_target_kg')::numeric,p_actor$b$);
  if strpos(body,'v_json->>''daily_pay''')=0 or strpos(body,'x.value->>''daily_target_kg''')=0
    or strpos(body,'amount,daily_target_kg,created_by')=0 then raise exception 'Conversion posting changed'; end if;
  execute body;
end $$;

alter table public.daily_target_entries
  add column production_total numeric(20,2) not null default 0,
  add column production_cover numeric(20,2) not null default 0,
  add column production_source_ids uuid[] not null default '{}',
  drop constraint daily_target_rates_valid,
  add constraint daily_target_rates_valid check (
    hourly_target>=0 and daily_target=round(hourly_target*target_hours,2)
    and target_percent between 0 and 100
    and production_total>=0 and production_cover between 0 and production_total
    and target_amount>=0 and target_amount=round(daily_target*target_percent/100,2)-production_cover
  );

-- The employee/date and production postings, not client-supplied IDs, determine
-- which earnings are eligible. A correction retains already settled sources.
create function private.apply_production_cover() returns trigger language plpgsql set search_path='' as $$
declare
  total numeric;
  prior_ids uuid[];
begin
  if new.is_absent or new.day_type='ot' then
    if new.production_total<>0 or new.production_cover<>0 then
      raise exception using errcode='22023',message='Production coverage requires regular work';
    end if;
    return new;
  end if;
  select production_source_ids into prior_ids from public.daily_target_entries
    where id=new.replaces_id and company_id=new.company_id and employee_id=new.employee_id and work_date=new.work_date;
  if new.production_total=0 and new.production_cover=0 and coalesce(cardinality(prior_ids),0)=0 then return new; end if;
  perform private.assert_permission('payroll.read');
  select coalesce(sum(s.amount),0),coalesce(array_agg(s.id order by s.id),'{}') into total,new.production_source_ids
    from (
      select w.id,w.amount from public.conversion_workers w
      join public.conversions c on c.id=w.conversion_id and c.company_id=w.company_id
      where w.company_id=new.company_id and w.employee_id=new.employee_id and c.conversion_date=new.work_date
        and c.status='posted' and (w.id=any(prior_ids) or not exists (
          select 1 from public.payroll_details p where p.company_id=w.company_id and p.source_conversion_worker_id=w.id and p.is_active
        ))
      order by c.id,w.id for share of c,w
    ) s;
  if total<>new.production_total or new.production_cover<0 or new.production_cover>least(total,new.target_amount) then
    raise exception using errcode='22023',message='Check the target and reload the current production earnings';
  end if;
  new.target_amount:=new.target_amount-new.production_cover;
  return new;
end $$;
revoke all on function private.apply_production_cover() from public,anon,authenticated;
create trigger apply_production_cover before insert on public.daily_target_entries
  for each row execute function private.apply_production_cover();

-- Preserve the existing attendance and legacy entry paths and their checks.
do $$
declare target regprocedure; body text;
begin
  foreach target in array array[
    'private.save_attendance_daily_work_before_punch_window(jsonb,uuid,time,time,boolean)'::regprocedure,
    'private.perform_operation_before_attendance(text,jsonb,uuid)'::regprocedure
  ] loop
    body:=pg_get_functiondef(target);
    if strpos(body,'private.perform_operation_before_company_numbers(')>0 then
      body:=pg_get_functiondef('private.perform_before_rs9n(text,jsonb,uuid)'::regprocedure);
    end if;
    body:=replace(body,'hourly_target, daily_target, target_percent, target_amount,',
      'hourly_target, daily_target, target_percent, target_amount, production_total, production_cover,');
    body:=replace(body,'v_hourly_target, v_daily_target, v_target_percent, v_target_amount,',
      $s$v_hourly_target, v_daily_target, v_target_percent, v_target_amount,
      coalesce((v_payload->>'production_total')::numeric,0),coalesce((v_payload->>'production_cover')::numeric,0),$s$);
    if strpos(body,'production_total, production_cover')=0 or strpos(body,'v_payload->>''production_cover''')=0 then
      raise exception 'Daily Work entry changed';
    end if;
    execute body;
  end loop;
  execute format($v$create or replace view public.daily_target_work_view with (security_invoker=true) as
    select q.*,d.production_total,d.production_cover,d.production_source_ids from (%s) q
    join public.daily_target_entries d on d.id=q.id and d.company_id=q.company_id$v$,
    rtrim(pg_get_viewdef('public.daily_target_work_view'::regclass),';'));
  execute format($v$create or replace view public.employee_open_earnings with (security_invoker=true) as
    select q.*,w.daily_target_kg from (%s) q left join public.conversion_workers w
      on q.source_type='conversion_piecework' and w.id=q.source_id and w.company_id=q.company_id$v$,
    rtrim(pg_get_viewdef('public.employee_open_earnings'::regclass),';'));
end $$;

create function private.check_covered_conversion() returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.conversion_workers w
    join public.daily_target_entries d on d.company_id=w.company_id and d.employee_id=w.employee_id
      and d.work_date=old.conversion_date and d.status='posted' and w.id=any(d.production_source_ids)
    where w.company_id=old.company_id and w.conversion_id=old.id) then
    raise exception using errcode='23505',message='Reverse the linked Daily Work entry before correcting this conversion';
  end if;
  return new;
end $$;
revoke all on function private.check_covered_conversion() from public,anon,authenticated;
create trigger check_covered_conversion before update of status on public.conversions
  for each row when (old.status='posted' and new.status='reversed') execute function private.check_covered_conversion();
commit;
