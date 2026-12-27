import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EmployeeDailyLogDialog } from '../components/StaffWorkflow'
import { api } from '../lib/api'
import { shortDate } from '../lib/format'
import type { Employee } from '../types/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows both sides of covering shifts, including shifts worked in a later month', async () => {
  const employee = { id: 'worker', name: 'Test Worker' } as Employee
  vi.spyOn(api, 'list').mockImplementation((path, query) => {
    const month = String(query?.from_date).slice(0, 7)
    const items = path === '/attendance/days' ? [
      { work_date: month + '-02', covered: true, choice: 'absent', outcome: 'covered' },
      { work_date: month + '-03', covered: true, choice: 'absent', outcome: 'covered' },
    ] : path !== '/daily-work' ? [] : query?.by_leave_date ? [
      { work_date: '2027-01-10', leave_date: month + '-03', status: 'posted' },
    ] : [
      { work_date: month + '-08', leave_date: month + '-02', status: 'posted' },
      { work_date: month + '-09', leave_date: month + '-02', status: 'reversed' },
    ]
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  render(<QueryClientProvider client={new QueryClient()}>
    <EmployeeDailyLogDialog employee={employee} year={2026} company="ck" attendanceEnabled supervisor canViewOtPay onClose={() => {}} />
  </QueryClientProvider>)
  const month = screen.getByLabelText<HTMLInputElement>('Log month').value
  await screen.findByText('10 Jan 2027')
  const rows = screen.getAllByRole('row')
  const column = screen.getAllByRole('columnheader').indexOf(screen.getByRole('columnheader', { name: 'Covering date' }))
  const cell = (day: number) => within(rows[day]!).getAllByRole('cell')[column]!
  expect(cell(8)).toHaveTextContent('Covering for' + shortDate(month + '-02'))
  expect(cell(2)).toHaveTextContent('Covered on' + shortDate(month + '-08'))
  expect(cell(3)).toHaveTextContent('Covered on10 Jan 2027')
  expect(cell(9)).toHaveTextContent('—')
})

it('shows the applied hourly rate, recorded amount and known multiplier only with OT pay access', async () => {
  const employee = { id: 'worker', name: 'Test Worker' } as Employee
  vi.spyOn(api, 'list').mockImplementation((path, query) => {
    const month = String(query?.from_date).slice(0, 7)
    const items = path === '/attendance/days' ? [
      { work_date: month + '-01', outcome: 'present', template_policy: { special_ot: { factor: 2, basis: 'basic' } } },
      { work_date: month + '-02', outcome: 'present', template_policy: { special_ot: { factor: 1.5, basis: 'employee' } } },
    ] : path === '/daily-work' ? [
      { work_date: month + '-01', night_ot_hours: 2, ot_pay_rate: 500, ot_pay_amount: 1000 },
      { work_date: month + '-02', night_ot_hours: 1, ot_pay_rate: 375, ot_pay_amount: 375 },
      { work_date: month + '-03', night_ot_hours: 1, ot_pay_rate: 250 },
    ] : path === '/overtime' ? [
      { work_date: month + '-03', hours: 3, rate: 333.33, amount: 1000, status: 'posted' },
    ] : []
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  const client = new QueryClient()
  const log = (canViewOtPay: boolean) => <QueryClientProvider client={client}>
    <EmployeeDailyLogDialog employee={employee} year={2026} company="ck" attendanceEnabled supervisor={false}
      canViewOtPay={canViewOtPay} onClose={() => {}} />
  </QueryClientProvider>
  const { rerender } = render(log(true))
  const basic = await screen.findByRole('cell', { name: /2× Basic hourly rate/ })
  expect(basic).toHaveTextContent('500.00/h')
  expect(screen.getByRole('cell', { name: /1.5× Employee OT rate/ })).toHaveTextContent('375.00/h')
  const posted = screen.getByRole('cell', { name: /333.33\/h/ })
  expect(posted).toHaveTextContent(/3h · LKR 1,000.00/)
  expect(posted).not.toHaveTextContent('×')
  rerender(log(false))
  expect(screen.queryByRole('columnheader', { name: 'OT rate' })).toBeNull()
  expect(screen.queryByText(/500.00\/h/)).toBeNull()
})
