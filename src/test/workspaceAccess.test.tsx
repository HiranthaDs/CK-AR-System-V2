import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import { AccountingPage } from '../pages/AccountingPage'
import { SalesPage } from '../pages/SalesPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function view(page: React.ReactNode, permissions: string[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const context = { year: 2026, me: { active_company_id:'company', permission_codes: permissions } }
  render(<QueryClientProvider client={client}>
    <ToastProvider>
      <MemoryRouter>
        <Routes>
          <Route element={<Outlet context={context}/>}>
            <Route index element={page}/>
          </Route>
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  </QueryClientProvider>)
  return userEvent.setup()
}

it('shows page-scoped sales totals and excludes write and report controls for invoice readers', async () => {
  vi.spyOn(api,'get').mockResolvedValue({})
  vi.spyOn(api,'list').mockResolvedValue({
    items: [
      {id:'one',invoice_no:'D-1',total_amount:50,status:'posted'},
      {id:'two',invoice_no:'D-2',total_amount:100,status:'reversed'},
    ], page:2,pages:2,total:32,page_size:30,
  })
  const user=view(<SalesPage/>, ['sales.read'])
  await user.click(screen.getByRole('tab',{name:'Invoices'}))
  expect(await screen.findByText('Matching invoices')).toBeInTheDocument()
  const cards = screen.getAllByText('This page')
  expect(cards).toHaveLength(3)
  expect(cards[0]?.parentElement).toHaveTextContent('50.00')
  expect(cards[0]?.parentElement).not.toHaveTextContent('150.00')
  expect(screen.queryByText('New invoice')).toBeNull()
  expect(screen.queryByText('New quotation')).toBeNull()
  expect(screen.queryByRole('tab',{name:'Sales report'})).toBeNull()
})

it('keeps report readers out of ledger and account requests', async () => {
  const list = vi.spyOn(api,'list')
  vi.spyOn(api,'get').mockResolvedValue({})
  view(<AccountingPage/>, ['reports.read'])
  expect(await screen.findByRole('tab',{name:'Statements',selected:true})).toBeInTheDocument()
  expect(screen.getAllByRole('tab')).toHaveLength(1)
  expect(list).not.toHaveBeenCalled()
})

it('filters balances without changing the trial balance or showing manual posting controls to a reader', async () => {
  vi.spyOn(api,'list').mockResolvedValue({items:[
    { account_name:'Bank',account_code:'100',category:'asset',debit_total:50,balance:50 },
    { account_name:'Loan',account_code:'200',category:'liability',credit_total:50,balance:50 },
  ],page:1,pages:1,total:2,page_size:100})
  const user = view(<AccountingPage/>, ['finance.read'])
  await user.click(await screen.findByRole('button',{name:'View Assets details'}))
  expect(screen.getByText('Bank')).toBeInTheDocument()
  expect(screen.queryByText('Loan')).toBeNull()
  expect(screen.getByText('Trial balance · all accounts')).toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Reset filters'}))
  expect(screen.getByText('Loan')).toBeInTheDocument()
  expect(screen.queryByRole('tab',{name:'Quick entry'})).toBeNull()
  await user.click(screen.getByRole('tab',{name:'Journals'}))
  expect(screen.queryByText('New journal')).toBeNull()
})

it('limits a direct sale to ready stock and resets the payment when switching to credit', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({})
  const id = '00000000-0000-4000-8000-000000000010'
  vi.spyOn(api, 'list').mockImplementation(path => {
    const items = path === '/order-products' ? [{ id, verified: true, ready: 3 }]
      : path === '/inventory/finished'
        ? [{ item_id: id, item_name: 'Sample clips', selling_price: 20, quantity_on_hand: 50, unit: 'pcs' }]
        : []
    return Promise.resolve({ items, page: 1, pages: 1, total: items.length, page_size: 100 })
  })
  const user = view(<SalesPage/>, ['sales.read', 'sales.write'])
  await user.click(await screen.findByText('New invoice'))
  await user.click(await screen.findByText('Direct sale'))
  await user.click(screen.getByRole('combobox', {name: 'Item 1'}))
  await user.click(await screen.findByRole('option', {name: /Sample clips.*3 pcs available/}))
  const qty = screen.getByRole('spinbutton', {name: /Quantity/})
  await user.clear(qty)
  await user.type(qty, '4')
  expect(screen.getByText('Save invoice')).toBeDisabled()
  await user.clear(qty)
  await user.type(qty, '3')
  expect(screen.getByText('Save invoice')).toBeEnabled()
  const method = screen.getByRole('combobox', {name: /Initial payment method/})
  await user.selectOptions(method, 'cash')
  await user.click(screen.getByText('Pay in full'))
  const paid = screen.getByRole('spinbutton', {name: /Initial amount paid/})
  expect(paid).toHaveValue(60)
  await user.selectOptions(method, 'credit')
  expect(paid).toHaveValue(0)
})

it('filters the order cards on the server and shows delivery progress independently of payment',async()=>{
  const list=vi.spyOn(api,'list').mockImplementation(path=>Promise.resolve({
    items:path==='/customer-orders'?[{id:'a',order_no:'0007',ordered:10,delivered:4,customer_name:'Sample',
      stage:'partial',status:'in_progress',source:'staff',total_amount:30,created_at:'2026-12-01'}]:[],
    page:1,pages:1,total:1,page_size:30,
  }))
  const get = vi.spyOn(api,'get').mockImplementation(path => Promise.resolve(path === '/order-position' ? {
    counts: { all: 4, partial: 1 }, active: 3, outstanding: 200, advances: 50, pendingCheques: 25,
    dues: [{ order_id: 'a', balance_due: 12, paid_amount: 18 }], funds: [], coverage: [],
  } : {}))
  const user=view(<SalesPage/>,['sales.read'])
  await user.click(await screen.findByRole('tab',{name:'Customer orders'}))
  await user.click(await screen.findByRole('tab',{name:/^Partially delivered/}))
  expect(await screen.findByText('4 of 10 units delivered')).toBeVisible()
  expect(await screen.findByText('Partially paid')).toBeVisible()
  expect(get).toHaveBeenCalledWith('/order-position', expect.objectContaining({order_id:['a']}), expect.any(AbortSignal))
  expect(list.mock.calls.filter(([path]) => path === '/order-stages')).toHaveLength(0)
  expect(list).toHaveBeenCalledWith('/customer-orders',expect.objectContaining({stage:'partial',page:1}),expect.anything())
  const period = screen.getByRole('combobox', { name: 'Order period' })
  expect(period).toHaveValue('all')
  const orderCalls = () => list.mock.calls.filter(([path]) => path === '/customer-orders')
  expect(orderCalls().at(-1)?.[1]).not.toHaveProperty('from_date')
  await user.selectOptions(period, 'year')
  expect(orderCalls().at(-1)?.[1]).toMatchObject({
    stage: 'partial', page: 1, from_date: '2026-01-01', to_date: '2026-12-31',
  })
  await user.selectOptions(period, 'all')
  await user.click(screen.getByText('View order →'))
  expect(await screen.findByRole('heading',{name:/Order Profile/})).toBeVisible()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText('View order →')).toBeNull()
  expect(screen.queryByText('Update status')).toBeNull()
})
