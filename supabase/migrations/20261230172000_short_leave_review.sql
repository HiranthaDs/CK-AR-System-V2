begin;
-- A separate minutes ledger. No writes to punch, attendance, pay input or payroll tables.
create table public.short_leave_policies(
 id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies,
 effective_from date not null,effective_to date not null,tracking boolean not null default false,
 allowance integer not null check(allowance between 1 and 10080),
 minimum integer not null, step integer not null, category text not null check(length(trim(category)) between 1 and 80),
 shift text not null check(shift in ('all','day','night')),
 approval text not null check(approval in ('pending','supervisor','automatic')),
 carry text not null check(carry in ('pending','none','manual')),
 treatment text not null check(treatment in ('pending','paid','unpaid')),
 grace integer not null check(grace between 0 and 180),
 frequency text not null check(frequency in ('pending','shift','day','period','never')),
 late_method text not null check(late_method in ('pending','full','excess')),
 interaction text not null check(interaction in ('pending','combine','leave_only')),
 allow_late boolean not null,allow_mid boolean not null,allow_early boolean not null,
 reason text not null check(length(trim(reason)) between 3 and 500),actor uuid not null,
 created_at timestamptz not null default now(),unique(company_id,id),
 check(effective_to>=effective_from and effective_to-effective_from<=365 and minimum between 1 and allowance
   and step between 1 and allowance and minimum%step=0 and allowance%step=0),
 check(not tracking or ('pending' not in (approval,carry,treatment,frequency,late_method,interaction)
   and (allow_late or allow_mid or allow_early))));
create index leave_period on public.short_leave_policies(company_id,effective_from,effective_to);

-- Each transition replaces the previous state for the same request. Adjustments have their own IDs.
create table public.short_leave_events(
 id uuid primary key default gen_random_uuid(),company_id uuid not null,employee_id uuid not null references public.employees,
 employee_name text not null,policy_id uuid not null,request_id uuid not null,version integer not null,
 work_date date not null,starts_at timestamp,ends_at timestamp,minutes integer not null,
 state text not null check(state in ('pending','approved','consumed','cancelled','rejected','adjusted','carried')),
 reason text not null check(length(trim(reason)) between 3 and 500),actor uuid not null,actor_name text not null,
 created_at timestamptz not null default clock_timestamp(),unique(request_id,version),
 foreign key(company_id,policy_id) references public.short_leave_policies(company_id,id),
 check(minutes<>0 and minutes between -10080 and 10080 and
 ((state in ('adjusted','carried') and starts_at is null and ends_at is null)
 or (minutes>0 and starts_at is not null and ends_at=starts_at+minutes*interval '1 minute'))));
create index leave_by_employee on public.short_leave_events(company_id,employee_id,policy_id,request_id,version desc);
create index leave_by_date on public.short_leave_events(company_id,created_at);
alter table public.short_leave_events enable row level security;
alter table public.short_leave_policies enable row level security;
create policy leave_events_read on public.short_leave_events for select to authenticated using(
 private.has_company_any_permission(company_id,array['employees.write','attendance.supervise','payroll.read','payroll.write','system.admin']));
create policy leave_policies_read on public.short_leave_policies for select to authenticated using(
 private.has_company_any_permission(company_id,array['employees.write','attendance.supervise','payroll.read','payroll.write','system.admin']));
revoke all on public.short_leave_events,public.short_leave_policies from public,anon,authenticated;
grant select on public.short_leave_events,public.short_leave_policies to authenticated;

create view public.short_leave_current with(security_invoker=true) as
 select distinct on (request_id) * from public.short_leave_events order by request_id,version desc;
revoke all on public.short_leave_current from public,anon,authenticated;
grant select on public.short_leave_current to authenticated;

alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_short_leave;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
 c uuid:=private.current_company_id(); b jsonb:=p_payload; p public.short_leave_policies; e public.employees;
 prev public.short_leave_events; ev public.short_leave_events; d date; a public.attendance_register;
 cfg public.company_shift_settings; roster public.effective_attendance_roster; tpl jsonb; sh text;
 st time; en time; lo timestamp; hi timestamp; t time; u time; remaining integer;
begin
 if p_operation not in ('leave.policy','leave.request','leave.review','leave.adjust') then
   return private.perform_before_short_leave(p_operation,b,p_actor);
 end if;
 if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
    or (b->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company';end if;
 if p_operation='leave.policy' then
   perform private.assert_permission('system.admin');
   perform 1 from public.companies where id=c for update;
   p:=jsonb_populate_record(null::public.short_leave_policies,b);
   p.id:=gen_random_uuid();p.created_at:=now();p.actor:=p_actor;
   if p.tracking and exists(select from public.short_leave_policies where company_id=c and tracking
      and effective_from<=p.effective_to and effective_to>=p.effective_from) then
     raise exception 'There is already a tracking period for these dates';
   end if;
   insert into public.short_leave_policies select p.*;
   return jsonb_build_object('id',p.id,'operation',p_operation);
 end if;
 perform private.assert_permission(case when p_operation='leave.request' then 'employees.write' else 'attendance.supervise' end);
 select * into strict e from public.employees where id=(b->>'employee_id')::uuid and company_id=c for update;
 select * into strict p from public.short_leave_policies where company_id=c and id=(b->>'policy_id')::uuid and tracking;
 ev.id:=gen_random_uuid();ev.company_id:=c;ev.employee_id:=e.id;ev.employee_name:=e.name;ev.policy_id:=p.id;
 ev.version:=1;ev.request_id:=ev.id;ev.reason:=trim(b->>'reason');ev.actor:=p_actor;ev.created_at:=clock_timestamp();
 select coalesce(display_name,p_actor::text) into strict ev.actor_name from public.profiles where user_id=p_actor;

 if p_operation='leave.review' then
   select * into strict prev from public.short_leave_current where company_id=c and policy_id=p.id
     and employee_id=e.id and request_id=(b->>'request_id')::uuid;
   ev.state:=b->>'state';
   if prev.version is distinct from (b->>'version')::int or not
     ((prev.state='pending' and ev.state in ('approved','rejected','cancelled')) or
      (prev.state='approved' and ev.state in ('consumed','cancelled'))) then
     raise exception 'Leave status changed or invalid transition';
   end if;
   ev.request_id:=prev.request_id;ev.version:=prev.version+1;d:=prev.work_date;
   ev.starts_at:=prev.starts_at;ev.ends_at:=prev.ends_at;ev.minutes:=prev.minutes;
 else
   d:=(b->>'work_date')::date;
   if p_operation='leave.adjust' then
     ev.state:=case when (b->>'carry')::boolean then 'carried' else 'adjusted' end;
     ev.minutes:=(b->>'minutes')::integer;
     if ev.state='carried' and (p.carry<>'manual' or ev.minutes<=0 or exists(select from public.short_leave_events
       where company_id=c and policy_id=p.id and employee_id=e.id and state='carried')) then
       raise exception 'Carry-forward must be authorized once per period';
     end if;
   else
     ev.state:=case when p.approval='automatic' then 'approved' else 'pending' end;
   end if;
 end if;
 ev.work_date:=d;
 if d is null or d not between p.effective_from and p.effective_to then raise exception 'Outside leave period';end if;
 if exists(select from public.payrolls where company_id=c and employee_id=e.id and status='posted'
    and salary_month=to_char(d,'YYYY-MM')) then raise exception 'Posted payroll period is locked';end if;
 if ev.state not in ('rejected','cancelled') and (e.status<>'active' or d<e.joined_date or d>e.left_date
   or (p.category<>'all' and lower(p.category) is distinct from lower(e.employment_type))) then raise exception 'Ineligible employee';end if;
 if ev.state in ('pending','approved','consumed') then
   if not exists(select from public.company_attendance_settings where company_id=c and mode<>'off' and effective_date<=d)
    then raise exception 'Attendance is disabled for this date';end if;
   select * into cfg from public.company_shift_settings where company_id=c;
   select * into roster from public.effective_attendance_roster where company_id=c and employee_id=e.id and work_date=d;
   select * into a from public.attendance_register where company_id=c and employee_id=e.id and work_date=d and active;
   sh:=coalesce(a.scheduled_shift,roster.scheduled_shift,lower(trim(e.shift)));
   if sh is null or sh not in ('day','night') or (p.shift<>'all' and p.shift<>sh) or roster.scheduled_half
     or roster.holiday_template is not null or (extract(dow from d)=0 or d=any(cfg.ot_holidays))
     or a.choice<>'present' or a.departure_status='half_day' or a.claimed_payroll_id is not null then
     raise exception 'Review shift, absence, holiday or claimed attendance first';end if;
   tpl:=(private.attendance_rules_on(c,d)).shift_templates->roster.template_key;
   st:=coalesce(a.shift_start,(tpl->>'start')::time,case when sh='day' then cfg.day_start else cfg.night_start end);
   en:=coalesce(a.shift_end,(tpl->>'end')::time,case when sh='night' then cfg.night_end
       when extract(dow from d)=6 then cfg.saturday_end else cfg.day_end end);
   if st is null or en is null or st=en then raise exception 'Shift times unavailable';end if;
   lo:=d+st;hi:=d+en+case when en<st then interval '1 day' else interval '0' end;
   if p_operation='leave.request' then
     if coalesce(b->>'start','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or
        coalesce(b->>'end','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then raise exception 'Check leave times';end if;
     if (b->>'verified')::boolean is distinct from true then raise exception 'Confirm working minutes excluding breaks';end if;
     t:=(b->>'start')::time;u:=(b->>'end')::time;
     ev.starts_at:=d+t+case when t<st then interval '1 day' else interval '0' end;
     ev.ends_at:=d+u+case when u<st then interval '1 day' else interval '0' end;
     ev.minutes:=extract(epoch from ev.ends_at-ev.starts_at)/60;
   end if;
   if ev.starts_at<lo or ev.ends_at>hi or (ev.starts_at=lo and ev.ends_at=hi)
     or ev.minutes<p.minimum or ev.minutes%p.step<>0 or ev.starts_at<>date_trunc('minute',ev.starts_at)
     or ev.ends_at<>date_trunc('minute',ev.ends_at)
     or not (case when ev.starts_at=lo then p.allow_late when ev.ends_at=hi then p.allow_early else p.allow_mid end)
     then raise exception 'Check shift interval, eligibility and minute increments';end if;
   if ev.state='consumed' and (ev.ends_at>now() at time zone 'Asia/Colombo' or a.id is null or a.in_time is null or a.out_time is null
       or (ev.starts_at=lo and a.late_minutes<ev.minutes)
       or (ev.ends_at=hi and (d+a.out_time+case when a.out_time<st and en<st then interval '1 day' else interval '0' end)>ev.starts_at)
       or (b->>'verified')::boolean is distinct from true) then raise exception 'Check completed attendance and confirm actual absence';end if;
   if exists(select from public.short_leave_current where company_id=c and employee_id=e.id
     and state in ('pending','approved','consumed') and request_id<>ev.request_id
     and starts_at<ev.ends_at and ends_at>ev.starts_at) then raise exception 'Overlapping leave request'; end if;
 end if;
 select p.allowance+coalesce(sum(case when state in ('carried','adjusted') then minutes else -minutes end),0)
   into remaining from public.short_leave_current where company_id=c and employee_id=e.id and policy_id=p.id
     and state not in ('cancelled','rejected');
 if p_operation='leave.adjust' and remaining is distinct from (b->>'remaining')::int then raise exception 'Refresh the balance';end if;
 if (p_operation='leave.request' and remaining<ev.minutes) or (p_operation='leave.adjust' and remaining+ev.minutes<0)
   then raise exception 'Insufficient leave balance';end if;
 insert into public.short_leave_events select ev.*;
 return jsonb_build_object('id',ev.id,'operation',p_operation,'state',ev.state);
end $$;
revoke all on function private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
