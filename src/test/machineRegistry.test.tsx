import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { Machines, MachineSelect } from '../components/MachineMaster'
import { api } from '../lib/api'

const injection = 'Injection Molding Machine'
const types = [
  'Crusher Machine',
  'Grinder Machine',
  'Shredder Machine',
  'Mixer Machine',
  'Dryer / Hopper Dryer Machine',
  'Pelletizer Machine',
  'Other',
]
const options = [
  ...['Production', 'Conversions'].map((label) => ({ field: 'machine_category', label, parent: '' })),
  ...[injection, 'Packing Machine', 'Assembly Machine'].map((label) => ({
    field: 'machine_type',
    parent: 'Production',
    label,
  })),
  ...types.map((label) => ({ field: 'machine_type', parent: 'Conversions', label })),
  ...['A', 'B', 'C', 'D', 'E'].map((letter) => ({ field: 'location', parent: '', label: 'Block ' + letter })),
].map((v, i) => ({ ...v, id: String(i), active: true, production: true, conversion: true }))
const machines = [injection, 'Packing Machine', 'Crusher Machine', injection, 'Mixer Machine'].map(
  (kind, i) => ({
    id: String(i),
    kind,
    category: [2, 4].includes(i) ? 'Conversions' : 'Production',
    location: 'Block A',
    name: kind + (i === 3 ? ' 02' : ' 01'),
    status: i === 3 ? 'Inactive' : i === 4 ? 'Under Repair' : 'Active',
  }),
)
function setup(children: React.ReactNode) {
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = path === '/machines' ? machines : path === '/production-options' ? options : []
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>)
  return userEvent.setup()
}
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('restricts each posting dropdown even if an option grants both operations', async () => {
  setup(
    <>
      <MachineSelect company="CK" value="" change={vi.fn()} />
      <MachineSelect company="CK" conversion value="" change={vi.fn()} />
    </>,
  )
  await screen.findByText('Crusher Machine 01 - Block A')
  const selectors = screen.getAllByRole<HTMLSelectElement>('combobox')
  expect(selectors.map((el) => Array.from(el.options).map((o) => o.text))).toEqual([
    ['Select machine', injection + ' 01 - Block A'],
    ['Select machine', 'Crusher Machine 01 - Block A'],
  ])
  selectors.forEach((el) => expect(el).toBeRequired())
})
it('resets dependent choices, numbers by type and only accepts manual location after Manual', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  const user = setup(<Machines company="CK" admin write />)
  await user.click(await screen.findByText('Add New Machine'))
  const form = within(screen.getByRole('dialog'))
  const select = (name: string) => form.getByRole('combobox', { name })
  const category = select('Machine category')
  expect(select('Machine type')).toBeDisabled()
  await user.selectOptions(category, 'Production')
  const kind = select('Machine type')
  expect(
    within(kind)
      .getAllByRole('option')
      .map((o) => o.textContent),
  ).toEqual(['Select machine type', injection, 'Packing Machine', 'Assembly Machine'])
  await user.selectOptions(kind, injection)
  expect(form.getByRole('textbox', { name: /Machine name/ })).toHaveValue(injection + ' 03')
  await user.selectOptions(category, 'Conversions')
  const updated = select('Machine type')
  expect(updated).toHaveValue('')
  expect(
    within(updated)
      .getAllByRole('option')
      .slice(1)
      .map((o) => o.textContent),
  ).toEqual(types)
  await user.selectOptions(updated, 'Other')
  const name = form.getByRole('textbox', { name: /Machine name/ })
  expect(name).toHaveValue('Other 01')
  await user.clear(name)
  await user.type(name, 'Custom unit')
  expect(form.queryByLabelText('Enter location')).toBeNull()
  await user.selectOptions(select('Location'), '__manual__')
  await user.type(form.getByLabelText('Enter location', { exact: false }), 'Workshop')
  await user.click(form.getByText('Save Machine'))
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/machines',
      expect.objectContaining({
        name: 'Custom unit',
        kind: 'Other',
        category: 'Conversions',
        status: 'Active',
        location: 'Workshop',
      }),
    ),
  )
})
it('records a repaired breakdown with both Colombo timestamps, repairer and cost', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  const user = setup(<Machines company="CK" admin write />)
  await user.click(await screen.findByRole('button', { name: 'Breakdowns' }))
  await user.click(screen.getByText('Add Breakdown'))
  const form = within(screen.getByRole('dialog'))
  await user.selectOptions(form.getByRole('combobox', { name: 'Machine' }), '0')
  await user.selectOptions(form.getByRole('combobox', { name: /Status/ }), 'Fixed')
  await user.type(form.getByLabelText('Breakdown time (Colombo)', { exact: false }), '2026-12-01T11:00')
  await user.type(form.getByLabelText('Completion time (Colombo)', { exact: false }), '2026-12-01T13:00')
  await user.type(form.getByLabelText('Repaired by', { exact: false }), 'Team A')
  await user.type(form.getByLabelText('Breakdown reason', { exact: false }), 'Jam')
  await user.type(form.getByLabelText('Cost (LKR)', { exact: false }), '500')
  await user.click(form.getByText('Save Breakdown'))
  expect(post).toHaveBeenCalledWith(
    '/machine-events',
    expect.objectContaining({
      kind: 'Breakdown',
      status: 'Fixed',
      machine_id: '0',
      started: '2026-12-01T11:00',
      completed: '2026-12-01T13:00',
      provider: 'Team A',
      description: 'Jam',
      cost: 500,
    }),
  )
})

it('clears a stored machine ID if a breakdown removes it from eligible options', async () => {
  const change = vi.fn()
  setup(<MachineSelect company="CK" conversion value="4" change={change} />)
  await waitFor(() => expect(change).toHaveBeenCalledWith(''))
  expect(screen.queryByRole('option', { name: /Mixer Machine/ })).toBeNull()
})

it('keeps categories fixed and saves new types under the chosen category',async()=>{
  const post = vi.spyOn(api,'post').mockResolvedValue({label:'New mill'})
  const user = setup(<Machines company="CK" admin write />)
  await user.click(await screen.findByText('Add New Machine'))
  const category = screen.getByRole('combobox',{name:'Machine category'})
  expect(within(category).getAllByRole('option').map(o=>o.textContent)).toEqual(['Select machine category','Production','Conversions'])
  await user.selectOptions(category,'Conversions')
  await user.click(screen.getByRole('button',{name:'Add new machine type'}))
  await user.type(screen.getByLabelText('Option name'),'New mill')
  await user.click(screen.getByRole('button',{name:'Save & use'}))
  expect(post).toHaveBeenCalledWith('/production-options',expect.objectContaining({
    field:'machine_type',parent:'Conversions',label:'New mill',conversion:true,production:false,
  }))
  await waitFor(()=>expect(screen.getByRole('textbox',{name:/Machine name/})).toHaveValue('New mill 01'))
})
