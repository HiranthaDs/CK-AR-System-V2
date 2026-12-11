-- Recovered from applied production migration history (2026-12-01).
begin;

set local lock_timeout = '10s';

create table public.biometric_devices (
  id uuid primary key,
  company_id uuid not null references public.companies,
  label text not null check(length(trim(label)) between 1 and 80),
  enabled boolean not null default true,
  tcp_reachable boolean,
  last_contact timestamptz,
  last_sync timestamptz,
  unique(company_id,id)
);

create table private.biometric_credentials (
  device_id uuid primary key references public.biometric_devices on delete cascade,
  token_hash text not null check(token_hash ~ '^[a-f0-9]{64}$'),
  window_start timestamptz not null default now(),
  requests integer not null default 0
);

create table public.biometric_users (
  id uuid not null unique default gen_random_uuid(),
  company_id uuid not null references public.companies,
  device_id uuid not null,
  user_code text not null check(user_code ~ '^[A-Za-z0-9._:/-]{1,80}$'),
  employee_id uuid not null references public.employees,
  enrollment text not null check(enrollment in ('manual_required','pending','one_manual','two_manual','failed','device_unavailable')),
  confirmed_by uuid not null references auth.users,
  updated_at timestamptz not null default now(),
  retired_at timestamptz,
  primary key(device_id,user_code),
  foreign key(company_id,device_id) references public.biometric_devices(company_id,id)
);

create index biometric_users_employee on public.biometric_users(company_id,employee_id);

create unique index biometric_current_user on public.biometric_users(device_id,employee_id) where retired_at is null;

create table public.attendance_accounts (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies,
  user_id uuid not null references auth.users on delete cascade,employee_id uuid not null references public.employees,
  linked_by uuid references auth.users on delete set null,requested_at timestamptz,
  unique(company_id,user_id),unique(employee_id)
);

insert into public.roles(code,name,description) values('employee_self','Employee self-service','Own employee profile, attendance and salary only');

create table public.attendance_events (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies,
  device_id uuid not null,
  event_key text not null check(length(event_key) between 1 and 100),
  user_code text not null check(user_code ~ '^[A-Za-z0-9._:/-]{1,80}$'),
  punched_at timestamptz not null,
  local_date date generated always as ((punched_at at time zone 'Asia/Colombo')::date) stored,
  direction text not null check(direction in ('in','out','unknown')),
  received_at timestamptz not null default now(),
  unique(device_id,event_key),
  foreign key(company_id,device_id) references public.biometric_devices(company_id,id)
);

create index attendance_events_user_range on public.attendance_events(device_id,user_code,local_date,punched_at);

create index attendance_events_company_date on public.attendance_events(company_id,local_date,id);

create table public.attendance_backups (
  company_id uuid primary key references public.companies,
  from_date date not null,through_date date not null,events integer not null check(events>=0),
  saved_by uuid not null references auth.users,saved_at timestamptz not null default now()
);

create table public.attendance_terms (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies,
  employee_id uuid not null references public.employees,
  effective_from date not null,
  shift_name text not null check(length(trim(shift_name)) between 1 and 80),
  starts time not null, ends time not null check(ends<>starts),
  weekdays integer[] not null check(weekdays <@ array[1,2,3,4,5,6,7] and cardinality(weekdays) between 1 and 7),
  unpaid_break integer not null check(unpaid_break between 0 and 480),
  grace integer not null check(grace between 0 and 180),
  duplicate_seconds integer not null check(duplicate_seconds between 0 and 300),
  pay_basis text not null check(pay_basis in ('existing','hourly','daily')),
  regular_rate numeric(16,2) not null check(regular_rate>=0 and regular_rate<'Infinity'),
  ot_rate numeric(16,2) not null check(ot_rate>=0 and ot_rate<'Infinity'),
  rest_ot_rate numeric(16,2) check(rest_ot_rate>=0 and rest_ot_rate<'Infinity'),
  holiday_ot_rate numeric(16,2) check(holiday_ot_rate>=0 and holiday_ot_rate<'Infinity'),
  ot_step integer not null check(ot_step between 1 and 60),
  flexible boolean not null default false,
  timestamp_policy text not null default 'review' check(timestamp_policy in ('review','single_session')),
  late_rate numeric(12,2) not null default 0 check(late_rate>=0 and late_rate<'Infinity'),
  unique(employee_id,effective_from)
);

create table public.attendance_calendar (
  id uuid not null unique default gen_random_uuid(),
  company_id uuid not null references public.companies,
  employee_id uuid not null references public.employees,
  work_date date not null,
  kind text not null check(kind in ('paid_leave','unpaid_leave','half_paid_leave','holiday','workday')),
  reason text not null check(length(trim(reason)) between 1 and 300),
  primary key(employee_id,work_date)
);

create table public.attendance_corrections (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies,
  employee_id uuid not null references public.employees,
  work_date date not null,
  sessions jsonb not null check(jsonb_typeof(sessions)='array' and jsonb_array_length(sessions) between 1 and 16),
  reason text not null check(length(trim(reason)) between 1 and 300),
  recorded_by uuid not null references auth.users,
  created_at timestamptz not null default now()
);

create index attendance_corrections_day on public.attendance_corrections(employee_id,work_date,id desc);

create table public.attendance_daily (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies,
  employee_id uuid not null references public.employees,
  work_date date not null, terms_id uuid not null references public.attendance_terms,
  first_in timestamptz, last_out timestamptz, punch_count integer not null,
  status text not null, day_kind text not null,
  worked_seconds integer not null, regular_seconds integer not null,
  break_seconds integer not null, potential_seconds integer not null,
  late_minutes integer not null, early_minutes integer not null,
  excused_late integer not null default 0 check(excused_late>=0),
  regular_amount numeric(18,2) not null, approved_seconds integer not null default 0,
  ot_decision text not null default 'pending' check(ot_decision in ('pending','approved','rejected')),
  reviewed_by uuid references auth.users, review_after_payroll boolean not null default false,
  revision integer not null default 1,
  unique(employee_id,work_date)
);

create index attendance_daily_company_date on public.attendance_daily(company_id,work_date,id);

create table public.attendance_processing_queue (
  id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
  employee_id uuid not null references public.employees,work_date date not null,error_code text not null,
  unique(employee_id,work_date)
);

create table public.attendance_payroll_days (
  company_id uuid not null references public.companies,
  payroll_id uuid not null references public.payrolls,
  day_id uuid not null references public.attendance_daily,
  snapshot jsonb not null,
  active boolean not null default true,
  primary key(payroll_id,day_id)
);

create unique index attendance_active_payroll_day on public.attendance_payroll_days(day_id) where active;

create table public.attendance_pay_reviews (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies,
  employee_id uuid not null references public.employees,
  period_start date not null,
  status text not null check(status in ('calculated','pending_review','approved','finalized','cancelled','reversed')),
  proposal jsonb not null, breakdown jsonb not null,
  created_by uuid not null references auth.users, approved_by uuid references auth.users,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  payroll_id uuid unique references public.payrolls
);

create unique index attendance_one_open_review on public.attendance_pay_reviews(employee_id,period_start)
  where status in ('calculated','pending_review','approved');

create index attendance_reviews_company_date on public.attendance_pay_reviews(company_id,period_start);

-- No Data API role can write these tables directly. The ingest RPC gets only
-- the rights it needs and authenticates the registered device inside its transaction.
do $$
declare t text;
begin
  foreach t in array array['biometric_devices','biometric_users','attendance_events','attendance_terms','attendance_calendar',
    'attendance_corrections','attendance_daily','attendance_accounts','attendance_backups','attendance_processing_queue','attendance_payroll_days','attendance_pay_reviews'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role',t);
    execute format('grant select on public.%I to authenticated',t);
    execute format('create policy payroll_staff_read on public.%I for select to authenticated using
      (private.has_company_permission(company_id,''payroll.write''))',t);
  end loop;
end $$;

revoke all on private.biometric_credentials from public,anon,authenticated,service_role;

create view public.biometric_punch_log with (security_invoker=true) as
 select e.*, m.employee_id, emp.name employee_name
 from public.attendance_events e left join public.biometric_users m using(device_id,user_code)
 left join public.employees emp on emp.id=m.employee_id;

create view public.attendance_register with (security_invoker=true) as
 select d.*, e.name employee_name,t.shift_name,t.starts,t.ends,t.grace,rate.hourly ot_rate,
 round(d.approved_seconds*rate.hourly/3600,2) ot_amount,
 greatest(0,d.late_minutes-t.grace) adjusted_late_minutes,
 p.payroll_id,e.department,t.flexible,t.timestamp_policy,
 greatest(0,d.late_minutes-t.grace-d.excused_late) unexcused_minutes,
 round(greatest(0,d.late_minutes-t.grace-d.excused_late)*t.late_rate,2) late_deduction
 from public.attendance_daily d join public.employees e on e.id=d.employee_id
 join public.attendance_terms t on t.id=d.terms_id
 cross join lateral (select case d.day_kind when 'holiday' then coalesce(t.holiday_ot_rate,t.ot_rate)
   when 'weekly_off' then coalesce(t.rest_ot_rate,t.ot_rate) else t.ot_rate end hourly) rate
 left join public.attendance_payroll_days p on p.day_id=d.id and p.active;

grant select on public.biometric_punch_log,public.attendance_register to authenticated;

-- A punch belongs to the nearest effective shift interval on the previous,
-- local, or following date. At a shared boundary direction resolves ties.
create function private.punch_day(emp uuid, stamp timestamptz, dir text) returns date
language sql stable set search_path='' as $$
  with local as (select stamp at time zone 'Asia/Colombo' as ts),
  candidates as (
    select ts, ts::date+n as day from local cross join generate_series(-1,1) n
  ), shifts as (
    select ts,day,day+t.starts s, day+t.ends+case when t.ends<t.starts then interval '1 day' else interval '0' end e
    from candidates cross join lateral (select starts,ends from public.attendance_terms
    where employee_id=emp and effective_from<=day order by effective_from desc limit 1)t
  ) select day from shifts order by greatest(s-ts, ts-e,interval '0'),
    case when dir='out' then abs(extract(epoch from ts-e)) else abs(extract(epoch from ts-s)) end,day limit 1
$$;

create function private.refresh_attendance(emp uuid, day date, confirm_closed boolean default false) returns void
language plpgsql set search_path='' as $$
declare
  t public.attendance_terms%rowtype; old public.attendance_daily%rowtype;
  p record; corr jsonb; item jsonb; start_at timestamptz; end_at timestamptz;
  opened timestamptz; prev_at timestamptz; prev_dir text; first_at timestamptz; last_at timestamptz;
  shift_start timestamptz; shift_end timestamptz; state text; kind text; n int:=0;
  total_s int:=0; regular_s int:=0; planned_s int; gap_s int:=0; deduct int:=0; late_m int:=0; early_m int:=0;
  potential int; payment numeric; covered int:=0; spans jsonb:='[]'; changed boolean; posted boolean;
  unknown_count int:=0; first_unknown timestamptz; last_unknown timestamptz; directed int:=0;
begin
  perform pg_advisory_xact_lock(hashtextextended(emp::text,0));
  select * into t from public.attendance_terms where employee_id=emp and effective_from<=day order by effective_from desc limit 1;
  if not found then return; end if;
  if not exists(select 1 from public.employees where id=emp and joined_date<=day and (left_date is null or left_date>=day)) then return; end if;
  shift_start:=(day+t.starts) at time zone 'Asia/Colombo';
  shift_end:=((day+(t.ends<t.starts)::int)+t.ends) at time zone 'Asia/Colombo';
  planned_s:=greatest(0,extract(epoch from shift_end-shift_start)::int-t.unpaid_break*60);
  select c.kind into kind from public.attendance_calendar c where employee_id=emp and work_date=day;
  kind:=coalesce(kind,case when extract(isodow from day)::int=any(t.weekdays) then 'workday' else 'weekly_off' end);
  select sessions into corr from public.attendance_corrections where employee_id=emp and work_date=day order by id desc limit 1;
  for p in select e.punched_at,e.direction from public.biometric_users m join public.attendance_events e using(device_id,user_code)
    where m.employee_id=emp and (m.retired_at is null or e.punched_at<=m.retired_at)
      and e.local_date between day-1 and day+1 and private.punch_day(emp,e.punched_at,e.direction)=day
    order by e.punched_at,e.id loop
    n:=n+1;
    if corr is not null then continue; end if;
    if p.direction=prev_dir and p.punched_at-prev_at<=make_interval(secs=>t.duplicate_seconds) then continue; end if;
    prev_at:=p.punched_at; prev_dir:=p.direction;
    if p.direction='unknown' and t.timestamp_policy='single_session' then
      unknown_count:=unknown_count+1; first_unknown:=coalesce(first_unknown,prev_at); last_unknown:=prev_at; continue;
    end if;
    directed:=directed+1;
    if p.direction='in' and opened is null then
      opened:=p.punched_at; first_at:=coalesce(first_at,opened);
    elsif p.direction='out' and opened is not null and p.punched_at>opened then
      spans:=spans||jsonb_build_array(jsonb_build_object('start',opened,'end',p.punched_at)); opened:=null;
    else state:=case when n=1 and p.direction='out' then 'missing_in' else 'review' end;
    end if;
  end loop;
  if unknown_count>0 then
    if unknown_count=2 and directed=0 and last_unknown>first_unknown and last_unknown-first_unknown<=interval '24 hours' then
      spans:=jsonb_build_array(jsonb_build_object('start',first_unknown,'end',last_unknown));
    else state:='review'; end if;
  end if;
  for item in select value from jsonb_array_elements(coalesce(corr,spans)) loop
    start_at:=(item->>'start')::timestamptz; end_at:=(item->>'end')::timestamptz;
    if start_at is null or end_at is null or end_at<=start_at or end_at-start_at>interval '24 hours'
      or start_at<last_at or private.punch_day(emp,start_at,'in') is distinct from day
      or private.punch_day(emp,end_at,'out') is distinct from day then
      raise exception using errcode='22023',message='Sessions must be ordered, non-overlapping and inside the assigned shift date'; end if;
    first_at:=coalesce(first_at,start_at);
    if last_at is not null then
      gap_s:=gap_s+greatest(0,extract(epoch from least(start_at,shift_end)-greatest(last_at,shift_start)))::int;
    end if;
    last_at:=end_at;
    total_s:=total_s+extract(epoch from end_at-start_at)::int;
    regular_s:=regular_s+greatest(0,extract(epoch from least(end_at,shift_end)-greatest(start_at,shift_start)))::int;
  end loop;
  deduct:=least(regular_s,greatest(0,t.unpaid_break*60-gap_s));
  total_s:=total_s-deduct; regular_s:=regular_s-deduct;
  if t.flexible then regular_s:=least(total_s,planned_s); end if;
  if kind in ('weekly_off','holiday','paid_leave','unpaid_leave') then regular_s:=0; end if;
  potential:=((total_s-regular_s)/(t.ot_step*60))*(t.ot_step*60);
  if not t.flexible and kind in ('workday','half_paid_leave') then
    late_m:=greatest(0,floor(extract(epoch from first_at-shift_start)/60))::int;
    early_m:=greatest(0,floor(extract(epoch from shift_end-last_at)/60))::int;
  end if;
  select * into old from public.attendance_daily where employee_id=emp and work_date=day;
  state:=coalesce(state,case
    when opened is not null then case when now()<shift_end then 'checked_in' else 'missing_out' end
    when last_at is not null then case when late_m>t.grace then 'late' else 'present' end
    when kind<>'workday' then kind
    when now()>shift_end and (confirm_closed or old.status='absent') then 'absent' else 'awaiting_punches' end);
  if kind in ('paid_leave','holiday') then covered:=planned_s;
  elsif kind='half_paid_leave' then covered:=planned_s/2; end if;
  payment:=case when state in ('review','missing_in','missing_out','checked_in','awaiting_punches') then 0
    when t.pay_basis='hourly' then round((regular_s+covered)*t.regular_rate/3600,2)
    when t.pay_basis='daily' and planned_s>0 then round(least(1,(regular_s+covered)::numeric/planned_s)*t.regular_rate,2)
    else 0 end;
  changed:=(old.terms_id,old.first_in,old.last_out,old.punch_count,old.status,old.day_kind,old.worked_seconds,
    old.regular_seconds,old.break_seconds,old.potential_seconds,old.regular_amount) is distinct from
    (t.id,first_at,last_at,n,state,kind,total_s,regular_s,gap_s+deduct,potential,payment);
  if not changed then return; end if;
  select exists(select 1 from public.payrolls where employee_id=emp and salary_month=to_char(day,'YYYY-MM') and status='posted') into posted;
  insert into public.attendance_daily(company_id,employee_id,work_date,terms_id,first_in,last_out,punch_count,status,day_kind,
    worked_seconds,regular_seconds,break_seconds,potential_seconds,late_minutes,early_minutes,regular_amount,review_after_payroll)
  values(t.company_id,emp,day,t.id,first_at,last_at,n,state,kind,total_s,regular_s,gap_s+deduct,potential,late_m,early_m,payment,posted)
  on conflict(employee_id,work_date) do update set terms_id=excluded.terms_id,first_in=excluded.first_in,last_out=excluded.last_out,
    punch_count=n,status=state,day_kind=kind,worked_seconds=total_s,regular_seconds=regular_s,break_seconds=gap_s+deduct,
    potential_seconds=potential,late_minutes=late_m,early_minutes=early_m,regular_amount=payment,approved_seconds=0,
    ot_decision='pending',excused_late=0,reviewed_by=null,revision=old.revision+1,review_after_payroll=posted;
end $$;

-- Machine RPC is callable only by the backend service. The credential row
-- lock serializes revocation, rate limiting, replays and acknowledgements.
create function public.biometric_receive(p_device uuid,p_hash text,p_events jsonb default null,p_tcp boolean default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare dev public.biometric_devices%rowtype; cred private.biometric_credentials%rowtype;
  j jsonb; stored public.attendance_events%rowtype; affected record; keys text[]:='{}';
begin
  select * into dev from public.biometric_devices where id=p_device for update;
  select * into cred from private.biometric_credentials where device_id=p_device for update;
  if not found or not dev.enabled or p_hash is distinct from cred.token_hash then
    raise exception using errcode='PT401',message='Invalid agent credentials'; end if;
  if cred.window_start<now()-interval '1 minute' then
    update private.biometric_credentials set window_start=now(),requests=1 where device_id=p_device;
  elsif cred.requests>=60 then raise exception using errcode='PT429',message='Agent request limit reached';
  else update private.biometric_credentials set requests=requests+1 where device_id=p_device; end if;
  if p_tcp is not null and p_events is null then
    update public.biometric_devices set last_contact=now(),tcp_reachable=p_tcp where id=p_device;
    return '{"ok":true}';
  end if;
  if p_events is null or jsonb_typeof(p_events)<>'array' or jsonb_array_length(p_events) not between 1 and 100 then
    raise exception using errcode='22023',message='Provide 1 to 100 punches'; end if;
  for j in select value from jsonb_array_elements(p_events) loop
    insert into public.attendance_events(company_id,device_id,event_key,user_code,punched_at,direction)
    values(dev.company_id,p_device,j->>'event_key',j->>'user_code',(j->>'punched_at')::timestamptz,j->>'direction')
    on conflict(device_id,event_key) do nothing;
    if not found then
      select * into strict stored from public.attendance_events where device_id=p_device and event_key=j->>'event_key';
      if (stored.user_code,stored.punched_at,stored.direction) is distinct from
         (j->>'user_code',(j->>'punched_at')::timestamptz,j->>'direction') then
        raise exception using errcode='23505',message='Device event identifier has conflicting data'; end if;
    end if;
    keys:=array_append(keys,j->>'event_key');
  end loop;
  for affected in select distinct m.employee_id,private.punch_day(m.employee_id,e.punched_at,e.direction) as work_day
    from public.attendance_events e join public.biometric_users m using(device_id,user_code)
    where e.device_id=p_device and e.event_key=any(keys) order by 1,2 loop
    if affected.work_day is not null then
      begin
        perform private.refresh_attendance(affected.employee_id,affected.work_day);
        delete from public.attendance_processing_queue where employee_id=affected.employee_id and work_date=affected.work_day;
      exception when data_exception or check_violation then
        insert into public.attendance_processing_queue(company_id,employee_id,work_date,error_code)
          values(dev.company_id,affected.employee_id,affected.work_day,sqlstate)
          on conflict(employee_id,work_date) do update set error_code=excluded.error_code;
      end;
    end if;
  end loop;
  update public.biometric_devices set last_sync=now(),last_contact=now() where id=p_device;
  return jsonb_build_object('acknowledged',keys);
end $$;

revoke all on function public.biometric_receive(uuid,text,jsonb,boolean) from public,anon,authenticated;

grant execute on function public.biometric_receive(uuid,text,jsonb,boolean) to service_role;

grant usage on schema private to service_role;

grant select,update on public.biometric_devices,private.biometric_credentials to service_role;

grant select,insert on public.attendance_events to service_role;

grant usage on sequence public.attendance_events_id_seq to service_role;

grant select on public.biometric_users,public.attendance_terms,public.attendance_calendar,public.attendance_corrections to service_role;

grant select,insert,update on public.attendance_daily to service_role;

grant select,insert,update,delete on public.attendance_processing_queue to service_role;

grant select(employee_id,salary_month,status) on public.payrolls to service_role;

grant select(id,joined_date,left_date) on public.employees to service_role;

revoke all on function private.refresh_attendance(uuid,date,boolean),private.punch_day(uuid,timestamptz,text) from public,anon,authenticated;

grant execute on function private.refresh_attendance(uuid,date,boolean),private.punch_day(uuid,timestamptz,text) to service_role;

-- Payroll preview and commit use the same day set and revision signature.
create function public.attendance_pay_preview(p_company uuid,p_employee uuid,p_month date) returns jsonb
language sql stable security invoker set search_path='' as $$
  with days as (select d.*, t.pay_basis from public.attendance_register d
    join public.attendance_terms t on t.id=d.terms_id where d.company_id=p_company and d.employee_id=p_employee
      and work_date>=p_month and work_date<p_month+interval '1 month')
  select jsonb_build_object('days',count(*),'signature',md5(coalesce(string_agg(id::text||':'||revision::text,',' order by work_date),'')),
    'regular',coalesce(sum(regular_amount),0),'overtime',coalesce(sum(round(approved_seconds*ot_rate/3600,2)),0),
    'late_deduction',coalesce(sum(late_deduction),0),
    'unresolved',count(*) filter(where status in ('review','missing_in','missing_out','checked_in','awaiting_punches')
       or (potential_seconds>0 and ot_decision='pending')),
    'attendance_base',coalesce(bool_or(pay_basis<>'existing'),false)) from days
$$;

revoke all on function public.attendance_pay_preview(uuid,uuid,date) from public,anon;

grant execute on function public.attendance_pay_preview(uuid,uuid,date) to authenticated;

create function private.pay_review_breakdown(posted uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('gross',gross_pay,'deductions',deductions_total,'net',net_pay,
    'employer_contributions',employer_contributions,'lines',(select jsonb_agg(jsonb_build_object(
      'type',d.earning_type,'kind',d.line_kind,'description',d.description,'amount',d.amount,'rate',d.rate,'quantity',d.quantity)
      order by d.line_no) from public.payroll_details d where d.payroll_id=p.id))
  from public.payrolls p where p.id=posted
$$;

revoke all on function private.pay_review_breakdown(uuid) from public,anon,authenticated,service_role;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_rs9n;

create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  c uuid:=private.current_company_id(); emp uuid; device uuid; ident uuid; result jsonb; addition jsonb;
  day date; last_day date; m date; data jsonb:=p_payload; row public.attendance_daily%rowtype;
  preview jsonb; posted uuid; reason text; draft public.attendance_pay_reviews%rowtype;
begin
  if p_operation not like 'biometric.%' and p_operation not like 'attendance.%'
    and p_operation not in ('payroll.post','payroll.reverse','payroll.replace','system.purge_business_data') then
    return private.perform_before_rs9n(p_operation,data,p_actor); end if;
  if p_actor is null or p_actor is distinct from auth.uid() or c is null
    or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled' then
    raise exception using errcode='42501',message='Authenticated company operation required'; end if;
  if p_operation='system.purge_business_data' then
    perform private.assert_permission('system.admin');
    delete from public.attendance_pay_reviews where company_id=c;
    delete from public.attendance_backups where company_id=c;
    delete from public.attendance_accounts where company_id=c;
    delete from public.attendance_processing_queue where company_id=c;
    delete from public.attendance_payroll_days where company_id=c;
    delete from public.attendance_daily where company_id=c;
    delete from public.attendance_corrections where company_id=c;
    delete from public.attendance_calendar where company_id=c;
    delete from public.attendance_terms where company_id=c;
    delete from public.attendance_events where company_id=c;
    delete from public.biometric_users where company_id=c;
    delete from public.biometric_devices where company_id=c;
    return private.perform_before_rs9n(p_operation,data,p_actor);
  end if;
  perform private.assert_permission('payroll.write');
  if p_operation='attendance.backup_saved' then
    day:=(data->>'through_date')::date;
    if day is null or day not between (now() at time zone 'Asia/Colombo')::date-1 and (now() at time zone 'Asia/Colombo')::date then
      raise exception using errcode='22023',message='Confirm a current workbook'; end if;
    insert into public.attendance_backups(company_id,from_date,through_date,events,saved_by)
      values(c,(day+1-interval '3 months')::date,day,(data->>'count')::int,p_actor)
      on conflict(company_id) do update set from_date=excluded.from_date,through_date=excluded.through_date,
        events=excluded.events,saved_at=now(),saved_by=p_actor;
    return jsonb_build_object('ok',true,'operation',p_operation,'id',c);
  end if;
  if p_operation='attendance.bulk_ot' then
    if jsonb_typeof(data->'decisions') is distinct from 'array' or jsonb_array_length(data->'decisions') not between 1 and 50 then
      raise exception using errcode='22023',message='Review 1 to 50 days per operation'; end if;
    for addition in select value from jsonb_array_elements(data->'decisions') order by value->>'employee_id',value->>'work_date' loop
      perform private.perform_operation_v2('attendance.overtime',addition,p_actor);
    end loop;
    return jsonb_build_object('ok',true,'operation',p_operation,'count',jsonb_array_length(data->'decisions'));
  end if;
  if p_operation='biometric.device' then
    perform private.assert_permission('system.admin');
    device:=(data->>'device_id')::uuid;
    insert into public.biometric_devices(id,company_id,label,enabled) values(device,c,data->>'label',(data->>'enabled')::boolean)
    on conflict(id) do update set label=excluded.label, enabled=excluded.enabled where biometric_devices.company_id=c;
    if not found then raise exception using errcode='42501',message='Device unavailable'; end if;
    if data->>'token_hash' is not null then
      insert into private.biometric_credentials(device_id,token_hash) values(device,data->>'token_hash')
      on conflict(device_id) do update set token_hash=excluded.token_hash;
    elsif not exists(select 1 from private.biometric_credentials where device_id=device) then
      raise exception using errcode='22023',message='New device requires an agent credential'; end if;
    ident:=device;
  elsif p_operation='payroll.reverse' then
    result:=private.perform_before_rs9n(p_operation,data,p_actor);
    update public.attendance_pay_reviews set status='reversed',updated_at=now()
      where company_id=c and payroll_id=(data->>'id')::uuid;
    update public.attendance_payroll_days set active=false where company_id=c and payroll_id=(data->>'id')::uuid;
    return result;
  elsif p_operation='payroll.replace' then
    if exists(select 1 from public.attendance_payroll_days where company_id=c and payroll_id=(data#>>'{target,id}')::uuid and active)
      or exists(select 1 from public.attendance_terms where company_id=c and employee_id=(data#>>'{replacement,employee_id}')::uuid
        and effective_from<((data#>>'{replacement,salary_month}')||'-01')::date+interval '1 month') then
      raise exception using errcode='22023',message='Reverse this payroll and review the attendance period again'; end if;
    return private.perform_before_rs9n(p_operation,data,p_actor);
  else
    emp:=(data->>'employee_id')::uuid;
    if not exists(select 1 from public.employees where id=emp and company_id=c) then
      raise exception using errcode='42501',message='Employee unavailable'; end if;
    perform pg_advisory_xact_lock(hashtextextended(emp::text,0));
    day:=(data->>'work_date')::date;
    if p_operation='biometric.link_account' then
      perform private.assert_permission('system.admin');
      if not exists(select 1 from public.company_memberships where company_id=c and user_id=(data->>'user_id')::uuid and is_active) then
        raise exception using errcode='42501',message='Account does not belong to the selected company'; end if;
      insert into public.attendance_accounts(company_id,user_id,employee_id,linked_by)
      values(c,(data->>'user_id')::uuid,emp,p_actor)
      on conflict(company_id,user_id) do update set employee_id=excluded.employee_id,linked_by=p_actor,requested_at=null;
      if data?'enrollment' then
        perform private.perform_operation_v2('biometric.enroll',data,p_actor);
      end if;
      ident:=emp;
    elsif p_operation='biometric.enroll' then
      device:=(data->>'device_id')::uuid;
      perform 1 from public.biometric_devices where id=device and company_id=c;
      if not found then raise exception using errcode='42501',message='Device unavailable'; end if;
      if data->>'replaces_code' is not null and data->>'replaces_code'<>data->>'user_code' then
        update public.biometric_users set retired_at=now(),updated_at=now(),confirmed_by=p_actor
          where employee_id=emp and device_id=device and retired_at is null and user_code=data->>'replaces_code';
        if not found then raise exception using errcode='22023',message='Prior scanner ID changed. Refresh the employee profile'; end if;
      end if;
      insert into public.biometric_users(company_id,device_id,user_code,employee_id,enrollment,confirmed_by)
      values(c,device,data->>'user_code',emp,data->>'enrollment',p_actor)
      on conflict(device_id,user_code) do update set enrollment=excluded.enrollment,confirmed_by=p_actor,updated_at=now()
        where biometric_users.employee_id=emp and biometric_users.retired_at is null;
      if not found then raise exception using errcode='23505',message='Scanner ID already belongs to another employee'; end if;
      for day in select distinct private.punch_day(emp,e.punched_at,e.direction) from
        (select punched_at,direction from public.attendance_events where device_id=device and user_code=data->>'user_code'
          order by local_date desc,punched_at desc limit 200) e loop
        if day is not null then perform private.refresh_attendance(emp,day); end if;
      end loop;
      update public.attendance_accounts set requested_at=null where employee_id=emp;
      ident:=emp;
    elsif p_operation='attendance.terms' then
      insert into public.attendance_terms(company_id,employee_id,effective_from,shift_name,starts,ends,weekdays,
        unpaid_break,grace,duplicate_seconds,pay_basis,regular_rate,ot_rate,ot_step,rest_ot_rate,holiday_ot_rate,flexible,timestamp_policy,late_rate)
      values(c,emp,(data->>'effective_from')::date,data->>'shift_name',(data->>'starts')::time,(data->>'ends')::time,
        array(select jsonb_array_elements_text(data->'weekdays')::int),(data->>'unpaid_break')::int,(data->>'grace')::int,
        (data->>'duplicate_seconds')::int,data->>'pay_basis',(data->>'regular_rate')::numeric,(data->>'ot_rate')::numeric,
        (data->>'ot_step')::int,(data->>'rest_ot_rate')::numeric,(data->>'holiday_ot_rate')::numeric,
        coalesce((data->>'flexible')::boolean,false),coalesce(data->>'timestamp_policy','review'),coalesce((data->>'late_rate')::numeric,0)) returning id into ident;
    elsif p_operation='attendance.recalculate' then
      last_day:=(data->>'to_date')::date;
      if day is null or last_day is null or last_day-day not between 0 and 31 then
        raise exception using errcode='22023',message='Recalculate at most 32 days per request'; end if;
      while day<=last_day loop
        perform private.refresh_attendance(emp,day,coalesce((data->>'confirm_closed')::boolean,false));
        delete from public.attendance_processing_queue q where q.employee_id=emp and q.work_date=day;
        day:=day+1;
      end loop;
      ident:=emp;
    elsif p_operation in ('attendance.correct','attendance.calendar') then
      if not exists(select 1 from public.attendance_terms where employee_id=emp and effective_from<=day) then
        raise exception using errcode='22023',message='Assign a shift effective on this date'; end if;
      reason:=data->>'reason';
      if p_operation='attendance.correct' then
        insert into public.attendance_corrections(company_id,employee_id,work_date,sessions,reason,recorded_by)
        values(c,emp,day,data->'sessions',reason,p_actor);
      else
        insert into public.attendance_calendar(company_id,employee_id,work_date,kind,reason)
        values(c,emp,day,data->>'kind',reason) on conflict(employee_id,work_date)
        do update set kind=excluded.kind,reason=excluded.reason;
      end if;
      perform private.refresh_attendance(emp,day);
      ident:=emp;
    elsif p_operation='attendance.excuse_late' then
      update public.attendance_daily set excused_late=(data->>'minutes')::int,reviewed_by=p_actor,revision=revision+1
      where employee_id=emp and work_date=day and revision=(data->>'revision')::int
        and (data->>'minutes')::int between 0 and late_minutes and length(trim(data->>'reason')) between 1 and 300
        and not exists(select 1 from public.payrolls where employee_id=emp and salary_month=to_char(day,'YYYY-MM') and status='posted')
      returning id into ident;
      if not found then raise exception using errcode='22023',message='Review the current late minutes and payroll'; end if;
    elsif p_operation='attendance.overtime' then
      select * into strict row from public.attendance_daily where company_id=c and employee_id=emp and work_date=day for update;
      if row.revision is distinct from (data->>'revision')::int or row.status not in ('late','present')
        or row.potential_seconds=0 or (data->>'seconds')::int not between 0 and row.potential_seconds
        or (data->>'seconds')::int is null or exists(select 1 from public.payrolls where company_id=c and employee_id=emp
          and salary_month=to_char(day,'YYYY-MM') and status='posted') then
        raise exception using errcode='22023',message='Review the current attendance and payroll before approving OT'; end if;
      update public.attendance_daily set approved_seconds=(data->>'seconds')::int,
        ot_decision=case when (data->>'seconds')::int=0 then 'rejected' else 'approved' end,
        reviewed_by=p_actor,revision=revision+1 where id=row.id;
      ident:=row.id;
    elsif p_operation='attendance.calculate_pay' then
      if data->>'status' is distinct from 'payable' then
        raise exception using errcode='22023',message='Record payment after finalizing attendance payroll'; end if;
      if not exists(select 1 from public.attendance_terms where employee_id=emp and
        effective_from<((data->>'salary_month')||'-01')::date+interval '1 month') then
        raise exception using errcode='22023',message='Assign attendance terms before calculating scanner payroll'; end if;
      -- Run the actual wage/claim/accounting code in a subtransaction. Roll
      -- back all drafts of journals and claims; only the reviewed figures survive.
      begin
        perform set_config('app.attendance_approval','enabled',true);
        result:=private.perform_operation_v2('payroll.post',data,p_actor);
        preview:=private.pay_review_breakdown((result->>'id')::uuid);
        raise exception using errcode='ZP001',message='Calculated preview';
      exception when sqlstate 'ZP001' then null; end;
      insert into public.attendance_pay_reviews(company_id,employee_id,period_start,status,proposal,breakdown,created_by)
      values(c,emp,((data->>'salary_month')||'-01')::date,'calculated',data,preview,p_actor) returning id into ident;
    elsif p_operation='attendance.review_pay' then
      select * into strict draft from public.attendance_pay_reviews where id=(data->>'id')::uuid and employee_id=emp and company_id=c for update;
      if data->>'decision'='submit' and draft.status='calculated' then
        update public.attendance_pay_reviews set status='pending_review',updated_at=now() where id=draft.id;
      elsif data->>'decision'='approve' and draft.status='pending_review' then
        update public.attendance_pay_reviews set status='approved',approved_by=p_actor,updated_at=now() where id=draft.id;
      elsif data->>'decision'='cancel' and draft.status in ('calculated','pending_review','approved') then
        update public.attendance_pay_reviews set status='cancelled',updated_at=now() where id=draft.id;
      elsif data->>'decision'='finalize' and draft.status='approved' then
        perform set_config('app.attendance_approval','enabled',true);
        result:=private.perform_operation_v2('payroll.post',draft.proposal,p_actor);
        posted:=(result->>'id')::uuid;
        if private.pay_review_breakdown(posted) is distinct from draft.breakdown then
          raise exception using errcode='22023',message='Earnings or deductions changed. Cancel and calculate a fresh payroll'; end if;
        update public.attendance_pay_reviews set status='finalized',payroll_id=posted,updated_at=now() where id=draft.id;
        perform set_config('app.attendance_approval','',true);
      else raise exception using errcode='22023',message='Invalid payroll review transition'; end if;
      ident:=draft.id;
    elsif p_operation='payroll.post' then
      m:=((data->>'salary_month')||'-01')::date;
      if not exists(select 1 from public.attendance_terms where employee_id=emp and effective_from<m+interval '1 month') then
        return private.perform_before_rs9n(p_operation,data,p_actor); end if;
      if current_setting('app.attendance_approval',true) is distinct from 'enabled' then
        raise exception using errcode='22023',message='Calculate and approve attendance payroll before finalizing'; end if;
      for day in select generate_series(m::timestamp,m+interval '1 month'-interval '1 day',interval '1 day')::date loop
        perform private.refresh_attendance(emp,day);
      end loop;
      preview:=public.attendance_pay_preview(c,emp,m);
      if preview->>'signature' is distinct from data->>'attendance_signature' or (preview->>'unresolved')::int>0 then
        raise exception using errcode='22023',message='Recalculate the month, resolve missing punches and overtime, then review the new payroll preview'; end if;
      if coalesce((data->>'statutory_reviewed')::boolean,false)=false then
        raise exception using errcode='22023',message='Review applicable statutory deductions and employer contributions'; end if;
      if (preview->>'attendance_base')::boolean and (jsonb_array_length(coalesce(data->'daily_work_ids','[]'))>0
        or exists(select 1 from jsonb_array_elements(data->'earnings') j where j->>'type' in ('monthly_salary','daily_wage','basic_salary'))) then
        raise exception using errcode='22023',message='Remove duplicate base wage claims for attendance-paid employees'; end if;
      if exists(select 1 from public.overtime_entries ot join public.attendance_daily d
        on d.employee_id=ot.employee_id and d.work_date=ot.work_date where d.approved_seconds>0 and ot.id in
        (select jsonb_array_elements_text(data->'overtime_ids')::uuid)) then
        raise exception using errcode='22023',message='OT for the same date cannot be claimed twice'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('type',line.kind,'description',line.label||' '||d.work_date,
        'amount',line.amount,'account_code','WAGES_EXPENSE') order by d.work_date,line.kind),'[]') into addition
        from public.attendance_register d
        cross join lateral (values ('attendance_regular','Regular attendance',d.regular_amount),
          ('attendance_overtime','Approved overtime',d.ot_amount)) line(kind,label,amount)
        where d.employee_id=emp and d.work_date>=m and d.work_date<m+interval '1 month' and line.amount>0;
      if exists(select 1 from jsonb_array_elements(data->'earnings') j where j->>'type' in ('attendance_regular','attendance_overtime')) then
        raise exception using errcode='22023',message='Attendance earnings are calculated by the server'; end if;
      data:=jsonb_set(data,'{earnings}',coalesce(data->'earnings','[]')||addition);
      if (preview->>'late_deduction')::numeric>0 then
        if exists(select 1 from jsonb_array_elements(data->'deductions') j where j->>'type'='attendance_late') then
          raise exception using errcode='22023', message='Configured late deductions are included automatically'; end if;
        data:=jsonb_set(data,'{deductions}',coalesce(data->'deductions','[]')||jsonb_build_array(jsonb_build_object(
          'type','attendance_late','description','Reviewed unexcused late minutes','amount',(preview->>'late_deduction')::numeric,
          'account_code','PAYROLL_DEDUCTIONS_PAYABLE')));
      end if;
      result:=private.perform_before_rs9n(p_operation,data,p_actor);
      posted:=(result->>'id')::uuid;
      insert into public.attendance_payroll_days(company_id,payroll_id,day_id,snapshot)
        select c,posted,id,to_jsonb(r) from public.attendance_register r
        where r.employee_id=emp and r.work_date>=m and r.work_date<m+interval '1 month';
      return result;
    else raise exception using errcode='22023',message='Unsupported attendance operation';
    end if;
  end if;
  return jsonb_build_object('ok',true,'id',ident,'operation',p_operation,
    'change',(select jsonb_object_agg(k,v) from jsonb_each(data) fields(k,v) where k=any(array[
      'employee_id','user_id','device_id','user_code','replaces_code','enrollment','enabled','work_date','to_date',
      'reason','kind','decision','minutes','seconds','revision','effective_from','statutory_reviewed','salary_month'])));
end $$;

revoke all on function private.perform_before_rs9n(text,jsonb,uuid),private.perform_operation_v2(text,jsonb,uuid)
from public,anon,authenticated,service_role;

create view public.attendance_day_totals with (security_invoker=true) as
 select company_id,work_date, count(*) employees, count(*) filter(where first_in is not null) present,
 count(*) filter(where status='checked_in') checked_in,count(*) filter(where status='absent') absent,
 count(*) filter(where status='missing_out') missing_out,count(*) filter(where day_kind like '%leave') on_leave,
 count(*) filter(where late_minutes>0) late,sum(late_minutes) late_minutes,sum(worked_seconds) worked_seconds,
 sum(regular_seconds) regular_seconds,sum(potential_seconds) potential_seconds,sum(approved_seconds) approved_seconds,
 count(*) filter(where potential_seconds>0 and ot_decision='pending') pending_ot
 from public.attendance_daily group by company_id,work_date;

grant select on public.attendance_day_totals to authenticated;

create or replace view public.biometric_punch_log with (security_invoker=true) as
 select e.*,m.employee_id,emp.name employee_name,private.punch_day(m.employee_id,e.punched_at,e.direction) as shift_date
 from public.attendance_events e left join public.biometric_users m on m.device_id=e.device_id and m.user_code=e.user_code
   and (m.retired_at is null or e.punched_at<=m.retired_at)
 left join public.employees emp on emp.id=m.employee_id;

grant execute on function private.punch_day(uuid,timestamptz,text) to authenticated;

create function public.attendance_totals(p public.payrolls) returns jsonb
language sql stable security invoker set search_path='' as $$
 select case when count(*)>0 then jsonb_build_object(
   'scheduled',count(*) filter(where snapshot->>'day_kind' not in ('holiday','weekly_off')),
   'present',count(*) filter(where snapshot->>'first_in' is not null),
   'paid_leave',coalesce(sum(case snapshot->>'day_kind' when 'paid_leave' then 1 when 'half_paid_leave' then 0.5 else 0 end),0),
   'unpaid_leave',count(*) filter(where snapshot->>'day_kind'='unpaid_leave'),
   'absent',count(*) filter(where snapshot->>'status'='absent'),
   'late',count(*) filter(where snapshot->>'status'='late'),
   'late_minutes',sum((snapshot->>'late_minutes')::int),
   'regular_hours',round(sum((snapshot->>'regular_seconds')::int)/3600.0,2),
   'ot_hours',round(sum((snapshot->>'approved_seconds')::int)/3600.0,2)) end
 from public.attendance_payroll_days where payroll_id=p.id and company_id=p.company_id
$$;

revoke all on function public.attendance_totals(public.payrolls) from public,anon;

grant execute on function public.attendance_totals(public.payrolls) to authenticated;

create function public.attendance_overview(p_company uuid,p_date date) returns jsonb
language sql stable security invoker set search_path='' as $$
 with staff as (
   select e.id,t.weekdays,coalesce(c.kind,'workday') kind from public.employees e
   left join lateral (select weekdays from public.attendance_terms where employee_id=e.id and effective_from<=p_date
     order by effective_from desc limit 1)t on true
   left join public.attendance_calendar c on c.employee_id=e.id and c.work_date=p_date
   where e.company_id=p_company and e.status='active' and e.joined_date<=p_date and (e.left_date is null or e.left_date>=p_date)
 ), totals as (select * from public.attendance_daily where company_id=p_company and work_date=p_date)
 select jsonb_build_object('active',(select count(*) from staff),'scheduled',(select count(*) from staff
   where extract(isodow from p_date)::int=any(weekdays) and kind in ('workday','half_paid_leave')),
   'present',count(*) filter(where first_in is not null),'checked_in',count(*) filter(where status='checked_in'),
   'checked_out',count(*) filter(where last_out is not null and status in ('present','late')),
   'late',count(*) filter(where status='late'),'absent',count(*) filter(where status='absent'),
   'on_leave',(select count(*) from staff where kind like '%leave'),'missing_out',count(*) filter(where status='missing_out'),
   'worked_hours',round(coalesce(sum(worked_seconds),0)/3600.0,2),'regular_hours',round(coalesce(sum(regular_seconds),0)/3600.0,2),
   'potential_ot_hours',round(coalesce(sum(potential_seconds),0)/3600.0,2),
   'approved_ot_hours',round(coalesce(sum(approved_seconds),0)/3600.0,2),
   'pending_ot',count(*) filter(where potential_seconds>0 and ot_decision='pending')) from totals
$$;

revoke all on function public.attendance_overview(uuid,date) from public,anon;

grant execute on function public.attendance_overview(uuid,date) to authenticated;

create function public.attendance_backup_page(p_company uuid,p_end date,p_after bigint,p_high bigint) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare first_day date:=(p_end+1-interval '3 months')::date; ceiling bigint; rows jsonb; expected bigint;
begin
  -- The invoker's table RLS policies apply to both the count and the export.
  if auth.uid() is null then raise insufficient_privilege; end if;
  if p_end is null or p_end not between (now() at time zone 'Asia/Colombo')::date-1 and (now() at time zone 'Asia/Colombo')::date
     or p_after<0 or p_high<0 then raise invalid_parameter_value; end if;
  if p_high is null then
    select coalesce(max(id),0),count(*) into ceiling,expected from public.attendance_events where company_id=p_company and local_date between first_day and p_end;
  else ceiling:=p_high; end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.sequence),'[]') into rows from (
    select e.id as sequence,e.id::text as cursor,e.device_id,e.event_key,e.user_code,m.employee_id,emp.name,
      e.local_date,to_char(e.punched_at at time zone 'Asia/Colombo','YYYY-MM-DD HH24:MI:SS.US') as local_time,
      e.punched_at,e.direction,e.received_at
    from public.attendance_events e left join public.biometric_users m on m.device_id=e.device_id and m.user_code=e.user_code
      and (m.retired_at is null or e.punched_at<=m.retired_at)
    left join public.employees emp on emp.id=m.employee_id
    where e.company_id=p_company and e.local_date between first_day and p_end and e.id>p_after and e.id<=ceiling
    order by e.id limit 500)r;
  return jsonb_build_object('items',rows,'high',ceiling::text,'from_date',first_day,'through_date',p_end,'count',expected);
end $$;

revoke all on function public.attendance_backup_page(uuid,date,bigint,bigint) from public,anon;

grant execute on function public.attendance_backup_page(uuid,date,bigint,bigint) to authenticated;

create function public.provision_attendance_account(p_target_user_id uuid,p_display_name text,p_company_codes text[],
 p_role_codes text[],p_is_super_admin boolean,p_company uuid,p_enrollment jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb;
begin
  result:=public.provision_user_access(p_target_user_id,p_display_name,p_company_codes,p_role_codes,p_is_super_admin);
  perform public.erp_execute('biometric.link_account',p_enrollment||jsonb_build_object('user_id',p_target_user_id,'company_id',p_company),
    'account-enrollment-'||p_target_user_id);
  return result;
end $$;

revoke all on function public.provision_attendance_account(uuid,text,text[],text[],boolean,uuid,jsonb) from public,anon;

grant execute on function public.provision_attendance_account(uuid,text,text[],text[],boolean,uuid,jsonb) to authenticated;

create function private.own_attendance(c uuid,m date,request_enrollment boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.attendance_accounts%rowtype; until_date date:=(m+interval '1 month')::date; result jsonb;
begin
  if auth.uid() is null or not private.can_access_company(c) then raise insufficient_privilege; end if;
  if m is null or extract(day from m)<>1 then raise invalid_parameter_value; end if;
  select * into a from public.attendance_accounts where company_id=c and user_id=auth.uid();
  if not found then return '{"linked":false}'; end if;
  if request_enrollment then
    update public.attendance_accounts set requested_at=now() where id=a.id and requested_at is null;
    select requested_at into a.requested_at from public.attendance_accounts where id=a.id;
  end if;
  select jsonb_build_object('linked',true,'employee_no',e.employee_no,'name',e.name,'requested_at',a.requested_at,
    'enrollments',(select coalesce(jsonb_agg(jsonb_build_object('device',d.label,'user_code',u.user_code,'status',u.enrollment)),'[]')
      from public.biometric_users u join public.biometric_devices d on d.id=u.device_id where u.employee_id=e.id and u.retired_at is null),
    'days',(select coalesce(jsonb_agg(jsonb_build_object('date',work_date,'status',status,'late',late_minutes,'regular',regular_seconds,
      'first_in',first_in,'last_out',last_out,'ot',approved_seconds,'regular_amount',regular_amount) order by work_date),'[]')
      from public.attendance_daily where employee_id=e.id and work_date>=m and work_date<until_date),
    'earnings',(select coalesce(jsonb_agg(to_jsonb(w)),'[]') from (select work_date,description,quantity,rate,amount
      from public.employee_open_earnings where employee_id=e.id and company_id=c and work_date>=m and work_date<until_date
      order by work_date,source_id limit 100)w),
    'payrolls',(select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'reference_no',p.reference_no,'payroll_date',p.payroll_date,
      'employee_id',e.id,'employee_no',e.employee_no,'employee_name',e.name,'salary_month',p.salary_month,'status',p.status,
      'gross_pay',p.gross_pay,'deductions_total',p.deductions_total,'net_pay',p.net_pay,'paid_amount',p.paid_amount,'balance_due',p.balance_due,
      'attendance_totals',public.attendance_totals(p),
      'payroll_details',(select coalesce(jsonb_agg(jsonb_build_object('earning_type',earning_type,'line_kind',line_kind,'description',description,
        'quantity',quantity,'rate',rate,'amount',amount) order by line_no),'[]') from public.payroll_details where payroll_id=p.id),
      'payroll_payments',(select coalesce(jsonb_agg(jsonb_build_object('reference_no',reference_no,'payment_date',payment_date,
        'amount',amount,'method',method,'status',status) order by payment_date),'[]') from public.payroll_payments where payroll_id=p.id)
    )),'[]') from public.payrolls p where p.company_id=c and p.employee_id=e.id and salary_month=to_char(m,'YYYY-MM') and status='posted'))
    into result from public.employees e where id=a.employee_id and company_id=c;
  return result;
end $$;

create function public.my_attendance(p_company uuid,p_month date,p_request boolean default false) returns jsonb
language sql security invoker set search_path=''
return private.own_attendance(p_company,p_month,p_request);

revoke all on function public.my_attendance(uuid,date,boolean),private.own_attendance(uuid,date,boolean) from public,anon,service_role;

grant execute on function public.my_attendance(uuid,date,boolean),private.own_attendance(uuid,date,boolean) to authenticated;

notify pgrst,'reload schema';

commit;
