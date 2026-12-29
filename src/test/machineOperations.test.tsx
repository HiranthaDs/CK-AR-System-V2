import { Machines } from '../components/MachineMaster'
import { MachineCalendar } from '../components/MachineCalendar'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MachineOperations } from '../components/MachineOperations'
import { api } from '../lib/api'
import {
  downtime,
  summarize,
  matches,
  metrics,
  day,
  type Machine,
  type Activity,
} from '../lib/machineOperations'

const machine: Machine = {
  id: 'm1',
  name: 'Press A',
  category: 'Production',
  kind: 'Press',
  status: 'Active',
  location: 'Hall A',
  capacity: '',
  model: '',
  notes: '',
  image_url: '',
}
const breakdown: Activity = {
  id: 'event',
  machine_id: 'm1',
  machine_name: 'Press A',
  revision: 1,
  actor: 'operator',
  recorded_at: '2026-12-01T02:30:00Z',
  state: 'Breakdown',
  ticket_id: null,
  ticket_status: null,
  details: { note: 'Stopped', reason: 'Jam', priority: 'Critical' },
}
const ticket: Activity = {
  ...breakdown,
  id: 'ticket',
  revision: 2,
  state: null,
  ticket_id: 'job',
  ticket_status: 'Open',
  details: { note: 'Fix jam', due: '2026-12-01', priority: 'High' },
}
const now = Date.parse('2026-12-01T18:30:00Z')
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
describe('machine operations', () => {
  it('unions adjacent and overlapping downtime and attributes each minute once', () => {
    const d = downtime(
      [
        { start: 10, end: null, cause: 'Testing' },
        { start: 2, end: 6, cause: 'Seal' },
        { start: 4, end: 10, cause: 'Maintenance' },
      ],
      13,
    )
    expect(d.total).toBe(11)
    expect(d.current).toBe(11)
    expect([...d.causes.values()]).toEqual([4, 4, 3])
  })
  it('keeps the latest ticket independent of repair state and counts Colombo overdue dates', () => {
    const row = summarize(machine, [ticket, breakdown], [], now)
    expect(day(now)).toBe('2026-12-02')
    expect(metrics([row])).toMatchObject({ pending: 1, overdue: 1, current: 16 * 3600000, readiness: '0.0%' })
    const closed = summarize(
      machine,
      [ticket, breakdown, { ...ticket, revision: 3, ticket_status: 'Closed' }],
      [],
      now,
    )
    expect(closed.state).toBe('Breakdown')
    expect(closed.tasks).toHaveLength(0)
    expect(
      matches(row, { search: 'PRESS', priority: 'Critical', location: 'Hall A', scope: 'Overdue' }),
    ).toBe(true)
    expect(matches(row, { category: 'Conversions' })).toBe(false)
    expect(summarize(machine, [], [], now).state).toBe('Unknown')
  })
  it('drills into selected machines without exposing write actions to readers', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'list').mockResolvedValue({
      items: [breakdown],
      page: 1,
      pages: 1,
      total: 1,
      page_size: 100,
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MachineOperations
          company="CK"
          machines={[machine, { ...machine, id: 'm2', name: 'Mill B' }]}
          services={[]}
          write={false}
          admin={false}
          profile={vi.fn()}
          add={vi.fn()}
        >
          <div>Registry</div>
        </MachineOperations>
      </QueryClientProvider>,
    )
    await user.click(await screen.findByRole('button', { name: /Breakdown.*1/ }))
    expect(screen.queryByText('Mill B')).toBeNull()
    expect(screen.getByText('Press A')).toBeVisible()
    expect(screen.queryByText('Change status')).toBeNull()
    await user.click(screen.getByText('Clear filters'))
    await user.click(screen.getByText('Table view'))
    expect(within(screen.getByRole('table')).getByText('Mill B')).toBeVisible()
  })
})

it('isolates the five read-only samples from the active company and restores registry data on exit', async () => {
  const user = userEvent.setup()
  const post = vi.spyOn(api, 'post')
  const list = vi.spyOn(api, 'list').mockImplementation((path) =>
    Promise.resolve({
      items: path === '/machines' ? [machine] : [],
      page: 1,
      pages: 1,
      total: path === '/machines' ? 1 : 0,
      page_size: 100,
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Machines company="CK" admin write />
    </QueryClientProvider>,
  )
  await screen.findByRole('button', { name: 'Press A' })
  await user.click(screen.getByText('Preview 5 machines'))
  expect(screen.getByRole('button', { name: 'Machine List' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.queryByText('Add New Machine')).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'Conversions Machine' }))
  expect(screen.getAllByRole('row')).toHaveLength(3)
  await user.click(screen.getByRole('tab', { name: 'Production Machine' }))
  expect(screen.getAllByRole('row')).toHaveLength(4)
  await user.click(screen.getByRole('tab', { name: 'All Machines' }))
  expect(screen.queryByText('Press A')).toBeNull()
  expect(screen.getAllByRole('row')).toHaveLength(6)
  await user.click(screen.getByText('Packing Machine 01'))
  expect(screen.getByRole('dialog')).toHaveTextContent('MC-003')
  expect(list.mock.calls.some(([path]) => path.includes('machine-postings'))).toBe(false)
  await user.keyboard('{Escape}')
  await user.click(screen.getByText('Exit sample'))
  expect(await screen.findByRole('button', { name: 'Press A' })).toBeVisible()
  expect(post).not.toHaveBeenCalled()
})

it('counts scheduled work on the correct day across month boundaries', async () => {
  const select = vi.fn()
  const user = userEvent.setup()
  render(
    <MachineCalendar
      today="2026-12-30"
      dates={['2027-01-01', '2027-01-01', undefined]}
      from=""
      to=""
      select={select}
    />,
  )
  await user.click(screen.getByLabelText('Next month'))
  await user.click(screen.getByLabelText('2027-01-01 · 2 scheduled'))
  expect(select).toHaveBeenCalledWith('2027-01-01')
  await user.click(screen.getByText('Today'))
  expect(select).toHaveBeenLastCalledWith('2026-12-30')
})

it('groups machine actions on cards and in the table and hides decommission for non-admins', async () => {
  const user = userEvent.setup()
  const profile = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MachineOperations
        company="CK"
        machines={[machine]}
        services={[]}
        sample={[breakdown]}
        write
        admin={false}
        profile={profile}
        add={vi.fn()}
      >
        <div>Registry</div>
      </MachineOperations>
    </QueryClientProvider>,
  )
  await user.click(screen.getByRole('button', { name: 'Machine Board' }))
  for (const table of [false, true]) {
    if (table) await user.click(screen.getByText('Table view'))
    expect(screen.queryByText('Change status')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Actions for Press A' }))
    const menu = within(screen.getByRole('group', { name: 'Actions for Press A' }))
    expect(menu.getByText('Change status')).toBeVisible()
    expect(menu.getByText('New ticket')).toBeVisible()
    expect(menu.queryByText('Decommission')).toBeNull()
    await user.click(menu.getByText('Profile'))
    expect(profile).toHaveBeenCalledWith(expect.objectContaining({ id: machine.id }))
  }
})
