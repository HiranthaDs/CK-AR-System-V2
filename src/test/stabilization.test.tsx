import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ProductCards } from '../components/ProductSetup'
import { AttendanceApprovals } from '../components/attendance/AttendanceOperations'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import { fetchStaffRows } from '../lib/staffRows'
import { dailyLogTable, type LogRow } from '../lib/dailyLogPdf'
import type { Employee, InventoryItem } from '../types/api'

afterEach(()=>{cleanup(); vi.restoreAllMocks()})

it('keeps product callbacks, inactive state and keyboard focus in one menu',async()=>{
  const user=userEvent.setup()
  const item={name:'Bucket',id:'product',is_active:true} as InventoryItem
  const callbacks={onEdit:vi.fn(),onProduce:vi.fn(),onDelete:vi.fn()}
  const {rerender}=render(<ProductCards products={[item]} {...callbacks} />)
  const trigger=screen.getByRole('button',{name:'Actions for Bucket'})
  expect(screen.queryByText('Reverse')).toBeNull()
  await user.click(trigger)
  expect(screen.getByText('View Details').closest('button')).toHaveFocus()
  await user.keyboard('{ArrowDown}{Escape}')
  expect(trigger).toHaveFocus()
  for (const [name,callback] of Object.entries(callbacks)) {
    await user.click(trigger)
    await user.click(screen.getByText(name==='onDelete'?'Reverse':name.slice(2)))
    expect(callback).toHaveBeenCalledWith(item)
  }
  rerender(<ProductCards products={[{...item,is_active:false}]} {...callbacks} />)
  await user.click(trigger)
  expect(screen.getByText('Produce').closest('button')).toBeDisabled()
  rerender(<ProductCards canWrite={false} products={[item]} {...callbacks} />)
  expect(screen.queryByText('Reverse')).toBeNull()
  expect(screen.queryByText('Edit')).toBeNull()
})

it('opens the adjustment callback and the separate approval dialog',async()=>{
  const user=userEvent.setup()
  const row={id:'row',employee_name:'Staff',work_date:'2026-12-23',ot_minutes:420,ot_pending:true,outcome:'present'}
  vi.spyOn(api,'list').mockResolvedValue({items:[row],page:1,pages:1,total:1,page_size:25})
  const onEdit=vi.fn()
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <AttendanceApprovals company="ck" year={2026} supervisor canWrite onEdit={onEdit}/>
  </ToastProvider></QueryClientProvider>)
  await user.click(await screen.findByText('Adjust OT'))
  expect(onEdit).toHaveBeenCalledWith(row)
  await user.click(screen.getByText('Review'))
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
  expect(onEdit).toHaveBeenCalledTimes(1)
})

it('reads the last report page and refuses partial results',async()=>{
  const list=vi.spyOn(api,'list').mockImplementation((_,q)=>Promise.resolve({
    page:Number(q?.page),pages:2,total:2,page_size:1,items:[q?.page],
  }))
  const load=()=>fetchStaffRows('/daily-work',{},new AbortController().signal,true)
  expect(await load()).toEqual([1,2])
  list.mockResolvedValueOnce({page:1,pages:1,total:2,page_size:100,items:[1]})
  await expect(load()).rejects.toThrow(/Records changed/)
})

it('reports every leap-month date, preserves notes and excludes restricted amounts',()=>{
  const rows=Array.from({length:29},(_,i)=>({date:'2028-02-'+String(i+1).padStart(2,'0'),status:'No record',
    times:'',notes:'Note '.repeat(400),otHours:0,approvedPay:9876,advances:[{amount:1234}]})) as LogRow[]
  const input={company:'AR',employee:{} as Employee,month:'2028-02',rows,coveredOn:new Map(),pay:false,advances:false}
  const table=dailyLogTable(input)
  expect(table.body).toHaveLength(29)
  expect(table.body.at(-1)?.at(-1)).toBe(rows[28]?.notes)
  expect(JSON.stringify(table)).not.toMatch(/9876|1234|Advances|Deductions/)
  expect(()=>dailyLogTable({...input,rows:rows.slice(1)})).toThrow(/Incomplete/)
})
