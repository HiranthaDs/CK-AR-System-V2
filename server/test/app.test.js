// @vitest-environment node
import { createServer } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandler } from '../app.js'

const COMPANY_ID = '10000000-0000-4000-8000-000000000001'
const OTHER_COMPANY_ID = '20000000-0000-4000-8000-000000000002'
const USER_ID = '00000000-0000-4000-8000-000000000001'

const config = {
  appName: 'CK SYS ERP API', appVersion: '3.0.0', appEnv: 'test', production: false,
  maxPageSize: 100, defaultPageSize: 25, corsOrigins: [], secretKey: 'test-service-secret',
}

function profile() {
  return {
    user_id: USER_ID, display_name: 'Test administrator', is_active: true, is_super_admin: true,
    companies: [
      { company_id: COMPANY_ID, code: 'CK', name: 'CK Plastics', is_primary: true, role_codes: ['admin'], permission_codes: ['system.admin'] },
      { company_id: OTHER_COMPANY_ID, code: 'AR', name: 'AR Creation', is_primary: false, role_codes: ['admin'], permission_codes: ['system.admin'] },
    ],
  }
}

describe('Node API handler', () => {
  let server
  let origin
  let gateway

  beforeEach(async () => {
    gateway = {
      verifyToken: vi.fn(async () => ({ sub: USER_ID, role: 'authenticated' })),
      fetchProfile: vi.fn(async () => profile()),
      dashboard: vi.fn(async (year, options) => ({
        year: year || 2026, company_id: options.companyId, inventory: {}, finance: {}, workforce: {}, operations: {}, generated_at: '2026-01-01T00:00:00Z',
      })),
      execute: vi.fn(async (operation, payload) => ({ ok: true, operation, id: payload.id || null })),
      verifyCatalogCredential: vi.fn(async () => COMPANY_ID),
      publicCatalog: vi.fn(async () => [{
        id: '00000000-0000-4000-8000-000000000003', sku: 'PRD-1', name: 'Frame stand',
        category: 'Frame Stand', image_url: 'https://example.com/frame.webp', selling_price: 1200, cost: 500, supplier: "internal", margin: 700,
        description: 'A strong display stand.',
      }]),
    }
    server = createServer(createHandler({ config, gateway }))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${server.address().port}`
  })

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve))
  })

  const auth = (extra = {}) => ({ Authorization: 'Bearer test-token', ...extra })

  it('scopes order totals to the authorized company and limits the card details to a page', async () => {
    gateway.rpcObject = vi.fn(async () => ({ active: 5 }))
    const url = origin + '/api/v1/order-position?from_date=2027-01-01&q=Test*&order_id='
    const response = await fetch(url + USER_ID, { headers: auth({ 'X-Company-ID': OTHER_COMPANY_ID }) })
    expect(await response.json()).toEqual({ active: 5 })
    expect(gateway.rpcObject).toHaveBeenCalledWith('order_position', {
      p_company_id: OTHER_COMPANY_ID, p_order_ids: [USER_ID], p_from: '2027-01-01', p_to: null,
      p_search: 'Test', p_order_no: null,
    }, expect.objectContaining({ retrySafe: true }), expect.any(String))
    expect((await fetch(url + 'bad-id', { headers: auth() })).status).toBe(422)
    expect(gateway.rpcObject).toHaveBeenCalledTimes(1)
  })

  it('shares only simultaneous reads of one token and resolves each company independently', async () => {
    const lookup = Promise.withResolvers()
    gateway.fetchProfile.mockImplementation(() => lookup.promise)
    const read = headers => fetch(origin + '/api/v1/dashboard', { headers }).then(response => response.json())
    const requests = Promise.all([
      read(auth()), read(auth({ 'X-Company-ID': OTHER_COMPANY_ID })), read({ Authorization: 'Bearer second-token' }),
    ])
    try {
      await vi.waitFor(() => expect(gateway.verifyToken).toHaveBeenCalledTimes(3))
      expect(gateway.fetchProfile).toHaveBeenCalledTimes(2)
    } finally {
      lookup.resolve(profile())
    }
    expect((await requests).map(result => result.company_id)).toEqual([COMPANY_ID, OTHER_COMPANY_ID, COMPANY_ID])
    await read(auth())
    expect(gateway.fetchProfile).toHaveBeenCalledTimes(3)
  })

  it('limits the summary and payroll dialog reads without trimming full payroll detail', async () => {
    gateway.selectPage = vi.fn(async () => ({ items: [] }))
    for (const path of ['/payroll?fields=summary', '/daily-work?fields=payroll&status=posted', '/payroll']) {
      expect((await fetch(origin + '/api/v1' + path, { headers: auth() })).status).toBe(200)
    }
    const [summary, targets, full] = gateway.selectPage.mock.calls.map(([, options]) => options)
    expect(summary.select).toBe('id,salary_month,status,net_pay,balance_due')
    expect(targets.select).toContain('claimed_payroll_id')
    expect(targets.select).toContain('target_amount')
    expect(targets.filters).toContainEqual(expect.objectContaining({ column: 'status', value: 'posted' }))
    expect(full.select).toContain('payroll_details(*)')
  })

  it('reads bulk retry jobs once and retries only the latest failed status for active staff', async () => {
    gateway.selectAll = vi.fn(async source => source === 'employees' ? [{ id: 'one' }, { id: 'two' }] : [
      { employee_id: 'one', status: 'verified' }, { employee_id: 'two', status: 'failed' },
      { employee_id: 'one', status: 'failed' }, { employee_id: 'inactive', status: 'failed' },
    ])
    const response = await fetch(origin + '/api/v1/attendance/fingerprint/bulk-sync', {
      method: 'POST', headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': 'retry-failed' }),
      body: JSON.stringify({ failed_only: true }),
    })
    expect(response.status).toBe(202)
    expect(gateway.selectAll).toHaveBeenCalledTimes(2)
    expect((await response.json()).queued.map(job => job.employee_id)).toEqual(['two'])
  })

  it('serves liveness without authentication and includes security headers', async () => {
    const response = await fetch(`${origin}/api/v1/health/live`, { headers: { 'X-Request-ID': 'test-request-123' } })
    expect(response.status).toBe(200)
    expect((await response.json()).status).toBe('ok')
    expect(response.headers.get('x-request-id')).toBe('test-request-123')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('cache-control')).toContain('no-store')
  })

  it('selects the requested company and rejects forged company access', async () => {
    const selected = await fetch(`${origin}/api/v1/dashboard`, { headers: auth({ 'X-Company-ID': OTHER_COMPANY_ID }) })
    expect(selected.status).toBe(200)
    expect((await selected.json()).company_id).toBe(OTHER_COMPANY_ID)
    const forged = await fetch(`${origin}/api/v1/dashboard`, { headers: auth({ 'X-Company-ID': '30000000-0000-4000-8000-000000000003' }) })
    expect(forged.status).toBe(403)
    expect((await forged.json()).code).toBe('company_access_denied')
  })

  it('searches stock by name, SKU and product type within the available produced stock', async () => {
    gateway.selectPage = vi.fn(async () => ({ items: [] }))
    const result = await fetch(origin + '/api/v1/inventory/finished?produced_only=true&available_only=true&q=PRD-7', {
      headers: auth(),
    })
    expect(result.status).toBe(200)
    expect(gateway.selectPage).toHaveBeenCalledWith('company_inventory_position', expect.objectContaining({
      companyId: COMPANY_ID,
      filters: expect.arrayContaining([
        { column: 'stage', operator: 'eq', value: 'finished' },
        { column: 'quantity_on_hand', operator: 'gt', value: 0 },
        { column: 'last_movement_at', operator: 'not.is', value: 'null' },
        { column: 'or', operator: 'anyMatch', value: 'item_name.ilike."*PRD-7*",sku.ilike."*PRD-7*",product_type.ilike."*PRD-7*"' },
      ]),
    }))
  })

  it('scopes saved dropdown suggestions to the selected company and bank context', async () => {
    gateway.selectPage = vi.fn(async () => ({ items: [{ id: 'branch', value: 'Colombo' }] }))
    const result = await fetch(origin + '/api/v1/field-suggestions?field=bank_branch&context=Bank%20%20of%20Ceylon', {
      headers: auth({ 'X-Company-ID': OTHER_COMPANY_ID }),
    })
    expect(result.status).toBe(200)
    expect(gateway.selectPage).toHaveBeenCalledWith('company_field_suggestions', expect.objectContaining({
      companyId: OTHER_COMPANY_ID,
      filters: expect.arrayContaining([
        { column: 'field_key', operator: 'eq', value: 'bank_branch' },
        { column: 'context_key', operator: 'eq', value: 'bank of ceylon' },
      ]),
    }))
    const unsupported = await fetch(origin + '/api/v1/field-suggestions?field=account_number', { headers: auth() })
    expect(unsupported.status).toBe(422)
    expect(gateway.selectPage).toHaveBeenCalledTimes(1)
  })

  it('accepts extended collector health and keeps enrollment reports within the selected UID range', async () => {
    const device = 'TEST-RS9N'
    const checkedAt = '2026-12-20T09:00:00.000Z'
    const summary = (uid, fingerprints = 0) => ({ uid, fingerprints, face: false, card: false, pin: false, enabled: true })
    const health = {
      enabled: true, configured: true, lastTraffic: checkedAt, lastPunch: null,
      lastAttempt: null, lastHeartbeat: checkedAt, lastUpload: null, oldest: null, lastError: null,
      received: 0, synced: 0, pending: 0, failed: 0, duplicate: 0, skipped: 0, unmapped: 0, rejected: 0, needs_review: 0,
      clockSync: true, lastClockSync: checkedAt, clockError: null,
      historicalRecovery: true, lastRecovery: checkedAt, recoveryNextDay: '2026-12-20', recoveryError: null,
      inventory: { checkedAt, users: [summary(1, 1), summary(2), summary(3), summary(501, 2), summary(1001)] },
      inventoryError: null,
    }
    gateway.serviceRpc = vi.fn(async name => name === 'erp_collector_health'
      ? { paused: false, command: null } : [{ device, reported: checkedAt, paused: false, health }])
    const response = await fetch(origin + '/api/v1/attendance/heartbeat', {
      method: 'POST', headers: { Authorization: 'Bearer ' + 'a'.repeat(64), 'Content-Type': 'application/json' },
      body: JSON.stringify({ device_id: device, health }),
    })
    expect(response.status).toBe(200)
    expect(gateway.serviceRpc).toHaveBeenCalledWith('erp_collector_health', expect.objectContaining({ p_health: expect.objectContaining({ inventory: health.inventory, lastClockSync: checkedAt, historicalRecovery: true }) }), expect.anything())
    const allowed = profile()
    allowed.companies[0].permission_codes.push('employees.read')
    allowed.companies[1].permission_codes.push('employees.read')
    gateway.fetchProfile.mockResolvedValue(allowed)
    gateway.selectPage = vi.fn(async table => table === 'attendance_punches'
      ? { items: [{ id: 'recent', employee_id: 'emp-1' }], total: 10000 }
      : { items: [{ device_id: device, auto_sync: true }] })
    gateway.selectAll = vi.fn(async (table, options) => {
      if (table === 'employees') return options.companyId === COMPANY_ID
        ? [{ id: 'emp-1', name: 'Active CK', status: 'active' }, { id: 'emp-2', name: 'Inactive CK', status: 'inactive' }, { id: 'emp-3', name: 'Removed CK', status: 'inactive' }, { id: 'emp-4', name: 'Recent CK', status: 'inactive', updated_at: '2026-12-20T09:01:00.000Z' }]
        : [{ id: 'emp-ar', name: 'Active AR', status: 'active' }]
      if (table === 'attendance_assignments') return options.companyId === COMPANY_ID
        ? [{ employee_id: 'emp-1', device_id: device, device_user_id: 1 }, { employee_id: 'emp-2', device_id: device, device_user_id: 2 }, { employee_id: 'emp-3', device_id: device, device_user_id: 4 }, { employee_id: 'emp-4', device_id: device, device_user_id: 5 }]
        : [{ employee_id: 'emp-ar', device_id: device, device_user_id: 501 }]
      return []
    })
    const ck = await fetch(origin + '/api/v1/attendance/device-management', { headers: auth({ 'X-Company-ID': COMPANY_ID }) })
    expect(ck.status).toBe(200)
    const ckData = await ck.json()
    expect(ckData.attendance.recent).toEqual([{ id: 'recent', employee_id: 'emp-1' }])
    expect(ckData.employeeSync).toMatchObject({
      erpCount: 1, deviceUserCount: 3, matchedCount: 1, unmatchedDeviceUsers: [3],
      inactiveDeviceUsers: [{ employee_id: 'emp-2', name: 'Inactive CK', uid: 2, present: true, enabled: true }, { employee_id: 'emp-3', name: 'Removed CK', uid: 4, present: false, enabled: null }, { employee_id: 'emp-4', name: 'Recent CK', uid: 5, present: null, enabled: null }],
      enrollment: [summary(1, 1), summary(2)],
    })
    const ar = await fetch(origin + '/api/v1/attendance/device-management', { headers: auth({ 'X-Company-ID': OTHER_COMPANY_ID }) })
    expect(ar.status).toBe(200)
    expect((await ar.json()).employeeSync).toMatchObject({
      deviceUserCount: 1, enrollment: [summary(501, 2)], unmatchedDeviceUsers: [], inactiveDeviceUsers: [],
    })
  })

  it('accepts a padded machine UID and preserves numeric assignment clients', async () => {
    const assign = (uid, company) => fetch(`${origin}/api/v1/attendance/assignments`, {
      method: 'POST',
      headers: auth({ 'Content-Type': 'application/json', 'X-Company-ID': company, 'Idempotency-Key': 'fingerprint-uid-test' }),
      body: JSON.stringify({ device_id: 'RS9N-TEST', employee_id: USER_ID, device_user_id: uid }),
    })
    expect((await assign('00000501', OTHER_COMPANY_ID)).status).toBe(200)
    expect(gateway.execute).toHaveBeenLastCalledWith('attendance.assign', expect.objectContaining({ device_user_id: 501 }),
      'fingerprint-uid-test', expect.objectContaining({ companyId: OTHER_COMPANY_ID }))
    expect((await assign(500, COMPANY_ID)).status).toBe(200)
    expect(gateway.execute).toHaveBeenLastCalledWith('attendance.assign', expect.objectContaining({ device_user_id: 500 }),
      'fingerprint-uid-test', expect.objectContaining({ companyId: COMPANY_ID }))
    expect((await assign('5e2', COMPANY_ID)).status).toBe(422)
    expect(gateway.execute).toHaveBeenCalledTimes(2)
  })

  it('requires an idempotency key and validates mutations before executing', async () => {
    const payload = { name: 'Frame', product_category:'Custom', product_type: 'Photo frame', selling_price: 1250 }
    const missingKey = await fetch(`${origin}/api/v1/products`, {
      method: 'POST', headers: auth({ 'Content-Type': 'application/json' }), body: JSON.stringify(payload),
    })
    expect(missingKey.status).toBe(400)
    expect((await missingKey.json()).code).toBe('idempotency_key_required')
    const accepted = await fetch(`${origin}/api/v1/products`, {
      method: 'POST', headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': 'product-0001' }), body: JSON.stringify(payload),
    })
    expect(accepted.status).toBe(201)
    expect((await accepted.json()).operation).toBe('product.upsert')
    expect(gateway.execute).toHaveBeenCalledWith('product.upsert', expect.objectContaining({ selling_price: 1250 }), 'product-0001', expect.objectContaining({ companyId: COMPANY_ID }))
  })

  it('scopes edits, reversals, cancellations, and deactivation to the selected record ID', async () => {
    const employeeId = '30000000-0000-4000-8000-000000000003'
    const dailyTargetId = '40000000-0000-4000-8000-000000000004'
    const overtimeId = '50000000-0000-4000-8000-000000000005'
    const payrollId = '60000000-0000-4000-8000-000000000006'
    const quotationId = '70000000-0000-4000-8000-000000000007'
    const mutation = (key, body) => ({
      method: body === undefined ? 'DELETE' : 'PATCH',
      headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': key }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

    const responses = []
    responses.push(await fetch(`${origin}/api/v1/daily-work/${dailyTargetId}`, mutation('scope-edit-daily', {
        employee_id: employeeId, work_date: '2026-11-20', is_absent: false, in_time: '08:30', out_time: '17:30',
        target_hours: 6, target_percent: 90, activity: 'Production', notes: 'Selected row only',
      })))
    responses.push(await fetch(`${origin}/api/v1/overtime/${overtimeId}`, mutation('scope-edit-ot', {
      employee_id: employeeId, work_date: '2026-11-20', hours: 2, target_hours: 1.5, notes: 'Selected row only',
    })))
    responses.push(await fetch(`${origin}/api/v1/quotations/${quotationId}`, mutation('scope-edit-quotation', {
      quotation_date: '2026-11-20', valid_until: '2026-11-30', customer_name: 'Selected Customer',
      items: [{ manual: true, product_name: 'Selected Product', quantity: 1, unit_price: 1000, discount: 0 }],
    })))
    responses.push(await fetch(`${origin}/api/v1/payroll/${payrollId}`, mutation('scope-correct-payroll', {
      payroll_date: '2026-11-20', salary_month: '2026-11', employee_id: employeeId, status: 'payable',
      expected_totals: { gross: 100000, deductions: 0, contributions: 0, net: 100000 },
      earnings: [{ type: 'monthly_salary', amount: 100000 }],
    })))
    responses.push(await fetch(`${origin}/api/v1/employees/${employeeId}`, mutation('scope-edit-employee', {
      name: 'Selected Employee', joined_date: '2026-01-01', pay_model: 'piecework',
    })))
    responses.push(await fetch(`${origin}/api/v1/daily-work/${dailyTargetId}`, {
        method: 'DELETE', headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': 'scope-reverse-daily' }),
        body: JSON.stringify({ reason: 'Selected row only' }),
      }))
    responses.push(await fetch(`${origin}/api/v1/overtime/${overtimeId}`, {
        method: 'DELETE', headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': 'scope-reverse-ot' }),
        body: JSON.stringify({ reason: 'Selected row only' }),
      }))
    responses.push(await fetch(`${origin}/api/v1/payroll/${payrollId}`, {
        method: 'DELETE', headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': 'scope-reverse-payroll' }),
        body: JSON.stringify({ reason: 'Selected row only' }),
      }))
    responses.push(await fetch(`${origin}/api/v1/quotations/${quotationId}`, mutation('scope-cancel-quotation')))
    responses.push(await fetch(`${origin}/api/v1/employees/${employeeId}`, mutation('scope-deactivate-employee')))

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 200])
    expect(gateway.execute.mock.calls.map(([operation, payload]) => [operation, payload])).toEqual([
      ['daily_target.upsert', expect.objectContaining({ id: dailyTargetId, employee_id: employeeId })],
      ['overtime.upsert', expect.objectContaining({ id: overtimeId, employee_id: employeeId })],
      ['quotation.upsert', expect.objectContaining({ id: quotationId, customer_name: 'Selected Customer' })],
      ['payroll.replace', expect.objectContaining({
        target: { id: payrollId },
        replacement: expect.objectContaining({ employee_id: employeeId, salary_month: '2026-11' }),
      })],
      ['employee.upsert', expect.objectContaining({ id: employeeId, name: 'Selected Employee' })],
      ['daily_target.reverse', { id: dailyTargetId, reason: 'Selected row only' }],
      ['overtime.reverse', { id: overtimeId, reason: 'Selected row only' }],
      ['payroll.reverse', { id: payrollId, reason: 'Selected row only' }],
      ['quotation.cancel', { id: quotationId }],
      ['employee.delete', { id: employeeId }],
    ])
    for (const call of gateway.execute.mock.calls) {
      expect(call[3]).toEqual(expect.objectContaining({ companyId: COMPANY_ID }))
    }
  })

  it('returns a JSON 404 for unknown API routes', async () => {
    const response = await fetch(`${origin}/api/v1/not-a-route`, { headers: auth() })
    expect(response.status).toBe(404)
    expect((await response.json()).code).toBe('http_error')
  })

  it('allows anonymous reads only and strips private product fields', async () => {
    const response = await fetch(origin + '/api/v1/public/catalog')
    expect(response.status).toBe(200)
    expect((await response.json()).items).toEqual([{
      id: '00000000-0000-4000-8000-000000000003', sku: 'PRD-1', name: 'Frame stand',
      category: 'Frame Stand', image_url: 'https://example.com/frame.webp', description: 'A strong display stand.',
    }])
    for (const path of ['catalog', 'orders']) {
      expect((await fetch(origin + '/api/v1/public/' + path, { method: 'POST' })).ok).toBe(false)
    }
  })

  it('protects the external catalogue with scoped API headers', async () => {
    const missing = await fetch(`${origin}/api/v1/integrations/catalog/products`)
    expect(missing.status).toBe(401)

    const apiId = '40000000-0000-4000-8000-000000000004'
    const apiKey = `ckcat_${'a'.repeat(43)}`
    const accepted = await fetch(`${origin}/api/v1/integrations/catalog/products`, {
      headers: { 'X-Catalog-API-ID': apiId, 'X-Catalog-API-Key': apiKey },
    })
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual(expect.objectContaining({
      api_version: '2.0', catalog_id: apiId,
      items: [expect.objectContaining({ name: 'Frame stand', image_url: 'https://example.com/frame.webp' })],
    }))
    expect(gateway.publicCatalog).toHaveBeenCalledWith(expect.any(String), COMPANY_ID)
    expect(gateway.verifyCatalogCredential).toHaveBeenCalledWith(apiId, apiKey, expect.any(String))
  })

  it('returns a website API key once and stores only its hash', async () => {
    const response = await fetch(`${origin}/api/v1/catalog-api-credential/rotate`, {
      method: 'POST', headers: auth({ 'Content-Type': 'application/json', 'Idempotency-Key': 'catalog-rotate-0001' }),
      body: '{}',
    })
    expect(response.status).toBe(201)
    const result = await response.json()
    expect(result.api_id).toMatch(/^[0-9a-f-]{36}$/)
    expect(result.api_key).toMatch(/^ckcat_[A-Za-z0-9_-]{43}$/)
    expect(gateway.execute).toHaveBeenCalledWith(
      'catalog_api_credential.rotate',
      expect.objectContaining({ public_id: result.api_id, secret_hash: expect.stringMatching(/^[0-9a-f]{64}$/) }),
      'catalog-rotate-0001', expect.objectContaining({ companyId: COMPANY_ID }),
    )
    expect(JSON.stringify(gateway.execute.mock.calls.at(-1)?.[1])).not.toContain(result.api_key)
  })
})
