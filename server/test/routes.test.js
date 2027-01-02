// @vitest-environment node
import { URLSearchParams } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { authorize, matchRoute, routeManifest } from '../routes.js'

const expected = `
GET /employees/:employee_id/role-changes
GET /employees/:employee_id/production-activity
GET /employees/:employee_id/period
POST /employee-absences
GET /inventory/packing
GET /inventory/packing-history
GET /customer-order-shortages
POST /inventory/packing
POST /customer-order-fulfilment
GET /attendance/short-policies
GET /attendance/short-events
POST /attendance/short-policy
POST /attendance/short-payroll
POST /attendance/short-request
POST /attendance/short-review
POST /attendance/short-adjust
GET /factory/crew
GET /factory/labels
GET /factory/rate-methods
GET /factory/stores
GET /factory/events
GET /factory/sorting
GET /factory/waste-sales
GET /factory/qc
GET /sales-customers
GET /operation-choices
GET /order-products
GET /supplier-payables
GET /customer-funds
GET /order-stages
GET /order-position
GET /order-dues
GET /order-fund-summary
GET /sales-receipts
GET /order-deliveries
POST /factory
POST /customer-orders
POST /supplier-settlements
POST /customer-funds
POST /order-installments
POST /order-deliveries
GET /machine-postings
GET /production-machine-output
GET /conversion-machine-output
GET /production-options
GET /molds
GET /mold-catalog
GET /production-plans
POST /molds
POST /molds/update
POST /production-plans
POST /production-plans/cancel
GET /machines
GET /machine-events
GET /machine-activity
POST /machine-transitions
POST /machine-tickets
POST /machine-decommission
POST /production-options
POST /machines
POST /machine-events
GET /health/live
GET /field-suggestions
POST /field-suggestions/remove
GET /casual-shifts
POST /casual-shifts
POST /casual-shifts/:shift_id/checkout
DELETE /casual-shifts/:shift_id
GET /manpower-agencies
POST /manpower-agencies
PATCH /manpower-agencies/:agency_id
GET /manpower-workers
POST /manpower-workers
GET /manpower-invoices
GET /manpower-invoice-lines
POST /manpower-invoices
DELETE /manpower-invoices/:invoice_id
GET /manpower-payments
POST /manpower-payments
DELETE /manpower-payments/:payment_id
GET /casual-wages
POST /casual-wages
DELETE /casual-wages/:work_id
GET /attendance/reviews
GET /attendance/holidays
GET /attendance/roster
GET /attendance/rules
GET /attendance/settings
GET /attendance/clock
GET /attendance/ot-rate
POST /attendance/clock
GET /attendance/history
GET /attendance/days
GET /attendance/assignments
GET /attendance/punches
GET /attendance/punch-pairs
POST /attendance/import
POST /attendance/heartbeat
GET /attendance/monitor
GET /attendance/sync-status
POST /attendance/monitor
POST /attendance/punches/:id/resolve
GET /attendance/fingerprint/settings
GET /attendance/fingerprint/jobs
POST /attendance/fingerprint/settings
POST /attendance/fingerprint/jobs
POST /attendance/fingerprint/bulk-sync
GET /attendance/device-management
POST /attendance/reconciliation/preview
POST /attendance/reconciliation/replay
POST /attendance/fingerprint/collector
POST /attendance/holidays
POST /attendance/roster
POST /attendance/rules
POST /attendance/bulk-absence
POST /attendance/confirm-scan
POST /attendance/prepare
POST /attendance/settings
POST /attendance/days/:id/review
POST /attendance/leave-opening
POST /attendance/assignments
POST /attendance/devices
GET /health/ready
GET /public/catalog
GET /integrations/catalog/products
GET /me
GET /company-profile
PATCH /company-profile
GET /catalog-api-credential
POST /catalog-api-credential/rotate
DELETE /catalog-api-credential
GET /dashboard
GET /dashboard/owner
GET /employees
GET /employees/:employee_id
GET /employees/:employee_id/compensation-history
POST /employees
PATCH /employees/:employee_id
DELETE /employees/:employee_id
GET /conversion-types
POST /conversion-types
PATCH /conversion-types/:conversion_type_id
DELETE /conversion-types/:conversion_type_id
GET /piecework-rates
POST /piecework-rates
PATCH /piecework-rates/:rate_id
DELETE /piecework-rates/:rate_id
GET /bulk-rm-rates
POST /bulk-rm-rates
PATCH /bulk-rm-rates/:rate_id
DELETE /bulk-rm-rates/:rate_id
GET /daily-work
POST /daily-work
PATCH /daily-work/:work_id
DELETE /daily-work/:work_id
GET /salary-advances
POST /salary-advances
DELETE /salary-advances/:advance_id
GET /shift-settings
POST /shift-settings
GET /overtime
POST /overtime
PATCH /overtime/:overtime_id
DELETE /overtime/:overtime_id
GET /open-earnings
GET /inventory/summary
GET /inventory/watch
GET /inventory/ledger
POST /inventory/minimum
GET /inventory/bulk
GET /inventory/chips
GET /inventory/finished
GET /inventory/position
GET /inventory/items
GET /products
POST /products
PATCH /products/:product_id
DELETE /products/:product_id
GET /rm-purchases
GET /rm-purchases/:purchase_id
POST /rm-purchases
PATCH /rm-purchases/:purchase_id
DELETE /rm-purchases/:purchase_id
GET /conversions
GET /conversions/:conversion_id
POST /conversions
PATCH /conversions/:conversion_id
DELETE /conversions/:conversion_id
GET /production
GET /production/summary
GET /production/:production_id
POST /production
PATCH /production/:production_id
DELETE /production/:production_id
GET /customer-orders
PATCH /customer-orders/:order_id/status
GET /quotations
GET /quotations/:quotation_id
POST /quotations
PATCH /quotations/:quotation_id
DELETE /quotations/:quotation_id
GET /sales-outstanding
GET /sales
GET /sales/:sale_id
POST /sales
PATCH /sales/:sale_id
DELETE /sales/:sale_id
GET /sales/:sale_id/payments
POST /sales/:sale_id/payments
DELETE /sales/:sale_id/payments/:payment_id
GET /payroll-outstanding
GET /payroll
GET /payroll/:payroll_id
POST /payroll/preview
POST /payroll
PATCH /payroll/:payroll_id
DELETE /payroll/:payroll_id
GET /payroll/:payroll_id/payments
POST /payroll/:payroll_id/payments
DELETE /payroll/:payroll_id/payments/:payment_id
GET /adjustments
POST /adjustments
PATCH /adjustments/:adjustment_id
DELETE /adjustments/:adjustment_id
GET /journals
GET /journals/:journal_id
POST /journals
PATCH /journals/:journal_id
DELETE /journals/:journal_id
GET /ledger
GET /account-balances
GET /reports/inventory
GET /reports/sales
GET /reports/payroll
GET /reports/ledger
GET /reports/financial-summary
GET /reports/audit-log
GET /admin/users
POST /admin/users
PATCH /admin/users/:target_user_id/status
DELETE /admin/users/:target_user_id
POST /admin/purge-business-data
`.trim().split('\n').sort()

describe('Node API route parity', () => {
  it('contains every original API method and path exactly once', () => {
    const actual = routeManifest().map((route) => `${route.method} ${route.path}`)
    expect(actual).toHaveLength(expected.length)
    expect(new Set(actual).size).toBe(actual.length)
    expect(actual.sort()).toEqual(expected)
  })
})

describe('Payroll access', () => {
  it('requires payroll access even for reports', () => {
    const { route } = matchRoute('GET', '/reports/payroll')
    expect(() => authorize({ permissions: ['reports.read', 'dashboard.read'] }, route)).toThrow(/payroll.read/)
    expect(() => authorize({ permissions: ['payroll.read'] }, route)).not.toThrow()
  })
})

describe('System attendance', () => {
  it.each([['true', 'leave_date'], [undefined, 'work_date']])('filters daily work by %s covering lookup', async (lookup, column) => {
    const { route } = matchRoute('GET', '/daily-work')
    const employee = '00000000-0000-4000-8000-000000000002'
    const query = new URLSearchParams({ employee_id: employee, from_date: '2026-01-01', to_date: '2026-01-31', status: 'posted' })
    if (lookup) query.set('by_leave_date', lookup)
    const selectPage = vi.fn().mockResolvedValue({ items: [] })
    await route.handler({ query, config: { defaultPageSize: 100, maxPageSize: 100 },
      principal: { companyId: 'ck', permissions: ['employees.read'] }, gateway: { selectPage } })
    expect(selectPage).toHaveBeenCalledWith('daily_target_work_view', expect.objectContaining({
      companyId: 'ck',
      filters: expect.arrayContaining([
        { column: 'employee_id', operator: 'eq', value: employee },
        { column: 'status', operator: 'eq', value: 'posted' },
        { column, operator: 'gte', value: '2026-01-01' },
        { column, operator: 'lte', value: '2026-01-31' },
      ]),
    }))
  })

  it('provides a rounded hourly target on Daily Work detail without returning restricted pay fields', async () => {
    const id = '00000000-0000-4000-8000-000000000002'
    const { route, params } = matchRoute('GET', '/employees/' + id)
    const query = new URLSearchParams({ fields: 'daily-work' })
    const selectOne = vi.fn().mockResolvedValueOnce({ id, monthly_incentive: '7501.00' }).mockResolvedValue({ id })
    const principal = { companyId: 'ck', permissions: ['employees.read', 'employees.write'] }
    const ctx = { params, query, principal, gateway: { selectOne } }
    expect(await route.handler(ctx)).toEqual({ body: { id, hourly_target: 37.51 } })
    expect(selectOne.mock.calls[0][2].select).toContain('monthly_incentive')
    expect(selectOne.mock.calls[0][2].select).not.toMatch(/monthly_rate|ot_rate|daily_rate|\*/)
    principal.permissions = ['employees.read']
    await route.handler(ctx)
    expect(selectOne.mock.calls[1][2].select).not.toContain('monthly_incentive')
    principal.permissions.push('employees.write')
    query.delete('fields')
    await route.handler(ctx)
    expect(selectOne.mock.calls[2][2].select).not.toContain('monthly_incentive')
  })

  it('scopes OT preview to the current company and checks pay access', async () => {
    const { route } = matchRoute('GET', '/attendance/ot-rate')
    expect(() => authorize({ permissions: ['employees.write'] }, route)).toThrow()
    expect(() => authorize({ permissions: ['attendance.supervise'] }, route)).not.toThrow()
    const employee = '00000000-0000-4000-8000-000000000002'
    const query = new URLSearchParams({ employee_id: employee, work_date: '2026-12-26', shift: 'day' })
    const rpcObject = vi.fn().mockResolvedValue({ rate: 350, bands: [] })
    const ctx = { query, gateway: { rpcObject }, principal: { companyId: 'ck', token: 'token' } }
    expect(await route.handler(ctx)).toEqual({ body: { rate: 350, bands: [] } })
    expect(rpcObject).toHaveBeenCalledWith('erp_daily_work_ot_rate', {
      p_company_id: 'ck', p_employee_id: employee, p_work_date: '2026-12-26', p_shift: 'day', p_work_id: null,
    }, expect.objectContaining({ token: 'token' }), expect.any(String))
    query.set('company_id', 'ar')
    await expect(route.handler(ctx)).rejects.toThrow()
    expect(rpcObject).toHaveBeenCalledTimes(1)
  })

  it.each(['GET','POST'])('requires supervisor and write access for %s', (method) => {
    const { route } = matchRoute(method, '/attendance/clock')
    for (const permission of ['employees.write','attendance.supervise','payroll.read']) {
      expect(() => authorize({ permissions: [permission] }, route)).toThrow()
    }
    expect(() => authorize({ permissions: ['employees.write','attendance.supervise'] }, route)).not.toThrow()
    expect(() => authorize({ permissions: ['system.admin'] }, route)).not.toThrow()
  })
})

it('returns only the four shift times requested by production forms', async () => {
  const { route } = matchRoute('GET', '/shift-settings')
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  const principal = { companyId: 'ck', permissions: ['employees.read'] }
  await route.handler({
    principal, query: new URLSearchParams({ fields: 'production' }),
    config: { defaultPageSize: 100, maxPageSize: 100 }, gateway: { selectPage },
  })
  expect(selectPage).toHaveBeenCalledWith('company_shift_settings', expect.objectContaining({
    companyId: 'ck', select: 'day_start,day_end,night_start,night_end',
  }))
})

it('limits Daily Work pay projections to roles with pay access', async () => {
  const { route } = matchRoute('GET','/daily-work')
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  const principal = {companyId:'ck',permissions:['employees.read']}
  const ctx = {principal,query:new URLSearchParams(),config:{defaultPageSize:100,maxPageSize:100},gateway:{selectPage}}
  await route.handler(ctx)
  const fields = selectPage.mock.calls[0][1].select.split(',')
  expect(fields).toContain('ot_pay_available')
  expect(fields.filter(field => field !== 'ot_pay_available').join(',')).not.toMatch(/target_amount|ot_pay|hourly_target|\*/)
  principal.permissions.push('attendance.supervise')
  await route.handler(ctx)
  expect(selectPage.mock.calls[1][1].select).toBe('*')
})

describe('production master permissions', () => {
  it('reserves retirement for administrators', () => {
    const {route} = matchRoute('POST','/machine-decommission')
    expect(() => authorize({permissions:['production.write']},route)).toThrow()
    expect(() => authorize({permissions:['system.admin']},route)).not.toThrow()
  })
  it('allows inventory lookup without granting service history or write access', () => {
    const inventory = { permissions: ['inventory.read'] }
    expect(() => authorize(inventory, matchRoute('GET', '/machines').route)).not.toThrow()
    for (const path of ['/machine-events', '/machine-postings', '/machine-activity']) {
      expect(() => authorize(inventory, matchRoute('GET', path).route)).toThrow()
    }
    for (const path of ['/machine-events', '/machines', '/machine-transitions', '/machine-tickets']) {
      const { route } = matchRoute('POST', path)
      expect(() => authorize({ permissions: ['production.read'] }, route)).toThrow()
      expect(() => authorize({ permissions: ['production.write'] }, route)).not.toThrow()
    }
  })

  it('requires a machine id before loading scoped history and omits payroll fields', async () => {
    const { route } = matchRoute('GET', '/machine-postings')
    const selectPage = vi.fn().mockResolvedValue({ items: [] })
    const ctx = {
      principal: { companyId: 'ck', permissions: ['production.read'] },
      query: new URLSearchParams(),
      config: { defaultPageSize: 50, maxPageSize: 100 },
      gateway: { selectPage },
    }
    await expect(route.handler(ctx)).rejects.toThrow()
    expect(selectPage).not.toHaveBeenCalled()
    const machineId = '00000000-0000-4000-8000-000000000017'
    ctx.query.set('machine_id', machineId)
    await route.handler(ctx)
    expect(selectPage).toHaveBeenCalledWith('machine_postings', expect.objectContaining({
      companyId: 'ck', filters: expect.arrayContaining([expect.objectContaining({ column: 'machine_id', value: machineId })]),
    }))
  })
})

describe('employee period and attendance access',()=>{
  const employeeId='d15c539f-b069-4922-81f1-aa419fdd3596'
  const companyId='00000000-0000-4000-8000-000000000001'
  it('only sends the selected company and a validated employee and month to the read RPC',async()=>{
    const {route,params}=matchRoute('GET','/employees/'+employeeId+'/period')
    expect(()=>authorize({permissions:['employees.read']},route)).toThrow()
    const rpcObject=vi.fn().mockResolvedValue({remaining:18})
    const ctx={principal:{permissions:['attendance.supervise'],companyId,token:'test-only'},gateway:{rpcObject},params,query:new URLSearchParams({company_id:'other',month:'2026-12'})}
    authorize(ctx.principal,route)
    const result=await route.handler(ctx)
    expect(result.body).toEqual({remaining:18})
    expect(rpcObject).toHaveBeenCalledWith('employee_period',{p_employee_id:employeeId,p_company_id:companyId,p_month:'2026-12-01'},expect.objectContaining({token:'test-only'}),expect.any(String))
    ctx.query.set('month','2026-13')
    await expect(route.handler(ctx)).rejects.toThrow()
    expect(rpcObject).toHaveBeenCalledOnce()
  })
  it('does not let a caller set the salary decision, claim or another company',async()=>{
    const {route}=matchRoute('POST','/employee-absences')
    expect(()=>authorize({permissions:['employees.read','payroll.read']},route)).toThrow()
    const execute=vi.fn().mockResolvedValue({id:employeeId,ok:true})
    const ctx={query:new URLSearchParams(),principal:{companyId,permissions:['employees.write']},gateway:{execute},
      headers:{'idempotency-key':'employee-profile-fixture'},params:{},
      body:{employee_id:employeeId,work_date:'2026-12-08',choice:'absent',notice:true,reason:'Fixture'}}
    authorize(ctx.principal,route)
    for(const override of [{company_id:'other'},{outcome:'paid_leave'},{claimed_payroll_id:employeeId},{notice:undefined},{choice:'no_pay'},{work_date:'2026-02-30'},{reason:' '}]) {
      await expect(route.handler({...ctx,body:{...ctx.body,...override}})).rejects.toThrow()
    }
    expect(execute).not.toHaveBeenCalled()
    await route.handler(ctx)
    expect(execute).toHaveBeenCalledWith('employee.absence',expect.objectContaining(ctx.body),'employee-profile-fixture',expect.objectContaining({companyId}))
  })
  it('withholds OT amount and rate from an employee directory reader',async()=>{
    const {route}=matchRoute('GET','/overtime')
    const selectPage=vi.fn().mockResolvedValue({items:[]})
    const principal={companyId,permissions:['employees.read']}
    const ctx={principal,query:new URLSearchParams({employee_id:employeeId}),config:{defaultPageSize:30,maxPageSize:100},gateway:{selectPage}}
    await route.handler(ctx)
    expect(selectPage.mock.calls[0][1].select).not.toMatch(/amount|rate|\*/)
    principal.permissions.push('payroll.read')
    await route.handler(ctx)
    expect(selectPage.mock.calls[1][1].select).toBe('*')
  })
})

it.each([
  ['conversion', 'inventory.read', 'Conversion'],
  ['production', 'production.read', 'Production'],
])('restricts %s machine totals to the requested company, period and operation', async (path, permission, activity) => {
  const { route } = matchRoute('GET', '/' + path + '-machine-output')
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  const principal = { companyId: 'ck', permissions: [permission] }
  authorize(principal, route)
  await route.handler({
    principal, gateway: { selectPage }, config: { defaultPageSize: 50, maxPageSize: 100 },
    query: new URLSearchParams({ from_date: '2026-01-01', to_date: '2026-12-31' }),
  })
  expect(selectPage).toHaveBeenCalledWith('machine_output_yearly', expect.objectContaining({
    companyId: 'ck', filters: expect.arrayContaining([
      expect.objectContaining({column: 'activity', value: activity}),
      expect.objectContaining({column: 'year_start', operator: 'gte', value:'2026-01-01'}),
      expect.objectContaining({column: 'year_start', operator: 'lte', value:'2026-12-31'}),
    ]),
  }))
})

it.each([
  ['shared_in','shared_quantity_on_hand','gt'],
  ['owned_out','quantity_on_hand','lte'],
])('filters %s before inventory pagination', async (stock,column,operator) => {
  const { route } = matchRoute('GET', '/inventory/chips')
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  await route.handler({
    principal: {companyId:'ck'}, gateway:{selectPage}, config:{defaultPageSize:30,maxPageSize:100},
    query:new URLSearchParams({stock}),
  })
  expect(selectPage).toHaveBeenCalledWith('company_inventory_position',expect.objectContaining({
    companyId:'ck', filters:expect.arrayContaining([
      expect.objectContaining({column:'stage',value:'chip'}),
      expect.objectContaining({column,operator,value:0}),
    ]),
  }))
})

it('validates the selected category and assignment flags before saving a suggestion',async()=>{
  const {route}=matchRoute('POST','/production-options')
  const execute=vi.fn().mockResolvedValue({label:'New mill'})
  const option={field:'machine_type',label:'New mill',parent:'Conversions',active:true,production:false,conversion:true}
  const save=body=>route.handler({body,params:{},headers:{'idempotency-key':'suggestion-test'},
    principal:{companyId:'ck'},gateway:{execute}})
  for (const invalid of [{parent:'Production'},{parent:''},{parent:'Other'},{production:true},
    {field:'product_type'},{label:'   '},{parent:'Production',conversion:false,production:true}]) {
    await expect(save({...option,...invalid})).rejects.toMatchObject({status:422})
  }
  expect(execute).not.toHaveBeenCalled()
  await save(option)
  expect(execute).toHaveBeenCalledWith('option.save',option,'suggestion-test',expect.objectContaining({companyId:'ck'}))
})

it('scopes the ledger to the requested item, company and dates and protects stock minimums', async () => {
  const {route} = matchRoute('GET','/inventory/ledger')
  const reader = {companyId:'ck', permissions:['inventory.read']}
  const item_id = '00000000-0000-4000-8000-000000000003'
  const selectPage = vi.fn().mockResolvedValue({items:[]})
  await route.handler({
    principal:reader, gateway:{selectPage}, config:{defaultPageSize:30,maxPageSize:100},
    query:new URLSearchParams({item_id,from_date:'2026-01-01'}),
  })
  expect(selectPage).toHaveBeenCalledWith('inventory_ledger',expect.objectContaining({
    companyId:'ck', filters:expect.arrayContaining([
      expect.objectContaining({column:'item_id',value:item_id}),
      expect.objectContaining({column:'movement_date',value:'2026-01-01'}),
    ]),
  }))
  const write = matchRoute('POST','/inventory/minimum').route
  expect(()=>authorize(reader,write)).toThrow()
  const execute = vi.fn().mockResolvedValue({ok:true})
  const save = minimum => write.handler({body:{item_id,minimum},params:{},headers:{'idempotency-key':'minimum-test'},
    principal:{companyId:'ck'},gateway:{execute}})
  await expect(save(-1)).rejects.toMatchObject({status:422})
  expect(execute).not.toHaveBeenCalled()
  await save(0)
  expect(execute).toHaveBeenCalledWith('inventory.minimum',{item_id,minimum:0},'minimum-test',expect.objectContaining({companyId:'ck'}))
})

it('requires scoped approval rights and minute precision for short leave', async () => {
  const review = matchRoute('POST','/attendance/short-review').route
  const write = matchRoute('POST','/attendance/short-request').route
  const principal = {companyId:'ck',permissions:['employees.write']}
  expect(()=>authorize(principal,review)).toThrow()
  const execute = vi.fn().mockResolvedValue({ok:true})
  const request = {
    employee_id:'00000000-0000-4000-8000-000000000009',policy_id:'00000000-0000-4000-8000-000000000004',
    start:'23:45',end:'00:15',work_date:'2026-12-31',reason:'Appointment',verified:true,
  }
  const save = body=>write.handler({body,params:{},headers:{'idempotency-key':'minutes-test'},principal,gateway:{execute}})
  await expect(save({...request,start:'23:45:50'})).rejects.toMatchObject({status:422})
  await expect(save({...request,company_id:'ar'})).rejects.toMatchObject({status:422})
  expect(execute).not.toHaveBeenCalled()
  await save(request)
  expect(execute).toHaveBeenCalledWith('leave.request',request,'minutes-test',expect.objectContaining({companyId:'ck'}))
})

it('keeps stock and order writes separate and filters employee ledger reads', async () => {
  const principal={companyId:'ck',permissions:['sales.read','employees.write']}
  for (const url of ['/inventory/packing','/customer-order-fulfilment','/attendance/short-policy','/attendance/short-payroll','/attendance/short-adjust'])
    expect(()=>authorize(principal,matchRoute('POST',url).route)).toThrow()
  const employee_id='00000000-0000-4000-8000-000000000009'
  const selectPage=vi.fn().mockResolvedValue({items:[]})
  const {route}=matchRoute('GET','/attendance/short-events')
  await route.handler({principal,query:new URLSearchParams({employee_id}),config:{defaultPageSize:30,maxPageSize:100},gateway:{selectPage}})
  expect(selectPage).toHaveBeenCalledWith('short_leave_events',expect.objectContaining({
    companyId:'ck',filters:expect.arrayContaining([expect.objectContaining({column:'employee_id',value:employee_id})]),
  }))
})

it('scopes order profiles to one order and validates confirmed delivery lines',async()=>{
  const principal={companyId:'ck',permissions:['sales.read','sales.write']}
  const selectPage=vi.fn().mockResolvedValue({items:[]})
  const order_id='00000000-0000-4000-8000-000000000009'
  for(const [path,key,value] of [['/customer-order-shortages','order_no','ORD-12'],['/order-deliveries','order_id',order_id]]) {
    const {route}=matchRoute('GET',path)
    await route.handler({principal,query:new URLSearchParams({[key]:value}),config:{defaultPageSize:30,maxPageSize:100},gateway:{selectPage}})
    expect(selectPage).toHaveBeenLastCalledWith(expect.any(String),expect.objectContaining({
      companyId:'ck',filters:expect.arrayContaining([expect.objectContaining({column:key,value})])
    }))
  }
  const execute=vi.fn().mockResolvedValue({})
  const post=matchRoute('POST','/order-deliveries').route
  const save=body=>post.handler({principal,body,params:{},headers:{'idempotency-key':'test-delivery'},gateway:{execute}})
  const item={item_id:order_id,qty:30,unpacked:0,revision:1}
  const payload={order_id,date:'2026-12-20',confirm:true,direct_confirmed:false,items:[item]}
  for(const data of [{...payload,confirm:false},{...payload,items:[{...item,qty:1.5}]},{...payload,company_id:'ar'}])
    await expect(save(data)).rejects.toMatchObject({status:422})
  expect(execute).not.toHaveBeenCalled()
  await save(payload)
  expect(execute).toHaveBeenCalledWith('order.deliver',payload,'test-delivery',expect.objectContaining({companyId:'ck'}))
})

it('checks every operations permission and takes the owner company from the authenticated session',async()=>{
  const {route}=matchRoute('GET','/dashboard/owner')
  const principal={companyId:'ck',permissions:['dashboard.read','reports.read','inventory.read','production.read','sales.read']}
  for(const p of principal.permissions)expect(()=>authorize({...principal,permissions:principal.permissions.filter(k=>k!==p)},route)).toThrow()
  expect(()=>authorize(principal,route)).not.toThrow()
  const rpcObject=vi.fn().mockResolvedValue({})
  const load=(to_date)=>route.handler({principal,query:new URLSearchParams({from_date:'2026-01-01',to_date,company_id:'ar'}),gateway:{rpcObject}})
  await expect(load('2027-02-01')).rejects.toMatchObject({status:422})
  expect(rpcObject).not.toHaveBeenCalled()
  await load('2026-01-02')
  expect(rpcObject).toHaveBeenCalledWith('owner_operations',{p_company_id:'ck',p_from:'2026-01-01',p_to:'2026-01-02'},expect.any(Object),expect.any(String))
})

it('restricts mold and booking writes to production and rejects forged codes and invalid periods', async () => {
  const principal = { companyId: 'ck', permissions: ['production.write'] }
  const execute = vi.fn().mockResolvedValue({})
  const product_id = '00000000-0000-4000-8000-000000000009'
  const save = (path, body) => {
    const { route } = matchRoute('POST', path)
    expect(() => authorize({ permissions: ['production.read'] }, route)).toThrow()
    authorize(principal, route)
    return route.handler({ principal, body, params: {}, headers: { 'idempotency-key': 'mold-test' }, gateway: { execute } })
  }
  const mold = { product_id, status: 'Active', location: 'Block A', acquired_on: '2026-12-31', quantity: 2, notes: '' }
  const plan = { product_id, machine_id: product_id, mold_id: product_id, units: 10, notes: '',
    starts_at: '2026-12-31T08:00:00+05:30', ends_at: '2026-12-31T10:00:00+05:30' }
  await expect(save('/molds', { ...mold, code: '24DS-M01' })).rejects.toMatchObject({ status: 422 })
  await expect(save('/molds', { ...mold, quantity: 1.5 })).rejects.toMatchObject({ status: 422 })
  await expect(save('/production-plans', { ...plan, starts_at: plan.ends_at })).rejects.toMatchObject({ status: 422 })
  expect(execute).not.toHaveBeenCalled()
  await save('/molds', mold)
  await save('/production-plans', plan)
  expect(execute).toHaveBeenCalledWith('mold.create', mold, 'mold-test', expect.objectContaining({ companyId: 'ck' }))
  expect(execute).toHaveBeenCalledWith('plan.save', plan, 'mold-test', expect.objectContaining({ companyId: 'ck' }))
})

it('restricts invoice searches to open orders in the selected company without affecting the order list', async () => {
  const {route}=matchRoute('GET','/customer-orders')
  const principal={companyId:'ar',permissions:['sales.read']}
  const selectPage=vi.fn().mockResolvedValue({items:[]})
  const load=query=>route.handler({principal,query:new URLSearchParams(query),config:{defaultPageSize:30,maxPageSize:100},gateway:{selectPage}})
  await load({order_no:'0001',invoice_only:'true'})
  expect(selectPage).toHaveBeenLastCalledWith('customer_orders',expect.objectContaining({companyId:'ar',filters:expect.arrayContaining([
    expect.objectContaining({column:'order_no',value:'0001'}),
    expect.objectContaining({column:'status',operator:'in',value:'confirmed,in_progress,ready'}),
  ])}))
  await load({stage:'partial'})
  expect(selectPage).toHaveBeenLastCalledWith('order_workspace',expect.objectContaining({companyId:'ar',filters:[{column:'stage',operator:'eq',value:'partial'}]}))
  await load({})
  expect(selectPage).toHaveBeenLastCalledWith('customer_orders',expect.objectContaining({filters:[]}))
})

describe('factory posting validation', () => {
  const id = '00000000-0000-4000-8000-000000000010'
  const worker = { employee_id: id, task: 'Crusher', rate_id: id, quantity_kg: 10, rate_per_kg: 2 }
  const batch = {
    action: 'process', process: 'Crusher', type_id: id, date: '2026-12-30',
    machine: id, source: id, qty: 10, output: 9, overhead: 0, workers: [worker],
  }
  it.each([
    [{ start: '07:00' }, 'end'],
    [{ start: '07:00', end: '07:00' }, 'end'],
    [{ qty: 11 }, 'workers'],
    [{ method:'Manual',machine:undefined }, 'machine'],
    [{ method:'Manual',process:'Washing' }, 'machine'],
    [{ machine:undefined }, 'machine'],
    [{ output:11 }, 'output'],
    [{ qty: 20, workers: [worker, worker] }, 'workers'],
  ])('rejects invalid batch %j before posting stock or earnings', async (changes, field) => {
    const { route } = matchRoute('POST', '/factory')
    await expect(route.handler({ body: { ...batch, ...changes }, params: {} })).rejects.toMatchObject({
      status: 422, errors: [{ type: 'custom', loc: ['body', field] }],
    })
  })
})

it('lists only sorting events for the company, newest posting first, with work date and RM filters', async () => {
  const { route } = matchRoute('GET', '/factory/sorting')
  const rm = '00000000-0000-4000-8000-000000000002'
  const query = new URLSearchParams({ rm_id: rm, from_date: '2026-12-01', to_date: '2026-12-01' })
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  await route.handler({ query, config: { defaultPageSize: 100, maxPageSize: 100 },
    principal: { companyId: 'ck', permissions: ['production.read'] }, gateway: { selectPage } })
  expect(selectPage).toHaveBeenCalledWith('factory_events', expect.objectContaining({
    companyId: 'ck', order: 'created_at.desc',
    filters: expect.arrayContaining([
      { column: 'process', operator: 'eq', value: 'sort' },
      { column: 'rm_id', operator: 'eq', value: rm },
      { column: 'work_date', operator: 'gte', value: '2026-12-01' },
      { column: 'work_date', operator: 'lte', value: '2026-12-01' },
    ]),
  }))
})

it('restricts waste invoice results to sales of waste bins and keeps the company scope', async () => {
  const { route } = matchRoute('GET', '/factory/waste-sales')
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  await route.handler({ query: new URLSearchParams({ status: 'posted' }),
    config: { defaultPageSize: 20, maxPageSize: 100 },
    principal: { companyId: 'ck', permissions: ['sales.read'] }, gateway: { selectPage } })
  expect(selectPage).toHaveBeenCalledWith('sales', expect.objectContaining({
    companyId: 'ck', order: 'created_at.desc', select: expect.stringContaining('sale_items!inner'),
    filters: expect.arrayContaining([
      { column: 'sale_items.item.bin.store', operator: 'eq', value: 'Waste' },
      { column: 'status', operator: 'eq', value: 'posted' },
    ]),
  }))
})

it.each([
  ['all', []],
  ['direct', [['order_id', 'is', 'null'], ['sale_items.item.stage', 'eq', 'finished']]],
  ['order', [['order_id', 'not.is', 'null']]],
  ['waste', [['sale_items.item.bin.store', 'eq', 'Waste']]],
  ['pellet', [['sale_items.item.bin.store', 'in', 'Pellet,Packed pellet']]],
])('filters %s invoices before pagination', async (category, expected) => {
  const { route } = matchRoute('GET', '/sales')
  const selectPage = vi.fn().mockResolvedValue({ items: [] })
  await route.handler({
    query: new URLSearchParams({ invoice_category: category, page: '2', from_date: '2026-01-01' }),
    config: { defaultPageSize: 20, maxPageSize: 100 },
    principal: { companyId: 'ck', permissions: ['sales.read'] }, gateway: { selectPage },
  })
  const options = selectPage.mock.calls[0][1]
  expect(options.page).toBe(2)
  expect(options.filters).toEqual(expect.arrayContaining([
    { column: 'sale_date', operator: 'gte', value: '2026-01-01' },
    ...expected.map(([column, operator, value]) => ({ column, operator, value })),
  ]))
  expect(options.select.includes('sale_items!inner')).toBe(['direct', 'waste', 'pellet'].includes(category))
  expect(options.select.includes('factory_bins_id_fkey!inner')).toBe(['waste', 'pellet'].includes(category))
})

it.each([10, 11])('rejects pure RM of %s kg for a 10 kg sorting batch', async (output) => {
  const { route } = matchRoute('POST', '/factory')
  const id = '00000000-0000-4000-8000-000000000002'
  const body = { action: 'sort', date: '2026-12-01', qty: 10, output, source: id, crew: [id], waste: [], confirm: true }
  await expect(route.handler({ body, params: {} })).rejects.toMatchObject({
    status: 422, errors: [{ type: 'custom', loc: ['body', 'output'] }],
  })
})

it.each([
  ['Crushed','run',false], ['Dried','run',false], ['Dried','Pellet',false],
  ['Crushed','Hopper Dryer',true], ['Crushed','Pellet',true], ['Hopper dried','Pellet',true],
  ['Hopper dried','run',true], ['Pellet','run',true], ['Packed pellet','run',false],
])('validates %s to %s in the active company',async(store,process,accepted)=>{
  const id='00000000-0000-4000-8000-000000000009'
  const {route}=matchRoute('POST','/factory')
  const execute=vi.fn(),selectOne=vi.fn().mockResolvedValue({store})
  const body={source:id,date:'2026-12-30',qty:10,output:9,overhead:0,machine:id,...(process==='run'
    ?{action:'run',product:id,crew:[id],hours:2,shift:'Day'}
    :{action:'process',process,type_id:id,workers:[{employee_id:id,task:process,rate_id:id,quantity_kg:10,rate_per_kg:5}]})}
  const result=route.handler({body,params:{},principal:{companyId:'ck'},gateway:{selectOne,execute},headers:{'idempotency-key':'factory-test'}})
  if(accepted)await result
  else await expect(result).rejects.toMatchObject({status:422})
  expect(selectOne).toHaveBeenCalledWith('factory_stores',id,expect.objectContaining({companyId:'ck'}))
  expect(execute).toHaveBeenCalledTimes(accepted?1:0)
})

it('scopes advance previews to posted invoices for one order in the active company',async()=>{
  const {route}=matchRoute('GET','/order-dues')
  const order_id='00000000-0000-4000-8000-000000000010'
  const selectPage=vi.fn().mockResolvedValue({items:[]})
  const load=id=>route.handler({principal:{companyId:'ck',permissions:['sales.read']},
    query:new URLSearchParams({order_id:id}),config:{defaultPageSize:30,maxPageSize:100},gateway:{selectPage}})
  await load(order_id)
  expect(selectPage).toHaveBeenCalledWith('sales',expect.objectContaining({companyId:'ck',filters:[
    {column:'status',operator:'eq',value:'posted'},{column:'order_id',operator:'eq',value:order_id}
  ]}))
  await expect(load('invalid')).rejects.toMatchObject({status:422})
})
