import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { AttendanceWorkspace } from '../components/AttendanceWorkspace'
import { AppShell } from '../layout/AppShell'
import { api, ApiError, getActiveCompanyId, setActiveCompanyId } from '../lib/api'
import { EmployeesPage } from '../pages/EmployeesPage'

vi.mock('../auth/AuthProvider', () => ({
  useAuth: () => ({
    session: { user: { id: 'authenticated-user' } },
    signOut: vi.fn(),
  }),
}))

afterEach(() => {
  cleanup()
  setActiveCompanyId(null)
  vi.restoreAllMocks()
})

describe('permission-scoped workspace access', () => {
  it('shows only pages granted by the selected company permissions', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      user_id: 'authenticated-user',
      email: 'viewer@example.com',
      display_name: 'Authenticated User',
      is_active: true,
      active_company_id: '00000000-0000-4000-8000-000000000001',
      active_company_code: 'CK',
      active_company_name: 'CK Plastics',
      is_super_admin: false,
      role_codes: ['operations'],
      permission_codes: ['dashboard.read', 'production.read', 'production.write', 'inventory.read', 'inventory.write'],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ck/dashboard']}>
          <ToastProvider>
            <Routes>
              <Route path="/:companyCode" element={<AppShell />}>
                <Route path="dashboard" element={<div>Dashboard content</div>} />
              </Route>
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Dashboard content')).toBeInTheDocument()
    for (const label of ['Overview', 'Production', 'Inventory', 'Account & security']) {
      expect(screen.getAllByRole('link', { name: label }).length).toBeGreaterThan(0)
    }
    for (const label of ['Sales', 'Staff & payroll', 'Accounting', 'Settings']) {
      expect(screen.queryByRole('link', { name: label })).not.toBeInTheDocument()
    }
    expect(screen.getByText('operations')).toBeInTheDocument()
    await waitFor(() => expect(getActiveCompanyId()).toBe('00000000-0000-4000-8000-000000000001'))
    expect(api.get).toHaveBeenCalledWith('/me', undefined, expect.any(AbortSignal))
    expect(screen.queryByRole('status', { name: 'Fingerprint machine connection' })).not.toBeInTheDocument()
    expect(api.get).not.toHaveBeenCalledWith('/attendance/monitor', undefined, expect.any(AbortSignal))
  })

  it('shows live fingerprint machine status in the topbar for a group administrator', async () => {
    let report = { device: 'terminal', reported: new Date().toISOString(), health: { lastTraffic: new Date().toISOString() } }
    const get = vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(path === '/attendance/monitor' ? [report] : {
      user_id: 'authenticated-user',
      active_company_id: '00000000-0000-4000-8000-000000000001',
      active_company_code: 'CK',
      active_company_name: 'CK Plastics',
      is_super_admin: true,
      role_codes: [],
      permission_codes: ['system.admin'],
    }))
    vi.spyOn(api, 'list').mockResolvedValue({ items: [], total: 0, page: 1, page_size: 5, pages: 0 })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ck/dashboard']}>
          <ToastProvider>
            <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="dashboard" element={<div>Dashboard content</div>} /></Route></Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const indicator = await screen.findByRole('status', { name: 'Fingerprint machine connection' })
    await waitFor(() => expect(indicator).toHaveTextContent('Fingerprint connected'))
    expect(indicator.closest('.topbar')).toBeInTheDocument()
    expect(within(indicator).getByText('Fingerprint connected')).toHaveClass('badge--success')
    expect(get).toHaveBeenCalledWith('/attendance/monitor', undefined, expect.any(AbortSignal))

    report = { ...report, health: { lastTraffic: new Date(Date.now() - 100_000).toISOString() } }
    await queryClient.invalidateQueries({ queryKey: ['attendance-monitor'] })
    await waitFor(() => expect(within(indicator).getByText('Fingerprint offline')).toHaveClass('badge--danger'))
    expect(indicator).toHaveAttribute('title', 'terminal · Machine not responding')
  })

  it('keeps staff workflows available before the attendance migration is applied', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({
      user_id: 'authenticated-user',
      email: 'staff@example.com',
      display_name: 'Staff User',
      is_active: true,
      active_company_id: '00000000-0000-4000-8000-000000000001',
      active_company_code: 'CK',
      active_company_name: 'CK Plastics',
      is_super_admin: false,
      role_codes: ['payroll'],
      permission_codes: ['employees.read', 'employees.write', 'payroll.read'],
    })
    const list = vi.spyOn(api, 'list').mockImplementation((path) => {
      if (path === '/attendance/settings') {
        return Promise.reject(new ApiError('The Supabase ERP schema update is not deployed.', 503, { code: 'supabase_schema_unavailable' }))
      }
      return Promise.resolve({ items: [], page: 1, page_size: 25, pages: 0, total: 0 })
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ck/employees']}>
          <ToastProvider>
            <Routes>
              <Route path="/:companyCode" element={<AppShell />}>
                <Route path="employees" element={<EmployeesPage />} />
              </Route>
            </Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Employee master')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Daily Work' }))
    await waitFor(() => expect(list.mock.calls.some(([path]) => path === '/daily-work')).toBe(true))
    await user.click(screen.getByRole('tab', { name: 'Attendance' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The Supabase ERP schema update is not deployed.')
    expect(screen.queryByRole('button', { name: 'Setup' })).not.toBeInTheDocument()
    expect(list.mock.calls.some(([path]) => path === '/attendance/fingerprint/settings')).toBe(false)
  })

  it('shows an on-time Daily Work record in All attendance even without a payroll attendance decision', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'list').mockResolvedValue({
      items: [{
        id: 'daily-work-1', employee_name: 'On-time Employee', work_date: '2026-12-14',
        in_time: '08:25:00', out_time: '17:30:00', is_absent: false, is_late: false, attendance: null,
      }],
      page: 1, page_size: 25, total: 1, pages: 1,
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    render(
      <QueryClientProvider client={queryClient}>
        <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
          settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
      </QueryClientProvider>,
    )

    const row = await screen.findByRole('row', { name: /On-time Employee/ })
    expect(within(row).getByText('Present')).toBeInTheDocument()
    expect(within(row).getByText('08:25 / 17:30')).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Review' })).not.toBeInTheDocument()
    expect(list).toHaveBeenCalledWith('/attendance/history', expect.objectContaining({ kind: 'all' }), expect.any(AbortSignal))

    await user.selectOptions(screen.getByRole('combobox', { name: 'Show entries' }), 'present')
    await waitFor(() => expect(list).toHaveBeenCalledWith('/attendance/history', expect.objectContaining({ kind: 'present' }), expect.any(AbortSignal)))
  })

  it('prefills Daily Work from a suggested pair without manually selecting scans', async () => {
    const user = userEvent.setup()
    const onCreate = vi.fn()
    vi.spyOn(api, 'list').mockImplementation((path) => Promise.resolve({
      items: path === '/attendance/punch-pairs' ? [
        { id: 'in', employee_id: 'emp-1', employee_name: 'Night Worker', work_date: '2026-12-13',
          scheduled_shift: 'night', status: 'ready', in_at: '2026-12-13T17:30:00+05:30',
          out_at: '2026-12-14T08:30:00+05:30', pair_ids: ['in', 'out'] },
        { id: 'missing', employee_id: 'emp-2', employee_name: 'Missing Checkout', work_date: '2026-12-13',
          scheduled_shift: 'day', status: 'incomplete', in_at: null, out_at: null, pair_ids: null },
      ] : [],
      page: 1, page_size: 25, total: 2, pages: 1,
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
          settings={undefined} onEdit={vi.fn()} onCreate={onCreate} />
      </QueryClientProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Fingerprint punches' }))
    const missing = await screen.findByRole('row', { name: /Missing Checkout/ })
    expect(within(missing).getByText('Missing IN or OUT')).toBeInTheDocument()
    expect(within(missing).queryByRole('button', { name: 'Open Daily Work' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open Daily Work' }))
    expect(onCreate).toHaveBeenCalledWith({
      employeeId: 'emp-1', date: '2026-12-13', inTime: '17:30', outDate: '2026-12-14', outTime: '08:30',
      punchIds: ['in', 'out'], scheduledShift: 'night',
    })
  })

  it('shows pending catalogue orders in the Sales badge and notification bell', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({
      user_id: 'authenticated-user',
      email: 'sales@example.com',
      display_name: 'Sales User',
      is_active: true,
      active_company_id: '00000000-0000-4000-8000-000000000001',
      active_company_code: 'CK',
      active_company_name: 'CK Plastics',
      is_super_admin: false,
      role_codes: ['sales'],
      permission_codes: ['sales.read', 'sales.write'],
    })
    vi.spyOn(api, 'list').mockResolvedValue({
      items: [{
        id: '10000000-0000-4000-8000-000000000001',
        order_no: 'ORD-0042',
        customer_name: 'New Catalogue Customer',
        customer_phone: '0771234567',
        status: 'pending',
        subtotal: 12000,
        total_amount: 12000,
        source: 'catalogue',
        created_at: '2026-11-24T08:30:00.000Z',
        updated_at: '2026-11-24T08:30:00.000Z',
        status_updated_at: '2026-11-24T08:30:00.000Z',
        customer_order_items: [],
      }],
      total: 2,
      page: 1,
      page_size: 5,
      pages: 1,
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ck/dashboard']}>
          <ToastProvider>
            <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="dashboard" element={<div>Dashboard content</div>} /></Route></Routes>
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    expect(await screen.findByLabelText('2 pending orders')).toBeInTheDocument()
    await user.click(screen.getByLabelText('2 pending order notifications'))
    expect(await screen.findByText('New Catalogue Customer')).toBeInTheDocument()
    expect(screen.getByText('2 awaiting review')).toBeInTheDocument()
  })
})
