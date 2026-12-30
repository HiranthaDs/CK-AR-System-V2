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
  view(<SalesPage/>, ['sales.read'])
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
