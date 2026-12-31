begin;
-- The existing tracking ledger never opts a company into payroll by itself.
alter table public.short_leave_policies
 add column payroll_from date,
 add column payroll_approval text,
 add column payroll_actor uuid,
 add column payroll_approved_at timestamptz,
 add constraint short_payroll_approval check (
 (payroll_from is null and payroll_actor is null and payroll_approval is null and payroll_approved_at is null)
 or (tracking and payroll_from is not null and payroll_from between effective_from and effective_to
 and payroll_actor is not null and payroll_approved_at is not null and payroll_approval is not null
 and length(trim(payroll_approval)) between 3 and 500));
create index short_payroll_dates on public.short_leave_policies(company_id,payroll_from,effective_to) where payroll_from is not null;
create index short_leave_intervals on public.short_leave_events(company_id,employee_id,work_date) where state='consumed';
alter table public.attendance_days add column leave_impact jsonb;

-- Resolve only actual, confirmed absences. Time ranges use the local shift date.
create function private.leave_minutes(a public.attendance_days,p public.short_leave_policies,first_late boolean)
returns jsonb language plpgsql stable set search_path='' as $$
declare
 w public.daily_target_entries; lo timestamp:=a.work_date+a.shift_start; hi timestamp;
 arrival timestamp; departure timestamp; grace_end timestamp; l public.short_leave_events;
 grace integer:=0; early integer:=0; overlap_grace integer:=0; overlap_late integer:=0;
 overlap_early integer:=0; total integer:=0; paid integer:=0; unpaid integer:=0;
begin
 select * into strict w from public.daily_target_entries where id=a.daily_work_id and company_id=a.company_id;
 if w.day_type is distinct from 'normal' and w.day_type is not null or w.in_time is null or w.out_time is null
    or a.departure_status='half_day' or a.departure_pay_action in ('half_pay','no_pay')
    or extract(isodow from a.work_date)=7 or a.template_policy#>>'{special_ot,mode}'='full'
    or exists(select from public.company_shift_settings s where s.company_id=a.company_id and a.work_date=any(s.ot_holidays))
    or exists(select from public.effective_attendance_roster r where r.company_id=a.company_id
      and r.employee_id=a.employee_id and r.work_date=a.work_date and (r.scheduled_half or r.holiday_template is not null))
 then return null;end if;
 hi:=a.work_date+coalesce(w.regular_end,a.shift_end);
 if hi<=lo then hi:=hi+interval '1 day';end if;
 arrival:=a.work_date+w.in_time;
 if hi::date>a.work_date and arrival+interval '1 day'<=hi then arrival:=arrival+interval '1 day';end if;
 departure:=arrival::date+w.out_time;
 if departure<arrival then departure:=departure+interval '1 day';end if;
 early:=greatest(0,floor(extract(epoch from hi-departure)/60));
 if p.frequency in ('day','shift') or (p.frequency='period' and first_late) then
   if p.late_method='excess' or a.late_minutes<=p.grace then grace:=least(a.late_minutes,p.grace);end if;
 end if;
 grace_end:=lo+make_interval(mins=>grace);
 for l in select * from public.short_leave_events where company_id=a.company_id and employee_id=a.employee_id
     and work_date=a.work_date and policy_id=p.id and state='consumed' loop
   if l.starts_at<lo or l.ends_at>hi or (l.starts_at=lo and l.ends_at>arrival)
     or (l.ends_at=hi and l.starts_at<departure) then
     raise exception 'Confirmed leave no longer matches attendance on %. Review the shift and times.',a.work_date;
   end if;
   total:=total+l.minutes;
   overlap_grace:=overlap_grace+greatest(0,extract(epoch from least(grace_end,l.ends_at)-l.starts_at)/60);
   overlap_late:=overlap_late+greatest(0,extract(epoch from least(lo+make_interval(mins=>a.late_minutes),l.ends_at)-l.starts_at)/60);
   overlap_early:=overlap_early+greatest(0,extract(epoch from l.ends_at-greatest(hi-make_interval(mins=>early),l.starts_at))/60);
 end loop;
 grace:=case when p.interaction='leave_only' and overlap_late>0 then 0 else grace-overlap_grace end;
 if p.treatment='paid' then paid:=total;else unpaid:=total;end if;
 return jsonb_build_object('policy_id',p.id,'grace',grace,'late_leave',overlap_late,'early_leave',overlap_early,
   'eligible',greatest(0,a.late_minutes-overlap_late-grace),'early',early,'paid',paid,'unpaid',unpaid);
end $$;

-- Rebuild the existing monthly late balance in date order. A period's first late
-- arrival may move into a later month after a correction.
create function private.reprice_leave(c uuid,emp uuid,changed date)
returns void language plpgsql set search_path='' as $$
declare
 d date:=date_trunc('month',changed)::date; through_date date; a public.attendance_days;
 p public.short_leave_policies; rules public.attendance_rules; impact jsonb; previous_policy uuid;
 first_late boolean; remaining integer; used integer; charge integer; eligible integer;
 early integer; departure numeric; amount numeric; extra numeric; emp_category text;
begin
 select employment_type into strict emp_category from public.employees where id=emp and company_id=c for update;
 select greatest(changed,max(effective_to)) into through_date from public.short_leave_policies
  where company_id=c and payroll_from<=changed and effective_to>=changed and frequency='period';
 while d<=through_date loop
   perform pg_advisory_xact_lock(hashtextextended(c::text||emp::text||d::text,0));
   remaining:=coalesce((private.attendance_rules_on(c,d)).monthly_late_allowance,0);
   previous_policy:=null;
   for a in select * from public.attendance_days where company_id=c and employee_id=emp and active
     and choice='present' and work_date>=d and work_date<d+interval '1 month' order by work_date loop
     rules:=private.attendance_rules_on(c,a.work_date);
     select * into p from public.short_leave_policies where company_id=c and a.work_date between payroll_from and effective_to
       and (shift='all' or shift=a.scheduled_shift)
       and (category='all' or lower(category)=lower(emp_category) or a.leave_impact->>'policy_id'=id::text);
     impact:=null;
     if p.id is not null then
       if previous_policy is distinct from p.id then
         previous_policy:=p.id;
         first_late:=not exists(select from public.attendance_days older where older.company_id=c
           and older.employee_id=emp and older.active and older.late_minutes>0 and older.work_date>=p.payroll_from
           and older.work_date<d and older.leave_impact->>'policy_id'=p.id::text);
       end if;
       impact:=private.leave_minutes(a,p,first_late);
       if impact is not null and a.late_minutes>0 then first_late:=false;end if;
     end if;
     if impact is null and a.leave_impact is null and coalesce((private.attendance_rules_on(c,d)).monthly_late_allowance,0)=0 then
       continue;
     end if;
     eligible:=coalesce((impact->>'eligible')::int,a.eligible_late_minutes,a.late_minutes);
     used:=case when a.override_deduction=0 or a.departure_pay_action in ('half_pay','no_pay') then 0 else least(remaining,eligible) end;
     remaining:=remaining-used;
     charge:=case when a.departure_pay_action in ('half_pay','no_pay') then 0
       else ((eligible-used+rules.rounding_minutes-1)/rules.rounding_minutes)*rules.rounding_minutes end;
     departure:=coalesce((a.leave_impact->>'base_departure')::numeric,a.departure_deduction,0);
     extra:=0;
     if impact is not null then
       impact:=impact||jsonb_build_object('base_departure',departure);
       early:=(impact->>'early')::int-(impact->>'early_leave')::int;
       if (impact->>'early_leave')::int>0 then
         if a.departure_pay_action='missing_hours' then
           departure:=round(ceil(early::numeric/rules.rounding_minutes)*rules.rounding_minutes*a.hourly_rate/60,2);
         elsif a.departure_pay_action='fixed' and early=0 then departure:=0;
         elsif a.departure_pay_action='fixed' and a.override_deduction is null then
           raise exception 'Review the partial fixed early departure deduction on % before confirming leave',a.work_date;
         end if;
       end if;
       if (impact->>'unpaid')::int>0 and coalesce(a.hourly_rate,0)<=0 then raise exception 'Verify the hourly rate before unpaid leave';end if;
       extra:=round((impact->>'unpaid')::int*a.hourly_rate/60,2);
       impact:=impact||jsonb_build_object('unpaid_amount',extra);
     end if;
     amount:=round(charge*a.hourly_rate/60,2)+departure+extra;
     if (a.leave_impact,a.eligible_late_minutes,a.late_allowance_used,a.late_allowance_remaining,
         a.deductible_minutes,a.departure_deduction,a.calculated_deduction)
       is distinct from (impact,eligible,used,remaining,charge,departure,amount) then
       if exists(select from public.payroll_attendance_claims pc where pc.attendance_id=a.id and pc.released_at is null)
         then raise exception 'Leave affects claimed payroll. Correct payroll first.';end if;
       update public.attendance_days set leave_impact=impact,eligible_late_minutes=eligible,
         late_allowance_used=used,late_allowance_remaining=remaining,deductible_minutes=charge,
         departure_deduction=departure,calculated_deduction=amount,updated_at=clock_timestamp() where id=a.id;
     end if;
   end loop;
   d:=(d+interval '1 month')::date;
 end loop;
end $$;

-- Keep the original code path for months without an approved policy.
do $$
declare src text:=pg_get_functiondef('private.rebalance_monthly_late()'::regprocedure);
begin
 if position('policy := private.attendance_rules_on(new.company_id,month_start);' in src)=0 then raise exception 'Review the monthly late trigger';end if;
 execute replace(src,'policy := private.attendance_rules_on(new.company_id,month_start);',$branch$
   if exists(select from public.short_leave_policies where company_id=new.company_id
      and payroll_from<month_start+interval '1 month' and effective_to>=month_start) then
     perform private.reprice_leave(new.company_id,new.employee_id,new.work_date);
     return new;
   end if;
   policy := private.attendance_rules_on(new.company_id,month_start);$branch$);
end $$;
create function private.leave_after_ot() returns trigger language plpgsql set search_path='' as $$
begin
 if new.active and new.leave_impact is not null then perform private.reprice_leave(new.company_id,new.employee_id,new.work_date);end if;
 return new;
end $$;
create trigger recheck_leave_ot after update of manual_ot_minutes on public.attendance_days
 for each row execute function private.leave_after_ot();

-- Activation is a separate audited admin command. Existing drafts, tracking
-- records and posted periods are never enabled by a schema migration.
alter function private.perform_operation_v2(text,jsonb,uuid) rename to perform_before_leave_pay;
create function private.perform_operation_v2(p_operation text,p_payload jsonb,p_actor uuid)
returns jsonb language plpgsql set search_path='' as $$
declare c uuid:=private.current_company_id(); b jsonb:=p_payload; p public.short_leave_policies;
 res jsonb; e public.short_leave_events; d date; item record;
begin
 if p_operation='leave.policy' then
   b:=b-array['payroll_from','payroll_actor','payroll_approval','payroll_approved_at'];
 end if;
 if p_operation<>'leave.payroll' then
   res:=private.perform_before_leave_pay(p_operation,b,p_actor);
   if p_operation='leave.review' and res->>'state'='consumed' then
     select * into strict e from public.short_leave_events where company_id=c and id=(res->>'id')::uuid;
     if exists(select from public.short_leave_policies where id=e.policy_id and company_id=c and e.work_date>=payroll_from) then
       perform private.reprice_leave(c,e.employee_id,e.work_date);
       if not exists(select from public.attendance_days where company_id=c and employee_id=e.employee_id and active
          and work_date=e.work_date and leave_impact->>'policy_id'=e.policy_id::text) then
         raise exception 'Check attendance, employee eligibility and shift before confirming use';
       end if;
     end if;
   end if;
   return res;
 end if;
 if c is null or p_actor is null or p_actor is distinct from auth.uid() or current_setting('app.erp_rpc_guard',true) is distinct from 'enabled'
   or (b->>'company_id')::uuid is distinct from c then raise exception 'Invalid actor or company';end if;
 perform private.assert_permission('system.admin');
 if (b->>'confirmed')::boolean is distinct from true or length(trim(coalesce(b->>'reference',''))) not between 3 and 500 then
   raise exception 'Confirm the payroll rules and enter an approval reference';end if;
 select * into strict p from public.short_leave_policies where company_id=c and id=(b->>'policy_id')::uuid and tracking for update;
 d:=(b->>'from_date')::date;
 if p.payroll_from is not null or d is null or d not between p.effective_from and p.effective_to then
   raise exception 'Choose a date in a tracking period that is not already approved';end if;
 if not exists(select from public.company_attendance_settings where company_id=c and mode='payroll' and effective_date<=d) then
   raise exception 'Enable payroll attendance for this date before activating deductions';end if;
 perform 1 from public.employees where company_id=c order by id for update;
 if exists(select from public.payrolls where company_id=c and status='posted'
     and salary_month between to_char(d,'YYYY-MM') and to_char(p.effective_to,'YYYY-MM')) then
   raise exception 'Choose an open payroll period. Posted paysheets cannot change.';end if;
 update public.short_leave_policies set payroll_from=d,payroll_actor=p_actor,
    payroll_approval=trim(b->>'reference'),payroll_approved_at=clock_timestamp() where id=p.id and company_id=c;
 for item in select employee_id,min(work_date) as first_date from public.attendance_days where company_id=c and active
   and choice='present' and work_date between d and p.effective_to
   group by employee_id,date_trunc('month',work_date) order by employee_id,min(work_date) loop
   perform private.reprice_leave(c,item.employee_id,item.first_date);
 end loop;
 return jsonb_build_object('id',p.id,'operation',p_operation);
end $$;

-- Check again at posting, even if the payroll preview predates a request.
create function private.check_leave_posting() returns trigger language plpgsql set search_path='' as $$
begin
 if new.status='posted' and exists(
   select from public.short_leave_current e join public.short_leave_policies p on p.company_id=e.company_id and p.id=e.policy_id
    where e.company_id=new.company_id and e.employee_id=new.employee_id and e.work_date>=p.payroll_from
      and to_char(e.work_date,'YYYY-MM')=new.salary_month and
      (e.state in ('pending','approved') or (e.state='consumed' and not exists(
        select from public.attendance_days a where a.company_id=e.company_id and a.employee_id=e.employee_id
          and a.work_date=e.work_date and a.active and a.leave_impact->>'policy_id'=p.id::text
          and (a.leave_impact->>'paid')::int+(a.leave_impact->>'unpaid')::int=
          (select sum(x.minutes) from public.short_leave_events x where x.company_id=e.company_id
            and x.employee_id=e.employee_id and x.work_date=e.work_date and x.state='consumed')))))
 then raise exception 'Resolve short leave requests and confirm actual use in Attendance before payroll.';end if;
 return new;
end $$;
create trigger verify_short_leave before insert or update of status on public.payrolls
 for each row execute function private.check_leave_posting();

-- Expose the minute breakdown through the existing permission-filtered register.
do $$
declare src text:=pg_get_viewdef('public.attendance_register'::regclass);
begin
 if position('q.register_entry,' in src)=0 then raise exception 'Review the attendance register';end if;
 execute 'create or replace view public.attendance_register with(security_invoker=true) as select r.*,ad.leave_impact from ('||
   rtrim(replace(src,'q.register_entry,',
   '(q.register_entry or exists(select 1 from public.attendance_days a2 where a2.id=q.id and (a2.leave_impact->>''unpaid'')::int>0)) as register_entry,'),'; ')||
   ') r join public.attendance_days ad on ad.id=r.id and ad.company_id=r.company_id';
end $$;
revoke all on function private.leave_minutes(public.attendance_days,public.short_leave_policies,boolean),
 private.reprice_leave(uuid,uuid,date),private.leave_after_ot(),private.check_leave_posting(),
 private.perform_before_leave_pay(text,jsonb,uuid),private.perform_operation_v2(text,jsonb,uuid) from public,anon,authenticated;
-- Keep currency amounts out of the employee activity summary.
do $$
declare src text:=pg_get_functiondef('public.employee_period(uuid,uuid,date)'::regprocedure);
begin
 if position('''eligible'',d.eligible_late_minutes' in src)=0 then raise exception 'Review employee attendance summary';end if;
 execute replace(src,'''eligible'',d.eligible_late_minutes',
   '''eligible'',d.eligible_late_minutes,''grace'',d.leave_impact->''grace'',''paid_short'',d.leave_impact->''paid'',''unpaid_short'',d.leave_impact->''unpaid''');
end $$;
notify pgrst,'reload schema';
commit;
