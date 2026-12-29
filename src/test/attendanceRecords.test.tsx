import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AttendanceRecords } from '../components/attendance/AttendanceRecords'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import { describeRecord, recordRange } from '../lib/attendanceRecords'
import type { AttendanceDay, AttendanceHistoryEntry } from '../types/api'

const base: AttendanceHistoryEntry = {
  id: 'row',
  employee_id: 'staff',
  employee_name: 'Nimal Silva',
  work_date: '2026-12-24',
  in_time: '20:00',
  out_time: '04:25',
  is_absent: false,
  is_late: false,
  attendance: null,
}
const day = {
  id: 'day',
  employee_id: 'staff',
  employee_name: 'Nimal Silva',
  work_date: base.work_date,
  choice: 'present',
  outcome: 'present',
  ot_minutes: 25,
  ot_pending: true,
  updated_at: '2026-12-25T04:26:00+05:30',
} as AttendanceDay

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.restoreAllMocks()
})

function mount(rows: AttendanceHistoryEntry[], supervisor = true) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-24T14:00:00Z'))
  vi.spyOn(api, 'get').mockResolvedValue({ ready: true })
  vi.spyOn(api, 'list').mockImplementation((path, query) => {
    const items =
      path === '/employees'
        ? [{ id: 'staff', name: 'Nimal Silva', employee_no: 'CK-512', status: 'active' }]
        : path === '/attendance/history'
          ? rows.slice(Number(query?.page) - 1, Number(query?.page))
          : []
    return Promise.resolve({
      items,
      page: Number(query?.page ?? 1),
      page_size: 1,
      total: path === '/attendance/history' ? rows.length : items.length,
      pages: path === '/attendance/history' ? rows.length : 1,
    })
  })
  const onCreate = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <AttendanceRecords
          company="ck"
          year={Number(new Intl.DateTimeFormat('en', { timeZone: 'Asia/Colombo', year: 'numeric' }).format(new Date()))}
          canWrite
          enabled
          supervisor={supervisor}
          onEdit={vi.fn()}
          onCreate={onCreate}
        />
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), onCreate }
}

describe('attendance records', () => {
  it('calculates overnight elapsed time and calendar shortcuts', () => {
    expect(describeRecord(base)).toMatchObject({ hours: '8h 25m', outDate: '2026-12-25' })
    expect(recordRange('This week', base.work_date)).toEqual(['2026-12-21', '2026-12-24'])
    expect(recordRange('Yesterday', '2026-03-01')).toEqual(['2026-02-28', '2026-02-28'])
    expect(recordRange('This month', '2024-02-08')).toEqual(['2024-02-01', '2024-02-29'])
  })
  it('keeps active shifts and paid leave separate from issues and absences', () => {
    expect(describeRecord({ ...base, out_time: null, fingerprint_status: 'waiting_out' }).matches).toMatchObject({
      working: true,
      pending: false,
    })
    expect(
      describeRecord({
        ...base,
        is_absent: true,
        attendance: { ...day, choice: 'absent', outcome: 'paid_leave', ot_pending: false },
      }).matches,
    ).toMatchObject({ present: false, absent: false, leave: true })
  })
  it('finds a missing checkout on the second API page by employee number and leaves OUT empty', async () => {
    const { user, onCreate } = mount([
      { ...base, id: 'other', employee_id: 'other', employee_name: 'Other worker' },
      { ...base, out_time: null, fingerprint_status: 'missing_out' },
    ])
    await user.click(await screen.findByRole('button', { name: 'Need review 1' }))
    await user.type(screen.getByRole('searchbox'), 'ck-512')
    expect(screen.queryByText('Other worker')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add OUT' }))
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ employeeId: 'staff', inTime: '20:00', outTime: '' }))
  })
  it('keeps payroll-locked records out of approvals and opens read-only details', async () => {
    const { user } = mount([{ ...base, attendance: { ...day, claimed_payroll_id: 'pay' } }])
    await user.click(await screen.findByRole('button', { name: 'Nimal Silva' }))
    const panel = within(screen.getByRole('complementary', { name: 'Attendance details' }))
    expect(panel.getByText('Locked by payroll')).toBeInTheDocument()
    expect(panel.queryByText(/NaN/)).not.toBeInTheDocument()
    expect(panel.queryByText('Edit')).not.toBeInTheDocument()
    expect(panel.queryByText('Review OT')).not.toBeInTheDocument()
  })
  it('switches attendance details without changing the bulk selection', async () => {
    const { user } = mount([base, { ...base, id: 'other', employee_id: 'other', employee_name: 'Other worker' }])
    const first = await screen.findByRole('button', { name: 'Nimal Silva' })
    const checked = screen.getByRole('checkbox', { name: /Select Nimal/ })
    await user.click(checked)
    await user.click(first)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary')).toHaveTextContent('Nimal Silva')
    const other = screen.getByRole('button', { name: 'Other worker' })
    await user.click(other)
    expect(screen.getByRole('complementary')).toHaveTextContent('Other worker')
    expect(other).toHaveAttribute('aria-expanded', 'true')
    expect(first).toHaveAttribute('aria-expanded', 'false')
    expect(checked).toBeChecked()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
    expect(other).toHaveFocus()
    expect(checked).toBeChecked()
  })
  it('requires a reason and sends the reviewed version for selected overtime', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { user } = mount([{ ...base, attendance: day }])
    await user.click(await screen.findByRole('checkbox', { name: 'Select page' }))
    await user.click(screen.getByRole('button', { name: 'Review OT (1)' }))
    const approve = screen.getByRole('button', { name: 'Approve selected' })
    expect(approve).toBeDisabled()
    await user.type(screen.getByLabelText('Decision reason'), 'Verified')
    await user.click(approve)
    expect(post).toHaveBeenCalledWith('/attendance/days/day/review', {
      ot_approved: true,
      expected_updated_at: day.updated_at,
      reason: 'Verified',
    })
  })
  it('detects a finished unrecorded shift without posting an absence, then removes it on a late scan', async () => {
    const rows: AttendanceHistoryEntry[] = []
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { user } = mount(rows)
    expect(await screen.findByText('Absent · Pending approval')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Absent 0' })).toBeInTheDocument()
    rows.push(base)
    await user.click(screen.getByRole('button', { name: 'Refresh' }))
    await screen.findByText('8h 25m')
    expect(screen.queryByText('Absent · Pending approval')).not.toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
  })
  it('asks the supervisor to verify the selected employee before recording a detected absence', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { user } = mount([])
    await user.click(await screen.findByRole('button', { name: 'Review absence' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(/Nimal Silva/)).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
    await user.click(dialog.getByRole('button', { name: 'Confirm reported absence' }))
    expect(post).toHaveBeenCalledWith('/attendance/bulk-absence', {
      employee_ids: ['staff'],
      work_date: '2026-12-24',
      attendance_choice: 'absent',
      absence_notice: true,
    })
  })
  it('confirms the date and employee before a bulk absence', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { user } = mount([])
    await user.click(await screen.findByRole('button', { name: 'Bulk absence' }))
    await user.selectOptions(screen.getByLabelText('Was the absence reported?'), 'yes')
    await user.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: /Nimal Silva/ }))
    await user.click(screen.getByRole('button', { name: /Review 1 employees/ }))
    expect(post).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirm changes' }))
    expect(post).toHaveBeenCalledWith(
      '/attendance/bulk-absence',
      expect.objectContaining({ employee_ids: ['staff'], attendance_choice: 'absent', absence_notice: true }),
    )
  })
  it('confirms shift assignment and excludes saved attendance', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const { user } = mount([{ ...base, fingerprint_status: 'shift_required', in_time: null, out_time: null }])
    await user.click(await screen.findByRole('button', { name: 'Set shift' }))
    await user.selectOptions(screen.getByLabelText('Scheduled shift'), 'night')
    await user.click(screen.getByRole('button', { name: /Review 1 employees/ }))
    expect(post).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Confirm changes' }))
    expect(post).toHaveBeenCalledWith(
      '/attendance/roster',
      expect.objectContaining({ employee_id: 'staff', scheduled_shift: 'night' }),
    )
  })
  it('does not expose supervisor actions to other staff', async () => {
    mount([{ ...base, attendance: day }], false)
    await screen.findByRole('button', { name: 'Nimal Silva' })
    expect(screen.queryByRole('button', { name: 'Review OT' })).not.toBeInTheDocument()
    expect(screen.queryByText('Assign shifts')).not.toBeInTheDocument()
  })
})
