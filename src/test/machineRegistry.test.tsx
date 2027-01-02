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
it('resets dependent choices, numbers by type and saves a new location through the picker', async () => {
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  const user = setup(<Machines company="CK" admin write />)
  await user.click(await screen.findByText('Add New Machine'))
  const form = within(screen.getByRole('dialog'))
  const select = (name: string) => form.getByRole('combobox', { name })
  const category = select('Machine category')
  expect(form.getByRole('button',{name:'Machine type'})).toBeDisabled()
  await user.selectOptions(category, 'Production')
  const openTypes = async () => {
    await user.click(form.getByRole('button',{name:'Machine type'}))
    return within(screen.getByRole('dialog',{name:'Machine type'}))
  }
  const kind=await openTypes()
  expect(kind.getAllByRole('option').map(o=>o.textContent)).toEqual([injection,'Packing Machine','Assembly Machine'])
  await user.click(kind.getByRole('option',{name:injection}))
  expect(form.getByRole('textbox', { name: /Machine name/ })).toHaveValue(injection + ' 03')
  const preview = form.getByLabelText('Machine preview')
  expect(preview).toHaveTextContent('Eligible for production runs')
  await user.selectOptions(category, 'Conversions')
  expect(preview).not.toHaveTextContent('Eligible for production runs')
  expect(form.getByRole('button',{name:'Machine type'})).toHaveTextContent('Select machine type')
  const updated=await openTypes()
  expect(updated.getAllByRole('option').map(o=>o.textContent)).toEqual(types)
  await user.click(updated.getByRole('option',{name:'Other'}))
  const name = form.getByRole('textbox', { name: /Machine name/ })
  expect(name).toHaveValue('Other 01')
  await user.clear(name)
  await user.type(name, 'Custom unit')
  expect(preview).toHaveTextContent('Custom unit')
  expect(preview).toHaveTextContent('Eligible for conversions')
  await user.selectOptions(select('Status'), 'Inactive')
  expect(preview).toHaveTextContent('Unavailable for new work')
  await user.selectOptions(select('Status'), 'Active')
  post.mockResolvedValueOnce({ label: 'Workshop' })
  await user.click(form.getByRole('button', { name: 'Location' }))
  await user.type(screen.getByLabelText('New Location'), 'Workshop')
  await user.click(screen.getByRole('button', { name: 'Save & use' }))
  await waitFor(() => expect(form.getByRole('button', { name: 'Location' })).toHaveTextContent('Workshop'))
  expect(post).toHaveBeenCalledWith('/production-options', expect.objectContaining({ field: 'location', label: 'Workshop' }))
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
  expect(within(category).getAllByRole('option').map(o=>o.textContent)).toEqual(['Select machine category','Production','Conversions','Washing','Dryer','Hopper Dryer'])
  await user.selectOptions(category,'Conversions')
  const trigger=screen.getByRole('button',{name:'Machine type'})
  await user.click(trigger)
  post.mockRejectedValueOnce(new Error('Option could not be saved'))
  await user.type(screen.getByLabelText('Search Machine type'),'  New   mill ')
  expect(screen.getByLabelText('New Machine type')).toHaveValue('  New   mill ')
  await user.click(screen.getByRole('button',{name:'Save & use'}))
  expect(await screen.findByRole('alert')).toHaveTextContent('Option could not be saved')
  expect(trigger).toHaveTextContent('Select machine type')
  await user.click(screen.getByRole('button',{name:'Save & use'}))
  expect(post).toHaveBeenCalledWith('/production-options',expect.objectContaining({
    field:'machine_type',parent:'Conversions',label:'New mill',conversion:true,production:false,
  }))
  await waitFor(()=>expect(screen.getByRole('textbox',{name:/Machine name/})).toHaveValue('New mill 01'))
  await user.click(trigger)
  await user.type(screen.getByLabelText('New Machine type'),' cRUSHER    machine{Enter}')
  await waitFor(()=>expect(trigger).toHaveTextContent('Crusher Machine'))
  expect(post).toHaveBeenCalledTimes(2)
  await user.selectOptions(category,'Production')
  const productionTrigger=screen.getByRole('button',{name:'Machine type'})
  await user.click(productionTrigger)
  expect(within(screen.getByRole('dialog',{name:'Machine type'})).queryByRole('option',{name:'Crusher Machine'})).toBeNull()
  await user.type(screen.getByLabelText('New Machine type'),'Cancelled')
  await user.keyboard('{Escape}')
  expect(productionTrigger).toHaveTextContent('Select machine type')
  expect(post).toHaveBeenCalledTimes(2)
})

it('validates the profile date range before export and opens the existing status workflow', async () => {
  const user = setup(<Machines company="CK" admin write />)
  await user.click(await screen.findByRole('button', {name: injection + ' 01'}))
  const profile = within(screen.getByRole('dialog'))
  await user.type(profile.getByLabelText('From'), '2026-12-30')
  await user.type(profile.getByLabelText('To'), '2026-12-29')
  expect(profile.getByRole('alert')).toHaveTextContent('Choose an end date')
  expect(profile.queryByRole('button', {name:'Download PDF'})).toBeNull()
  await user.click(profile.getByRole('button', {name:'Reset dates'}))
  expect(profile.getByLabelText('From')).toHaveValue('')
  expect(profile.getByLabelText('To')).toHaveValue('')
  await user.click(await profile.findByRole('button',{name:'Change status'}))
  expect(await screen.findByRole('combobox',{name:'Next status'})).toBeInTheDocument()
})

it.each(['Washing', 'Dryer', 'Hopper Dryer'])('registers %s under the correct conversion type', async group => {
  const user = setup(<Machines company="CK" admin write />)
  const post = vi.spyOn(api, 'post').mockResolvedValue({})
  await user.click(await screen.findByRole('tab', { name: group }))
  await user.click(screen.getByText('Add New Machine'))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByRole('combobox', { name: 'Machine category' })).toHaveValue(group)
  expect(dialog.getByLabelText(/Machine type/)).toHaveValue(group + ' Machine')
  expect(dialog.getByLabelText(/Machine name/)).toHaveValue(group + ' Machine 01')
  await user.click(dialog.getByRole('button', { name: 'Location' }))
  await user.click(within(screen.getByRole('dialog', { name: 'Location' })).getByRole('option', { name: 'Block A' }))
  await user.click(dialog.getByText('Save Machine'))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/machines', expect.objectContaining({
    category: 'Conversions', kind: group + ' Machine', location: 'Block A',
  })))
  expect(post).toHaveBeenCalledWith('/production-options', expect.objectContaining({
    parent: 'Conversions', label: group + ' Machine', conversion: true,
  }))
})

it('keeps washers, dryers and hopper dryers separate when posting work', async () => {
  const stages = ['Washing', 'Dryer', 'Hopper Dryer']
  const units = stages.map(stage => ({
    ...machines[2], id: stage, name: stage + ' 01', kind: stage + ' Machine',
  }))
  vi.spyOn(api, 'list').mockImplementation(path => {
    const items = path === '/machines' ? units : [...options, ...units.map(unit => ({
      field: 'machine_type', parent: 'Conversions', label: unit.kind, conversion: true, active: true,
    }))]
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  render(<QueryClientProvider client={new QueryClient()}>
    {stages.map(stage => <MachineSelect key={stage} company="CK" conversion process={stage} value="" change={vi.fn()} />)}
  </QueryClientProvider>)
  await screen.findByText('Washing 01 - Block A')
  screen.getAllByRole<HTMLSelectElement>('combobox').forEach((select, index) => {
    expect(Array.from(select.options, option => option.value)).toEqual(['', stages[index]])
  })
})
