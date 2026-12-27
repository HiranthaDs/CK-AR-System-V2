import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { UseQueryResult } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { DailyWorkList } from '../components/attendance/DailyWorkList'
import type { DailyWork, Page } from '../types/api'

afterEach(cleanup)

const work: DailyWork = {
  id: 'work-1', employee_id: 'employee', employee_name: 'Nimal', work_date: '2026-12-01',
  reference_no: 'DW-01', status: 'posted', activity: 'Packing', target_hours: 8,
  hourly_target: 100, daily_target: 800, target_percent: 75, target_amount: 600,
}

function mount(items: DailyWork[]) {
  const query = { data: { items, pages: 1, total: items.length } } as UseQueryResult<Page<DailyWork>, Error>
  const onEdit = vi.fn()
  render(<DailyWorkList query={query} page={1} setPage={vi.fn()} canWrite canViewOtPay supervisor={false}
    onAdd={vi.fn()} onEdit={onEdit} onReverse={vi.fn()} />)
  return onEdit
}

it('opens the selected day for the same employee and closes details before correction', async () => {
  const user = userEvent.setup()
  const second = { ...work, id: 'work-2', work_date: '2026-12-02', activity: 'Sorting', night_ot_hours: 2, ot_pay_amount: 700, extra_allowance: 50 }
  const onEdit = mount([work, second])
  expect(screen.queryByText('Sorting')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /Nimal on 02 Dec/ }))
  expect(screen.getByRole('complementary')).toHaveTextContent('Sorting')
  expect(screen.getByRole('complementary')).toHaveTextContent(/1,550.00/)
  await user.click(screen.getByRole('button', { name: 'Correct' }))
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  expect(onEdit).toHaveBeenCalledWith(second)
})

it('keeps the table interactive while switching employees in the details panel', async () => {
  const user = userEvent.setup()
  mount([work, { ...work, id: 'work-2', employee_name: 'Kamal', employee_id: 'other', activity: 'Sorting' }])
  const first = screen.getByRole('button', { name: /Nimal/ })
  const second = screen.getByRole('button', { name: /Kamal/ })
  await user.click(first)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('complementary')).toHaveTextContent('Packing')
  await user.click(second)
  expect(first).toHaveAttribute('aria-expanded', 'false')
  expect(second).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('complementary')).toHaveTextContent('Sorting')
  expect(screen.queryByText('Packing')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Close details' }))
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
  expect(second).toHaveFocus()
})

it.each([{ claimed_payroll_id: 'pay' }, { attendance_day_id: 'day' }, { status: 'reversed' }])(
  'keeps locked work readable without allowing changes for %o', async fields => {
    const user = userEvent.setup()
    mount([{ ...work, ...fields }])
    const employee = screen.getByRole('button', { name: /Nimal/ })
    await user.click(employee)
    expect(screen.getByRole('button', { name: 'Correct' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Reverse' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(employee).toHaveFocus()
  },
)
