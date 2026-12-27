begin;
-- Cap only the daytime portion at eight hours. Preserve all early and evening minutes.
create function private.ot_day_minutes(arrival timestamp, departure timestamp, work_date date)
returns integer language sql immutable strict set search_path='' as $$
  select greatest(0, floor(extract(epoch from departure-arrival)/60)::int -
    greatest(0, floor(extract(epoch from least(departure,work_date+time '17:00')
      - greatest(arrival,work_date+time '08:00'))/60)::int - 480))
$$;
revoke all on function private.ot_day_minutes(timestamp,timestamp,date) from public,anon;
grant execute on function private.ot_day_minutes(timestamp,timestamp,date) to authenticated;

do $$
declare
  body text:=pg_get_functiondef('private.apply_attendance_rules()'::regprocedure);
  pairs text:=pg_get_viewdef('public.attendance_punch_pairs'::regclass);
begin
  body:=replace(body,$old$when work.day_type='ot' then floor(extract(epoch from departure-arrival)/60)::int$old$,
    $new$when work.day_type='ot' then private.ot_day_minutes(arrival,departure,new.work_date)$new$);
  pairs:=replace(pairs,$old$((EXTRACT(epoch FROM (date_trunc('minute'::text, summarized.last_local) - date_trunc('minute'::text, summarized.first_local))) / (60)::numeric))::integer$old$,
    'private.ot_day_minutes(date_trunc(''minute'', summarized.first_local),date_trunc(''minute'', summarized.last_local),summarized.work_date)');
  if strpos(body,'private.ot_day_minutes')=0 or strpos(pairs,'private.ot_day_minutes')=0 then
    raise exception 'OT day calculation changed';
  end if;
  execute body;
  execute 'create or replace view public.attendance_punch_pairs as '||pairs;
end $$;
commit;
