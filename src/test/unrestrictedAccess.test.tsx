import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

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
    expect(api.get).not.toHaveBeenCalledWith('/attendance/monitor', expect.anything(), expect.any(AbortSignal))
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
    expect(get).toHaveBeenCalledWith('/attendance/monitor', { fields: 'status' }, expect.any(AbortSignal))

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

    expect(await screen.findByRole('heading', { name: /^Employees/ })).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Work & OT' }))
    expect(screen.getByRole('tab', { name: 'Daily Work' })).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(list.mock.calls.some(([path]) => path === '/daily-work')).toBe(true))
    await user.click(screen.getByRole('tab', { name: 'Attendance' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The Supabase ERP schema update is not deployed.')
    expect(screen.queryByRole('button', { name: 'Setup' })).not.toBeInTheDocument()
    expect(list.mock.calls.some(([path]) => path === '/attendance/fingerprint/settings')).toBe(false)
  })

  it('requests short leave for the selected shift date without submitting or clearing Daily Work', async () => {
    const user = userEvent.setup()
    const staff = { id:'00000000-0000-4000-8000-000000000002', name:'Leave Worker', status:'active', shift:'Day', employment_type:'Permanent', hourly_target:25 }
    const policy = { id:'policy', tracking:true, category:'all', shift:'day', allowance:120, minimum:15, step:15, approval:'supervisor', effective_from:'2020-01-01', effective_to:'2050-12-31' }
    const events:unknown[]=[]
    vi.spyOn(api,'get').mockImplementation(path=>Promise.resolve(path==='/attendance/ot-rate'
      ? {rate:350,bands:[]} : path==='/employees/'+staff.id ? staff : {
        user_id:'authenticated-user',active_company_id:'00000000-0000-4000-8000-000000000001',
        active_company_code:'CK',active_company_name:'CK Plastics',is_super_admin:false,
        role_codes:['payroll'],permission_codes:['employees.read','employees.write','attendance.supervise','payroll.read'],
      }))
    const rows:Record<string,unknown[]> = {
      '/employees':[staff], '/attendance/settings':[{mode:'payroll',effective_date:'2020-01-01'}],
      '/shift-settings':[{day_start:'08:00',day_end:'17:00',night_start:'17:00',night_end:'08:00'}],
      '/attendance/short-policies':[], '/attendance/short-events':events,
    }
    vi.spyOn(api,'list').mockImplementation(path=>{
      const items=[...(rows[path]??[])]
      return Promise.resolve({items,page:1,page_size:100,total:items.length,pages:1})
    })
    const post = vi.spyOn(api,'post').mockImplementation((path,payload)=>{
      if (path==='/attendance/short-request') events.push({...payload as object, id:'hold',request_id:'hold',version:1,minutes:30,state:'pending'})
      return Promise.resolve({ok:true})
    })
    const client=new QueryClient({defaultOptions:{queries:{retry:false}}})
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    await user.click(await screen.findByRole('tab',{name:'Attendance'}))
    await user.click(await screen.findByRole('button',{name:'Record Daily Work'}))
    const form=within(await screen.findByRole('dialog'))
    const date=form.getByLabelText<HTMLInputElement>(/Work date/)
    const monday=new Date(date.value.slice(0,4)+'-01-01T00:00:00Z')
    monday.setUTCDate(1+(8-monday.getUTCDay())%7)
    const day=monday.toISOString().slice(0,10)
    fireEvent.change(date,{target:{value:day}})
    await user.click(form.getByRole('combobox',{name:'Employee'}))
    await user.click(await screen.findByRole('option',{name:/Leave Worker/}))
    expect(await form.findByText(/No active short leave policy/)).toBeVisible()
    const button=form.getByRole('button',{name:'Request short leave'})
    expect(button).toBeDisabled()
    rows['/attendance/short-policies']=[policy]
    await client.invalidateQueries({queryKey:['short-leave']})
    await waitFor(()=>expect(button).toBeEnabled())
    const arrival=form.getByLabelText(/In time/)
    fireEvent.change(arrival,{target:{value:'08:30'}})
    await user.click(button)
    const request=within(await screen.findByRole('dialog',{name:/Request short leave/}))
    const shiftDate=request.getByLabelText(/Shift start date/)
    expect(shiftDate).toHaveValue(day)
    expect(shiftDate).toHaveAttribute('readonly')
    fireEvent.change(request.getByLabelText(/From/),{target:{value:'08:00'}})
    fireEvent.change(request.getByLabelText(/Until/),{target:{value:'08:30'}})
    await user.type(request.getByLabelText(/Reason/),'Appointment')
    await user.click(request.getByRole('checkbox'))
    await user.click(request.getByRole('button',{name:'Request short leave'}))
    expect(await form.findByText(/90 min available/)).toBeVisible()
    expect(form.getByText(/Appointment/)).toBeVisible()
    expect(arrival).toHaveValue('08:30')
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/attendance/short-request',expect.objectContaining({
      employee_id:staff.id,policy_id:policy.id,work_date:day,start:'08:00',end:'08:30',verified:true,
    }),expect.any(String))
    await user.selectOptions(form.getByRole('combobox',{name:'Attendance'}),'absent')
    expect(button).toBeDisabled()
  })

  it('syncs employee scans, leaves missing OUT empty, preserves edits and submits the matched IDs', async () => {
    const user = userEvent.setup()
    const staff = {id:'00000000-0000-4000-8000-000000000002',name:'Scan Worker',shift:'Day',hourly_target:25}
    const ids = ['00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000004']
    let checkout = ''
    vi.spyOn(api,'get').mockImplementation(path=>Promise.resolve(path==='/attendance/ot-rate'
      ? {rate:350,bands:[]} : path==='/employees/'+staff.id ? staff : {
        user_id:'authenticated-user',active_company_id:'00000000-0000-4000-8000-000000000001',
        active_company_code:'CK',active_company_name:'CK Plastics',is_super_admin:false,
        role_codes:['payroll'],permission_codes:['employees.read','employees.write','attendance.supervise','payroll.read'],
      }))
    const rows:Record<string,unknown[]> = {
      '/employees':[staff], '/attendance/settings':[{mode:'payroll',effective_date:'2020-01-01'}],
      '/shift-settings':[{day_start:'08:00',day_end:'17:00',night_start:'17:00',night_end:'08:00'}],
    }
    vi.spyOn(api,'list').mockImplementation((path,query)=>{
      const date = String(query?.from_date)
      const requested = path==='/attendance/punch-pairs' && query?.employee_id===staff.id && date===query.to_date
      const items = requested && date.endsWith('-01-07')
        ? [{employee_id:staff.id,work_date:date,scheduled_shift:'night',status:'ready',pair_ids:ids,
          in_at:date+'T17:15:00+05:30',out_at:date.slice(0,4)+'-01-08T08:12:00+05:30'}]
        : requested && date.endsWith('-01-05')
        ? [{employee_id:staff.id,work_date:date,scheduled_shift:'day',status:checkout?'ready':'missing_out',
          in_at:date+'T02:24:00Z',out_at:checkout?date+'T'+checkout+':00+05:30':null,pair_ids:checkout?ids:null}]
        : rows[path] ?? []
      return Promise.resolve({items,page:1,page_size:25,total:items.length,pages:1})
    })
    const post = vi.spyOn(api,'post').mockResolvedValue({ok:true})
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    await user.click(await screen.findByRole('tab',{name:'Attendance'}))
    await user.click(await screen.findByRole('button',{name:'Record Daily Work'}))
    const form = within(await screen.findByRole('dialog'))
    const date = form.getByLabelText<HTMLInputElement>(/Work date/)
    const year = date.value.slice(0,4)
    fireEvent.change(date,{target:{value:year+'-01-05'}})
    await user.click(form.getByRole('combobox',{name:'Employee'}))
    await user.click(await screen.findByRole('option',{name:/Scan Worker/}))
    const arrival = form.getByLabelText(/In time/)
    const departure = form.getByLabelText(/Out time/)
    await waitFor(()=>expect(arrival).toHaveValue('07:54'))
    expect(departure).toHaveValue('')
    expect(form.getByRole('button',{name:'Save Daily Work'})).toBeDisabled()
    expect(form.getByText('Complete the missing scan times.')).toBeVisible()
    checkout='17:35'
    await client.invalidateQueries({queryKey:['attendance-punch-pairs']})
    await waitFor(()=>expect(departure).toHaveValue('17:35'))
    fireEvent.change(departure,{target:{value:'17:45'}})
    checkout='18:02'
    await client.invalidateQueries({queryKey:['attendance-punch-pairs']})
    await form.findByText(/OUT 18:02/)
    expect(departure).toHaveValue('17:45')
    await user.click(form.getByRole('button',{name:'Use scan times'}))
    expect(departure).toHaveValue('18:02')
    fireEvent.change(date,{target:{value:year+'-01-06'}})
    await waitFor(()=>expect(departure).toHaveValue('17:00'))
    expect(arrival).toHaveValue('08:00')
    fireEvent.change(date,{target:{value:year+'-01-07'}})
    await waitFor(()=>expect(departure).toHaveValue('08:12'))
    expect(arrival).toHaveValue('17:15')
    expect(await form.findByText(/Scan times linked/)).toBeVisible()
    fireEvent.change(date,{target:{value:year+'-01-05'}})
    await waitFor(()=>expect(departure).toHaveValue('18:02'))
    const save = form.getByRole('button',{name:'Save Daily Work'})
    await waitFor(()=>expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/daily-work',expect.objectContaining({
      employee_id:staff.id,work_date:year+'-01-05',in_time:'07:54',out_time:'18:02',punch_ids:ids,
    })))
  })

  it.each([
    ['2026-12-23', true], ['2026-12-27', true], ['2026-12-27', false],
  ] as const)('allows OT or covering on %s with eligible leave %s', async (workDate, hasLeave) => {
    const user = userEvent.setup()
    const staff = {
      id: '00000000-0000-4000-8000-000000000002', employee_no: 'CK004', name: 'Test Worker',
      shift: 'Day', monthly_incentive: 0,
    }
    vi.spyOn(api, 'get').mockImplementation(path => Promise.resolve(path === '/attendance/ot-rate'
      ? { rate: 225, bands: [] } : path === '/employees/' + staff.id
        ? { id: staff.id, name: staff.name, shift: 'Day', hourly_target: 50 } : {
        user_id: 'authenticated-user', active_company_id: '00000000-0000-4000-8000-000000000001',
        active_company_code: 'CK', active_company_name: 'CK Plastics', is_super_admin: false,
        role_codes: ['payroll'], permission_codes: ['employees.read', 'employees.write', 'attendance.supervise', 'payroll.read'],
      }))
    const lists: Record<string, unknown[]> = {
      '/attendance/days': hasLeave ? [{id:'leave',employee_id:staff.id,choice:'absent',notice:true,work_date:'2026-12-22'}] : [],
      '/employees': [staff], '/attendance/settings': [{ mode: 'payroll', effective_date: '2020-01-01' }],
      '/shift-settings': [{ day_start: '08:00', day_end: '17:00', night_start: '17:00', night_end: '08:00' }],
    }
    vi.spyOn(api, 'list').mockImplementation((path, query) => {
      const items = path === '/attendance/roster' && query?.effective && String(query.from_date).endsWith('-12-23')
        ? [{scheduled_shift:'day',holiday_template:{
          name:'Poya',shift:'day',start:'08:00',end:'17:00',
          policy:{ot_enabled:true,special_ot:{mode:'full',factor:1,basis:'employee',target:1}},
        }}] : lists[path] ?? []
      return Promise.resolve({items,page:1,page_size:25,total:items.length,pages:1})
    })
    const post = vi.spyOn(api,'post').mockResolvedValue({ok:true})
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    // The fixture dates must be inside the selected fiscal year, including after New Year.
    await user.selectOptions(await screen.findByLabelText('Fiscal year'),workDate.slice(0,4))
    await user.click(await screen.findByRole('tab', { name: 'Attendance' }))
    await user.click(await screen.findByRole('button',{name:'Record Daily Work'}))
    const form = within(await screen.findByRole('dialog'))
    const date = form.getByLabelText<HTMLInputElement>(/Work date/)
    fireEvent.change(date,{target:{value:workDate}})
    await user.click(form.getByRole('combobox',{name:'Employee'}))
    await user.click(await screen.findByRole('option',{name:/Test Worker/}))
    const day = form.getByLabelText(/Day type/)
    await waitFor(()=>expect(day).toHaveValue('ot'))
    expect(form.getByLabelText(/^Attendance/).compareDocumentPosition(day) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(form.getByRole('option',{name:'Covering Day'})).toBeEnabled()
    expect(form.getByRole('option',{name:'Normal Day'})).toBeDisabled()
    await user.selectOptions(day,'covering')
    if (!hasLeave) {
      expect(await form.findByText(/No earlier reported/)).toBeInTheDocument()
      expect(form.getByRole('button',{name:'Save Daily Work'})).toBeDisabled()
      await user.selectOptions(day,'ot')
      expect(day).toHaveValue('ot')
      await waitFor(()=>expect(form.getByRole('button',{name:'Save Daily Work'})).toBeEnabled())
      return
    }
    await form.findByRole('option',{name:/22 Dec 2026/})
    const leave = form.getByLabelText(/Leave date/)
    expect(leave).toHaveValue('')
    await user.selectOptions(leave,'2026-12-22')
    expect(form.getByText('Auto OT · 0h')).toBeInTheDocument()
    fireEvent.change(form.getByLabelText(/In time/),{target:{value:'06:00'}})
    fireEvent.change(form.getByLabelText(/Out time/),{target:{value:'22:00'}})
    expect(form.getByText('Auto OT · 7h')).toBeInTheDocument()
    expect(await form.findByText(/Daily full amount.*2,325/)).toBeInTheDocument()
    await user.click(form.getByRole('button',{name:'Save Daily Work'}))
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/daily-work',expect.objectContaining({
      day_type:'covering',leave_date:'2026-12-22',target_hours:8,work_date:workDate,
    })))
  })

  it('shows double holiday pay in the collapsed Work summary without doubling the target', async () => {
    const user = userEvent.setup()
    const staff = {
      id: '00000000-0000-4000-8000-000000000002', employee_no: 'CK004', name: 'Test Worker',
      shift: 'Day', monthly_incentive: 0,
    }
    vi.spyOn(api, 'get').mockImplementation(path => Promise.resolve(path === '/attendance/ot-rate'
      ? { rate: 700, bands: [] } : path === '/employees/' + staff.id
        ? { id: staff.id, name: staff.name, shift: 'Day', hourly_target: 25 } : {
        user_id: 'authenticated-user', active_company_id: '00000000-0000-4000-8000-000000000001',
        active_company_code: 'CK', active_company_name: 'CK Plastics', is_super_admin: false,
        role_codes: ['payroll'], permission_codes: ['employees.read', 'employees.write', 'attendance.supervise', 'payroll.read'],
      }))
    const lists: Record<string, unknown[]> = {
      '/employees': [staff], '/attendance/settings': [{ mode: 'payroll', effective_date: '2020-01-01' }],
      '/shift-settings': [{ day_start: '08:00', day_end: '17:00', night_start: '17:00', night_end: '08:00' }],
    }
    vi.spyOn(api, 'list').mockImplementation((path, query) => {
      const items = path === '/attendance/roster' && query?.effective && String(query.from_date).endsWith('-12-25')
        ? [{scheduled_shift:'day',holiday_template:{
          name:'Christmas',shift:'day',start:'08:00',end:'17:00',
          policy:{ot_enabled:true,special_ot:{mode:'full',factor:2,basis:'employee',target:1}},
        }}] : lists[path] ?? []
      return Promise.resolve({items,page:1,page_size:25,total:items.length,pages:1})
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    await user.click(await screen.findByRole('tab', { name: 'Attendance' }))
    await user.click(await screen.findByRole('button',{name:'Record Daily Work'}))
    const form = within(await screen.findByRole('dialog'))
    const date = form.getByLabelText<HTMLInputElement>(/Work date/)
    const year = date.value.slice(0,4)
    fireEvent.change(date,{target:{value:year+'-12-25'}})
    await user.click(form.getByRole('combobox',{name:'Employee'}))
    await user.click(await screen.findByRole('option',{name:/Test Worker/}))
    const summary = within(form.getByRole('complementary',{name:'Work summary'}))
    const badge = await summary.findByText('2× Double OT')
    expect(badge.closest('#work-breakdown')).toBeNull()
    expect(summary.getByText('Christmas')).toBeVisible()
    expect(summary.getByText(/Full day OT · Employee OT rate · 1× OT target/)).toBeVisible()
    expect(await summary.findByText(/8h × .*700\.00 = .*5,600\.00/)).toBeVisible()
    await user.selectOptions(form.getByLabelText(/^Attendance/),'absent')
    expect(summary.queryByText('2× Double OT')).toBeNull()
    await user.selectOptions(form.getByLabelText(/^Attendance/),'present')
    fireEvent.change(date,{target:{value:year+'-12-26'}})
    await waitFor(()=>expect(summary.queryByText('2× Double OT')).toBeNull())
  })

  it('submits signed OT and removes present-only fields when switching to Absent or No Pay', async () => {
    const user = userEvent.setup()
    const staff = {
      id: '00000000-0000-4000-8000-000000000002', employee_no: 'CK004', name: 'Test Worker',
      shift: 'Day', monthly_incentive: 0,
    }
    vi.spyOn(api, 'get').mockImplementation(path => Promise.resolve(path === '/attendance/ot-rate'
      ? { rate: 350, bands: [] } : path === '/employees/' + staff.id
        ? { id: staff.id, name: staff.name, shift: 'Day', hourly_target: 25 } : {
        user_id: 'authenticated-user', active_company_id: '00000000-0000-4000-8000-000000000001',
        active_company_code: 'CK', active_company_name: 'CK Plastics', is_super_admin: false,
        role_codes: ['payroll'], permission_codes: ['employees.read', 'employees.write', 'attendance.supervise', 'payroll.read'],
      }))
    const lists: Record<string, unknown[]> = {
      '/employees': [staff], '/attendance/settings': [{ mode: 'payroll', effective_date: '2020-01-01' }],
      '/shift-settings': [{ day_start: '08:00', day_end: '17:00', night_start: '17:00', night_end: '08:00' }],
    }
    vi.spyOn(api, 'list').mockImplementation((path, query) => {
      const items = path === '/open-earnings' ? [
        {employee_id: staff.id, work_date: query?.from_date, source_id:'a', source_type:'conversion_piecework', amount:100, quantity:80, daily_target_kg:100, description:'Grinding'},
        {employee_id: staff.id, work_date: query?.from_date, source_id:'b', source_type:'conversion_piecework', amount:50, quantity:30, description:'Sorting'},
        {employee_id: staff.id, work_date: query?.from_date, source_id:'c', source_type:'daily_wage', amount:3000},
      ] : lists[path] ?? []
      return Promise.resolve({ items, page: 1, page_size: 25, total: items.length, pages: 1 })
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ok: true })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    await user.click(await screen.findByRole('tab', { name: 'Attendance' }))
    for (const choice of ['present', 'absent', 'no_pay']) {
      await user.click(await screen.findByRole('button', { name: 'Record Daily Work' }))
      const form = within(await screen.findByRole('dialog'))
      await user.click(form.getByRole('combobox', { name: 'Employee' }))
      await user.click(await screen.findByRole('option', { name: /Test Worker/ }))
      const workDate = form.getByLabelText<HTMLInputElement>(/Work date/)
      fireEvent.change(workDate, { target: { value: workDate.value.slice(0, 4) + '-01-05' } })
      await user.selectOptions(form.getByLabelText(/Day type/), 'normal')
      fireEvent.change(form.getByLabelText(/In time/), { target: { value: '06:00' } })
      fireEvent.change(form.getByLabelText(/Out time/), { target: { value: '' } })
      const autoOt = form.getByText('Auto OT · —')
      expect(autoOt.parentElement).toContainElement(form.getByLabelText(/Manual OT/))
      fireEvent.change(form.getByLabelText(/Out time/), { target: { value: '22:00' } })
      expect(autoOt).toHaveTextContent('Auto OT · 7h')
      expect(await form.findAllByText(/2,450\.00/)).toHaveLength(2)
      expect(form.queryByText(/^0$/)).not.toBeInTheDocument()
      expect(form.getByText('8-hour daily target').parentElement).toHaveTextContent(/200\.00/)
      expect(form.queryByText('Monthly incentive')).not.toBeInTheDocument()
      expect(form.getByText('OT rate').parentElement).toHaveTextContent(/350\.00/)
      await user.type(form.getByLabelText(/Manual OT/), '-1')
      expect(autoOt).toHaveTextContent('Auto OT · 7h')
      if (choice === 'present') {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
        const originalDate = workDate.value
        fireEvent.change(workDate, { target: { value: originalDate.slice(0, 4) + '-01-06' } })
        expect(confirm).toHaveBeenCalledOnce()
        expect(workDate).toHaveValue(originalDate)
        expect(form.getByLabelText(/Manual OT/)).toHaveValue('-1')
        confirm.mockRestore()
        const summary = form.getByRole('complementary', { name: 'Work summary' })
        expect(within(summary).getByText(/Daily full amount/)).toBeVisible()
        expect(within(summary).queryByRole('textbox')).toBeNull()
      }
      expect(form.getByText('Total OT amount').parentElement).toHaveTextContent(/2,100\.00/)
      expect(form.getByText(/Daily full amount/)).toHaveTextContent(/2,450.00/)
      const cover = await form.findByLabelText(/Covered by production/)
      expect(cover).toHaveValue(150)
      expect(form.getByText('Remaining daily target').parentElement).toHaveTextContent(/50.00/)
      fireEvent.change(cover, {target:{value:'151'}})
      expect(form.getByRole('button',{name:'Save Daily Work'})).toBeDisabled()
      await user.click(form.getByRole('button',{name:'Use auto'}))
      fireEvent.change(form.getByLabelText(/Target %/), {target:{value:'50'}})
      expect(cover).toHaveValue(100)
      fireEvent.change(cover, {target:{value:'75'}})
      expect(form.getByText('Remaining daily target').parentElement).toHaveTextContent(/25.00/)
      expect(form.getByText('Final OT 6h')).toBeInTheDocument()
      await user.type(form.getByLabelText(/Adjustment reason/), 'Verified')
      if (choice !== 'present') {
        await user.selectOptions(form.getByLabelText(/^Attendance/), choice)
        expect(form.queryByText('Total OT amount')).not.toBeInTheDocument()
      }
      if (choice === 'absent') await user.selectOptions(form.getByLabelText(/Was the absence reported/), 'true')
      await user.click(form.getByRole('button', { name: 'Save Daily Work' }))
      await waitFor(() => expect(post).toHaveBeenCalledWith('/daily-work', expect.objectContaining({ attendance_choice: choice })))
      const payload = JSON.parse(JSON.stringify(post.mock.calls.at(-1)?.[1])) as Record<string, unknown>
      if (choice === 'present') expect(payload).toMatchObject({ scheduled_shift: 'day', manual_ot_minutes: -60, production_total: 150, production_cover: 75 })
      else {
        expect(payload).toMatchObject({ is_absent: true, target_hours: 0, target_percent: 0 })
        expect(payload.absence_notice).toBe(choice === 'absent' ? true : undefined)
        for (const key of ['scheduled_shift','in_time','out_time','manual_ot_minutes','punch_ids','production_cover','production_total']) expect(payload).not.toHaveProperty(key)
      }
    }
  })

  it('refreshes Daily Work and correction targets after adding and editing an employee incentive', async () => {
    const user = userEvent.setup()
    const staff = { id: '00000000-0000-4000-8000-000000000002', name: 'Target Worker', employee_no: 'CK004',
      joined_date: '2026-01-01', status: 'active', pay_model: 'monthly', monthly_rate: 60000, monthly_incentive: 5000 }
    const work = { id: 'w1', employee_id: staff.id, employee_name: staff.name, work_date: '2026-12-12',
      status: 'posted', in_time: '08:00', out_time: '17:00', target_hours: 8, target_percent: 75, hourly_target: 25 }
    let current: typeof staff | undefined
    vi.spyOn(api, 'get').mockImplementation(path => Promise.resolve(path === '/employees/' + staff.id
      ? current : path === '/attendance/ot-rate' ? { rate: 350, bands: [] } : {
        user_id: 'authenticated-user', active_company_id: '00000000-0000-4000-8000-000000000001',
        active_company_code: 'CK', active_company_name: 'CK Plastics', is_super_admin: false,
        role_codes: ['staff'], permission_codes: ['employees.read', 'employees.write', 'employees.manage'],
      }))
    vi.spyOn(api, 'list').mockImplementation(path => {
      const items = path === '/employees' && current ? [current] : path === '/daily-work' ? [work] : []
      return Promise.resolve({ items, page: 1, page_size: 25, total: items.length, pages: 1 })
    })
    const save = (_path: string, body: unknown) => {
      current = { ...staff, monthly_incentive: (body as typeof staff).monthly_incentive }
      return Promise.resolve({ ok: true, id: staff.id })
    }
    const post = vi.spyOn(api, 'post').mockImplementation(save)
    const patch = vi.spyOn(api, 'patch').mockImplementation(save)
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30000 } } })
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    const openWork = async () => {
      await user.click(await screen.findByRole('tab', { name: 'Work & OT' }))
      await user.click(await screen.findByRole('button', { name: 'Record Daily Target' }))
      const form = within(await screen.findByRole('dialog'))
      await user.click(form.getByRole('combobox', { name: 'Employee' }))
      await user.click(await screen.findByRole('option', { name: /Target Worker/ }))
      return form
    }
    await user.click(await screen.findByRole('button', { name: 'New employee' }))
    const add = within(await screen.findByRole('dialog'))
    await waitFor(()=>expect(add.getByLabelText(/Employee number/)).toHaveValue('CK-EMP-001'))
    await user.click(add.getByLabelText('Job role'))
    await user.click(await screen.findByRole('option', { name: 'Manager' }))
    await user.click(add.getByLabelText('Department'))
    await waitFor(() => expect(screen.getByLabelText('Search Department')).toHaveFocus())
    await user.click(screen.getByRole('option', { name: 'Production' }))
    expect(add.getByLabelText('Department')).toHaveTextContent('Production')
    await user.click(add.getByLabelText('Department'))
    await waitFor(() => expect(screen.getByLabelText('Search Department')).toHaveFocus())
    await user.type(screen.getByPlaceholderText('Type department'), 'Packing Dispatch')
    await user.click(screen.getByRole('button', { name: 'Use value' }))
    fireEvent.change(add.getByLabelText(/^Full name/), { target: { value: staff.name } })
    fireEvent.change(add.getByLabelText('Monthly rate'), { target: { value: '60000' } })
    expect(add.getByLabelText('Hourly Target')).toHaveTextContent(/0\.00/)
    fireEvent.change(add.getByLabelText(/^Monthly Incentive/), { target: { value: '5000' } })
    expect(add.getByLabelText('Hourly Target')).toHaveTextContent(/25\.00/)
    expect(add.getByLabelText('8-hour Daily Target')).toHaveTextContent(/200\.00/)
    await user.click(add.getByRole('button', { name: 'Save employee' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/employees', expect.objectContaining({ monthly_incentive: 5000, job_role: 'Manager', department: 'Packing Dispatch' })))
    const before = await openWork()
    await waitFor(() => expect(before.getByText('8-hour daily target').parentElement).toHaveTextContent(/200\.00/))
    await user.click(before.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('tab', { name: 'Employees' }))
    const row = await screen.findByRole('row', { name: /Target Worker/ })
    await user.click(within(row).getByRole('button', { name: 'Actions' }))
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const edit = within(await screen.findByRole('dialog'))
    const input = edit.getByLabelText(/^Monthly Incentive/)
    expect(input).toHaveValue(5000)
    fireEvent.change(input, { target: { value: '7501' } })
    expect(edit.getByLabelText('Hourly Target')).toHaveTextContent(/37\.51/)
    expect(edit.getByLabelText('8-hour Daily Target')).toHaveTextContent(/300\.08/)
    await user.click(edit.getByRole('button', { name: 'Save employee' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/employees/' + staff.id, expect.objectContaining({ monthly_incentive: 7501 })))
    const after = await openWork()
    await waitFor(() => expect(after.getByText('8-hour daily target').parentElement).toHaveTextContent(/300\.08/))
    fireEvent.change(after.getByLabelText(/^Target hours/), { target: { value: '4' } })
    expect(after.getByText('4-hour daily target').parentElement).toHaveTextContent(/150\.04/)
    await user.click(after.getByRole('button', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: /View daily work for Target Worker/ }))
    await user.click(await screen.findByRole('button', { name: 'Correct' }))
    const correction = within(await screen.findByRole('dialog'))
    await waitFor(() => expect(correction.getByText('Daily target amount').parentElement).toHaveTextContent(/225\.06/))
  })

  it.each([false, true])('saves automatic OT and restricts signed changes to supervisors (supervisor %s)', async supervisor => {
    const user = userEvent.setup()
    const employee = { id: '00000000-0000-4000-8000-000000000002', name: 'Daily Worker', employee_no: 'CK004',
      pay_model: 'daily', daily_rate: 2400, ot_rate: 0, monthly_incentive: 0 }
    vi.spyOn(api, 'get').mockImplementation(path => Promise.resolve(path === '/attendance/ot-rate' ? { rate: 450, bands: [] } : {
      user_id: 'authenticated-user', active_company_id: '00000000-0000-4000-8000-000000000001',
      active_company_code: 'CK', active_company_name: 'CK Plastics', is_super_admin: false,
      role_codes: ['payroll'], permission_codes: ['employees.read', 'employees.write', 'payroll.read', ...(supervisor ? ['attendance.supervise'] : [])],
    }))
    vi.spyOn(api, 'list').mockImplementation((path, query) => {
      const work = { id: 'work-id', attendance_day_id: 'attendance-id', auto_ot_minutes: 120, manual_ot_minutes: 300,
        in_time: '07:00', out_time: '18:00', shift_start: '08:00', regular_end: '17:00', work_date: query?.from_date, status: 'posted', night_ot_hours: 7, hourly_target: 0,
        ot_pay_rate: 450, ot_pay_amount: 3150 }
      const items = path === '/employees' ? [employee] : path === '/daily-work' && query?.employee_id ? [work] : []
      return Promise.resolve({ items, page: 1, page_size: 25, total: items.length, pages: 1 })
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ok: true })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    await user.click(await screen.findByRole('tab', { name: 'Work & OT' }))
    await user.click(await screen.findByRole('tab', { name: 'OT hours' }))
    await user.click(await screen.findByRole('button', { name: 'Add OT hours' }))
    const dialog = within(await screen.findByRole('dialog'))
    await user.click(dialog.getByRole('combobox', { name: 'Employee' }))
    await user.click(await screen.findByRole('option', { name: /Daily Worker/ }))
    expect(await dialog.findByText(/450.00/)).toBeInTheDocument()
    expect(dialog.getAllByText(/3,150.00/)).toHaveLength(2)
    const manual = dialog.getByLabelText(/Manual OT/)
    expect(manual).toHaveValue('5')
    if (supervisor) {
      expect(dialog.getByText(/Auto OT · 2h/)).toBeInTheDocument()
      expect(dialog.getByText(/Before shift 1h · After shift 1h/)).toBeInTheDocument()
      fireEvent.change(manual, { target: { value: '+1.5' } })
      expect(await dialog.findAllByText(/1,575.00/)).toHaveLength(2)
      expect(dialog.getByRole('button', { name: 'Save OT' })).toBeDisabled()
      fireEvent.change(manual, { target: { value: '-1' } })
      await user.type(dialog.getByLabelText(/Adjustment reason/), 'Checked scans')
      expect(dialog.getByText('1 final OT hours.')).toBeInTheDocument()
    } else expect(manual).toBeDisabled()
    await user.click(dialog.getByRole('button', { name: 'Save OT' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/overtime', expect.objectContaining({
      employee_id: employee.id, hours: supervisor ? 1 : 7, target_hours: supervisor ? 1 : 7,
      ...(supervisor ? { manual_ot_minutes: -60, previous_manual_minutes: 300, adjustment_reason: 'Checked scans' } : {}),
    })))
  })

  it('reactivates an inactive employee through the existing editor and clears the previous left date', async () => {
    const user = userEvent.setup()
    const employee = { id: 'employee-1', employee_no: 'CK001', name: 'Returning Employee', joined_date: '2026-01-01',
      left_date: '2026-12-19', status: 'inactive', pay_model: 'monthly', monthly_rate: 50000, daily_rate: 0, ot_rate: 0 }
    vi.spyOn(api, 'get').mockResolvedValue({
      user_id: 'authenticated-user', active_company_id: '00000000-0000-4000-8000-000000000001',
      active_company_code: 'CK', active_company_name: 'CK Plastics', is_super_admin: false,
      role_codes: ['staff'], permission_codes: ['employees.read', 'employees.write'],
    })
    vi.spyOn(api, 'list').mockImplementation(path => Promise.resolve({
      items: path === '/employees' ? [employee] : [], page: 1, page_size: 25, total: path === '/employees' ? 1 : 0, pages: 1,
    }))
    const patch = vi.spyOn(api, 'patch').mockResolvedValue({ ok: true, id: employee.id })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><MemoryRouter initialEntries={['/ck/employees']}><ToastProvider>
      <Routes><Route path="/:companyCode" element={<AppShell />}><Route path="employees" element={<EmployeesPage />} /></Route></Routes>
    </ToastProvider></MemoryRouter></QueryClientProvider>)
    await user.selectOptions(await screen.findByLabelText('Employee status'), 'inactive')
    const row = await screen.findByRole('row', { name: /Returning Employee/ })
    await user.click(within(row).getByRole('button', { name: 'Actions' }))
    await user.click(await screen.findByRole('button', { name: 'Reactivate employee' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Left date')).toHaveValue('')
    await user.click(within(dialog).getByRole('button', { name: 'Reactivate employee' }))
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/employees/employee-1', expect.objectContaining({
      name: 'Returning Employee', status: 'active', left_date: undefined, monthly_rate: 50000,
    })))
  })

  it('keeps shift drafts across setup tabs and reveals invalid fields before scheduling', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'list').mockResolvedValue({ items: [], page: 1, page_size: 25, total: 0, pages: 1 })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ok:true})
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ToastProvider>
      <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
        settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
    </ToastProvider></QueryClientProvider>)
    await user.click(screen.getByRole('button', {name:'Settings'}))
    await user.click(screen.getByRole('button', {name:'Setup'}))
    const select = (name:string) => user.click(screen.getByRole('tab', {name}))
    expect(screen.getByRole('tab', {name:'General'})).toHaveAttribute('aria-selected','true')
    expect(screen.queryByRole('button',{name:'Schedule policy'})).toBeNull()
    await select('Day shift')
    const input = () => screen.getByRole('spinbutton', {name:/Minimum OT minutes/})
    fireEvent.change(screen.getByLabelText(/Policy effective date/), {target:{value:'2099-01-01'}})
    fireEvent.change(input(), {target:{value:'15'}})
    await select('Night shift')
    fireEvent.change(input(), {target:{value:'-1'}})
    await select('Day shift')
    expect(input()).toHaveValue(15)
    await user.click(screen.getByRole('button',{name:'Schedule policy'}))
    expect(screen.getByRole('tab',{name:'Night shift'})).toHaveAttribute('aria-selected','true')
    expect(post).not.toHaveBeenCalled()
    fireEvent.change(input(), {target:{value:'30'}})
    await select('Opening leave')
    expect(screen.getByRole('button',{name:'Save opening leave usage'})).toBeDisabled()
    await select('Pay & leave')
    await user.click(screen.getByRole('button',{name:'Schedule policy'}))
    await waitFor(() => expect(post.mock.calls[0]?.[0]).toBe('/attendance/rules'))
    expect(post.mock.calls[0]?.[1]).toMatchObject({
      effective_date: '2099-01-01',
      shift_policies: {
        day: { ot_minimum_minutes: 15 },
        night: { ot_minimum_minutes: 30 },
      },
    })
  })

  it('assigns a holiday for one date and shift without creating employee rosters', async () => {
    const user = userEvent.setup()
    const template = {name:'Christmas',shift:'day',start:'08:00',end:'17:00',
      policy:{special_ot:{mode:'full',factor:2,basis:'employee',target:1}}}
    vi.spyOn(api,'list').mockImplementation(path=>Promise.resolve({
      items:path==='/attendance/rules'?[{effective_date:'2026-01-01',shift_templates:{x:template}}]:[],
      page:1,page_size:100,total:1,pages:1,
    }))
    const post = vi.spyOn(api,'post').mockResolvedValue({ok:true})
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
    render(<QueryClientProvider client={client}><ToastProvider>
      <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
        settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
    </ToastProvider></QueryClientProvider>)
    await user.click(screen.getByRole('button',{name:'Holidays'}))
    await user.selectOptions(screen.getByLabelText('Holiday month'),'12')
    await user.click(await screen.findByRole('button',{name:'25 Dec 2026'}))
    await user.selectOptions(await screen.findByLabelText('Holiday type'),'x')
    expect(screen.getByText(/Full OT · 2× employee OT rate/)).toBeVisible()
    await user.click(screen.getByRole('button',{name:'Save holiday'}))
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/attendance/holidays',{
      work_date:'2026-12-25',scheduled_shift:'day',template_key:'x',employee_ids:[],remove:false,active:true,
    }))
  })

  it('closes both shifts for everyone even when starting from Night and selected employees', async () => {
    const user = userEvent.setup()
    vi.spyOn(api,'list').mockResolvedValue({items:[],page:1,page_size:100,total:0,pages:1})
    const post = vi.spyOn(api,'post').mockResolvedValue({ok:true})
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}})
    render(<QueryClientProvider client={client}><ToastProvider>
      <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
        settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
    </ToastProvider></QueryClientProvider>)
    await user.click(screen.getByRole('button',{name:'Holidays'}))
    await user.selectOptions(screen.getByLabelText('Holiday month'),'12')
    await user.click(await screen.findByRole('button',{name:'24 Dec 2026'}))
    await user.selectOptions(screen.getByLabelText('Shift'),'night')
    await user.selectOptions(await screen.findByLabelText('Apply to'),'selected')
    await user.selectOptions(screen.getByLabelText('Holiday type'),'Factory Closed - Full Day')
    expect(screen.getByLabelText('Shift')).toBeDisabled()
    expect(screen.getByLabelText('Shift')).toHaveValue('all')
    expect(screen.queryByLabelText('Apply to')).toBeNull()
    await user.click(screen.getByRole('button',{name:'Save holiday'}))
    await waitFor(()=>expect(post).toHaveBeenCalledWith('/attendance/holidays',{
      work_date:'2026-12-24',scheduled_shift:'all',template_key:'factory-closed',employee_ids:[],remove:false,active:true,
    }))
  })

  it('schedules the Poya preset with independent pay and target multipliers', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'list').mockResolvedValue({ items: [], page: 1, page_size: 25, total: 0, pages: 1 })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ok:true})
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ToastProvider>
      <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
        settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
    </ToastProvider></QueryClientProvider>)
    for (const name of ['Settings','Setup']) await user.click(screen.getByRole('button',{name}))
    await user.click(screen.getByRole('tab',{name:'Templates'}))
    await user.click(await screen.findByRole('button',{name:/Poya/}))
    expect(screen.getByText(/5,800.00/)).toBeVisible()
    await user.selectOptions(screen.getByRole('combobox',{name:'OT target'}),'2')
    expect(screen.getByText(/6,000.00/)).toBeVisible()
    fireEvent.change(screen.getByLabelText(/Policy effective date/),{target:{value:'2099-01-01'}})
    await user.click(screen.getByRole('button',{name:'Schedule policy'}))
    await waitFor(()=>expect(post.mock.calls[0]?.[0]).toBe('/attendance/rules'))
    const payload = post.mock.calls[0]?.[1] as {shift_templates:Record<string,unknown>}
    expect(Object.values(payload.shift_templates)).toMatchObject([{
      name:'Poya Day – Double OT',shift:'day',policy:{special_ot:{mode:'full',basis:'employee',factor:2,target:2}},
    }])
  })

  it('shows equivalent CK device management and keeps historical recovery disabled', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation((path) => Promise.resolve(path === '/attendance/device-management' ? {
      device: 'TEST-RS9N',
      company: { id: '00000000-0000-4000-8000-000000000001', code: 'CK', name: 'CK Plastics' },
      connection: {
        status: 'reported', reportedAt: '2026-12-20T01:00:00.000Z', collectorPaused: false,
        lastTraffic: '2026-12-20T01:00:00.000Z', lastPunch: '2026-12-20T00:55:00.000Z',
        lastAttempt: null, lastHeartbeat: '2026-12-20T01:00:00.000Z', lastUpload: null,
        pending: 2, failed: 1, unmapped: 1, needsReview: 1, duplicate: 0, lastError: null,
        clockSync: true, lastClockSync: '2026-12-20T01:00:00.000Z', historicalRecovery: false,
      },
      employeeSync: {
        erpCount: 3, deviceUserCount: 2, matchedCount: 2, missingDeviceUsers: ['emp-3'],
        inventoryCheckedAt: '2026-12-20T01:00:00.000Z',
        enrollment: [{ uid: 89, fingerprints: 1, face: false, card: true, pin: false }],
        inactiveDeviceUsers: [{ employee_id: 'emp-4', name: 'Former employee', uid: 91, present: true, enabled: true }, { employee_id: 'emp-5', name: 'Removed employee', uid: 92, present: false, enabled: null }],
        unmatchedDeviceUsers: null, conflictingMappings: [],
        employees: [{ id: 'emp-1', name: 'CK Employee', employee_no: 'CKP 001' }],
        jobs: [{ id: 'job-1', employee_id: 'emp-1', device_user_id: 89, status: 'verified', detail: null, updated_at: '2026-12-20T01:00:00.000Z' }],
      },
      attendance: {
        recent: [], unmapped: 1, invalidTimestamp: 0, identityConflicts: 0, duplicate: 0,
        lastSuccessfulImport: null,
      },
    } : []))
    vi.spyOn(api, 'list').mockResolvedValue({ items: [], page: 1, page_size: 25, total: 0, pages: 1 })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <AttendanceWorkspace company="00000000-0000-4000-8000-000000000001" companyCode="CK" year={2026}
            canWrite supervisor admin groupAdmin settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
        </ToastProvider>
      </QueryClientProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Settings' }))
    await user.click(await screen.findByRole('button', { name: 'Device management' }))
    expect(await screen.findByText('TEST-RS9N')).toBeInTheDocument()
    expect(screen.getByText(/ERP employees 3/)).toBeInTheDocument()
    expect(screen.getByText('1 fingerprint')).toBeInTheDocument()
    expect(screen.getByText('Automatic clock sync')).toBeInTheDocument()
    expect(screen.getByText('Enabled on device')).toBeInTheDocument()
    expect(screen.getByText('Removed from device')).toBeInTheDocument()
    const refresh = vi.spyOn(api, 'post').mockResolvedValue({})
    await user.click(screen.getByRole('button', { name: 'Refresh device inventory' }))
    await waitFor(() => expect(refresh).toHaveBeenCalledWith('/attendance/monitor', { device_id: 'TEST-RS9N', action: 'sync' }))
    expect(screen.getByText(/Pending 2/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replay previously rejected records' })).toBeDisabled()
    expect(screen.getByText(/Historical GET_LOG_DATA recovery is disabled/)).toBeInTheDocument()
  })

  it('isolates attendance query results and cache keys when switching CK and AR', async () => {
    const ckId = '00000000-0000-4000-8000-000000000001'
    const arId = '00000000-0000-4000-8000-000000000002'
    vi.spyOn(api, 'list').mockImplementation((path) => Promise.resolve({
      items: path === '/attendance/history' ? [{
        id: getActiveCompanyId() === arId ? 'ar-day' : 'ck-day',
        employee_name: getActiveCompanyId() === arId ? 'AR Employee' : 'CK Employee',
        work_date: '2026-12-14', in_time: '08:30:00', out_time: '17:30:00',
        is_absent: false, is_late: false, attendance: null,
      }] : [],
      page: 1, page_size: 25, total: 1, pages: 1,
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    setActiveCompanyId(ckId)
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <AttendanceWorkspace company={ckId} companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
          settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('row', { name: /CK Employee/ })).toBeInTheDocument()

    setActiveCompanyId(arId)
    rerender(
      <QueryClientProvider client={queryClient}>
        <AttendanceWorkspace company={arId} companyCode="AR" year={2026} canWrite supervisor admin groupAdmin
          settings={undefined} onEdit={vi.fn()} onCreate={vi.fn()} />
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('row', { name: /AR Employee/ })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /CK Employee/ })).not.toBeInTheDocument()
  })

  it('marks multiple employees together using server time and keeps checkout separate', async () => {
    const user = userEvent.setup()
    setActiveCompanyId('ck')
    const post = vi.spyOn(api, 'post').mockResolvedValue({})
    const work_date = '2026-12-25'
    vi.spyOn(api, 'list').mockImplementation(path => Promise.resolve({
      items: path === '/attendance/clock' ? ['Asha', 'Nimal', 'Ravi'].map((name, index) => ({
        name, employee_id: name, shift: 'day', work_date, action: index === 2 ? 'out' : 'in',
      })) : [], page: 1, pages: 1, page_size: 100, total: 3,
    }))
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin={false}
          settings={{ company_id: 'ck', mode: 'attendance', effective_date: work_date }} onEdit={vi.fn()} onCreate={vi.fn()} />
      </ToastProvider>
    </QueryClientProvider>)
    await user.click(screen.getByRole('button', { name: 'Mark attendance' }))
    await user.click(await screen.findByLabelText('Select Asha'))
    expect(screen.getByLabelText('Select Ravi')).toBeDisabled()
    await user.click(screen.getByLabelText('Select Nimal'))
    await user.click(screen.getByRole('button', { name: 'Check in selected (2)' }))
    expect(post).toHaveBeenCalledWith('/attendance/clock', { employee_ids: ['Asha','Nimal'], work_date, direction: 'in' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check out' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Check out' }))
    expect(post).toHaveBeenCalledWith('/attendance/clock', { employee_ids: ['Ravi'], work_date, direction: 'out' })
  })

  it('shows an on-time Daily Work record in All attendance even without a payroll attendance decision', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'list').mockResolvedValue({
      items: [{
        id: 'daily-work-1', employee_name: 'On-time Employee', work_date: '2026-12-14',
        in_time: '08:25:00', out_time: '17:30:00', is_absent: false, is_late: false, attendance: null,
      }, {
        id: 'punch-1', employee_name: 'Checked-in Employee', work_date: '2026-12-14',
        in_time: '08:25:00', out_time: null, is_absent: false, is_late: false, attendance: null,
        fingerprint_status: 'waiting_out', first_scan_at: '2026-12-14T08:25:00+05:30', last_scan_at: null,
        scan_sequence: [{ id: 'scan-1', at: '2026-12-14T08:25:00+05:30', direction: 'in' }],
      }],
      page: 1, page_size: 25, total: 2, pages: 1,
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
    expect(within(row).getByText('08:25')).toBeInTheDocument()
    expect(within(row).getByText('17:30')).toBeInTheDocument()
    expect(within(row).queryByRole('button', { name: 'Review' })).not.toBeInTheDocument()
    const checkedIn = screen.getByRole('row', { name: /Checked-in Employee/ })
    expect(within(checkedIn).getByText('Working')).toBeInTheDocument()
    expect(within(checkedIn).getByText('08:25')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Need review 0/ })).toBeInTheDocument()
    expect(list).toHaveBeenCalledWith('/attendance/history', expect.objectContaining({ page_size: 100 }), expect.any(AbortSignal))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Show entries' }), 'working')
    expect(screen.queryByRole('row', {name: /On-time Employee/})).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', {name: 'Checked-in Employee'}))
    const details = screen.getByRole('complementary', { name: 'Attendance details' })
    expect(within(details).getByText('Waiting for OUT')).toBeInTheDocument()
    expect(within(details).getByText('Punch history')).toBeInTheDocument()
    await user.click(within(details).getByRole('button', { name: 'Close details' }))
    await user.click(screen.getByRole('button', {name: /Present 2/}))
    expect(screen.getByRole('row', {name: /On-time Employee/})).toBeInTheDocument()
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
          scheduled_shift: 'day', status: 'missing_out', in_at: '2026-12-13T08:30:00+05:30', out_at: null, pair_ids: null },
        { id: 'break', employee_id: 'emp-3', employee_name: 'Multiple Scans Worker', work_date: '2026-12-13',
          scheduled_shift: 'day', status: 'ready', in_at: '2026-12-13T08:30:00+05:30',
          out_at: '2026-12-13T17:30:00+05:30', pair_ids: ['b1','b4'], break_minutes: null, worked_minutes: 540,
          scan_sequence: [
            { id: 'b1', at: '2026-12-13T08:30:00+05:30', direction: 'in' },
            { id: 'b2', at: '2026-12-13T12:00:00+05:30', direction: 'unclassified' },
            { id: 'b3', at: '2026-12-13T12:30:00+05:30', direction: 'unclassified' },
            { id: 'b4', at: '2026-12-13T17:30:00+05:30', direction: 'out' },
          ] },
      ] : [],
      page: 1, page_size: 25, total: 3, pages: 1,
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AttendanceWorkspace company="ck" companyCode="CK" year={2026} canWrite supervisor admin groupAdmin
          settings={undefined} onEdit={vi.fn()} onCreate={onCreate} />
      </QueryClientProvider>,
    )

    await user.click(screen.getByRole('button', { name: 'Settings' }))
    await user.click(screen.getByRole('button', { name: 'Fingerprint punches' }))
    const missing = await screen.findByRole('row', { name: /Missing Checkout/ })
    expect(within(missing).getByText('Missing OUT')).toBeInTheDocument()
    expect(within(missing).getByText('08:30')).toBeInTheDocument()
    expect(within(missing).queryByRole('button', { name: 'Open Daily Work' })).not.toBeInTheDocument()
    const multiWorker = screen.getByRole('row', { name: /Multiple Scans Worker/ })
    expect(within(multiWorker).getByText('2 additional scans')).toBeInTheDocument()
    expect(within(multiWorker).getByText('9h elapsed')).toBeInTheDocument()
    expect(within(multiWorker).getByRole('button', { name: 'Open Daily Work' })).toBeInTheDocument()
    await user.click(within(screen.getByRole('row', { name: /Night Worker/ })).getByRole('button', { name: 'Open Daily Work' }))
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
