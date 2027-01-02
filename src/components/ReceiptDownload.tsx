import { useMutation } from '@tanstack/react-query'
import { api } from '../lib/api'
import { drawInvoiceFooters, drawInvoiceHeader, invoiceCompany, downloadInvoiceBlob } from '../lib/invoiceBrand'
import { money, shortDate, titleCase } from '../lib/format'
import type { CompanyProfile } from '../types/api'
import { Button, ErrorState } from './UI'

type Receipt = {
  reference_no:string
  amount:unknown
  method:string
  status?:string|null
}

export function ReceiptDownload({receipt,date,customer,documentNo}:{
  receipt:Receipt
  date:string
  customer:string
  documentNo:string
}) {
  const download=useMutation({
    mutationFn:async()=>{
      const [{jsPDF},profile]=await Promise.all([import('jspdf'),api.get<CompanyProfile>('/company-profile')])
      const pdf=new jsPDF({unit:'mm',format:'a4',compress:true})
      await drawInvoiceHeader(pdf,{company:invoiceCompany(profile),title:receipt.method==='advance'?'CREDIT APPLIED':'PAYMENT RECEIPT',number:receipt.reference_no})
      pdf.setTextColor(23,32,51)
      pdf.setFontSize(12)
      pdf.text([shortDate(date),documentNo,customer,titleCase(receipt.method),money(receipt.amount),titleCase(receipt.status??'posted')],14,60,{maxWidth:180,lineHeightFactor:1.6})
      drawInvoiceFooters(pdf,receipt.reference_no)
      downloadInvoiceBlob(pdf.output('blob'),'Receipt_'+receipt.reference_no.replace(/[^a-z0-9_-]/gi,'_')+'.pdf')
    }
  })
  return <>
    <Button type="button" variant="secondary" size="small" loading={download.isPending} onClick={()=>download.mutate()}>
      {receipt.method==='advance'?'Allocation PDF':'Receipt PDF'}
    </Button>
    {download.error&&<ErrorState error={download.error}/>}
  </>
}
