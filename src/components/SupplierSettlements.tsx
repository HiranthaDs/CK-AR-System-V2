import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, makeRequestId } from '../lib/api'
import { localIsoDate, money, shortDate, titleCase } from '../lib/format'
import { Button, Card, EmptyState, ErrorState, Field, Input, LoadingState, Pagination, SearchBox, SectionTitle, Select } from './UI'
import { useToast } from './Toast'

type Bill = {
  id:string
  purchase_date:string
  supplier_name:string|null
  invoice_no:string
  outstanding:number
  grand_total:number
  history:{id:string;payment_date:string;reference_no:string;amount:number;method:string;reversal_id:string|null}[]|null
}

export function SupplierSettlements({company,write}:{company:string;write:boolean}) {
  const [page,setPage]=useState(1)
  const [q,search]=useState('')
  const [key,renew]=useState(makeRequestId)
  const cache=useQueryClient()
  const toast=useToast()
  const query=useQuery({
    queryKey:['supplier-payables',company,page,q],
    queryFn:({signal})=>api.list<Bill>('/supplier-payables',{q,page,page_size:15},signal)
  })
  const save=useMutation({
    mutationFn:(body:object)=>api.post<{reference_no:string}>('/supplier-settlements',body,key),
    onSuccess:async result=>{
      renew(makeRequestId())
      await Promise.all(['supplier-payables','journals','ledger','account-balances','dashboard','report']
        .map(k=>cache.invalidateQueries({queryKey:[k]})))
      toast.success('Supplier ledger updated',result.reference_no)
    }
  })
  return <Card>
    <SectionTitle title="Supplier settlements" description="Credit purchases recorded since tracking began. Reconcile earlier bills with the ledger separately."/>
    <SearchBox placeholder="Search supplier" value={q} onChange={v=>{search(v);setPage(1)}}/>
    {save.error&&<ErrorState error={save.error}/>}
    {query.error?<ErrorState error={query.error} onRetry={()=>void query.refetch()}/>:!query.data?<LoadingState/>:!query.data.items.length?
      <EmptyState message="No tracked credit purchases."/>:<>
      {query.data.items.map(b=><details className="order-flow__release" key={b.id+key}>
        <summary>{b.invoice_no} · {b.supplier_name||'Supplier missing'} · Due {money(b.outstanding)}</summary>
        <p>{shortDate(b.purchase_date)} · Original total {money(b.grand_total)}</p>
        {b.history?.map(h=><section key={h.id}>
          {shortDate(h.payment_date)} · {h.reference_no} · {titleCase(h.method)} · {money(h.amount)}
          {h.reversal_id?' · Reversed':write&&<details>
            <summary>Reverse settlement</summary>
            <form className="toolbar" onSubmit={e=>{
              e.preventDefault()
              save.mutate({purchase_id:b.id,reverse_id:h.id,reason:new FormData(e.currentTarget).get('reason')})
            }}>
              <Input required name="reason" aria-label="Reversal reason" maxLength={500} placeholder="Reversal reason"/>
              <Button type="submit" loading={save.isPending}>Confirm reversal</Button>
            </form>
          </details>}
        </section>)}
        {write&&b.supplier_name&&b.outstanding>0&&<form className="toolbar" onSubmit={e=>{
          e.preventDefault()
          const data=new FormData(e.currentTarget)
          save.mutate({purchase_id:b.id,method:data.get('method'),date:data.get('date'),amount:Number(data.get('amount'))})
        }}>
          <Field label="Payment date"><Input type="date" name="date" required defaultValue={localIsoDate()} min={b.purchase_date} max={localIsoDate()}/></Field>
          <Field label="Method"><Select name="method"><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option></Select></Field>
          <Field label="Amount"><Input name="amount" type="number" required step=".01" min=".01" max={b.outstanding}/></Field>
          <Button type="submit" loading={save.isPending}>Post settlement</Button>
        </form>}
      </details>)}
      <Pagination page={page} pages={query.data.pages} total={query.data.total} onChange={setPage}/>
    </>}
  </Card>
}
