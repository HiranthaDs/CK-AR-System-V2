import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CasualWorkspace } from '../components/attendance/CasualWorkspace'
import { ManpowerAgencies } from '../components/attendance/ManpowerAgencies'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import { workerQrValue } from '../lib/casualWorkers'
import type { Page } from '../types/api'
import type { ReactNode } from 'react'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
const workerId = '11111111-1111-4111-8111-111111111111'
const worker = { id: workerId, name: 'Nimal', status: 'active', employee_no: 'CKP 99', employment_type: 'Manpower', daily_rate: 2500 }
const agency = { id: 'agency', name: 'ABC Labour', default_daily_rate: 3000, phone: null, contact_name: null, status: 'active' }
const shift = { id: 'shift', employee_id: workerId, work_date: '2026-12-22', checked_in_at: '2026-12-22T08:00:00+05:30', checked_out_at: '2026-12-22T12:00:00+05:30', standard_hours: 8, daily_rate: 3000, work_units: 0.5, amount: 1500, agency_id: 'agency', invoice_id: null, daily_work_id: null, notes: null, cancelled_at: null }
const invoice = { id: 'invoice', agency_id: 'agency', reference_no: 'INV-01', invoice_date: '2026-12-22', total: 3000, paid_amount: 0, balance_due: 3000, status: 'posted' }
const data: Record<string, unknown[]> = {
  '/employees': [worker], '/manpower-agencies': [agency],
  '/manpower-workers': [{ id: workerId, agency_id: 'agency', daily_rate: null }],
  '/casual-shifts': [shift], '/manpower-invoices': [invoice],
}
function mockData() {
  vi.spyOn(api, 'list').mockImplementation(<T,>(path: string): Promise<Page<T>> => {
    const items = (data[path] ?? []) as T[]
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  return vi.spyOn(api, 'post').mockResolvedValue({ ok: true })
}
function renderWorkspace(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><ToastProvider>{children}</ToastProvider></QueryClientProvider>)
}

describe('manpower workspace', () => {
  it('finds an agency worker from a scanned QR and hides individual wage actions', async () => {
    mockData()
    renderWorkspace(<CasualWorkspace company="ck" year={2026} today="2026-12-23" canRegister canPay
      onRegister={vi.fn()} onProfile={vi.fn()} onEdit={vi.fn()} onPayroll={vi.fn()} onPayment={vi.fn()}
      onAdvance={vi.fn()} onLog={vi.fn()} onOvertime={vi.fn()} />)
    const user = userEvent.setup()
    await screen.findByRole('button', { name: 'Scan card' })
    await user.click(screen.getByRole('button', { name: 'Scan card' }))
    const dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByRole('textbox', { name: /USB scanner/ }), workerQrValue(workerId))
    await user.click(within(dialog).getByRole('button', { name: 'Find worker' }))
    expect(await screen.findByText('Scanned worker: Nimal')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Record wage' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check in' })).toBeVisible()
  })
  it('selects verified work for an invoice and submits a partial supplier payment', async () => {
    const post = mockData()
    renderWorkspace(<ManpowerAgencies company="ck" today="2026-12-23" canManage canPay />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('checkbox', { name: 'Select all unbilled shifts' }))
    await user.click(screen.getByRole('button', { name: 'Create invoice' }))
    let dialog = screen.getByRole('dialog')
    await user.type(within(dialog).getByRole('textbox', { name: 'Supplier invoice number' }), 'INV-02')
    await user.click(within(dialog).getByRole('button', { name: 'Post invoice' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/manpower-invoices', {
      agency_id: 'agency', reference_no: 'INV-02', invoice_date: '2026-12-23', shift_ids: ['shift'],
    }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: 'Pay' }))
    dialog = screen.getByRole('dialog')
    const amount = within(dialog).getByRole('spinbutton', { name: 'Amount' })
    await user.clear(amount)
    await user.type(amount, '500')
    await user.click(within(dialog).getByRole('button', { name: 'Post payment' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/manpower-payments', {
      invoice_id: 'invoice', payment_date: '2026-12-23', amount: 500, method: 'cash', notes: '',
    }))
  })
})
