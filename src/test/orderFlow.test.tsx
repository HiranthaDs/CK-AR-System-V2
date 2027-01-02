import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '../components/Toast'
import { NewInvoice, NewOrder, OrderProfile } from '../components/OrderFlow'
import { FactoryForm, FactoryPanel } from '../components/Factory'
import { api } from '../lib/api'
import type { CustomerOrder } from '../types/api'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function setup(child: React.ReactNode, data: Record<string, unknown[]>) {
  vi.spyOn(api, 'list').mockImplementation((path) => {
    const items = data[path] ?? []
    return Promise.resolve({ items, page: 1, pages: 1, page_size: 100, total: items.length })
  })
  const post = vi.spyOn(api, 'post').mockResolvedValue({ invoice: { id: 'sale1' } })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>{child}</ToastProvider>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), post }
}
it('accepts an order beyond available stock and sends two unit prices', async () => {
  const { user, post } = setup(<NewOrder company="ck" />, {
    '/order-products': ['A', 'B'].map((id) => ({
      id,
      name: id,
      sku: id,
      selling_price: 40,
      verified: true,
      ready: 30,
      unpacked: 0,
    })),
  })
  await user.click(screen.getByText('Create customer order'))
  await user.type(screen.getByLabelText('Customer'), 'Buyer')
  await user.type(screen.getByLabelText('Phone'), '123')
  const product = await screen.findByLabelText('Product')
  product.focus()
  await user.keyboard('A')
  expect(screen.getByRole('listbox')).not.toHaveTextContent('B · B')
  await user.keyboard('{Enter}')
  expect(product).toHaveValue('A')
  expect(screen.getByLabelText('Unit price (LKR)')).toHaveValue(40)
  await user.type(screen.getByLabelText('Units'), '50')
  expect(screen.getByText(/20 beyond/)).toBeInTheDocument()
  await user.click(screen.getByText('Add product'))
  expect(post).not.toHaveBeenCalled()
  await user.selectOptions(screen.getAllByLabelText('Product')[1]!, 'B')
  await user.type(screen.getAllByLabelText('Units')[1]!, '4')
  expect(screen.getByText(/2,160.00/)).toBeVisible()
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByText('Confirm order'))
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/customer-orders',
      expect.objectContaining({
        customer: 'Buyer',
        items: [
          { item_id: 'A', qty: 50, price: 40 },
          { item_id: 'B', qty: 4, price: 40 },
        ],
      }),
      expect.any(String),
    ),
  )
})
it('limits invoice lines to this order and requires explicit unpacked release', async () => {
  const invoice = vi.fn()
  const order = { id: 'ord', order_no: 'ORD-1', status: 'confirmed' } as CustomerOrder
  const { user, post } = setup(
    <OrderProfile company="ck" order={order} invoice={invoice} payment={vi.fn()} canWrite />,
    {
      '/customer-order-shortages': [
        {
          id: 1,
          item_id: 'A',
          product_name: 'Clips',
          ordered: 50,
          fulfilled: 0,
          outstanding: 50,
          ready: 18,
          reserved: 2,
          unpacked: 10,
          unit_price: 100,
          reviewed: true,
          verified: true,
          revision: 3,
        },
        { id: 2, item_id: 'B', product_name: 'Frames', outstanding: 0 },
      ],
    },
  )
  await user.click(await screen.findByText('Release stock & create invoice'))
  await user.selectOptions(screen.getByLabelText('Order product'), 'A')
  expect(screen.queryByRole('option', { name: /Frames/ })).toBeNull()
  const qty = screen.getByLabelText('Deliver units')
  expect(qty).toHaveValue(20)
  expect(qty).toHaveAttribute('max', '30')
  await user.clear(qty)
  await user.type(qty, '30')
  const direct = screen.getByLabelText('Of which unpacked')
  await user.clear(direct)
  await user.type(direct, '10')
  await user.click(screen.getByText('Release & invoice'))
  expect(post).not.toHaveBeenCalled()
  await user.type(screen.getByLabelText('Unpacked delivery reason'),'Customer collection')
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByText('Release & invoice'))
  await waitFor(() => expect(invoice).toHaveBeenCalledWith('sale1'))
  expect(post).toHaveBeenCalledWith(
    '/order-deliveries',
    expect.objectContaining({
      order_id: 'ord',
      direct_confirmed: true,
      items: [{ item_id: 'A', qty: 30, unpacked: 10, revision: 3 }],
    }),
    expect.any(String),
  )
})
it('sorts bulk stock by RM type and calculates garbage before posting', async () => {
  const { user, post } = setup(<FactoryPanel company="ck" area="sort" write />, {
    '/factory/labels': [{ kind: 'Workflow' }, { kind: 'Waste', id: 'iron', name: 'Metal' }],
    '/factory/stores': [{ id: 'bulk', store: 'Bulk RM', qty: 500, rm_type: 'ABS' }],
    '/factory/crew': [{ id: 'e', name: 'Worker', status: 'active' }],
  })
  await user.click(await screen.findByText('Sort bulk RM', { selector: 'button' }))
  await user.selectOptions(screen.getByLabelText(/Source store/), 'bulk')
  expect(screen.getByRole('spinbutton', { name: /Input · kg/ })).toHaveValue(500)
  await user.type(screen.getByRole('spinbutton', { name: /Pure · kg/ }), '400')
  await user.click(screen.getByText(/Add waste/))
  await user.click(screen.getByRole('button', { name: 'Waste category' }))
  await user.click(screen.getByRole('option', { name: 'Metal' }))
  await user.type(screen.getByLabelText('Waste kg'), '90')
  expect(screen.getByText(/Auto garbage · 10 kg/)).toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
})

it('saves and selects a waste category inside sorting without posting the sort', async () => {
  const labels = [{ kind: 'Workflow', id: 'workflow', name: 'Staged' }]
  const { user, post } = setup(<FactoryPanel company="ck" area="sort" write />, {
    '/factory/labels': labels,
    '/factory/stores': [{ id: 'bulk', store: 'Bulk RM', qty: 500, rm_type: 'ABS' }],
  })
  post.mockImplementationOnce(() => {
    labels.push({ kind: 'Waste', id: 'new-id', name: 'Soft plastic' })
    return Promise.resolve({ id: 'new-id' })
  })
  await user.click(await screen.findByText('Sort bulk RM', { selector: 'button' }))
  await user.selectOptions(screen.getByLabelText(/Source store/), 'bulk')
  await user.click(screen.getByText('Add waste'))
  await user.type(screen.getByLabelText('Waste kg'), '20')
  const picker = screen.getByRole('button', { name: 'Waste category' })
  await user.click(picker)
  await user.type(screen.getByLabelText('New Waste category'), 'Soft   plastic')
  await user.click(screen.getByRole('button', { name: 'Save & use' }))
  await waitFor(() => expect(picker).toHaveTextContent('Soft plastic'))
  expect(screen.getByLabelText('Waste kg')).toHaveValue(20)
  expect(post).toHaveBeenCalledWith('/factory', { action: 'label', kind: 'Waste', name: 'Soft plastic' }, expect.any(String))
  await user.click(screen.getByText('Add waste'))
  await user.click(screen.getAllByRole('button', { name: 'Waste category' })[1]!)
  await user.type(screen.getByLabelText('New Waste category'), 'soft PLASTIC')
  await user.click(screen.getByRole('button', { name: 'Save & use' }))
  expect(await screen.findByText(/already used in another waste row/)).toBeVisible()
  expect(post).toHaveBeenCalledTimes(1)
})

it('shows documented progress and one invoice per shipment even with several products', async () => {
  const bill = {
    sale_id: 's1',
    invoice_no: 'INV-001',
    sale_date: '2026-12-01',
    total_amount: 3000,
    paid_amount: 1500,
    balance_due: 1500,
    reversed: false,
    quantity: 15,
    unpacked: 0,
  }
  setup(
    <OrderProfile
      company="ck"
      order={{ id: 'o1', order_no: 'ORD-1', status: 'in_progress' } as CustomerOrder}
      invoice={vi.fn()}
      payment={vi.fn()}
      canWrite={false}
    />,
    {
      '/customer-order-shortages': ['A', 'B'].map((name, i) => ({
        id: i + 1,
        product_name: name,
        ordered: 25,
        fulfilled: 15,
        outstanding: 10,
        reviewed: true,
      })),
      '/order-deliveries': ['A', 'B'].map((name, i) => ({ ...bill, id: 's1-' + i, product_name: name })),
    },
  )
  const progress = await screen.findByRole('progressbar')
  expect(progress).toHaveAttribute('value', '30')
  expect(progress).toHaveAttribute('max', '50')
  expect(screen.getByText(/60%/)).toBeInTheDocument()
  expect(screen.getAllByText(/INV-001/)).toHaveLength(1)
})

it('uses the selected saved contact, distinguishes namesakes and clears stale details for manual entry', async () => {
  const { user } = setup(<NewOrder company="ck" />, {
    '/order-products': [],
    '/sales-customers': [
      { id: 'a', name: 'Test buyer', phone: '0771', address: 'Shop A' },
      { id: 'b', name: 'Test buyer', phone: '0772', address: 'Shop B' },
    ],
  })
  await user.click(screen.getByText('Create customer order'))
  const input = screen.getByLabelText('Customer')
  await user.type(input, 'Test')
  await user.click(await screen.findByRole('option', { name: /0772/ }))
  expect(input).toHaveValue('Test buyer')
  expect(screen.getByLabelText('Phone')).toHaveValue('0772')
  expect(screen.getByLabelText('Delivery address')).toHaveValue('Shop B')
  await user.clear(input)
  await user.type(input, 'New customer')
  expect(screen.getByLabelText('Phone')).toHaveValue('')
  expect(screen.getByLabelText('Delivery address')).toHaveValue('')
})
it('prefills only available units for the current order and supports a smaller release', async () => {
  const order = { id: 'ord', order_no: '0001', status: 'confirmed' } as CustomerOrder
  const { user, post } = setup(
    <OrderProfile order={order} canWrite company="ck" invoice={vi.fn()} payment={vi.fn()} />,
    {
      '/customer-order-shortages': [
        {
          id: 1,
          item_id: 'A',
          product_name: 'Clips',
          ordered: 50,
          fulfilled: 0,
          outstanding: 50,
          ready: 25,
          reserved: 5,
          unpacked: 0,
          unit_price: 100,
          reviewed: true,
          verified: true,
          revision: 4,
        },
        {
          id: 2,
          item_id: 'B',
          product_name: 'No stock',
          outstanding: 50,
          ready: 0,
          reserved: 0,
          unpacked: 0,
          verified: true,
          reviewed: true,
        },
      ],
    },
  )
  expect(await screen.findByText('Reserve')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'Set due date' })).toHaveLength(2)
  expect(screen.getByText('30', { selector: 'b' })).toBeInTheDocument()
  await user.click(await screen.findByText('Sell available stock'))
  const units = screen.getByLabelText('Deliver units')
  expect(units).toHaveValue(30)
  expect(screen.getByLabelText('Order product')).toHaveValue('A')
  await user.clear(units)
  await user.type(units, '20')
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByText('Release & invoice'))
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/order-deliveries',
      expect.objectContaining({
        order_id: 'ord',
        items: [{ item_id: 'A', qty: 20, revision: 4, unpacked: 0 }],
      }),
      expect.any(String),
    ),
  )
})

const baseOrder = {
  id: 'order-1',
  order_no: '0001',
  status: 'confirmed',
  customer_name: 'Buyer A',
  customer_phone: '0771234567',
  order_date: '2025-01-01',
  total_amount: 5000,
}
const orderLine = {
  id: 1,
  order_no: '0001',
  status: 'in_progress',
  item_id: 'A',
  product_name: 'Clips',
  ordered: 50,
  outstanding: 50,
  ready: 20,
  reserved: 5,
  unpacked: 5,
  unit_price: 100,
  verified: true,
  reviewed: true,
  revision: 4,
}
it('finds an open order across years and invoices only this shipment through the order endpoint', async () => {
  const invoice = vi.fn()
  const { user, post } = setup(
    <NewInvoice company="ck" close={vi.fn()} direct={vi.fn()} invoice={invoice} />,
    {
      '/customer-orders': [baseOrder, { ...baseOrder, id: 'closed', order_no: '0002', status: 'completed' }],
      '/customer-order-shortages': [
        orderLine,
        {
          ...orderLine,
          id: 2,
          item_id: 'B',
          product_name: 'Second item',
          ready: 0,
          reserved: 0,
          unpacked: 0,
        },
      ],
    },
  )
  await user.type(screen.getByRole('searchbox'), '#1')
  await user.click(await screen.findByText('#0001'))
  expect(api.list).toHaveBeenCalledWith(
    '/customer-orders',
    expect.objectContaining({ order_no: '0001', invoice_only: true }),
    expect.anything(),
  )
  expect(api.list).toHaveBeenCalledWith(
    '/customer-order-shortages',
    expect.objectContaining({ order_no: '0001' }),
    expect.anything(),
  )
  const qty = await screen.findByLabelText('Deliver units')
  expect(qty).toHaveValue(30)
  expect(screen.getByLabelText('Of which unpacked')).toHaveValue(5)
  expect(screen.queryByRole('option', { name: /Second item/ })).toBeNull()
  await user.clear(qty)
  await user.type(qty, '20')
  expect(screen.getByLabelText('Of which unpacked')).toHaveValue(0)
  expect(screen.getByText(/30 left after delivery/)).toBeVisible()
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByText('Release & invoice'))
  await waitFor(() => expect(invoice).toHaveBeenCalledWith('sale1'))
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith(
    '/order-deliveries',
    expect.objectContaining({
      order_id: 'order-1',
      items: [{ item_id: 'A', qty: 20, unpacked: 0, revision: 4 }],
    }),
    expect.any(String),
  )
})
it('rejects closed and mismatched orders and keeps direct sale a deliberate choice', async () => {
  const direct = vi.fn()
  const { user, post } = setup(
    <NewInvoice company="ar" close={vi.fn()} direct={direct} invoice={vi.fn()} />,
    {
      '/customer-orders': [
        baseOrder,
        ...['pending', 'completed', 'cancelled'].map((status) => ({
          ...baseOrder,
          id: status,
          status,
          order_no: status,
        })),
      ],
      '/customer-order-shortages': [{ ...orderLine, order_no: '0003' }],
    },
  )
  await user.type(screen.getByRole('searchbox'), 'Buyer')
  await screen.findByText('#0001')
  expect(screen.getAllByText(/Choose →/)).toHaveLength(1)
  expect(api.list).toHaveBeenCalledWith(
    '/customer-orders',
    expect.objectContaining({ q: 'Buyer', invoice_only: true }),
    expect.anything(),
  )
  await user.click(screen.getByText('#0001'))
  expect(await screen.findByText('Order unavailable')).toBeVisible()
  expect(screen.queryByText('Release & invoice')).toBeNull()
  await user.click(screen.getByText('Change order'))
  await user.click(screen.getByText('Direct sale'))
  expect(direct).toHaveBeenCalledOnce()
  expect(post).not.toHaveBeenCalled()
})

it('requires a physical count before releasing an unverified order item', async () => {
  const { user, post } = setup(
    <NewInvoice company="ck" canVerify close={vi.fn()} direct={vi.fn()} invoice={vi.fn()} />,
    {
      '/customer-orders': [baseOrder],
      '/customer-order-shortages': [{ ...orderLine, verified: false }],
      '/inventory/packing': [
        { company_id: 'ck', item_id: 'A', name: 'Clips', unclassified: 30, total: 30, packed: 0, reserved: 0, verified: false },
      ],
    },
  )
  await user.click(await screen.findByText('#0001'))
  await user.click(await screen.findByText('Verify stock'))
  expect(await screen.findByText(/Packed in opening count/)).toBeVisible()
  expect(screen.queryByText('Release & invoice')).toBeNull()
  expect(post).not.toHaveBeenCalled()
})

it('calculates production hours across midnight and rejects equal times', async () => {
  const { user } = setup(<FactoryPanel company="ck" area="run" write />, {
    '/factory/labels': [{ kind: 'Workflow' }],
    '/shift-settings': [{ day_start: '07:15:00', day_end: '16:45:00', night_start: '16:45:00', night_end: '07:15:00' }],
  })
  await user.click(await screen.findByRole('button', { name: 'Record production run' }))
  await waitFor(() => expect(screen.getByLabelText(/Start time/)).toHaveValue('07:15'))
  expect(screen.getByLabelText(/End time/)).toHaveValue('16:45')
  expect(screen.getByLabelText(/Working hours/)).toHaveValue(9.5)
  await user.selectOptions(screen.getByLabelText('Shift'), 'Night')
  expect(screen.getByLabelText(/Start time/)).toHaveValue('16:45')
  expect(screen.getByLabelText(/End time/)).toHaveValue('07:15')
  expect(screen.getByLabelText(/Working hours/)).toHaveValue(14.5)
  fireEvent.change(screen.getByLabelText(/Start time/), { target: { value: '22:30' } })
  fireEvent.change(screen.getByLabelText(/End time/), { target: { value: '06:00' } })
  expect(screen.getByLabelText(/Working hours/)).toHaveValue(7.5)
  fireEvent.change(screen.getByLabelText(/End time/), { target: { value: '22:30' } })
  expect(screen.getByText(/They must differ/)).toBeVisible()
})

it('keeps installment plans independent from receipts and release invoices',async()=>{
  const {user,post}=setup(
    <OrderProfile company="ck" order={baseOrder as CustomerOrder} canWrite invoice={vi.fn()} payment={vi.fn()} initial="Installments"/>,
    {'/customer-order-shortages':[orderLine]},
  )
  await user.click(await screen.findByText('Add installment'))
  fireEvent.change(await screen.findByLabelText('Due date'),{target:{value:'2027-01-20'}})
  await user.type(screen.getByLabelText('Planned amount'),'300')
  await user.click(screen.getByText('Save installment'))
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith('/order-installments',{order_id:'order-1',amount:300,due_date:'2027-01-20'},expect.any(String))
})

it('registers a pending cheque against the selected order without posting an invoice',async()=>{
  const {user,post}=setup(
    <OrderProfile company="ck" order={baseOrder as CustomerOrder} canWrite invoice={vi.fn()} payment={vi.fn()} initial="Payments"/>,
    {'/customer-order-shortages':[orderLine]},
  )
  await user.click(await screen.findByText('Receive advance'))
  await user.selectOptions(screen.getByLabelText('Method'),'cheque')
  await user.type(screen.getByLabelText('Amount received'),'200')
  await user.type(screen.getByLabelText('Bank'),'Sample')
  await user.type(screen.getByLabelText('Cheque number'),'123')
  fireEvent.change(screen.getByLabelText('Cheque date'),{target:{value:'2027-01-20'}})
  await user.click(screen.getByRole('button',{name:/Register cheque/}))
  expect(post).toHaveBeenCalledTimes(1)
  expect(post).toHaveBeenCalledWith('/customer-funds',expect.objectContaining({
    order_id:'order-1',action:'receive',method:'cheque',cheque_no:'123',amount:200,
  }),expect.any(String))
})

it('uses the inspected product ID for QC sale pricing and clears overrides when the run changes', async () => {
  const { user } = setup(<FactoryForm action="qc" company="ck" selected="a" canSell
    labels={[]} stock={[]} initialProduct={null} close={vi.fn()}
    inspections={['a', 'b'].map(id => ({ id, product_id: 'p-' + id, product: 'Same name', reference_no: id,
      production_date: '2027-01-01', produced: 10, pending: 10, passed: 0, damaged: 0 }))} />, {
    '/order-products': [{ id: 'p-a', selling_price: 35 }, { id: 'p-b', selling_price: 80 }],
  })
  await user.selectOptions(screen.getByLabelText('Approved units'), 'sale')
  const price = screen.getByLabelText(/Unit price/)
  await waitFor(() => expect(price).toHaveValue(35))
  await user.clear(price)
  await user.type(price, '41')
  expect(price).toHaveValue(41)
  await user.selectOptions(screen.getByLabelText(/Run · product/), 'b')
  expect(price).toHaveValue(80)
})
