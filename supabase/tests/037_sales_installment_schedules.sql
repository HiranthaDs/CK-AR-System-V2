begin;

do $$
declare
  actor uuid:=gen_random_uuid();
  c uuid:=(select id from public.companies where code='CK');
  item uuid;
  invoice jsonb;
  plan jsonb;
  receipt jsonb;
  prior_receipt jsonb;
  v_sale_id uuid;
  v_installment_id uuid;
  receipt_id uuid;
begin
  insert into auth.users(id,email,raw_user_meta_data)
  values(actor,actor||'@example.invalid','{}');
  insert into public.profiles(user_id,display_name,is_active,is_super_admin)
  values(actor,'Installment QA',true,true)
  on conflict(user_id) do update set is_active=true,is_super_admin=true;
  insert into public.company_memberships(company_id,user_id,is_active,is_primary)
  values(c,actor,true,true) on conflict do nothing;
  insert into public.company_user_roles(company_id,user_id,role_id)
  select c,actor,id from public.roles where code='admin' on conflict do nothing;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('app.current_company_id',c::text,true);
  perform set_config('app.erp_rpc_guard','enabled',true);

  item:=private.resolve_inventory_item(null,'QA installment item '||actor,'finished',actor);
  update public.inventory_balances
    set quantity_on_hand=100,inventory_value=1000
    where item_id=item;
  insert into public.company_inventory_balances(company_id,item_id,quantity_on_hand,inventory_value)
  values(c,item,100,1000)
  on conflict(company_id,item_id) do update
    set quantity_on_hand=100,inventory_value=1000;

  invoice:=public.erp_execute('sale.post',jsonb_build_object(
    'company_id',c,'sale_date',current_date,'customer_name','Installment QA',
    'payment_method','credit','document_status','delivered','amount_paid',0,
    'items',jsonb_build_array(jsonb_build_object(
      'item_id',item,'quantity',2,'unit_price',50,'discount',0
    ))
  ),'installment-invoice-'||actor);
  v_sale_id:=(invoice->>'id')::uuid;

  prior_receipt:=public.erp_execute('sale_payment.post',jsonb_build_object(
    'company_id',c,'sale_id',v_sale_id,
    'payment_date',current_date,'amount',20,'method','cash'
  ),'installment-prior-receipt-'||actor);
  begin
    perform public.erp_execute('sale.installments.post',jsonb_build_object(
      'company_id',c,'sale_id',v_sale_id,
      'installments',jsonb_build_array(
        jsonb_build_object('due_date',current_date+30,'amount',40),
        jsonb_build_object('due_date',current_date+60,'amount',39)
      )
    ),'installment-mismatch-'||actor);
    raise exception 'A schedule that does not equal the invoice balance was posted';
  exception when check_violation then null; end;
  assert not exists(select 1 from public.sale_installments where company_id=c and sale_installments.sale_id=v_sale_id);

  plan:=jsonb_build_object(
    'company_id',c,'sale_id',v_sale_id,
    'installments',jsonb_build_array(
      jsonb_build_object('due_date',current_date+30,'amount',40),
      jsonb_build_object('due_date',current_date+60,'amount',40)
    )
  );
  perform public.erp_execute('sale.installments.post',plan,'installment-plan-'||actor);
  perform public.erp_execute('sale.installments.post',plan,'installment-plan-'||actor);
  assert (select count(*)=2 from public.sale_installments where company_id=c and sale_installments.sale_id=v_sale_id);
  v_installment_id:=(select id from public.sale_installments where company_id=c and sale_installments.sale_id=v_sale_id and installment_no=1);

  receipt:=public.erp_execute('sale_payment.post',jsonb_build_object(
    'company_id',c,'sale_id',v_sale_id,'installment_id',v_installment_id,
    'payment_date',current_date,'amount',20,'method','cash'
  ),'installment-receipt-'||actor);
  receipt_id:=(receipt->>'id')::uuid;
  assert exists(select 1 from public.sale_payments p where p.id=receipt_id and p.installment_id=v_installment_id);
  assert exists(select 1 from public.sale_installments where id=v_installment_id and paid_amount=20 and balance_due=20 and status='partial');
  assert exists(select 1 from public.sales where id=v_sale_id and paid_amount=40 and balance_due=60);

  begin
    perform public.erp_execute('sale_payment.post',jsonb_build_object(
      'company_id',c,'sale_id',v_sale_id,'installment_id',v_installment_id,
      'payment_date',current_date,'amount',21,'method','cash'
    ),'installment-overpay-'||actor);
    raise exception 'A receipt above the installment balance was posted';
  exception when check_violation then null; end;
  assert exists(select 1 from public.sales where id=v_sale_id and paid_amount=40);

  perform public.erp_execute('sale_payment.reverse',jsonb_build_object(
    'company_id',c,'id',receipt_id,'reason','Installment reversal test'
  ),'installment-reverse-'||actor);
  assert exists(select 1 from public.sale_installments where id=v_installment_id and paid_amount=0 and balance_due=40 and status='pending');
  assert exists(select 1 from public.sales where id=v_sale_id and paid_amount=20 and balance_due=80);

  perform public.erp_execute('sale_payment.reverse',jsonb_build_object(
    'company_id',c,'id',(prior_receipt->>'id')::uuid,'reason','Prior receipt reversal test'
  ),'installment-reverse-prior-'||actor);
  assert exists(select 1 from public.sale_installments where company_id=c and sale_installments.sale_id=v_sale_id and installment_no=2 and amount=60 and balance_due=60);
  assert exists(select 1 from public.sales where id=v_sale_id and paid_amount=0 and balance_due=100);

  begin
    perform public.erp_execute('sale_payment.post',jsonb_build_object(
      'company_id',c,'sale_id',v_sale_id,'payment_date',current_date,'amount',10,'method','cash'
    ),'installment-receipt-unlinked-'||actor);
    raise exception 'An unallocated receipt was posted for a scheduled invoice';
  exception when check_violation then null; end;

  assert (select count(*)=2 from public.sale_installments where company_id=c and sale_installments.sale_id=v_sale_id);
end
$$;

rollback;
