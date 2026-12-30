begin;

create or replace view public.machine_postings with (security_invoker=true) as
 select id,company_id,machine_id,machine,reference_no,production_date as activity_date,
   'Production'::text as activity, output_quantity as quantity,status::text as status,input_kg
 from public.production_runs where machine_id is not null
 union all
 select id,company_id,machine_id,machine,reference_no,conversion_date,'Conversion',output_kg,status::text,input_kg
 from public.conversions where machine_id is not null;

-- Aggregate before pagination. Keep quantities in the unit of each operation.
create view public.machine_output_yearly with (security_invoker=true) as
 select p.company_id,p.machine_id,m.name,m.location,p.activity,
   date_trunc('year',p.activity_date::timestamp)::date as year_start,
   count(*) as batches,sum(p.input_kg) as input_kg,sum(p.quantity) as output
 from public.machine_postings p
 join public.machines m on m.company_id=p.company_id and m.id=p.machine_id
 where p.status='posted'
 group by p.company_id,p.machine_id,m.name,m.location,p.activity,year_start;
grant select on public.machine_output_yearly to authenticated;

commit;
