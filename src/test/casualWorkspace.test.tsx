import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CasualWorkspace } from '../components/attendance/CasualWorkspace'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import type { Page } from '../types/api'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('casual workspace', () => {
  it('finds a returning worker by the equivalent old NIC and records a half day', async () => {
    const worker = { id: 'worker', name: 'Kamal', nic: '199012304567', employment_type: 'Casual', status: 'active', daily_rate: 2500 }
    const list = vi.spyOn(api, 'list').mockImplementation(<T,>(path: string): Promise<Page<T>> => Promise.resolve({
      items: path === '/employees' ? [worker as T] : [], pages: 1, page: 1, page_size: 100, total: path === '/employees' ? 1 : 0,
    }))
    const post = vi.spyOn(api, 'post').mockResolvedValue({ ok: true })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><ToastProvider>
      <CasualWorkspace company="ck" year={2026} today="2026-12-23" canRegister canPay
        onRegister={vi.fn()} onProfile={vi.fn()} onEdit={vi.fn()} onPayroll={vi.fn()} onPayment={vi.fn()}
        onAdvance={vi.fn()} onLog={vi.fn()} onOvertime={vi.fn()} />
    </ToastProvider></QueryClientProvider>)
    const user = userEvent.setup()
    await screen.findByText('Kamal')
    await user.type(screen.getByRole('searchbox'), '901234567v')
    expect(screen.getByRole('button', { name: 'Register worker' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Record wage' }))
    const dialog = screen.getByRole('dialog')
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Work units' }), '0.5')
    expect(within(dialog).getByRole('spinbutton', { name: 'Daily rate' })).toHaveValue(2500)
    await user.click(within(dialog).getByRole('button', { name: 'Record wage' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/casual-wages', {
      employee_id: 'worker', work_date: '2026-12-23', work_units: 0.5, daily_rate: 2500, notes: '',
    }))
    expect(list).toHaveBeenCalledWith('/payroll', expect.objectContaining({ salary_month: '2026-12' }), expect.anything())
  })
})
