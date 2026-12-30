import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { EmployeeProfileDialog } from '../components/StaffWorkflow'
import {
  MetricBar,
  WorkTimeTimeline,
  BalanceBar,
  ProgressMetric,
  PaymentProgress,
  PayrollComposition,
  OTBreakdown,
  isReconciled,
} from '../components/Metrics'
import { dailyLogTable, type LogRow } from '../lib/dailyLogPdf'
import { api } from '../lib/api'
import { shiftTimeline } from '../lib/attendance'
import type { Employee, DailyWork } from '../types/api'
import type { ProfileRights } from '../components/Employee360'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const worker = {
  id: '00000000-0000-4000-8000-000000000012',
  name: 'Fixture Staff',
  status: 'active',
  joined_date: '2022-03-01',
  employee_no: 'EX-1',
  employment_type: 'Permanent',
} as Employee
const baseRights: ProfileRights = {
  company: 'test-1',
  companyName: 'Fixture',
  year: 2026,
  payroll: false,
  attendance: false,
  work: false,
  supervisor: false,
  otPay: false,
  leave: false,
  log: vi.fn(),
  sheet: vi.fn(),
  close: vi.fn(),
}
const response = {
  entitlement: 18,
  opening: 1,
  taken: 2,
  leave_remaining: 15,
  eligible_leave: true,
  excess: 0,
  allowance: 30,
  used: 12,
  remaining: 18,
  eligible: 12,
  late: 12,
  deductible: 0,
  review: 0,
  present: 7,
  absent: 1,
  covered: 1,
  leave: 0,
  missing: 2,
  ot_pending: 1,
  days: [],
  leave_events: [],
}
const page = (items: unknown[]) => ({ items, page: 1, total: items.length, pages: 1, page_size: 100 })
function mount(rights: ProfileRights) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <EmployeeProfileDialog
        employee={worker}
        rights={rights}
        companyName={rights.companyName}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  )
  return userEvent.setup()
}
it('never requests or renders restricted tabs, rates, profile exports data or absence mutations for a reader', async () => {
  const list = vi.spyOn(api, 'list').mockResolvedValue(page([]))
  const get = vi.spyOn(api, 'get').mockResolvedValue({})
  const user = mount(baseRights)
  expect(screen.queryByRole('button', { name: 'Issue advance' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Prepare payroll' })).toBeNull()
  for (const name of ['Payroll', 'Advances', 'Add Leave', 'Work & OT', 'Attendance', 'Edit Profile'])
    expect(screen.queryByRole('button', { name })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Personal Details' }))
  expect(screen.queryByText('Payroll identifiers')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Employment History' }))
  expect(list).not.toHaveBeenCalled()
  expect(get).not.toHaveBeenCalled()
})
it('loads attendance from the chosen company worker, blocks existing dates, and never calls the posting API prematurely', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    ...response,
    days: [{ choice: 'present', date: '2026-01-05', outcome: 'present' }],
  })
  const save = vi.spyOn(api, 'post').mockResolvedValue({})
  const list = vi.spyOn(api, 'list').mockResolvedValue(page([]))
  const user = mount({ ...baseRights, attendance: true, leave: true })
  expect(await screen.findByText('Late allowance')).toBeVisible()
  expect(list).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Add Leave' }))
  const input = await screen.findByLabelText(/Leave date/)
  await user.clear(input)
  await user.type(input, '2026-01-05')
  expect(await screen.findByRole('alert')).toHaveTextContent('Recorded present')
  expect(screen.getByRole('button', { name: 'Record absence' })).toBeDisabled()
  expect(save).not.toHaveBeenCalled()
})
it('opens posted snapshots and leaves reversals visible without issuing them', async () => {
  const list = vi.spyOn(api, 'list').mockImplementation((path, params) => {
    const rows =
      path === '/payroll' && !params?.salary_month
        ? [
            {
              id: 'A',
              reference_no: 'PS-3',
              employee_id: worker.id,
              salary_month: '2025-04',
              payroll_date: '2025-04-30',
              status: 'posted',
              payment_status: 'partial',
              gross_pay: 600,
              net_pay: 500,
              deductions_total: 100,
              paid_amount: 250,
              balance_due: 250,
              payroll_details: [
                { id: 'earn', description: 'Historical shift bonus', line_kind: 'earning', amount: 100 },
              ],
              payroll_payments: [
                {
                  id: 'pay',
                  payment_date: '2025-04-30',
                  reference_no: 'RECEIPT-7',
                  amount: 250,
                  status: 'posted',
                },
              ],
            },
            {
              id: 'B',
              reference_no: 'PS-2',
              employee_id: worker.id,
              status: 'reversed',
              salary_month: '2025-04',
              payroll_date: '2025-04-29',
              payroll_details: [],
              payroll_payments: [],
            },
          ]
        : []
    return Promise.resolve(page(rows))
  })
  const sheet = vi.fn()
  const user = mount({ ...baseRights, payroll: true, sheet })
  await user.click(screen.getByRole('button', { name: 'Payroll' }))
  expect(await screen.findByText(/Partially paid/)).toBeVisible()
  expect(screen.getByText(/Historical shift bonus/)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Paysheet PS-3' }))
  await user.click(screen.getByText('Payment history'))
  expect(await screen.findByText(/RECEIPT-7/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Paysheet PS-3' }))
  await user.click(screen.getByText('View paysheet'))
  expect(sheet).toHaveBeenCalledWith(expect.objectContaining({ id: 'A', salary_month: '2025-04', net_pay: 500 }))
  expect(list).toHaveBeenCalledWith(
    '/payroll',
    expect.objectContaining({ employee_id: worker.id, page: 1 }),
    expect.any(AbortSignal),
  )
})
it('does not treat a covered leave as another day or expose salary columns in export', () => {
  const days = Array.from({ length: 31 }, (_, i) => ({
    date: '2026-12-' + String(i + 1).padStart(2, '0'),
    status: 'No record',
    work: undefined,
    attendance: null,
    times: '',
    notes: '',
    advances: [],
    otHours: 0,
    approvedPay: 1200,
    absent: false,
  })) as LogRow[]
  const absent = days[21]!,
    other = days[22]!
  other.work = { leave_date: absent.date, status: 'posted' } as DailyWork
  const report = dailyLogTable({
    employee: worker,
    company: 'Test',
    rows: days,
    month: '2026-12',
    coveredOn: new Map([[absent.date, '2027-01-03']]),
    pay: false,
    advances: false,
  })
  expect(report.body[21]?.[1]).toMatch(/Absent.*Covered.*2027-01-03/s)
  expect(report.body[22]?.[1]).toMatch(/Present.*Covering Day.*2026-12-22/s)
  expect(JSON.stringify(report)).not.toContain('1200.00')
})
it('respects balances, negative corrections, incomplete, zero, reversed and restricted records', () => {
  const { container, rerender } = render(
    <BalanceBar label="Late" used={12} remaining={18} entitlement={30} unit="min" />,
  )
  const widths = () =>
    [...container.querySelectorAll<HTMLElement>('.metric-track span')].map((el) => el.style.width)
  expect(widths()).toEqual(['40%', '60%'])
  rerender(<PaymentProgress net={100} paid={25} due={75} />)
  expect(widths()).toEqual(['25%', '75%'])
  rerender(<PaymentProgress net={100} paid={25} due={60} />)
  expect(widths()).toEqual([])
  expect(screen.getByText(/do not reconcile/)).toBeVisible()
  rerender(<PaymentProgress net={100} paid={100} due={0} reversed />)
  expect(screen.getByRole('status')).toHaveTextContent('Reversed')
  rerender(<BalanceBar label="Leave" entitlement={0} used={0} remaining={0} unit="days" />)
  expect(widths()).toEqual([])
  rerender(<BalanceBar label="Leave" entitlement={10} used={null} remaining={5} unit="days" />)
  expect(screen.getByText(/Incomplete data/)).toBeVisible()
  rerender(
    <MetricBar
      label="Private"
      total={200000}
      segments={[{ tone: 'regular', label: 'Wage', value: 200000 }]}
      restricted
    />,
  )
  expect(container).toBeEmptyDOMElement()
  rerender(<OTBreakdown automatic={120} manual={-20} final={100} />)
  expect(container).toHaveTextContent('Manual -20 min')
  rerender(<ProgressMetric label="Chips" actual={130} target={100} unit="kg" />)
  expect(container).toHaveTextContent('130%')
  expect(container).toHaveTextContent('130 kg')
})
it('separates clock windows from paid time across midnight and manual OT changes', () => {
  const { rerender } = render(
    <WorkTimeTimeline
      timeline={shiftTimeline('06:00', '22:00', '08:00', '17:00')}
      regular={480}
      automatic={420}
      manual={0}
      final={420}
    />,
  )
  const hours = screen.getByRole('figure', { name: 'Elapsed work' })
  expect(within(hours).getByText('8 h')).toBeVisible()
  expect(within(hours).getByText('7 h')).toBeVisible()
  expect(within(hours).getByText('1 h')).toBeVisible()
  rerender(
    <WorkTimeTimeline
      timeline={shiftTimeline('21:45', '06:30', '22:00', '06:00')}
      regular={420}
      automatic={45}
      manual={-5}
      final={40}
    />,
  )
  expect(screen.queryByRole('figure', { name: 'Elapsed work' })).toBeNull()
  expect(screen.getByText(/06:30.*1d/)).toBeInTheDocument()
})
it('rejects missing or inconsistent verification and does not include employer costs in take-home pay', () => {
  const totals = { gross: 2350, deductions: 25, net: 2325, contributions: 50 }
  expect(isReconciled(totals)).toBe(true)
  expect(isReconciled({ ...totals, net: 2399 })).toBe(false)
  expect(isReconciled({ ...totals, net: NaN })).toBe(false)
  expect(isReconciled(undefined)).toBe(false)
  const { container } = render(<PayrollComposition {...totals} />)
  expect(container.querySelectorAll('.metric-track span')).toHaveLength(2)
})

it('prefills the current employee and chosen payroll month without posting', async () => {
  vi.spyOn(api, 'list').mockResolvedValue(page([]))
  vi.spyOn(api, 'get').mockResolvedValue({})
  const advance = vi.fn()
  const preparePayroll = vi.fn()
  const user = mount({ ...baseRights, payroll: true, advance, preparePayroll })
  const month = screen.getByLabelText<HTMLInputElement>('Month')
  await user.click(screen.getByRole('button',{name:'Issue advance'}))
  expect(advance).toHaveBeenCalledWith(worker)
  await user.click(screen.getByRole('button',{name:'Prepare payroll'}))
  expect(preparePayroll).toHaveBeenCalledWith(worker, month.value)
})
