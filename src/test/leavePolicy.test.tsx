import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { LeavePolicy } from '../components/ShortLeave'
import { api } from '../lib/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function setup(admin = true) {
  const policy = {
    id: 'leave',
    effective_from: '2026-12-01',
    effective_to: '2026-12-31',
    approval: 'supervisor',
    allowance: 120,
    minimum: 15,
    step: 15,
    category: 'all',
    shift: 'all',
    carry: 'none',
    tracking: true,
    treatment: 'paid',
    frequency: 'day',
    grace: 15,
    late_method: 'excess',
    interaction: 'combine',
    allow_late: true,
    allow_mid: true,
    allow_early: true,
    reason: 'Confirmed',
  }
  vi.spyOn(api, 'list').mockResolvedValue({ items: [policy], page: 1, pages: 1, page_size: 100, total: 1 })
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <LeavePolicy company="ck" admin={admin} />
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), post }
}
it('requires a distinct approval and effective date before changing payroll', async () => {
  const { user, post } = setup()
  await user.click(await screen.findByText('Enable payroll'))
  const form = within(screen.getByRole('dialog'))
  await user.type(form.getByLabelText(/Apply payroll from/), '2026-12-04')
  await user.type(form.getByLabelText(/Payroll approval reference/), 'Signed rules')
  await user.click(form.getByRole('button', { name: 'Enable payroll' }))
  expect(post).not.toHaveBeenCalled()
  await user.click(form.getByRole('checkbox'))
  await user.click(form.getByRole('button', { name: 'Enable payroll' }))
  expect(post).toHaveBeenCalledWith(
    '/attendance/short-payroll',
    { policy_id: 'leave', confirmed: true, from_date: '2026-12-04', reference: 'Signed rules' },
    expect.any(String),
  )
})
it('does not reuse approvals, checks overlapping periods and saves a draft without changing pay', async () => {
  const { user, post } = setup()
  await user.click(await screen.findByText('Use as template'))
  expect(screen.getByLabelText(/Draft notes/)).toHaveValue('')
  await user.type(screen.getByLabelText(/Effective from/), '2026-12-01')
  await user.type(screen.getByLabelText(/Effective through/), '2026-12-20')
  await user.click(screen.getByRole('button', { name: 'Tracking only' }))
  expect(screen.getByRole('button', { name: 'Start tracking' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Draft' }))
  await user.type(screen.getByLabelText(/Draft notes/), 'Review in progress')
  await user.click(screen.getByRole('button', { name: 'Save draft' }))
  expect(post).toHaveBeenCalledWith(
    '/attendance/short-policy',
    expect.objectContaining({ tracking: false, allowance: 120, grace: 15, late_method: 'excess' }),
    expect.any(String),
  )
})
it('shows the rules without admin actions to reviewers', async () => {
  setup(false)
  expect(await screen.findByText('Tracking only')).toBeVisible()
  expect(screen.queryByText('Enable payroll')).toBeNull()
  expect(screen.queryByText('New policy')).toBeNull()
})
