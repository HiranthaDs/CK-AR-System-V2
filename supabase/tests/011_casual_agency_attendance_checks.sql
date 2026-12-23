begin;
do $$
declare
 actor uuid := gen_random_uuid();
 reader uuid := gen_random_uuid();
 staff uuid := gen_random_uuid();
 direct_staff uuid := gen_random_uuid();
 company uuid;
 other_company uuid;
 other_agency uuid;
 work_day date := (now() at time zone 'Asia/Colombo')::date-1;
 agency uuid;
 agency_shift uuid;
 direct_shift uuid;
 invoice uuid;
 payment uuid;
 wage uuid;
 payload jsonb;
 blocked boolean;
begin
 select id into company from public.companies where code='CK';
 select id into other_company from public.companies where code='AR';
 insert into auth.users(id,email,raw_user_meta_data) values(actor,'agency-test-'||actor||'@example.invalid','{}');
 insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(actor,'Agency test admin',true,true)
   on conflict(user_id) do update set is_active=true,is_super_admin=true;
 insert into public.company_memberships(company_id,user_id,is_active,is_primary) values(company,actor,true,true)
   on conflict(company_id,user_id) do update set is_active=true;
 insert into public.company_user_roles(company_id,user_id,role_id) select company,actor,id from public.roles where code='admin' on conflict do nothing;
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform set_config('app.current_company_id',company::text,true);
 perform set_config('app.erp_rpc_guard','enabled',true);
 insert into public.employees(id,company_id,employee_no,name,joined_date,pay_effective_from,pay_model,daily_rate,employment_type,shift)
 values(staff,company,'TEST-'||left(staff::text,8),'Agency worker',work_day,work_day,'daily',2500,'Manpower','Day'),
       (direct_staff,company,'TEST-'||left(direct_staff::text,8),'Direct worker',work_day,work_day,'daily',2000,'Casual','Day');
 agency := (public.erp_execute('manpower.agency',jsonb_build_object('company_id',company,'name','TEST agency '||staff,'default_daily_rate',3000),'agency-'||staff)->>'id')::uuid;
 perform public.erp_execute('manpower.assign',jsonb_build_object('company_id',company,'employee_id',staff,'agency_id',agency),'assign-'||staff);
 payload := jsonb_build_object('company_id',company,'employee_id',staff,'work_date',work_day,'work_units',1,'daily_rate',2500);
 blocked := false;
 begin
   perform public.erp_execute('daily_work.upsert',payload,'agency-direct-wage-'||staff);
 exception when check_violation then blocked := true;
 end;
 if not blocked then raise exception 'Agency worker accepted individual wage'; end if;
 agency_shift := (public.erp_execute('casual.check_in',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',work_day,
   'checked_in_at',(work_day+time '08:00') at time zone 'Asia/Colombo'),'agency-in-'||staff)->>'id')::uuid;
 blocked := false;
 begin
   perform public.erp_execute('casual.check_in',jsonb_build_object('company_id',company,'employee_id',staff,'work_date',work_day,
   'checked_in_at',(work_day+time '09:00') at time zone 'Asia/Colombo'),'agency-duplicate-in-'||staff);
 exception when unique_violation then blocked := true;
 end;
 if not blocked then raise exception 'Duplicate check-in accepted'; end if;
 perform public.erp_execute('casual.check_out',jsonb_build_object('company_id',company,'id',agency_shift,
   'checked_out_at',(work_day+time '12:00') at time zone 'Asia/Colombo'),'agency-out-'||staff);
 if not exists(select 1 from public.casual_shifts where id=agency_shift and agency_id=agency and work_units=.5 and amount=1500) then raise exception 'Wrong agency half-day amount'; end if;
 invoice := (public.erp_execute('manpower.invoice',jsonb_build_object('company_id',company,'agency_id',agency,'reference_no','TEST-INV-'||staff,
   'invoice_date',work_day,'shift_ids',jsonb_build_array(agency_shift)),'invoice-'||staff)->>'id')::uuid;
 if not exists(select 1 from public.manpower_invoices where id=invoice and balance_due=1500) then raise exception 'Invoice balance incorrect'; end if;
 blocked := false;
 begin
   perform public.erp_execute('manpower.invoice',jsonb_build_object('company_id',company,'agency_id',agency,'reference_no','DUP-INV-'||staff,
     'invoice_date',work_day,'shift_ids',jsonb_build_array(agency_shift)),'duplicate-invoice-'||staff);
 exception when raise_exception then blocked := true;
 end;
 if not blocked then raise exception 'Shift invoiced twice'; end if;
 payment := (public.erp_execute('manpower.payment',jsonb_build_object('company_id',company,'invoice_id',invoice,'payment_date',work_day,'amount',500,'method','cash'),'agency-payment-'||staff)->>'id')::uuid;
 if not exists(select 1 from public.manpower_invoices where id=invoice and balance_due=1000) then raise exception 'Partial payment balance incorrect'; end if;
 blocked := false;
 begin
   perform public.erp_execute('manpower.payment',jsonb_build_object('company_id',company,'invoice_id',invoice,'payment_date',work_day,'amount',1001,'method','cash'),'overpayment-'||staff);
 exception when raise_exception then blocked := true;
 end;
 if not blocked then raise exception 'Overpayment accepted'; end if;
 perform public.erp_execute('manpower.reverse_payment',jsonb_build_object('company_id',company,'id',payment,'reason','Test correction'),'reverse-payment-'||staff);
 perform public.erp_execute('manpower.reverse_invoice',jsonb_build_object('company_id',company,'id',invoice,'reason','Test correction'),'reverse-invoice-'||staff);
 if not exists(select 1 from public.manpower_invoice_lines where invoice_id=invoice and shift_id=agency_shift and amount=1500) then raise exception 'Invoice lines were lost on reversal'; end if;
 if exists(select 1 from public.casual_shifts where id=agency_shift and invoice_id is not null) then raise exception 'Invoice reversal failed to release shift'; end if;
 if not exists(select 1 from public.manpower_invoices where id=invoice and status='reversed' and reversal_journal_id is not null) then raise exception 'Invoice reversal journal missing'; end if;
 direct_shift := (public.erp_execute('casual.check_in',jsonb_build_object('company_id',company,'employee_id',direct_staff,'work_date',work_day,
   'checked_in_at',(work_day+time '08:00') at time zone 'Asia/Colombo'),'direct-in-'||staff)->>'id')::uuid;
 perform public.erp_execute('casual.check_out',jsonb_build_object('company_id',company,'id',direct_shift,
   'checked_out_at',(work_day+time '16:00') at time zone 'Asia/Colombo'),'direct-out-'||staff);
 wage := (public.erp_execute('daily_work.upsert',jsonb_build_object('company_id',company,'employee_id',direct_staff,'work_date',work_day,'work_units',1,'daily_rate',2000),'direct-wage-'||staff)->>'id')::uuid;
 if not exists(select 1 from public.casual_shifts where id=direct_shift and daily_work_id=wage) then raise exception 'Direct wage not linked to shift'; end if;
 perform public.erp_execute('daily_work.reverse',jsonb_build_object('company_id',company,'id',wage,'reason','Test correction'),'reverse-wage-'||staff);
 if exists(select 1 from public.casual_shifts where id=direct_shift and daily_work_id is not null) then raise exception 'Reversed wage remains linked'; end if;
 -- The company purge is transactional; the entire fixture and any existing
 -- local business records are restored by the rollback below.
 insert into public.company_memberships(company_id,user_id,is_active,is_primary) values(other_company,actor,true,false)
   on conflict(company_id,user_id) do update set is_active=true;
 insert into public.company_user_roles(company_id,user_id,role_id) select other_company,actor,id from public.roles where code='admin' on conflict do nothing;
 perform set_config('app.current_company_id',other_company::text,true);
 other_agency := (public.erp_execute('manpower.agency',jsonb_build_object('company_id',other_company,'name','Other agency '||staff,'default_daily_rate',2000),'other-agency-'||staff)->>'id')::uuid;
 perform set_config('app.current_company_id',company::text,true);
 -- An accountant with access to only CK can read CK agency data but cannot
 -- see AR records or mutate financial tables directly through the Data API.
 insert into auth.users(id,email,raw_user_meta_data) values(reader,'agency-reader-'||reader||'@example.invalid','{}');
 insert into public.profiles(user_id,display_name,is_active,is_super_admin) values(reader,'Agency reader',true,false)
   on conflict(user_id) do update set is_active=true,is_super_admin=false;
 insert into public.company_memberships(company_id,user_id,is_active,is_primary) values(company,reader,true,true)
   on conflict(company_id,user_id) do update set is_active=true;
 insert into public.company_user_roles(company_id,user_id,role_id) select company,reader,id from public.roles where code='accountant' on conflict do nothing;
 perform set_config('request.jwt.claim.sub',reader::text,true);
 execute 'set local role authenticated';
 if not exists(select 1 from public.manpower_agencies where id=agency) then raise exception 'Authorized agency read denied'; end if;
 if exists(select 1 from public.manpower_agencies where id=other_agency) then raise exception 'Agency RLS leaked another company'; end if;
 blocked := false;
 begin
   update public.manpower_invoices set paid_amount=0 where id=invoice;
 exception when insufficient_privilege then blocked := true;
 end;
 if not blocked then raise exception 'Direct agency invoice mutation was allowed'; end if;
 execute 'reset role';
 perform set_config('request.jwt.claim.sub',actor::text,true);
 perform public.erp_execute('system.purge_business_data',jsonb_build_object('company_id',company,'company_code','CK',
   'confirmation','DELETE ALL BUSINESS DATA','acknowledge_irreversible',true),'agency-purge-'||staff);
 if exists(select 1 from public.manpower_agencies where company_id=company) or
   exists(select 1 from public.manpower_invoice_lines where company_id=company) then raise exception 'Agency data remained after company purge'; end if;
 if not exists(select 1 from public.manpower_agencies where id=other_agency and company_id=other_company) then raise exception 'Other company agency was removed'; end if;
end $$;
rollback;
