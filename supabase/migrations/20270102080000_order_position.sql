begin;

-- One snapshot for the order cards. Only the stage counts use the search
-- filters. Company totals include all periods, even on an empty result page.
create or replace function public.order_position(
  p_company_id uuid, p_order_ids uuid[], p_from date, p_to date, p_search text, p_order_no text
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  result jsonb;
begin
  if not exists (
    select 1 from public.current_user_access u
    cross join lateral jsonb_array_elements(u.companies) c
    where u.user_id = auth.uid() and u.is_active and c->>'company_id' = p_company_id::text
      and c->'permission_codes' ?| array['system.admin','sales.read']
  ) then
    raise exception using errcode = '42501', message = 'Sales access required for this company';
  end if;
  if cardinality(p_order_ids) > 100 or length(p_search) > 100 or p_from > p_to then
    raise exception using errcode = '22023', message = 'Invalid order filters';
  end if;

  with stages as (
    select stage, count(*) as n
    from public.order_workspace
    where company_id = p_company_id
      and (p_order_no is null or order_no = p_order_no)
      and (p_from is null or created_at >= p_from)
      and (p_to is null or created_at < p_to + 1)
      and (p_search is null or customer_name ilike '%' || p_search || '%')
    group by stage
  ), invoices as (
    select order_id, sum(balance_due) as balance_due, sum(paid_amount) as paid_amount
    from public.sales
    where company_id = p_company_id and status = 'posted'
    group by order_id
  ), funds as (
    select order_id, state, sum(remaining) as remaining, sum(amount) as amount
    from public.customer_fund_balances
    where company_id = p_company_id
    group by order_id, state
  ), coverage as (
    select s.order_no, s.item_id, s.fulfilled, s.packed_cover, s.packing_pending, s.shortage
    from public.order_shortages s
    join public.customer_orders o on o.company_id = s.company_id and o.order_no = s.order_no
    where s.company_id = p_company_id and o.id = any(p_order_ids)
  )
  select jsonb_build_object(
    'counts', (select coalesce(jsonb_object_agg(stage, n), '{}') ||
      jsonb_build_object('all', coalesce(sum(n), 0)) from stages),
    'active', (select count(*) from public.customer_orders
      where company_id = p_company_id and status not in ('completed', 'cancelled')),
    'outstanding', (select coalesce(sum(balance_due), 0) from invoices),
    'advances', (select coalesce(sum(remaining), 0) from funds),
    'pendingCheques', (select coalesce(sum(amount), 0) from funds where state = 'pending'),
    'dues', (select coalesce(jsonb_agg(i), '[]') from invoices i where order_id = any(p_order_ids)),
    'funds', (select coalesce(jsonb_agg(f), '[]') from funds f where order_id = any(p_order_ids)),
    'coverage', (select coalesce(jsonb_agg(c), '[]') from coverage c)
  ) into result;
  return result;
end;
$$;

revoke all on function public.order_position(uuid,uuid[],date,date,text,text) from public,anon;
grant execute on function public.order_position(uuid,uuid[],date,date,text,text) to authenticated;
notify pgrst, 'reload schema';
commit;
