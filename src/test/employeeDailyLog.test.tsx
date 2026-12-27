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
    <EmployeeDailyLogDialog employee={employee} year={2026} company="ck" attendanceEnabled supervisor onClose={() => {}} />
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
