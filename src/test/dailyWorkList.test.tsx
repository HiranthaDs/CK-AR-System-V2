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
  render(<DailyWorkList query={query} page={1} setPage={vi.fn()} canWrite supervisor={false}
    onAdd={vi.fn()} onEdit={onEdit} onReverse={vi.fn()} />)
  return onEdit
}

it('opens the selected day for the same employee and closes details before correction', async () => {
  const user = userEvent.setup()
  const second = { ...work, id: 'work-2', work_date: '2026-12-02', activity: 'Sorting' }
  const onEdit = mount([work, second])
  expect(screen.queryByText('Sorting')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /Nimal on 02 Dec/ }))
  expect(screen.getByRole('dialog')).toHaveTextContent('Sorting')
  await user.click(screen.getByRole('button', { name: 'Correct' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(onEdit).toHaveBeenCalledWith(second)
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
