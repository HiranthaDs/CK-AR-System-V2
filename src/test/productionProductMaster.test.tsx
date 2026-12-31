import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { api } from '../lib/api'
import { ProductionPage } from '../pages/ProductionPage'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('renders live material queues and machine availability in the production command center', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    as_of: '2026-11-19', month: '2026-11', today_runs: 2, today_input_kg: 60,
    today_output_quantity: 120, month_runs: 8, month_input_kg: 480,
    month_output_quantity: 960, bulk_item_count: 1, chip_item_count: 1,
    bulk_value: 5000, chip_value: 3000, recent_daily: [],
  })
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = path === '/factory/stores' ? [
      { id: 'bulk-1', rm_id: 'rm-1', rm_type: 'ABS', store: 'Bulk RM', qty: 40 },
    ] : path === '/factory/labels' ? [
      { id: 'workflow', kind: 'Workflow', name: 'Staged production' },
    ] : path === '/factory/qc' ? [
      { id: 'inspection-1', reference_no: 'RUN-001', production_date: '2026-11-19', product: 'Frame stand', produced: 10, pending: 3, passed: 7, damaged: 0 },
    ] : path === '/machines' ? [
      { id: 'machine-1', name: 'Press 1', status: 'Active', operational_state: 'Operational' },
      { id: 'machine-2', name: 'Press 2', status: 'Active', operational_state: 'Idle' },
      { id: 'machine-3', name: 'Press 3', status: 'Under Repair', operational_state: 'Maintenance' },
    ] : []
    return Promise.resolve({ items, total: items.length, page: 1, page_size: 100, pages: items.length ? 1 : 0 })
  })

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider><ProductionPage company="ck" year={2026} permissions={['production.write', 'inventory.write']} /></ToastProvider>
    </QueryClientProvider>,
  )

  expect(await screen.findByRole('heading', { name: 'Production Command Center' })).toBeInTheDocument()
  expect(await screen.findByText('Material flow')).toBeInTheDocument()
  expect(screen.getByText('Work queue')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Sort Bulk RM/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /Quality checks/ })).toHaveTextContent('3 pcs')
  expect(screen.getByText('Machine availability')).toBeInTheDocument()
  expect(screen.getByText('1 / 3 operational')).toBeInTheDocument()
})

describe('production Product Master selection', () => {
  it('uses shift and product dropdowns and fills the exact saved selling price', async () => {
    const user = userEvent.setup()
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    vi.spyOn(api, 'get').mockResolvedValue({
      as_of: '2026-11-19', month: '2026-11', today_runs: 0, today_input_kg: 0,
      today_output_quantity: 0, month_runs: 0, month_input_kg: 0, month_output_quantity: 0,
      bulk_item_count: 0, chip_item_count: 0, bulk_value: 0, chip_value: 0, recent_daily: [],
    })
    const list = vi.spyOn(api, 'list').mockImplementation((path) => {
      const items = path === '/machines' ? [{
        id: '00000000-0000-4000-8000-000000000004', status: 'Active', category: 'Production',
        name: 'Injection 01', kind: 'Injection Molding Machine', location: 'Block A',
      }] : path === '/production-options' ? [
        { field: 'machine_category', label: 'Production', active: true },
        { field: 'machine_type', parent: 'Production', label: 'Injection Molding Machine', active: true, production: true },
      ] : path === '/employees' ? [{
        id: '00000000-0000-4000-8000-000000000001', name: 'Production Worker', employee_no: 'EMP-001',
      }] : path === '/inventory/chips' ? [{
        item_id: '00000000-0000-4000-8000-000000000002', item_name: 'Black chips',
        quantity_on_hand: 100, average_unit_cost: 300,
      }] : path === '/products' ? [{
        id: '00000000-0000-4000-8000-000000000003', sku: 'PRD-001', name: 'Frame Stand Pro',
        product_category:'Sample group', stage: 'finished', unit: 'piece', is_active: true, product_type: 'Frame Stand', selling_price: 2250,
      }] : []
      return Promise.resolve({ items, total: items.length, page: 1, page_size: 50, pages: items.length ? 1 : 0 })
    })

    render(
      <QueryClientProvider client={queryClient}>
        <ToastProvider><ProductionPage company="ck" year={2026} permissions={['production.write','inventory.write']} /></ToastProvider>
      </QueryClientProvider>,
    )

    await user.click(await screen.findByRole('button', { name: 'Record production' }))
    const dialog = screen.getByRole('dialog', { name: 'Record production run' })

    fireEvent.change(within(dialog).getByLabelText(/Start time/), { target: { value: '22:15' } })
    fireEvent.change(within(dialog).getByLabelText(/End time/), { target: { value: '05:45' } })
    expect(within(dialog).getByLabelText(/Working hours/)).toHaveValue(7.5)
    expect(screen.queryByText('Existing final product (optional)')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Final product name' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Shift' }), 'Night')
    expect(screen.getByRole('combobox', { name: 'Shift' })).toHaveValue('Night')

    await user.selectOptions(screen.getByRole('combobox',{name:'Product category'}),await screen.findByRole('option',{name:'Sample group'}))
    await user.selectOptions(screen.getByRole('combobox',{name:'Product type'}),'Frame Stand')
    const productSelect = screen.getByRole('combobox', { name: 'Final product name' })
    await user.selectOptions(productSelect,await screen.findByRole('option', { name: /Frame Stand Pro/ }))

    const sellingPrice = screen.getByLabelText<HTMLInputElement>(/Selling price/)
    expect(sellingPrice).toHaveValue(2250)
    expect(sellingPrice).toHaveAttribute('readonly')
    expect(screen.getByLabelText(/Product type/)).toHaveValue('Frame Stand')
    expect(dialog).toBeInTheDocument()
    const machine = screen.getByRole('combobox', {name: 'Machine'})
    await user.selectOptions(machine, '00000000-0000-4000-8000-000000000004')
    await user.selectOptions(screen.getByRole('combobox', {name: 'Shift'}), '')
    await user.click(screen.getByRole('combobox', {name: 'Operator'}))
    await user.click(await screen.findByRole('option', {name: /Production Worker/}))
    await user.click(screen.getByRole('combobox', {name: 'Converted chip'}))
    await user.click(await screen.findByRole('option', {name: /Black chips/}))
    const input = screen.getByRole('spinbutton', {name: /Chip input/})
    await user.clear(input)
    await user.type(input, '101')
    await user.type(screen.getByRole('spinbutton', {name: /Output quantity/}), '5')
    await user.click(screen.getByRole('button', {name: 'Save production'}))
    expect(await screen.findByText(/Input cannot exceed the available 100 kg/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', {name: 'Cancel'}))
    await user.click(screen.getByRole('button', {name: 'Record production'}))
    expect(screen.getByRole('combobox', {name: 'Final product name'})).toHaveValue('')
    expect(screen.getByRole('combobox', {name: 'Machine'})).toHaveValue('')
    expect(screen.getByRole('spinbutton', {name: /Chip input/})).toHaveValue(0)
    await waitFor(() => expect(list).toHaveBeenCalledWith('/products', expect.objectContaining({
      page_size: 100,
    }), expect.any(AbortSignal)))
  })
})

it('keeps a read-only catalogue free of creation and mutation actions',async()=>{
  vi.spyOn(api,'get').mockResolvedValue({recent_daily:[]})
  vi.spyOn(api,'list').mockResolvedValue({items:[{name:'Sample product',id:'sample',is_active:true}],total:1,page:1,pages:1,page_size:30})
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <ProductionPage company="ar" year={2027} permissions={['production.read']}/>
  </ToastProvider></QueryClientProvider>)
  await userEvent.setup().click(screen.getByRole('tab',{name:'Master'}))
  expect(await screen.findByText('Sample product')).toBeInTheDocument()
  expect(screen.queryByRole('button',{name:/Add product|New product|Record production|Edit|Reverse/})).toBeNull()
})

const menuCases = [
  ['Bulk RM', 'inventory.write', ['Invoice', 'Edit', 'Reverse']],
  ['Bulk RM rates', 'inventory.write', ['Edit', 'Deactivate']],
  ['Conversions', 'inventory.write', ['Edit', 'Reverse']],
  ['Rate master', 'inventory.write', ['Edit', 'Deactivate']],
  ['Production runs', 'production.write', ['Edit', 'Reverse']],
] as const

describe.each(menuCases)('%s contextual actions', (tab, permission, actions) => {
  async function openList(permissions: string[]) {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockResolvedValue({ recent_daily: [], purchase_items: [], invoice_no: 'QA-1' })
    const row = {
      id: 'sample', reference_no: 'QA-1', status: 'posted', effective_from: '2026-12-01',
      work_date: '2026-12-01', purchase_date: '2026-12-01', production_date: '2026-12-01',
      conversion_date: '2026-12-01', workers: [], lines: [], items: [],
    }
    vi.spyOn(api, 'list').mockImplementation(path => {
      const items = path.endsWith('-machine-output') ? [] : [row]
      return Promise.resolve({ items, total: items.length, page: 1, pages: 1, page_size: 30 })
    })
    render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
      <ProductionPage company="ck" year={2026} permissions={permissions}/>
    </ToastProvider></QueryClientProvider>)
    if (tab === 'Rate master' || tab === 'Bulk RM rates') {
      await user.click(screen.getByRole('tab', { name: 'Master' }))
      await user.click(screen.getByRole('button', { name: tab }))
    } else await user.click(screen.getByRole('tab', { name: tab }))
    await waitFor(() => expect(document.querySelectorAll('tbody tr')).toHaveLength(1))
    return user
  }

  for (const action of actions) {
    it('opens the dialog for ' + action, async () => {
      const user = await openList([permission])
      expect(screen.queryByRole('button', { name: action })).toBeNull()
      await user.click(screen.getByRole('button', { name: 'Actions' }))
      await user.click(screen.getByRole('button', { name: action }))
      const name = action === 'Invoice' ? /Invoice QA-1/ : action === 'Edit' ? /Correct|Edit/ : /Reverse|Deactivate/
      expect(await screen.findByRole('dialog', { name })).toBeInTheDocument()
    })
  }

  it('restricts mutations for readers', async () => {
    const user = await openList(['production.read', 'inventory.read'])
    if (tab === 'Bulk RM') {
      await user.click(screen.getByRole('button', { name: 'Actions' }))
      expect(screen.getByRole('button', { name: 'Invoice' })).toBeEnabled()
    } else {
      expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull()
    }
    for (const name of ['Edit', 'Reverse', 'Deactivate']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  })
})

it('shows category tabs on an empty catalogue and keeps manual names across dependent choices', async () => {
  const user = userEvent.setup()
  const types = {
    'Frame Stand': ['Double Side Stand', 'Single Side Stand', 'Multi Side Stand', 'Arrow Head Stand'],
    'Head Clip': ['Head Clip Large', 'Head Clip Small', 'Arrow Head'],
    'Hanger Clip': ['Crocodile Clip Large', 'Crocodile Clip Small', 'Normal Hanger Clip'],
  }
  const options = Object.entries(types).flatMap(([category, labels]) => [
    { field: 'product_category', parent: '', label: category },
    ...labels.map(label => ({field: 'product_type', parent: category, label})),
  ]).map((row, id) => ({ ...row, active: true, id: String(id) }))
  vi.spyOn(api, 'get').mockResolvedValue({ recent_daily: [] })
  vi.spyOn(api, 'list').mockImplementation(path => {
    const items = path === '/production-options' ? options : []
    return Promise.resolve({ items, total: items.length, page: 1, pages: 1, page_size: 100 })
  })
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <ProductionPage company="ck" year={2026} permissions={['production.write']}/>
  </ToastProvider></QueryClientProvider>)
  await user.click(screen.getByRole('tab', { name: 'Master' }))
  for (const name of ['All Products', ...Object.keys(types)]) expect(screen.getByRole('button', { name })).toBeEnabled()
  await user.click(await screen.findByRole('button', { name: 'Add New Product' }))
  const post=vi.spyOn(api,'post').mockImplementation(async (_path,body)=>{
    const row=body as (typeof options)[number]
    options.push({...row,id:String(options.length)})
    return await Promise.resolve({label:row.label})
  })
  const category = screen.getByRole('button', {name: 'Product category'})
  const kind = () => screen.getByRole('button', {name: 'Product type'})
  const name = screen.getByRole('textbox', {name: /Product name/})
  expect(kind()).toBeDisabled()
  const add = async (label:string,value:string)=>{
    await user.click(screen.getByRole('button',{name:label}))
    await user.type(screen.getByLabelText('New '+label),value)
    await user.click(screen.getByRole('button',{name:'Save & use'}))
    await waitFor(()=>expect(screen.queryByRole('dialog',{name:label})).toBeNull())
  }
  for (const [group, choices] of Object.entries(types)) {
    await user.click(category)
    await user.click(within(screen.getByRole('dialog',{name:'Product category'})).getByRole('option',{name:group}))
    await user.click(kind())
    const dialog=within(screen.getByRole('dialog',{name:'Product type'}))
    expect(dialog.getAllByRole('option').map(o=>o.textContent)).toEqual(choices)
    await user.click(dialog.getByRole('option',{name:choices[0]!}))
    if (group === 'Frame Stand') {
      await add('Size (inches)','24')
      expect(name).toHaveValue('24" Double Side Stand')
    } else {
      expect(screen.queryByRole('button',{name:'Size (inches)'})).toBeNull()
      expect(name).toHaveValue(choices[0])
    }
  }
  await user.clear(name)
  await user.type(name, 'Custom name')
  await add('Product category','Brackets')
  const tabs = within(screen.getByRole('navigation', { name: 'Product categories', hidden: true }))
  expect(tabs.getByRole('button', { name: 'Brackets', hidden: true })).toBeInTheDocument()
  await add('Product type','Metal')
  expect(post).toHaveBeenCalledWith('/production-options',expect.objectContaining({parent:'Brackets',field:'product_type',label:'Metal'}))
  expect(name).toHaveValue('Custom name')
  const publish = screen.getByRole('checkbox', { name: /Show in Public Catalogue/ })
  expect(publish).not.toBeChecked()
  await user.click(publish)
  await user.type(screen.getByLabelText('Available colours'), 'Blue, Green')
  fireEvent.change(screen.getByLabelText(/Selling price/), {target:{value:'110'}})
  await user.click(screen.getByRole('button', {name:'Save product'}))
  await waitFor(() => expect(post).toHaveBeenCalledWith('/products',expect.objectContaining({
    show_in_catalog: true, catalog_colours: 'Blue, Green', name: 'Custom name', product_category: 'Brackets',
  })))
  await waitFor(() => expect(tabs.getByRole('button', { name: 'Brackets' })).toHaveAttribute('aria-pressed', 'true'))
})

it('combines catalogue checks with custom categories and status without granting write access', async () => {
  const user = userEvent.setup()
  vi.spyOn(api, 'get').mockResolvedValue({ recent_daily: [] })
  vi.spyOn(api, 'list').mockImplementation(path => {
    const items = path === '/products' ? [
      {id:'1',name:'White hook',product_category:'Custom',product_type:'Hook',is_active:true,selling_price:40},
      {id:'2',name:'Green hook',product_category:' custom ',product_type:'Hook',is_active:false,selling_price:50,image_url:'hook.png'},
    ] : path === '/production-options' ? [
      {field:'product_category',label:'Custom',parent:'',active:true},
      {field:'product_category',label:'HICH',parent:'',active:true},
      {field:'product_category',label:'Retired',parent:'',active:false},
      {field:'product_type',label:'Hook',parent:'Custom',active:true},
    ] : []
    return Promise.resolve({items,total:items.length,page:1,pages:1,page_size:100})
  })
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider>
    <ProductionPage company="ck" year={2026} permissions={['production.read']}/>
  </ToastProvider></QueryClientProvider>)
  await user.click(screen.getByRole('tab', {name:'Master'}))
  await user.click(await screen.findByRole('button', { name: 'HICH' }))
  expect(screen.getByText('No products match these filters.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retired' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Hook' })).toBeNull()
  expect(screen.getAllByRole('button', { name: /^custom$/i })).toHaveLength(1)
  await user.click(await screen.findByRole('button',{name:'View Missing photo details'}))
  await user.click(screen.getByRole('button',{name:'Custom'}))
  expect(screen.getByText('White hook')).toBeInTheDocument()
  expect(screen.queryByText('Green hook')).toBeNull()
  await user.selectOptions(screen.getByLabelText('Product status'),'false')
  expect(screen.getByText('No products match these filters.')).toBeInTheDocument()
  await user.click(screen.getByRole('button',{name:'Reset filters'}))
  expect(screen.getByText('Green hook')).toBeInTheDocument()
  expect(screen.queryByRole('button',{name:'Add New Product'})).toBeNull()
})
