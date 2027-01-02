import { acceptsMaterial } from '../shared/factoryRoutes.js'
import { createHash, createHmac } from 'node:crypto'
import { z } from 'zod'
import { ApiError } from './errors.js'
import { isUuid } from './gateway.js'
import { parse, schemas } from './validation.js'

const PAYROLL_SELECT =
  '*,payroll_details(*),payroll_payments(*),employee:employees!payrolls_employee_id_fkey(id,employee_no,name,nic,phone,address,epf_no,etf_ref,joined_date,job_role,employment_type,shift,pay_model,monthly_rate,daily_rate,ot_rate,monthly_incentive,bank_details,status)'
const SALE_SELECT =
  '*,sale_items(*,item:inventory_items!sale_items_item_id_fkey(id,name,sku,unit,product_type)),sale_payments(*)'
function invoiceSelect(category) {
  if (!category) return SALE_SELECT
  const inner = ['direct', 'waste', 'pellet'].includes(category) ? '!inner' : ''
  const binJoin = ['waste', 'pellet'].includes(category) ? '!inner' : ''
  return `*,sale_items${inner}(*,item:inventory_items!sale_items_item_id_fkey${inner}(id,name,sku,unit,product_type,stage,bin:factory_bins!factory_bins_id_fkey${binJoin}(store,detail))),sale_payments(*)`
}

function invoiceFilters({ query }) {
  switch (query.get('invoice_category')) {
    case null:
    case 'all': return []
    case 'order': return [f('order_id', 'not.is', 'null')]
    case 'direct': return [f('order_id', 'is', 'null'), f('sale_items.item.stage', 'eq', 'finished')]
    case 'waste': return [f('sale_items.item.bin.store', 'eq', 'Waste')]
    case 'pellet': return [f('sale_items.item.bin.store', 'in', 'Pellet,Packed pellet')]
    default: throw new ApiError(422, 'Invalid invoice category', { code: 'request_validation_failed' })
  }
}

const SALE_LEGACY_SELECT =
  '*,sale_items(*,item:inventory_items!sale_items_item_id_fkey(id,name,sku,unit)),sale_payments(*)'
const PRODUCTION_SELECT =
  '*,chip_item:inventory_items!production_runs_chip_item_id_fkey(name,sku),finished_item:inventory_items!production_runs_finished_item_id_fkey(name,sku,selling_price,product_category,product_type),operator:employees!production_runs_operator_employee_id_fkey(name,employee_no)'
const PRODUCTION_LEGACY_SELECT =
  '*,chip_item:inventory_items!production_runs_chip_item_id_fkey(name,sku),finished_item:inventory_items!production_runs_finished_item_id_fkey(name,sku,selling_price,product_category,product_type),operator:employees!production_runs_operator_employee_id_fkey(name,employee_no)'
const QUOTATION_SELECT =
  '*,quotation_items(*,item:inventory_items!quotation_items_item_id_fkey(id,name,sku,unit,product_type,selling_price))'
const CUSTOMER_ORDER_SELECT = '*,customer_order_items(*)'
const PIECEWORK_SELECT =
  '*,conversion_type:conversion_types!piecework_rates_conversion_type_id_fkey(id,name,default_chip_name,status)'
const CONVERSION_SELECT =
  '*,conversion_workers(*),conversion_type:conversion_types(id,name,default_chip_name,status),source_item:inventory_items!conversions_source_item_id_fkey(name,sku),output_item:inventory_items!conversions_output_item_id_fkey(name,sku)'
const CONVERSION_LEGACY_SELECT =
  '*,conversion_workers(*),source_item:inventory_items!conversions_source_item_id_fkey(name,sku),output_item:inventory_items!conversions_output_item_id_fkey(name,sku)'
const RM_PURCHASE_SELECT =
  '*,purchase_items:raw_material_purchases!raw_material_purchases_consignment_id_fkey(*,inventory_items(name,sku))'

const routes = []

function add(method, path, options, handler) {
  routes.push({ method, path, ...compile(path), ...options, handler })
}

function compile(path) {
  const names = []
  const parts = path
    .split('/')
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith(':')) {
        names.push(part.slice(1))
        return '([^/]+)'
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
  return {
    regex: new RegExp(`^/${parts.join('/')}/?$`),
    names,
    score: parts.filter((part) => !part.includes('(')).length,
  }
}

function f(column, operator, value) {
  return { column, operator, value }
}

function requireUuid(value, name = 'id') {
  if (!isUuid(value))
    throw new ApiError(422, `${name} must be a valid UUID`, {
      code: 'request_validation_failed',
    })
  return value
}

function numberQuery(query, key, { minimum, maximum, optional = true } = {}) {
  const raw = query.get(key)
  if (raw == null || raw === '') {
    if (optional) return null
    throw new ApiError(422, `${key} is required`, {
      code: 'request_validation_failed',
    })
  }
  const value = Number(raw)
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new ApiError(422, `${key} is invalid`, {
      code: 'request_validation_failed',
    })
  return value
}

function booleanQuery(query, key, fallback) {
  const raw = query.get(key)
  if (raw == null) return fallback
  if (raw === 'true' || raw === '1') return true
  if (raw === 'false' || raw === '0') return false
  throw new ApiError(422, `${key} must be true or false`, {
    code: 'request_validation_failed',
  })
}

function pagination(query, config) {
  const page = numberQuery(query, 'page', { minimum: 1, maximum: 1_000_000_000 }) ?? 1
  const pageSize =
    numberQuery(query, 'page_size', {
      minimum: 1,
      maximum: config.maxPageSize,
    }) ?? config.defaultPageSize
  const mode = query.get('pagination_mode') || 'offset'
  const cursor = query.get('cursor') || null
  if (!['offset', 'cursor'].includes(mode))
    throw new ApiError(422, 'pagination_mode must be offset or cursor', {
      code: 'invalid_pagination',
    })
  if (cursor && mode !== 'cursor')
    throw new ApiError(422, 'cursor requires pagination_mode=cursor', {
      code: 'invalid_pagination',
    })
  if (mode === 'cursor' && page !== 1)
    throw new ApiError(422, 'page cannot be combined with cursor pagination', {
      code: 'invalid_pagination',
    })
  return { page, pageSize, paginationMode: mode, cursor }
}

function collection(query) {
  const q = query.get('q')?.trim() || null
  const status = query.get('status')?.trim() || null
  const fromDate = query.get('from_date') || null
  const toDate = query.get('to_date') || null
  const sort = query.get('sort') || null
  if (q && q.length > 100)
    throw new ApiError(422, 'q is too long', {
      code: 'request_validation_failed',
    })
  if (status && !/^[a-z_]+$/.test(status))
    throw new ApiError(422, 'status is invalid', {
      code: 'request_validation_failed',
    })
  if (fromDate && !validDate(fromDate))
    throw new ApiError(422, 'from_date is invalid', {
      code: 'request_validation_failed',
    })
  if (toDate && !validDate(toDate))
    throw new ApiError(422, 'to_date is invalid', {
      code: 'request_validation_failed',
    })
  if (fromDate && toDate && fromDate > toDate)
    throw new ApiError(422, 'from_date cannot be later than to_date', {
      code: 'invalid_date_range',
    })
  if (sort && !/^[a-z_][a-z0-9_]*$/.test(sort))
    throw new ApiError(422, 'sort is invalid', {
      code: 'request_validation_failed',
    })
  return {
    q,
    status,
    fromDate,
    toDate,
    sort,
    descending: booleanQuery(query, 'descending', true),
  }
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

function plusDays(value, days) {
  const date = new Date(`${value}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function filters(values, { dateColumn, searchColumn, includeStatus = true, dateIsTimestamp = false, extra = [] }) {
  const result = [...extra]
  if (includeStatus && values.status) result.push(f('status', 'eq', values.status))
  if (values.q && searchColumn) {
    const term = values.q.replace(/[*%]/g, '')
    if (term && Array.isArray(searchColumn)) {
      // Only route-defined columns enter the predicate. Quote the search text as a PostgREST literal.
      const pattern = JSON.stringify(`*${term}*`)
      result.push(f('or', 'anyMatch', searchColumn.map(column => `${column}.ilike.${pattern}`).join(',')))
    } else if (term) result.push(f(searchColumn, 'ilike', `*${term}*`))
  }
  if (dateColumn && values.fromDate) result.push(f(dateColumn, 'gte', values.fromDate))
  if (dateColumn && values.toDate)
    result.push(
      f(dateColumn, dateIsTimestamp ? 'lt' : 'lte', dateIsTimestamp ? plusDays(values.toDate, 1) : values.toDate),
    )
  return result
}

function order(values, allowed, fallback) {
  const column = values.sort || fallback
  if (!allowed.includes(column))
    throw new ApiError(422, `sort must be one of: ${[...allowed].sort().join(', ')}`, { code: 'invalid_sort' })
  return `${column}.${values.descending ? 'desc' : 'asc'}`
}

function idempotency(ctx) {
  const value = String(ctx.headers['idempotency-key'] || '')
  if (!value)
    throw new ApiError(400, 'Idempotency-Key header is required for every mutation', {
      code: 'idempotency_key_required',
    })
  if (value.length < 8 || value.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(value))
    throw new ApiError(422, 'Idempotency-Key is invalid', {
      code: 'request_validation_failed',
    })
  return value
}

function body(ctx, schema) {
  return parse(schema, ctx.body)
}

function uuidFromDigest(digest) {
  const bytes = Buffer.from(digest.subarray(0, 16))
  bytes[6] = (bytes[6] & 0x0f) | 0x50
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function catalogCredential(ctx, requestKey) {
  if (!ctx.config.secretKey) {
    throw new ApiError(503, 'Catalogue API key generation is not configured on the server.', {
      code: 'service_access_not_configured',
    })
  }
  const seed = `${ctx.principal.companyId}:${requestKey}`
  const keyBytes = createHmac('sha256', ctx.config.secretKey).update(`catalog-key:${seed}`).digest()
  const idBytes = createHmac('sha256', ctx.config.secretKey).update(`catalog-id:${seed}`).digest()
  const apiKey = `ckcat_${keyBytes.toString('base64url')}`
  return {
    apiId: uuidFromDigest(idBytes),
    apiKey,
    secretHash: createHash('sha256').update(apiKey, 'utf8').digest('hex'),
    keyPrefix: `${apiKey.slice(0, 14)}...`,
  }
}

// Strip unknown fields even if a future database response grows.
const catalogItem = z.object({
  id: z.string().uuid(), sku: z.string(), name: z.string(), category: z.string(),
  type: z.string().nullish(), description: z.string().nullish(), image_url: z.string().nullish(),
  images: z.array(z.string()).optional(), colours: z.string().nullish(), dimensions: z.string().nullish(),
  material: z.string().nullish(), specifications: z.string().nullish(), packaging: z.string().nullish(),
})

function catalogPayload(items, catalogId) {
  return {
    api_version: '2.0',
    catalog_id: catalogId,
    generated_at: new Date().toISOString(),
    items: z.array(catalogItem).parse(items),
  }
}

function reversePayload(id, value) {
  const result = { id }
  if (value.reason) result.reason = value.reason
  return result
}

function canReadEmployeePay(ctx) {
  return ctx.principal.permissions.some(p => ['payroll.read', 'employees.manage', 'system.admin'].includes(p))
}

function staffProjection(ctx, source, select) {
  if (source === 'company_shift_settings' && ctx.query.get('fields') === 'production') {
    return 'day_start,day_end,night_start,night_end'
  }
  if (source === 'overtime_work_view' && !canReadEmployeePay(ctx) &&
    !ctx.principal.permissions.includes('attendance.supervise') && !ctx.principal.permissions.includes('reports.read')) {
    return 'id,employee_id,employee_name,employee_no,work_date,reference_no,hours,notes,revision,status,replaces_id,created_at,updated_at,claimed_payroll_id,claimed_payroll_reference'
  }
  if (source === 'daily_target_work_view' && !canReadEmployeePay(ctx)
    && !ctx.principal.permissions.includes('attendance.supervise')) {
    const work = 'id,reference_no,employee_id,employee_no,employee_name,work_date,is_absent,in_time,out_time,total_hours,day_hours,night_ot_hours,activity,notes,status,claimed_payroll_id,claimed_payroll_reference,is_late,attendance_day_id,attendance_outcome,attendance_claimed_payroll_id,target_pending,day_type,covering_type,leave_date,manual_ot_minutes,auto_ot_minutes,scheduled_shift,shift_start,regular_end,ot_pay_available'
    return ctx.principal.permissions.includes('employees.write')
      ? work + ',target_hours,hourly_target,daily_target,target_percent,target_amount,extra_allowance,allowance_note,allowance_items'
      : work
  }
  if (source === 'daily_target_work_view' && ctx.query.get('fields') === 'payroll') {
    return 'id,work_date,status,claimed_payroll_id,target_hours,target_percent,daily_target,production_cover,target_amount'
  }
  if (source !== 'employees') return select || '*'
  if (ctx.query.get('fields') === 'attendance') return 'id,name,employee_no,shift,status,joined_date,left_date'
  return canReadEmployeePay(ctx) ? '*' : 'id,name,employee_no,shift,status,joined_date,left_date,job_role,department,employment_type,pay_model'
}

function normalize(source, row) {
  if (!row || typeof row !== 'object') return row
  const item = { ...row }
  if (source === 'payrolls' && item.employee_snapshot) {
    item.employee = item.employee_snapshot
    delete item.employee_snapshot
    item.has_employee_snapshot = true
  }
  if (source === 'raw_material_purchases' && !item.material_name) item.material_name = item.inventory_items?.name
  if (source === 'conversions') {
    if (!item.source_item_name) item.source_item_name = item.source_item?.name
    if (!item.output_item_name) item.output_item_name = item.output_item?.name
  }
  if (source === 'production_runs') {
    if(item.finished_item && item.selling_price_snapshot!=null){
      item.finished_item.selling_price=item.selling_price_snapshot
      item.finished_item.product_type=item.product_type_snapshot
      item.finished_item.product_category=item.product_category_snapshot
    }
    if (!item.chip_name) item.chip_name = item.chip_item?.name
    if (!item.finished_item_name) item.finished_item_name = item.finished_item?.name
    if (!item.operator_name) item.operator_name = item.operator?.name
  }
  return item
}

async function listHandler(ctx, spec) {
  const page = pagination(ctx.query, ctx.config)
  const values = collection(ctx.query)
  const source = typeof spec.source === 'function' ? spec.source(ctx) : spec.source
  const extras = spec.extra ? spec.extra(ctx) : []
  const options = {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    companyId: ctx.principal.companyId,
    ...page,
    select: staffProjection(ctx, source, typeof spec.select === 'function' ? spec.select(ctx) : spec.select),
    order: order(values, spec.allowed, spec.defaultOrder),
    filters: filters(values, {
      dateColumn: typeof spec.dateColumn === 'function' ? spec.dateColumn(ctx) : spec.dateColumn,
      searchColumn: spec.searchColumn,
      includeStatus: spec.includeStatus !== false,
      dateIsTimestamp: spec.dateIsTimestamp,
      extra: extras,
    }),
  }
  let response
  try {
    response = await ctx.gateway.selectPage(source, options)
  } catch (error) {
    const canFallback =
      error.code === 'supabase_schema_unavailable' &&
      spec.fallbackSelect &&
      (!spec.fallbackWhen || spec.fallbackWhen(ctx))
    if (!canFallback) throw error
    response = await ctx.gateway.selectPage(source, {
      ...options,
      select: spec.fallbackSelect,
    })
  }
  return {
    body: {
      ...response,
      items: response.items.map((item) => normalize(source, item)),
    },
  }
}

async function detailHandler(ctx, spec) {
  const id = requireUuid(ctx.params[spec.param], spec.param)
  // Daily Work writers can already see the hourly target on saved work.
  // Return only that derived value to writers without compensation access.
  const targetOnly = spec.source === 'employees' && ctx.query.get('fields') === 'daily-work'
    && ctx.principal.permissions.includes('employees.write') && !canReadEmployeePay(ctx)
  const options = {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    companyId: ctx.principal.companyId,
    select: staffProjection(ctx, spec.source, spec.select),
  }
  if (targetOnly) options.select += ',monthly_incentive'
  let record
  try {
    record = await ctx.gateway.selectOne(spec.source, id, options)
  } catch (error) {
    if (error.code !== 'supabase_schema_unavailable' || !spec.fallbackSelect) throw error
    record = await ctx.gateway.selectOne(spec.source, id, {
      ...options,
      select: spec.fallbackSelect,
    })
  }
  if (targetOnly && record) {
    const { monthly_incentive, ...employee } = record
    const cents = Math.round(Number(monthly_incentive) * 100)
    return { body: { ...employee, hourly_target: Math.round(cents / 200) / 100 } }
  }
  return { body: normalize(spec.source, record) }
}

async function execute(ctx, operation, payload) {
  return ctx.gateway.execute(operation, payload, idempotency(ctx), {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    companyId: ctx.principal.companyId,
  })
}

const attendanceAccess = ['employees.write', 'payroll.read', 'payroll.write', 'attendance.supervise']
const attendanceDevice = z.string().regex(/^[A-Za-z0-9._-]{1,80}$/)
const fingerprintAssignmentUid = z.union([
  z.number(),
  z.string().trim().regex(/^[0-9]{1,8}$/).transform(Number),
]).pipe(z.number().int().min(1).max(1000))
const attendanceImport = z.object({
  device_id: attendanceDevice,
  events: z.array(z.object({
    event_id: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    device_user_id: z.number().int().min(0).max(99999999),
    punch_at: z.iso.datetime({ offset: true }),
    io_mode: z.number().int().min(0).max(255).optional(),
    verify_mode: z.number().int().min(0).max(255).optional(),
  }).strict()).max(100),
}).strict()

add('POST', '/attendance/import', { public: true }, async (ctx) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(ctx.headers.authorization || '')?.[1]
  if (!token) throw new ApiError(401, 'Attendance collector credential required', { code: 'unauthorized' })
  const data = body(ctx, attendanceImport)
  const receipts = await ctx.gateway.serviceRpc('erp_attendance_import', {
    p_device: data.device_id,
    p_secret_hash: createHash('sha256').update(token).digest('hex'),
    p_events: data.events,
  }, { requestId: ctx.requestId, retrySafe: true })
  return { body: { receipts } }
})

const count = z.number().int().nonnegative()
const instant = z.iso.datetime().nullable()
const enrollmentSummary = z.object({
  uid: z.number().int().min(0).max(99999999), fingerprints: z.number().int().min(0).max(10),
  face: z.boolean(), card: z.boolean(), pin: z.boolean(),
  enabled: z.boolean().nullable().optional(), privilege: z.enum(['user', 'manager', 'administrator']).optional(),
}).strict()
const collectorHealth = z.object({
  enabled: z.boolean(), configured: z.boolean(), lastTraffic: instant, lastPunch: instant,
  lastAttempt: instant, lastHeartbeat: instant, lastUpload: instant, oldest: instant,
  lastError: z.string().regex(/^(ERP HTTP \d{3}|Incomplete ERP receipts|Delivery failed|Heartbeat failed|SQLite write failed)$/).nullable(),
  received: count, synced: count, pending: count, failed: count, duplicate: count, skipped: count,
  unmapped: count, rejected: count, needs_review: count,
  clockSync: z.boolean().optional(), lastClockSync: instant.optional(), clockError: z.string().max(300).nullable().optional(),
  historicalRecovery: z.boolean().optional(), lastRecovery: instant.optional(),
  recoveryError: z.string().max(300).nullable().optional(), recoveryNextDay: z.iso.date().nullable().optional(),
  inventory: z.object({ checkedAt: z.iso.datetime(), startedAt: z.iso.datetime().optional(), users: z.array(enrollmentSummary).max(5000) }).strict().nullable().optional(),
  inventoryError: z.string().max(300).nullable().optional(),
  inventorySync: z.boolean().optional(), inventoryRefreshing: z.boolean().optional(),
}).strict()
add('POST', '/attendance/heartbeat', { public: true }, async (ctx) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(ctx.headers.authorization || '')?.[1]
  if (!token) throw new ApiError(401, 'Attendance collector credential required', { code: 'unauthorized' })
  const data = body(ctx, z.object({ device_id: attendanceDevice, health: collectorHealth }).strict())
  return { body: await ctx.gateway.serviceRpc('erp_collector_health', {
    p_device: data.device_id, p_hash: createHash('sha256').update(token).digest('hex'), p_health: data.health,
  }, { requestId: ctx.requestId, retrySafe: true }) }
})

for (const method of ['GET','POST']) {
  add(method, '/attendance/monitor', { permissions: ['system.admin'] }, async (ctx) => {
    if (!ctx.principal.isSuperAdmin) throw new ApiError(403, 'Group administrator access required', { code: 'permission_denied' })
    const data = method === 'GET' ? { device_id: null, action: ctx.query.get('fields') === 'status' ? 'status' : 'read' } :
      body(ctx, z.object({ device_id: attendanceDevice, action: z.enum(['pause','resume','sync']) }).strict())
    return { body: await ctx.gateway.serviceRpc('erp_collector_monitor', {
      p_device: data.device_id, p_actor: ctx.principal.userId, p_action: data.action,
    }, { requestId: ctx.requestId, retrySafe: method === 'GET' }) }
  })
}

// Attendance reviewers only need the sync state of their company's configured device.
add('GET', '/attendance/sync-status', { permissions: attendanceAccess, anyPermission: true }, async (ctx) => {
  const settings = await ctx.gateway.selectPage('fingerprint_sync_settings', {
    token: ctx.principal.token, companyId: ctx.principal.companyId, requestId: ctx.requestId,
    page: 1, pageSize: 1, select: 'device_id', order: 'company_id.asc', filters: [],
  })
  const device = settings.items[0]?.device_id
  if (!device) return { body: { ready: false } }
  const reports = await ctx.gateway.serviceRpc('erp_collector_monitor', {
    p_device: device, p_actor: ctx.principal.userId, p_action: 'status',
  }, { requestId: ctx.requestId, retrySafe: true })
  const report = reports?.find(row => row.device === device)
  const health = report?.health
  const now = Date.now()
  const fresh = (stamp, limit) => now - Date.parse(stamp) >= 0 && now - Date.parse(stamp) <= limit
  const ready = Boolean(health?.configured && health.enabled && !report.paused &&
    fresh(report.reported, 60000) && fresh(health.lastTraffic, 90000) &&
    !health.lastError && health.pending === 0 && health.failed === 0)
  return { body: { ready } }
})

const fingerprintLease = { id: z.uuid(), lease_id: z.uuid() }
const fingerprintCollector = z.discriminatedUnion('action', [
  z.object({ action: z.literal('claim'), device_id: attendanceDevice }).strict(),
  z.object({ action: z.literal('prepare'), device_id: attendanceDevice, ...fingerprintLease,
    occupied: z.array(z.number().int().min(0).max(99999999)).max(5000) }).strict(),
  z.object({ action: z.literal('verify'), device_id: attendanceDevice, ...fingerprintLease,
    device_user_id: z.number().int().min(1).max(1000) }).strict(),
  z.object({ action: z.literal('fail'), device_id: attendanceDevice, ...fingerprintLease,
    detail: z.string().trim().min(1).max(300) }).strict(),
])

add('POST', '/attendance/fingerprint/collector', { public: true }, async (ctx) => {
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(ctx.headers.authorization || '')?.[1]
  if (!token) throw new ApiError(401, 'Fingerprint collector credential required', { code: 'unauthorized' })
  const { action, device_id, ...data } = body(ctx, fingerprintCollector)
  return { body: await ctx.gateway.serviceRpc('erp_fingerprint_sync', {
    p_device: device_id,
    p_secret_hash: createHash('sha256').update(token).digest('hex'),
    p_action: action,
    p_data: data,
  }, { requestId: ctx.requestId, retrySafe: false }) }
})

for (const source of ['settings', 'jobs']) {
  add('GET', '/attendance/fingerprint/' + source, { permissions: ['employees.read'] }, async (ctx) => {
    const settings = source === 'settings'
    return { body: await ctx.gateway.selectPage('fingerprint_sync_' + source, {
      ...pagination(ctx.query, ctx.config),
      token: ctx.principal.token, requestId: ctx.requestId, companyId: ctx.principal.companyId,
      select: settings ? '*' : 'id,company_id,employee_id,device_id,device_user_id,status,detail,updated_at',
      order: settings ? 'company_id.asc' : 'updated_at.desc',
      filters: settings ? [] : fingerprintEmployeeFilters(ctx.query),
    }) }
  })
}

add('POST', '/attendance/fingerprint/settings', { permissions: ['system.admin'] }, async (ctx) => {
  if (!ctx.principal.isSuperAdmin) throw new ApiError(403, 'Group administrator access required', { code: 'permission_denied' })
  const payload = body(ctx, z.object({ device_id: attendanceDevice, auto_sync: z.boolean() }).strict())
  return { body: await execute(ctx, 'fingerprint.settings', payload) }
})

add('POST', '/attendance/fingerprint/jobs', { permissions: ['employees.write'] }, async (ctx) => {
  const payload = body(ctx, z.object({ employee_id: z.uuid() }).strict())
  return { status: 202, body: await execute(ctx, 'fingerprint.queue', payload) }
})

add('POST', '/attendance/fingerprint/bulk-sync', { permissions: ['employees.write'] }, async (ctx) => {
  const data = body(ctx, z.object({ failed_only: z.boolean().default(false) }).strict())
  const common = { token: ctx.principal.token, requestId: ctx.requestId, companyId: ctx.principal.companyId }
  const employees = await ctx.gateway.selectAll('employees', {
    ...common, order: 'name.asc', maxRows: 5000,
    select: 'id,name,status', filters: [f('status', 'eq', 'active')],
  })
  const baseKey = idempotency(ctx)
  const failed = new Set()
  if (data.failed_only) {
    const jobs = await ctx.gateway.selectAll('fingerprint_sync_jobs', {
      ...common, order: 'updated_at.desc', maxRows: 5000,
      select: 'id,status,employee_id,updated_at', filters: [],
    })
    const seen = new Set()
    for (const job of jobs) {
      if (!seen.has(job.employee_id) && job.status === 'failed') failed.add(job.employee_id)
      seen.add(job.employee_id)
    }
  }
  const queued = []
  for (const employee of employees) {
    if (data.failed_only && !failed.has(employee.id)) continue
    const jobIdempotencyKey = createHash('sha256').update(`${baseKey}:${employee.id}`).digest('hex')
    const receipt = await ctx.gateway.execute('fingerprint.queue', { employee_id: employee.id },
      jobIdempotencyKey, common)
    queued.push({ employee_id: employee.id, receipt })
  }
  return { status: 202, body: { queued } }
})

add('GET', '/attendance/device-management', {
  permissions: ['employees.read', 'employees.write', 'attendance.supervise', 'payroll.read'],
  anyPermission: true,
}, async (ctx) => {
  const common = {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    companyId: ctx.principal.companyId,
  }
  const [settings, allEmployees, assignments, jobs, punchPage] = await Promise.all([
    ctx.gateway.selectPage('fingerprint_sync_settings', {
      ...common, page: 1, pageSize: 1, select: 'company_id,device_id,auto_sync',
      order: 'company_id.asc', filters: [],
    }),
    ctx.gateway.selectAll('employees', {
      ...common, order: 'name.asc', maxRows: 5000,
      select: 'id,name,employee_no,status,updated_at',
      filters: [],
    }),
    ctx.gateway.selectAll('attendance_assignments', {
      ...common, order: 'starts_at.desc', maxRows: 5000,
      select: 'id,employee_id,device_id,device_user_id,starts_at,ends_at',
      filters: [f('ends_at', 'is', 'null')],
    }),
    ctx.gateway.selectAll('fingerprint_sync_jobs', {
      ...common, order: 'updated_at.desc', maxRows: 5000,
      select: 'id,company_id,employee_id,device_id,profile_name,device_user_id,status,detail,updated_at',
      filters: [],
    }),
    ctx.gateway.selectPage('attendance_punches', {
      ...common, order: 'punch_at.desc', page: 1, pageSize: Math.min(ctx.config.maxPageSize, 100),
      select: 'id,device_id,device_user_id,employee_id,punch_at,io_mode,verify_mode,retained',
      filters: [f('retained', 'eq', true), f('device_id', 'not.is', 'null')],
    }),
  ])
  const punches = punchPage.items
  const setting = settings.items[0] ?? null
  const activeAssignments = assignments.filter(row => row.ends_at == null)
  const employees = allEmployees.filter(row => row.status === 'active')
  const activeEmployeeIds = new Set(employees.map(row => row.id))
  const uidRanges = {
    CK: [1, 500], AR: [501, 1000],
  }
  const companyCode = ctx.principal.company?.code
  const conflicts = activeAssignments.filter(row => {
    const range = uidRanges[companyCode]
    return !range || row.device_user_id < range[0] || row.device_user_id > range[1]
  })
  let monitor = null
  if (ctx.principal.isSuperAdmin) {
    try {
      monitor = await ctx.gateway.serviceRpc('erp_collector_monitor', {
        p_device: null, p_actor: ctx.principal.userId, p_action: 'read',
      }, { requestId: ctx.requestId, retrySafe: true })
    } catch {
      monitor = null
    }
  }
  const report = Array.isArray(monitor) ? monitor.find(row => row.device === setting?.device_id) ?? null : null
  const health = report?.health ?? null
  const inventory = health?.inventory
  const deviceUsers = Array.isArray(inventory?.users) ? inventory.users.filter(row => {
    const range = uidRanges[companyCode]
    return range && row.uid >= range[0] && row.uid <= range[1]
  }) : null
  const enrollmentByUid = new Map((deviceUsers ?? []).map(row => [row.uid, row]))
  const validAssignments = activeAssignments.filter(row => {
    const range = uidRanges[companyCode]
    return range && row.device_id === setting?.device_id && row.device_user_id >= range[0] && row.device_user_id <= range[1]
  })
  const assignedUids = new Set(validAssignments.map(row => row.device_user_id))
  const assignmentsByEmployee = new Map()
  for (const row of validAssignments) {
    if (!assignmentsByEmployee.has(row.employee_id)) assignmentsByEmployee.set(row.employee_id, [])
    assignmentsByEmployee.get(row.employee_id).push(row)
  }
  // An inventory taken before an employee status change cannot confirm removal.
  const accountPresence = (employee, uid) => deviceUsers === null ||
    (employee.updated_at && Date.parse(inventory.startedAt ?? inventory.checkedAt) < Date.parse(employee.updated_at))
    ? null : enrollmentByUid.has(uid)
  const inactiveDeviceUsers = allEmployees.filter(row => row.status === 'inactive').flatMap(employee =>
    (assignmentsByEmployee.get(employee.id) ?? []).map(row => ({
      employee_id: employee.id, name: employee.name, uid: row.device_user_id,
      present: accountPresence(employee, row.device_user_id),
      enabled: accountPresence(employee, row.device_user_id) === true ? enrollmentByUid.get(row.device_user_id)?.enabled ?? null : null,
    })))
  const missingDeviceUsers = employees.filter(row => !assignmentsByEmployee.get(row.id)?.some(assignment =>
    deviceUsers === null || enrollmentByUid.has(assignment.device_user_id))).map(row => row.id)
  const unmapped = punches.filter(row => row.employee_id == null).length
  return { body: {
    device: setting?.device_id ?? null,
    company: {
      id: ctx.principal.companyId,
      code: ctx.principal.company?.code ?? null,
      name: ctx.principal.company?.name ?? null,
    },
    connection: report ? {
      status: report.reported ? 'reported' : 'unavailable',
      reportedAt: report.reported,
      collectorPaused: report.paused,
      lastTraffic: health?.lastTraffic ?? null,
      lastPunch: health?.lastPunch ?? null,
      lastAttempt: health?.lastAttempt ?? null,
      lastHeartbeat: health?.lastHeartbeat ?? null,
      lastUpload: health?.lastUpload ?? null,
      pending: health?.pending ?? null,
      failed: health?.failed ?? null,
      unmapped: health?.unmapped ?? unmapped,
      needsReview: health?.needs_review ?? null,
      duplicate: health?.duplicate ?? null,
      lastError: health?.lastError ?? null,
      clockSync: health?.clockSync ?? null, lastClockSync: health?.lastClockSync ?? null, clockError: health?.clockError ?? null,
      historicalRecovery: health?.historicalRecovery ?? null, lastRecovery: health?.lastRecovery ?? null,
      recoveryNextDay: health?.recoveryNextDay ?? null, recoveryError: health?.recoveryError ?? null,
      inventoryError: health?.inventoryError ?? null,
      inventorySync: health?.inventorySync ?? null, inventoryRefreshing: health?.inventoryRefreshing ?? null,
    } : {
      status: 'unavailable',
      reportedAt: null, collectorPaused: null, lastTraffic: null, lastPunch: null,
      lastAttempt: null, lastHeartbeat: null, lastUpload: null, pending: null,
      failed: null, unmapped, needsReview: null, duplicate: null, lastError: null,
    },
    employeeSync: {
      erpCount: employees.length,
      employees: employees.map(row => ({
        id: row.id, name: row.name, employee_no: row.employee_no ?? null,
        device_user_id: assignmentsByEmployee.get(row.id)?.[0].device_user_id ?? null,
      })),
      deviceUserCount: deviceUsers?.length ?? null,
      inventoryCheckedAt: inventory?.checkedAt ?? null,
      enrollment: deviceUsers?.filter(row => assignedUids.has(row.uid)) ?? null,
      inactiveDeviceUsers,
      matchedCount: validAssignments.filter(row => activeEmployeeIds.has(row.employee_id) &&
        (deviceUsers === null || enrollmentByUid.has(row.device_user_id))).length,
      missingDeviceUsers,
      unmatchedDeviceUsers: deviceUsers?.filter(row => !assignedUids.has(row.uid)).map(row => row.uid) ?? null,
      conflictingMappings: conflicts.map(row => ({ employee_id: row.employee_id, device_user_id: row.device_user_id })),
      jobs: jobs.map(row => ({
        id: row.id, employee_id: row.employee_id, device_user_id: row.device_user_id,
        status: row.status, detail: row.detail, updated_at: row.updated_at,
      })),
    },
    attendance: {
      recent: punches.slice(0, 25),
      unmapped,
      invalidTimestamp: null,
      identityConflicts: conflicts.length,
      duplicate: health?.duplicate ?? 0,
      lastSuccessfulImport: health?.lastUpload ?? null,
    },
  } }
})

add('POST', '/attendance/reconciliation/preview', {
  permissions: ['attendance.supervise'],
}, async (ctx) => {
  const data = body(ctx, z.object({
    from_date: z.iso.date(), to_date: z.iso.date(),
  }).strict())
  if (data.from_date > data.to_date)
    throw new ApiError(422, 'The reconciliation date range is invalid', { code: 'invalid_date_range' })
  const common = { token: ctx.principal.token, requestId: ctx.requestId, companyId: ctx.principal.companyId }
  const [punches, assignments] = await Promise.all([
    ctx.gateway.selectAll('attendance_punches', {
      ...common, order: 'punch_at.asc', maxRows: 5000,
      select: 'id,device_id,device_user_id,employee_id,punch_at,retained',
      filters: [
        f('punch_at', 'gte', data.from_date + 'T00:00:00+05:30'),
        f('punch_at', 'lt', data.to_date + 'T23:59:59.999+05:30'),
        f('retained', 'eq', true), f('device_id', 'not.is', 'null'),
      ],
    }),
    ctx.gateway.selectAll('attendance_assignments', {
      ...common, order: 'starts_at.asc', maxRows: 5000,
      select: 'id,employee_id,device_id,device_user_id,starts_at,ends_at',
      filters: [],
    }),
  ])
  const existing = punches.length
  let invalid = 0
  let unmapped = 0
  let conflicting = 0
  let eligible = 0
  const companyCode = ctx.principal.company?.code
  for (const punch of punches) {
    const stamp = Date.parse(punch.punch_at)
    if (!Number.isFinite(stamp) || stamp > Date.now() + 600000) { invalid++; continue }
    if (punch.employee_id == null) { unmapped++; continue }
    const mapping = assignments.find(row => row.employee_id === punch.employee_id
      && row.device_id === punch.device_id && row.device_user_id === punch.device_user_id
      && row.ends_at == null)
    if (!mapping) { conflicting++; continue }
    const low = companyCode === 'CK' ? 1 : 501
    const high = companyCode === 'CK' ? 500 : 1000
    if (punch.device_user_id < low || punch.device_user_id > high) { conflicting++; continue }
    eligible++
  }
  return { body: {
    deviceIdentity: null,
    fromDate: data.from_date,
    toDate: data.to_date,
    historicalSource: 'disabled',
    totalRecords: existing,
    existingRecords: existing,
    missingRecords: 0,
    eligibleRecords: eligible,
    pendingRecords: 0,
    invalidRecords: invalid,
    unmappedRecords: unmapped,
    conflictingRecords: conflicting,
    finalizedPayrollWarnings: 0,
  } }
})

add('POST', '/attendance/reconciliation/replay', {
  permissions: ['attendance.supervise'],
}, async (ctx) => {
  body(ctx, z.object({
    event_ids: z.array(z.uuid()).min(1).max(100),
  }).strict())
  throw new ApiError(409, 'Replay is disabled until the Phase 02 migration, terminal clock and employee mappings are verified.', {
    code: 'recovery_verification_required',
  })
})

const otRateQuery = z.object({
  employee_id: z.uuid(),
  work_date: z.iso.date(),
  shift: z.enum(['day', 'night']),
  work_id: z.uuid().optional(),
}).strict()

add('GET', '/attendance/ot-rate', {
  permissions: ['attendance.supervise', 'payroll.read', 'employees.manage'], anyPermission: true,
}, async (ctx) => {
  const data = parse(otRateQuery, Object.fromEntries(ctx.query))
  const result = await ctx.gateway.rpcObject('erp_daily_work_ot_rate', {
    p_company_id: ctx.principal.companyId,
    p_employee_id: data.employee_id,
    p_work_date: data.work_date,
    p_shift: data.shift,
    p_work_id: data.work_id ?? null,
  }, { token: ctx.principal.token, requestId: ctx.requestId, retrySafe: true }, 'Invalid OT rate preview')
  return { body: result }
})

const clockPermissions = ['attendance.supervise', 'employees.write']
add('GET', '/attendance/clock', { permissions: clockPermissions }, async (ctx) => ({
  body: await ctx.gateway.selectPage('attendance_clock', {
    ...pagination(ctx.query, ctx.config), token: ctx.principal.token, requestId: ctx.requestId,
    companyId: ctx.principal.companyId, select: '*', filters: [], order: 'name.asc',
  }),
}))
add('POST', '/attendance/clock', { permissions: clockPermissions }, async (ctx) => {
  const data = body(ctx, z.object({
    employee_ids: z.array(z.uuid()).min(1).max(100),
    direction: z.enum(['in','out']),
    work_date: z.iso.date(),
  }).strict())
  return { body: await execute(ctx, 'attendance.mark', data) }
})

add('GET','/employees/:employee_id/period',{permissions:attendanceAccess,anyPermission:true},async ctx=>{
  const month=safePattern(ctx.query.get('month')||'',/^\d{4}-(0[1-9]|1[0-2])$/,'month')
  return {body:await ctx.gateway.rpcObject('employee_period',{
    p_company_id:ctx.principal.companyId,p_employee_id:requireUuid(ctx.params.employee_id),p_month:month+'-01',
  }, {token:ctx.principal.token,requestId:ctx.requestId,retrySafe:true},'Employee attendance summary unavailable')}
})

const attendanceCollections = [
  ['reviews', 'attendance_review_events', 'reviewed_at', 'work_date', ['attendance.supervise','payroll.read','audit.read']],
  ['holidays', 'attendance_holidays', 'work_date', 'work_date', ['system.admin','attendance.supervise']],
  ['roster', 'employee_shift_roster', 'work_date', 'work_date', ['employees.read', ...attendanceAccess]],
  ['rules', 'attendance_rules', 'effective_date', 'effective_date', ['employees.read', ...attendanceAccess]],
  ['settings', 'company_attendance_settings', 'effective_date', null, ['employees.read', ...attendanceAccess]],
  ['history', 'attendance_history', 'work_date', 'work_date', attendanceAccess],
  ['days', 'attendance_register', 'work_date', 'work_date', attendanceAccess],
  ['assignments', 'attendance_assignments', 'starts_at', null, attendanceAccess],
  ['punches', 'attendance_punches', 'punch_at', null, attendanceAccess],
  ['punch-pairs', 'attendance_punch_pairs', 'work_date', 'work_date', attendanceAccess],
]
for (const [name, source, order, date, permissions] of attendanceCollections) {
  add('GET', '/attendance/' + name, { permissions, anyPermission: true }, async (ctx) => {
    const values = collection(ctx.query)
    const constraints = date ? filters(values, { dateColumn: date, includeStatus: false }) : []
    if (!['settings','rules','holidays'].includes(name)) constraints.push(...employeeExtra(ctx))
    if (name === 'assignments') {
      constraints.push(...fingerprintEmployeeFilters(ctx.query))
      if (booleanQuery(ctx.query, 'active', false)) constraints.push(f('ends_at', 'is', 'null'))
    }
    if (name === 'punches' && booleanQuery(ctx.query,'unmapped',false)) constraints.push(f('employee_id','is','null'))
    if (name === 'punch-pairs' && booleanQuery(ctx.query, 'unrecorded', false)) constraints.push(f('status', 'neq', 'recorded'))
    if (name === 'days') {
      const kind = ctx.query.get('kind')
      if (kind === 'ot_pending') constraints.push(f('ot_pending','eq',true), f('claimed_payroll_id','is','null'))
      if (kind === 'target_pending') constraints.push(f('target_pending','eq',true), f('claimed_payroll_id','is','null'))
      if (kind === 'manual') constraints.push(f('override_deduction','not.is','null'))
      if (kind === 'waived') constraints.push(f('override_deduction','eq',0))
      if (kind === 'register') constraints.push(f('outcome','in','present,no_pay,pending'),f('register_entry','eq',true))
      if (ctx.query.get('claimed')) constraints.push(f('claimed_payroll_id',booleanQuery(ctx.query,'claimed',false) ? 'not.is' : 'is','null'))
      if (ctx.query.get('approved')) constraints.push(f('ot_approved','eq',booleanQuery(ctx.query,'approved',false)))
      if (!booleanQuery(ctx.query, 'include_revisions', false)) constraints.push(f('active', 'eq', true))
    }
    if (name === 'days' || name === 'history') {
      const kind = ctx.query.get('kind')
      if (kind === 'present') constraints.push(f('choice', 'eq', 'present'))
      if (kind === 'late') constraints.push(name === 'history' ? f('is_late', 'eq', true) : f('late_minutes', 'gt', 0))
      if (kind === 'ot') constraints.push(f('ot_minutes', 'gt', 0))
      if (kind === 'no_pay' || kind === 'pending') constraints.push(f('outcome', 'eq', kind))
    }
    const effective = name === 'roster' && booleanQuery(ctx.query,'effective',false)
    return { body: await ctx.gateway.selectPage(effective ? 'effective_attendance_roster' : source, {
      ...pagination(ctx.query, ctx.config),
      token: ctx.principal.token,
      requestId: ctx.requestId,
      companyId: ctx.principal.companyId,
      select: name === 'punches' ? '*,employee:employees(name,employee_no)' : '*',
      filters: constraints,
      order: order + '.desc',
    }) }
  })
}

const shiftPolicySchema = z.object({
  half_day_cutoff: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  half_day: z.enum(['paid','half_pay','no_pay','missing_hours']),
  early_out: z.enum(['paid','half_pay','no_pay','missing_hours']),
  ot_enabled: z.boolean(),
  ot_window_minutes: z.number().int().min(0).max(720),
  sync_delay_minutes: z.number().int().min(0).max(120),
  ot_rate: z.number().min(0).max(1000000).nullable(),
  ot_multiplier: z.number().min(0).max(10).nullable().optional(),
  late_grace_minutes: z.number().int().min(0).max(120).optional(),
  early_grace_minutes: z.number().int().min(0).max(120).optional(),
  ot_minimum_minutes: z.number().int().min(0).max(720).optional(),
  ot_rounding_minutes: z.number().int().min(1).max(60).optional(),
  departure_bands: z.array(z.object({
    from_minute: z.number().int().min(0).max(1440), to_minute: z.number().int().min(1).max(1440),
    action: z.enum(['paid','half_pay','no_pay','missing_hours','fixed']), amount: z.number().min(0).max(1000000),
  }).strict()).max(20).optional(),
  ot_bands: z.array(z.object({
    from_minute: z.number().int().min(0).max(720), to_minute: z.number().int().min(1).max(720),
    hourly_rate: z.number().min(0).max(1000000),
  }).strict()).max(20).optional(),
}).strict()

const attendanceActions = [
  ['confirm-scan', 'confirm_scan', 'attendance.supervise', z.object({
    employee_id: z.uuid(), work_date: z.iso.date(), in_id: z.uuid(), out_id: z.uuid(),
    departure: z.enum(['full_day', 'half_day', 'early_out']),
    expected_deduction: z.number().nonnegative(), expected_remaining: z.number().int().nonnegative(),
    waive: z.boolean(), reason: z.string().trim().min(1).max(500),
  }).strict()],
  ['punches/:id/resolve','resolve','attendance.supervise',z.object({
    employee_id: z.uuid(), reason: z.string().trim().min(1).max(500),
  }).strict()],
  ['holidays', 'holiday', 'system.admin', z.union([
    z.object({work_date:z.iso.date(), scheduled_shift:z.literal('all'), remove:z.literal(false),
      template_key:z.literal('factory-closed'), employee_ids:z.array(z.uuid()).length(0), active:z.literal(true)}).strict(),
    z.object({work_date:z.iso.date(), scheduled_shift:z.enum(['day','night','all']), remove:z.literal(true)}).strict(),
    z.object({work_date:z.iso.date(), scheduled_shift:z.enum(['day','night']), remove:z.literal(false),
      template_key:z.union([z.uuid(),z.enum(['full-1','full-2'])]), name:z.string().trim().min(1).max(80).optional(), employee_ids:z.array(z.uuid()).max(100), active:z.boolean()}).strict(),
  ])],
  ['roster', 'roster', 'attendance.supervise', z.object({ employee_id: z.uuid(), work_date: z.iso.date(), end_date: z.iso.date().optional(), copy_previous_week: z.boolean().optional(), scheduled_half: z.boolean().optional(), template_key: z.string().min(1).max(100).nullable().optional(), scheduled_shift: z.enum(['day','night','off']) }).strict()],
  ['rules', 'rules', 'system.admin', z.object({
    effective_date: z.iso.date(), rounding_minutes: z.number().int().min(1).max(60),
    salary_divisor: z.number().int().min(1).max(1000), no_pay_rate: z.number().min(0).max(1000000),
    annual_leave: z.number().int().min(0).max(366),
    monthly_late_allowance: z.number().int().min(0).max(44640).optional(),
    shift_policies: z.object({day: shiftPolicySchema, night: shiftPolicySchema}).strict().optional(),
    shift_templates: z.record(z.string().uuid(), z.object({
      name: z.string().trim().min(1).max(80),
      shift: z.enum(['day','night']),
      start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      policy: shiftPolicySchema.extend({
        special_ot: z.object({
          mode: z.enum(['full','half']),
          basis: z.enum(['employee','basic']),
          factor: z.literal([1,1.5,2,3]),
          target: z.literal([1,2]),
        }).strict().optional(),
      }),
    }).strict()).optional(),
  }).strict()],
  ['bulk-absence', 'bulk_absence', 'employees.write', z.object({ employee_ids: z.array(z.uuid()).min(1).max(100), work_date: z.iso.date(), attendance_choice: z.enum(['absent','no_pay']), absence_notice: z.boolean().nullable() }).strict().refine(value => value.attendance_choice==='no_pay' || value.absence_notice!==null)],
  ['prepare', 'prepare', 'attendance.supervise', z.object({
    from_date: z.iso.date(), to_date: z.iso.date(),
  }).strict().refine(value => value.from_date <= value.to_date)],
  ['settings', 'configure', 'system.admin', z.object({
    mode: z.enum(['off', 'attendance', 'preview', 'payroll']),
    auto_prepare: z.boolean().optional(),
    refresh_seconds: z.literal([0,10,15,30,60]).optional(),
    effective_date: z.iso.date(),
  }).strict()],
  ['days/:id/review', 'review', 'attendance.supervise', z.object({
    covered: z.boolean().optional(),
    ot_approved: z.boolean().optional(),
    override_deduction: z.number().min(0).max(100000000).nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    expected_updated_at: z.iso.datetime({ offset: true }),
  }).strict()],
  ['leave-opening', 'opening', 'attendance.supervise', z.object({
    employee_id: z.uuid(),
    year: z.number().int().min(1900).max(9998),
    days_used: z.number().int().min(0).max(366),
  }).strict()],
  ['assignments', 'assign', 'system.admin', z.object({
    device_id: attendanceDevice,
    employee_id: z.uuid(),
    device_user_id: fingerprintAssignmentUid,
    remove: z.boolean().default(false),
  }).strict()],
]
for (const [path, operation, permission, schema] of attendanceActions) {
  add('POST', '/attendance/' + path, { permissions: [permission] }, async (ctx) => {
    const data = body(ctx, schema)
    if (ctx.params.id) data.id = requireUuid(ctx.params.id)
    if (operation === 'bulk_absence') {
      // A delayed punch can arrive while the confirmation dialog is open.
      const existing = await ctx.gateway.selectPage('attendance_history', {
        token: ctx.principal.token, companyId: ctx.principal.companyId, requestId: ctx.requestId,
        page: 1, pageSize: 1, select: 'id', order: 'id.asc',
        filters: [f('work_date','eq',data.work_date), f('employee_id','in',data.employee_ids.join(','))],
      })
      if (existing.items.length) throw new ApiError(409, 'Attendance or scans arrived for a selected employee. Refresh and review the list.', {code:'attendance_changed'})
    }
    return { body: await execute(ctx, 'attendance.' + operation, data) }
  })
}

add('POST', '/attendance/devices', { permissions: ['system.admin'] }, async (ctx) => {
  if (!ctx.principal.isSuperAdmin) throw new ApiError(403, 'Group administrator access required', { code: 'permission_denied' })
  if (!ctx.config.secretKey) throw new ApiError(503, 'Collector registration requires a server secret', { code: 'server_configuration_error' })
  const { device_id, revoke } = body(ctx, z.object({ device_id: attendanceDevice, revoke: z.boolean().default(false) }).strict())
  const token = createHmac('sha256', ctx.config.secretKey)
    .update(['attendance', ctx.principal.userId, ctx.principal.companyId, device_id, idempotency(ctx)].join(':')).digest('hex')
  const receipt = await execute(ctx, 'attendance.device', {
    device_id,
    secret_hash: revoke ? null : createHash('sha256').update(token).digest('hex'),
  })
  return { headers: { 'Cache-Control': 'no-store' }, body: { ...receipt, token: revoke ? null : token } }
})

add('POST', '/payroll/preview', { permissions: ['payroll.write'] }, async (ctx) => {
  const data = body(ctx, schemas.payrollPreview)
  return { body: await execute(ctx, 'payroll.preview', data) }
})

// Public health and ordering routes are registered before dynamic routes.
add('GET', '/health/live', { public: true }, async (ctx) => ({
  body: {
    status: 'ok',
    service: ctx.config.appName,
    version: ctx.config.appVersion,
    environment: ctx.config.appEnv,
  },
}))

add('GET', '/health/ready', { public: true }, async (ctx) => {
  await Promise.all([ctx.gateway.authHealth(), ctx.gateway.schemaHealth(), ctx.gateway.jwksHealth()])
  return {
    body: {
      status: 'ready',
      service: ctx.config.appName,
      version: ctx.config.appVersion,
      environment: ctx.config.appEnv,
      checks: {
        supabase_auth: 'ok',
        supabase_jwks: 'ok',
        supabase_schema: 'ok',
      },
    },
  }
})

add('GET', '/public/catalog', { public: true }, async (ctx) => {
  try {
    return { body: catalogPayload(await ctx.gateway.publicCatalog(ctx.requestId), 'public') }
  } catch {
    throw new ApiError(503, 'The catalogue is temporarily unavailable.', { code: 'catalog_unavailable' })
  }
})

add('GET', '/integrations/catalog/products', { public: true }, async (ctx) => {
  const apiId = String(ctx.headers['x-catalog-api-id'] || '')
  const apiKey = String(ctx.headers['x-catalog-api-key'] || '')
  if (!isUuid(apiId) || !/^ckcat_[A-Za-z0-9_-]{43}$/.test(apiKey)) {
    throw new ApiError(401, 'Invalid catalogue API credentials', {
      code: 'invalid_catalog_api_credentials',
      headers: { 'WWW-Authenticate': 'CatalogKey' },
    })
  }
  const companyId = await ctx.gateway.verifyCatalogCredential(apiId, apiKey, ctx.requestId)
  return {
    body: catalogPayload(await ctx.gateway.publicCatalog(ctx.requestId, companyId), apiId),
  }
})

add('GET', '/me', {}, async (ctx) => ({ body: ctx.principal.profile }))
add(
  'GET',
  '/company-profile',
  {
    permissions: ['dashboard.read', 'inventory.read', 'production.read', 'sales.read'],
    anyPermission: true,
  },
  async (ctx) => ({
    body: await ctx.gateway.selectOne('companies', ctx.principal.companyId, {
      token: ctx.principal.token,
      requestId: ctx.requestId,
      select: 'id,code,name,address,phone,email,logo_url,is_active,updated_at',
    }),
  }),
)
add('GET', '/catalog-api-credential', { permissions: ['system.admin'] }, async (ctx) => {
  const response = await ctx.gateway.selectPage('catalog_api_credentials', {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    companyId: ctx.principal.companyId,
    page: 1,
    pageSize: 1,
    select: 'id,public_id,key_prefix,status,last_used_at,created_at,updated_at,rotated_at',
    order: 'rotated_at.desc',
    filters: [],
  })
  return {
    body: {
      credential: response.items[0] || null,
      endpoint: '/api/v1/integrations/catalog/products',
    },
  }
})
add('POST', '/catalog-api-credential/rotate', { permissions: ['system.admin'] }, async (ctx) => {
  const requestKey = idempotency(ctx)
  const credential = catalogCredential(ctx, requestKey)
  const result = await ctx.gateway.execute(
    'catalog_api_credential.rotate',
    {
      public_id: credential.apiId,
      secret_hash: credential.secretHash,
      key_prefix: credential.keyPrefix,
    },
    requestKey,
    {
      token: ctx.principal.token,
      requestId: ctx.requestId,
      companyId: ctx.principal.companyId,
    },
  )
  return {
    status: 201,
    body: { ...result, api_id: credential.apiId, api_key: credential.apiKey },
  }
})
add('DELETE', '/catalog-api-credential', { permissions: ['system.admin'] }, async (ctx) => ({
  body: await execute(ctx, 'catalog_api_credential.revoke', {}),
}))
add('GET','/dashboard/owner',{permissions:['dashboard.read','reports.read','inventory.read','production.read','sales.read']},async ctx=>{
  const {fromDate,toDate}=collection(ctx.query)
  if (!fromDate || !toDate || toDate>plusDays(fromDate,365))
    throw new ApiError(422,'Choose a date range of up to 366 days',{code:'invalid_date_range'})
  return {body:await ctx.gateway.rpcObject('owner_operations',
    {p_company_id:ctx.principal.companyId,p_from:fromDate,p_to:toDate},
    {token:ctx.principal.token,requestId:ctx.requestId,retrySafe:true},'Invalid operations dashboard')}
})

add('GET', '/order-position', { permissions: ['sales.read'] }, async (ctx) => {
  const { q, fromDate, toDate } = collection(ctx.query)
  const ids = ctx.query.getAll('order_id')
  if (ids.length > 100) throw new ApiError(422, 'Limit the list to 100 orders', { code: 'request_validation_failed' })
  return { body: await ctx.gateway.rpcObject('order_position', {
    p_company_id: ctx.principal.companyId,
    p_order_ids: ids.map(id => requireUuid(id, 'order_id')),
    p_from: fromDate,
    p_to: toDate,
    p_search: q?.replace(/[*%]/g, '') || null,
    p_order_no: ctx.query.get('order_no') || null,
  }, { token: ctx.principal.token, requestId: ctx.requestId, retrySafe: true }, 'Invalid order summary') }
})

add('GET', '/dashboard', { permissions: ['dashboard.read'] }, async (ctx) => {
  const year = numberQuery(ctx.query, 'year', { minimum: 2000, maximum: 2200 })
  return {
    body: await ctx.gateway.dashboard(year, {
      token: ctx.principal.token,
      requestId: ctx.requestId,
      companyId: ctx.principal.companyId,
    }),
  }
})
add('GET', '/reports/financial-summary', { permissions: ['reports.read'] }, async (ctx) => {
  const year = numberQuery(ctx.query, 'year', {
    minimum: 2000,
    maximum: 2200,
  })
  return {
    body: await ctx.gateway.dashboard(year, {
      token: ctx.principal.token,
      requestId: ctx.requestId,
      companyId: ctx.principal.companyId,
    }),
  }
})

add('GET', '/inventory/summary', { permissions: ['inventory.read'] }, async (ctx) => {
  const rows = await ctx.gateway.selectAll('company_inventory_stage_summary', {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    order: 'stage.asc',
    maxRows: 3,
    companyId: ctx.principal.companyId,
  })
  const empty = {
    item_count: 0,
    total_quantity: 0,
    shared_total_quantity: 0,
    total_value: 0,
  }
  const byStage = Object.fromEntries(
    rows.filter((row) => ['bulk', 'chip', 'finished'].includes(row.stage)).map((row) => [row.stage, row]),
  )
  const bulk = { ...empty, ...byStage.bulk }
  const chips = { ...empty, ...byStage.chip }
  const finished = { ...empty, ...byStage.finished }
  return {
    body: {
      bulk,
      chips,
      finished,
      total_quantity: num(bulk.total_quantity) + num(chips.total_quantity) + num(finished.total_quantity),
      shared_total_quantity:
        num(bulk.shared_total_quantity) + num(chips.shared_total_quantity) + num(finished.shared_total_quantity),
      total_value: num(bulk.total_value) + num(chips.total_value) + num(finished.total_value),
    },
  }
})

add('GET', '/production/summary', { permissions: ['production.read'] }, async (ctx) => {
  const anchor = ctx.query.get('as_of') || new Date().toISOString().slice(0, 10)
  if (!validDate(anchor))
    throw new ApiError(422, 'as_of is invalid', {
      code: 'request_validation_failed',
    })
  const monthStart = `${anchor.slice(0, 7)}-01`
  const recentStart = plusDays(anchor, -6)
  const rangeStart = monthStart < recentStart ? monthStart : recentStart
  const common = {
    token: ctx.principal.token,
    requestId: ctx.requestId,
    companyId: ctx.principal.companyId,
  }
  const [daily, inventory] = await Promise.all([
    ctx.gateway.selectAll('production_daily_summary', {
      ...common,
      order: 'production_date.asc',
      filters: [f('production_date', 'gte', rangeStart), f('production_date', 'lte', anchor)],
      maxRows: 38,
    }),
    ctx.gateway.selectAll('company_inventory_stage_summary', {
      ...common,
      order: 'stage.asc',
      maxRows: 3,
    }),
  ])
  const today = daily.find((row) => row.production_date === anchor)
  const monthRows = daily.filter((row) => row.production_date >= monthStart)
  const stages = Object.fromEntries(inventory.map((row) => [row.stage, row]))
  return {
    body: {
      as_of: anchor,
      month: anchor.slice(0, 7),
      today_runs: num(today?.run_count),
      today_input_kg: num(today?.input_kg),
      today_output_quantity: num(today?.output_quantity),
      month_runs: sum(monthRows, 'run_count'),
      month_input_kg: sum(monthRows, 'input_kg'),
      month_output_quantity: sum(monthRows, 'output_quantity'),
      bulk_item_count: num(stages.bulk?.item_count),
      chip_item_count: num(stages.chip?.item_count),
      bulk_value: num(stages.bulk?.total_value),
      chip_value: num(stages.chip?.total_value),
      recent_daily: daily.filter((row) => row.production_date >= recentStart),
    },
  }
})

const masterText = z.string().trim().min(1).max(100)
const machineCommand = z.object({
  machine_id: z.uuid(), revision: z.int().nonnegative(), note: z.string().trim().min(1).max(2000),
  document: z.url({ protocol: /^https$/ }).max(1000).optional(),
})
const priority = z.enum(['Low', 'Normal', 'High', 'Critical'])
const serviceDate = z.union([z.iso.date(),z.iso.datetime({local:true})])
const listSpecs = [
  ['GET','/mold-catalog',['production.read'],{source:'mold_catalog',allowed:['product_name'],defaultOrder:'product_name',includeStatus:false}],
  ['GET','/molds',['production.read'],{source:'molds',allowed:['code'],defaultOrder:'code'}],
  ['GET','/production-plans',['production.read'],{source:'production_plans',allowed:['starts_at'],defaultOrder:'starts_at',includeStatus:false}],
  ['GET','/factory/crew',['production.read','inventory.read'],{any:true,source:'factory_crew',allowed:['name'],defaultOrder:'name'}],
  ['GET','/factory/labels',['production.read','inventory.read','sales.read'],{any:true,source:'factory_labels',allowed:['name'],defaultOrder:'name',includeStatus:false,}],
  ['GET','/factory/rate-methods',['inventory.read','production.read','system.admin'],{any:true,source:'factory_rate_methods',allowed:['id'],defaultOrder:'id',includeStatus:false}],
  ['GET','/factory/stores',['production.read','inventory.read','sales.read'],{any:true,source:'factory_stores',allowed:['name'],defaultOrder:'name',includeStatus:false,}],
  ['GET','/factory/events',['production.read','inventory.read'],{any:true,source:'factory_events',allowed:['work_date'],defaultOrder:'work_date',includeStatus:false,}],
  ['GET', '/factory/sorting', ['production.read', 'inventory.read'], {
    any: true, source: 'factory_events', allowed: ['created_at'], defaultOrder: 'created_at',
    includeStatus: false, dateColumn: 'work_date',
    extra: ({ query }) => [
      f('process', 'eq', 'sort'),
      ...(query.get('rm_id') ? [f('rm_id', 'eq', requireUuid(query.get('rm_id'), 'rm_id'))] : []),
    ],
  }],
  ['GET', '/factory/waste-sales', ['sales.read'], {
    source: 'sales',
    select: invoiceSelect('waste'),
    extra: () => [f('sale_items.item.bin.store', 'eq', 'Waste')],
    allowed: ['created_at', 'sale_date'], defaultOrder: 'created_at',
    dateColumn: 'sale_date', searchColumn: 'invoice_no',
  }],
  ['GET','/factory/qc',['production.read'],{any:true,source:'factory_qc',allowed:['production_date'],defaultOrder:'production_date',includeStatus:false,}],
  ['GET','/sales-customers',['sales.read'],{source:'sales_customer_directory',allowed:['name'],defaultOrder:'name',includeStatus:false}],
  ['GET','/operation-choices',['sales.read','inventory.read'],{any:true,source:'operation_choices',allowed:['label'],defaultOrder:'label',includeStatus:false}],
  ['GET','/order-products',['sales.read'],{any:true,source:'order_products',allowed:['name'],defaultOrder:'name',includeStatus:false,}],
  ['GET','/supplier-payables',['finance.read','inventory.read'],{source:'supplier_payables',allowed:['purchase_date'],defaultOrder:'purchase_date',includeStatus:false,searchColumn:'supplier_name'}],
  ['GET','/sales-receipts',['sales.read'],{source:'sale_payments',select:'id,reference_no,payment_date,amount,method,status,sale_id,sales!sale_payments_sale_id_fkey(invoice_no,customer_name)',allowed:['payment_date'],defaultOrder:'payment_date',dateColumn:'payment_date',includeStatus:false,searchColumn:'reference_no'}],
  ['GET','/order-fund-summary',['sales.read'],{source:'customer_fund_balances',select:'id,order_id,sale_id,state,remaining,amount,reference_no,received_on,method',dateColumn:'received_on',searchColumn:'reference_no',allowed:['created_at'],defaultOrder:'created_at',includeStatus:false}],
  ['GET','/order-stages',['sales.read'],{source:'order_workspace',select:'id,stage',dateColumn:'created_at',dateIsTimestamp:true,searchColumn:'customer_name',extra:ctx=>ctx.query.get('order_no')?[f('order_no','eq',ctx.query.get('order_no'))]:[],allowed:['created_at'],defaultOrder:'created_at',includeStatus:false}],
  ['GET','/order-dues',['sales.read'],{source:'sales',select:'id,order_id,balance_due,paid_amount',extra:ctx=>[f('status','eq','posted'),...(ctx.query.has('order_id')?[f('order_id','eq',requireUuid(ctx.query.get('order_id'),'order_id'))]:[])],allowed:['sale_date'],defaultOrder:'sale_date',includeStatus:false}],
  ['GET','/customer-funds',['sales.read'],{source:'customer_fund_balances',allowed:['created_at'],defaultOrder:'created_at',includeStatus:false,
    extra:ctx=>{
      const key=ctx.query.has('sale_id')?'sale_id':'order_id'
      return [f(key,'eq',requireUuid(ctx.query.get(key),key))]
    }}],
  ['GET','/order-deliveries',['sales.read'],{any:true,source:'order_deliveries',allowed:['created_at'],defaultOrder:'created_at',includeStatus:false,extra:ctx=>[f('order_id','eq',requireUuid(ctx.query.get('order_id'),'order_id'))],}],

  ['GET','/attendance/short-policies',[...attendanceAccess,'system.admin'],{
    any:true,source:'short_leave_policies',allowed:['created_at','effective_from'],defaultOrder:'created_at',includeStatus:false,
  }],
  ['GET','/attendance/short-events',[...attendanceAccess,'system.admin'],{
    any:true,source:'short_leave_events',allowed:['created_at','work_date'],defaultOrder:'created_at',includeStatus:false,
    extra:ctx=>['employee_id','policy_id'].filter(k=>ctx.query.has(k)).map(k=>f(k,'eq',requireUuid(ctx.query.get(k),k))),
  }],
  ['GET','/inventory/packing',['inventory.read'],{
    source:'finished_packing',allowed:['name','item_id'],defaultOrder:'name',includeStatus:false,
  }],
  ['GET','/inventory/packing-history',['inventory.read'],{
    source:'packing_events',allowed:['created_at'],defaultOrder:'created_at',includeStatus:false,
    extra:ctx=>[f('item_id','eq',requireUuid(ctx.query.get('item_id'),'item_id'))],
  }],
  ['GET','/customer-order-shortages',['sales.read'],{
    source:'order_shortages',extra:ctx=>ctx.query.get('order_no')?[f('order_no','eq',ctx.query.get('order_no'))]:[],allowed:['created_at','due_date','id'],defaultOrder:'created_at',
  }],
  ['GET','/inventory/watch',['inventory.read'],{
    source:'inventory_watch',allowed:['item_name'],defaultOrder:'item_name',dateColumn:null,includeStatus:false,
  }],
  ['GET','/inventory/ledger',['inventory.read'],{
    source:'inventory_ledger',allowed:['id'],defaultOrder:'id',dateColumn:'movement_date',includeStatus:false,
    searchColumn:'item_name',
    extra:ctx=>ctx.query.has('item_id') ? [f('item_id','eq',requireUuid(ctx.query.get('item_id'),'item_id'))] : [],
  }],
  ...['Production', 'Conversion'].map((activity) => [
    'GET',
    '/' + activity.toLowerCase() + '-machine-output',
    [activity === 'Production' ? 'production.read' : 'inventory.read'],
    {
      source: 'machine_output_yearly',
      allowed: ['year_start'],
      defaultOrder: 'year_start',
      dateColumn: 'year_start',
      includeStatus: false,
      extra: () => [f('activity', 'eq', activity)],
    },
  ]),
  ['GET','/employees/:employee_id/production-activity',['production.read'],{
    source:'employee_production_activity',
    allowed:['work_date'],defaultOrder:'work_date',dateColumn:'work_date',searchColumn:null,
    extra:ctx=>[f('employee_id','eq',requireUuid(ctx.params.employee_id,'employee_id'))],
  }],
  ['GET','/employees/:employee_id/role-changes',['audit.read'],{
    source:'employee_role_changes',allowed:['occurred_at'],defaultOrder:'occurred_at',dateColumn:null,includeStatus:false,
    extra:ctx=>[f('employee_id','eq',requireUuid(ctx.params.employee_id,'employee_id'))],
  }],
  [
    'GET',
    '/machine-postings',
    ['production.read'],
    {
      source: 'machine_postings',
      allowed: ['activity_date'],
      defaultOrder: 'activity_date',
      dateColumn: null,
      includeStatus: false,
      extra: (ctx) => [f('machine_id', 'eq', requireUuid(ctx.query.get('machine_id'), 'machine_id'))],
    },
  ],
  [
    'GET',
    '/production-options',
    ['production.read', 'production.write', 'inventory.read'],
    {
      any: true,
      source: 'production_options',
      allowed: ['id'],
      defaultOrder: 'id',
      dateColumn: null,
      includeStatus: false,
    },
  ],
  [
    'GET',
    '/machines',
    ['production.read', 'inventory.read'],
    {
      any: true,
      source: 'machines',
      allowed: ['name'],
      defaultOrder: 'name',
      dateColumn: null,
      searchColumn: 'name',
      includeStatus: false,
    },
  ],
  [
    'GET', '/machine-activity', ['production.read'],
    { source: 'machine_activity', allowed: ['recorded_at'], defaultOrder: 'recorded_at', dateColumn: null, includeStatus: false },
  ],
  [
    'GET',
    '/machine-events',
    ['production.read'],
    {
      source: 'machine_events',
      allowed: ['started'],
      defaultOrder: 'started',
      dateColumn: null,
      includeStatus: false,
    },
  ],
  ['GET', '/field-suggestions', ['employees.read', 'employees.write', 'employees.manage', 'production.read', 'production.write', 'inventory.read', 'inventory.write', 'sales.read', 'sales.write'], {
    any: true,
    source: 'company_field_suggestions',
    select: 'id,field_key,context_key,value',
    allowed: ['value', 'created_at'], defaultOrder: 'value', searchColumn: 'value', includeStatus: false,
    extra: (ctx) => {
      const field = parse(z.enum(['job_role','department','bank_name','bank_branch','machine','bulk_rm_type','product_category','conversion_work_type',
        'catalog_colours','catalog_material','catalog_dimensions','catalog_packaging','mold_location','cheque_bank']), ctx.query.get('field'))
      const context = (ctx.query.get('context') || '').trim().replace(/\s+/g, ' ').toLowerCase()
      if (context.length > 160) throw new ApiError(422, 'Suggestion context is too long')
      return [f('field_key', 'eq', field), f('context_key', 'eq', field === 'bank_branch' ? context : '')]
    },
  }],
  [
    'GET',
    '/employees',
    ['employees.read'],
    {
      source: 'employees',
      allowed: ['employee_no', 'name', 'joined_date', 'created_at'],
      defaultOrder: 'name',
      dateColumn: 'joined_date',
      searchColumn: ['name', 'employee_no'],
    },
  ],
  [
    'GET',
    '/employees/:employee_id/compensation-history',
    ['payroll.read'],
    {
      source: 'employee_compensation_history',
      allowed: ['effective_from', 'changed_at'],
      defaultOrder: 'effective_from',
      dateColumn: 'effective_from',
      searchColumn: null,
      includeStatus: false,
      extra: (ctx) => [f('employee_id', 'eq', requireUuid(ctx.params.employee_id, 'employee_id'))],
    },
  ],
  [
    'GET',
    '/conversion-types',
    ['inventory.read', 'production.read', 'employees.read'],
    {
      any: true,
      source: 'conversion_types',
      allowed: ['name', 'created_at'],
      defaultOrder: 'name',
      dateColumn: null,
      searchColumn: 'name',
    },
  ],
  [
    'GET',
    '/piecework-rates',
    ['employees.read', 'inventory.read', 'production.read'],
    {
      any: true,
      source: 'piecework_rates',
      select: PIECEWORK_SELECT,
      fallbackSelect: '*',
      fallbackWhen: (ctx) => !ctx.query.get('conversion_type_id'),
      allowed: ['work_type', 'effective_from', 'created_at'],
      defaultOrder: 'effective_from',
      dateColumn: 'effective_from',
      searchColumn: 'work_type',
      extra: (ctx) =>
        ctx.query.get('conversion_type_id')
          ? [f('conversion_type_id', 'eq', requireUuid(ctx.query.get('conversion_type_id'), 'conversion_type_id'))]
          : [],
    },
  ],
  [
    'GET',
    '/bulk-rm-rates',
    ['inventory.read', 'production.read'],
    {
      any: true,
      source: 'bulk_rm_rates',
      allowed: ['material_type', 'effective_from', 'created_at'],
      defaultOrder: 'effective_from',
      dateColumn: 'effective_from',
      searchColumn: 'material_type',
    },
  ],
  ['GET', '/casual-shifts', ['payroll.read'], {
    source: 'casual_shifts', allowed: ['work_date', 'created_at'], defaultOrder: 'work_date', dateColumn: 'work_date',
    includeStatus: false, extra: (ctx) => [
      ...employeeExtra(ctx),
      ...(ctx.query.get('open') === 'true' ? [f('checked_out_at', 'is', 'null'), f('cancelled_at', 'is', 'null')] : []),
    ],
  }],
  ['GET', '/manpower-agencies', ['payroll.read'], { source: 'manpower_agencies', allowed: ['name', 'created_at'], defaultOrder: 'name', searchColumn: 'name' }],
  ['GET', '/manpower-workers', ['payroll.read'], { source: 'manpower_workers', allowed: ['updated_at'], defaultOrder: 'updated_at', includeStatus: false }],
  ['GET', '/manpower-invoices', ['payroll.read'], { source: 'manpower_invoices', allowed: ['invoice_date', 'created_at'], defaultOrder: 'invoice_date', dateColumn: 'invoice_date', searchColumn: 'reference_no' }],
  ['GET', '/manpower-invoice-lines', ['payroll.read'], { source: 'manpower_invoice_lines', allowed: ['work_date'], defaultOrder: 'work_date', dateColumn: 'work_date', includeStatus: false, extra: ctx => ctx.query.get('invoice_id') ? [f('invoice_id', 'eq', requireUuid(ctx.query.get('invoice_id'), 'invoice_id'))] : [] }],
  ['GET', '/manpower-payments', ['payroll.read'], { source: 'manpower_payments', allowed: ['payment_date', 'created_at'], defaultOrder: 'payment_date', dateColumn: 'payment_date' }],
  ['GET', '/casual-wages', ['payroll.read'], { source: 'daily_work', select: 'id,employee_id,work_date,work_units,daily_rate,base_amount,status,notes,reference_no,auto_created', allowed: ['work_date', 'created_at'], defaultOrder: 'work_date', dateColumn: 'work_date', extra: employeeExtra }],
  [
    'GET',
    '/daily-work',
    ['employees.read'],
    {
      source: 'daily_target_work_view',
      allowed: ['work_date', 'created_at'],
      defaultOrder: 'work_date',
      dateColumn: ctx => booleanQuery(ctx.query, 'by_leave_date', false) ? 'leave_date' : 'work_date',
      searchColumn: null,
      extra: employeeExtra,
    },
  ],
  [
    'GET',
    '/overtime',
    ['employees.read', 'payroll.read', 'reports.read'],
    {
      any: true,
      source: 'overtime_work_view',
      allowed: ['work_date', 'employee_name', 'amount', 'created_at'],
      defaultOrder: 'work_date',
      dateColumn: 'work_date',
      searchColumn: 'employee_name',
      extra: employeeExtra,
    },
  ],
  [
    'GET',
    '/salary-advances',
    ['payroll.read', 'payroll.write'],
    {
      any: true,
      source: 'employee_salary_advance_view',
      allowed: ['advance_date', 'employee_name', 'amount', 'created_at'],
      defaultOrder: 'advance_date',
      dateColumn: 'advance_date',
      searchColumn: 'employee_name',
      extra: employeeExtra,
    },
  ],
  [
    'GET',
    '/shift-settings',
    ['employees.read', 'payroll.read'],
    {
      any: true,
      source: 'company_shift_settings',
      allowed: ['updated_at'],
      defaultOrder: 'updated_at',
      dateColumn: null,
      searchColumn: null,
      includeStatus: false,
    },
  ],
  [
    'GET',
    '/open-earnings',
    ['payroll.read'],
    {
      source: 'employee_open_earnings',
      allowed: ['work_date', 'employee_name', 'amount'],
      defaultOrder: 'work_date',
      dateColumn: 'work_date',
      searchColumn: 'employee_name',
      includeStatus: false,
      extra: (ctx) => [
        ...employeeExtra(ctx),
        ...(ctx.query.get('source_type')
          ? [f('source_type', 'eq', safePattern(ctx.query.get('source_type'), /^[a-z_]+$/, 'source_type'))]
          : []),
      ],
    },
  ],
  ['GET', '/inventory/bulk', ['inventory.read'], inventoryStageSpec('bulk')],
  ['GET', '/inventory/chips', ['inventory.read'], inventoryStageSpec('chip')],
  ['GET', '/inventory/finished', ['inventory.read', 'sales.read'], { ...inventoryStageSpec('finished'), any: true }],
  [
    'GET',
    '/inventory/position',
    ['inventory.read'],
    {
      source: 'company_inventory_position',
      allowed: ['item_name', 'stage', 'quantity_on_hand', 'inventory_value'],
      defaultOrder: 'item_name',
      dateColumn: null,
      searchColumn: 'item_name',
      includeStatus: false,
      extra: (ctx) => [...stageExtra(ctx), ...stockFilters(ctx)],
    },
  ],
  [
    'GET',
    '/inventory/items',
    ['inventory.read'],
    {
      source: 'inventory_items',
      allowed: ['name', 'sku', 'stage', 'created_at'],
      defaultOrder: 'name',
      dateColumn: null,
      searchColumn: 'name',
      includeStatus: false,
      extra: stageExtra,
    },
  ],
  [
    'GET',
    '/products',
    ['production.read', 'inventory.read', 'sales.read'],
    {
      any: true,
      source: 'production_products',
      allowed: ['name', 'product_type', 'selling_price', 'created_at'],
      defaultOrder: 'name',
      dateColumn: null,
      searchColumn: 'name',
      includeStatus: false,
      extra: (ctx) => [
        f('stage', 'eq', 'finished'),
        ...(booleanQuery(ctx.query, 'active_only', false) ? [f('is_active', 'eq', true)] : []),
      ],
    },
  ],
  [
    'GET',
    '/rm-purchases',
    ['inventory.read'],
    {
      source: 'raw_material_purchase_consignments',
      select: RM_PURCHASE_SELECT,
      allowed: ['purchase_date', 'invoice_no', 'reference_no', 'created_at'],
      defaultOrder: 'purchase_date',
      dateColumn: 'purchase_date',
      searchColumn: 'invoice_no',
    },
  ],
  [
    'GET',
    '/conversions',
    ['inventory.read'],
    {
      source: 'conversions',
      select: CONVERSION_SELECT,
      fallbackSelect: CONVERSION_LEGACY_SELECT,
      allowed: ['conversion_date', 'reference_no', 'created_at'],
      defaultOrder: 'conversion_date',
      dateColumn: 'conversion_date',
      searchColumn: 'reference_no',
    },
  ],
  [
    'GET',
    '/production',
    ['production.read'],
    {
      source: 'production_runs',
      select: PRODUCTION_SELECT,
      fallbackSelect: PRODUCTION_LEGACY_SELECT,
      allowed: ['production_date', 'reference_no', 'created_at'],
      defaultOrder: 'production_date',
      dateColumn: 'production_date',
      searchColumn: 'reference_no',
    },
  ],
  [
    'GET',
    '/customer-orders',
    ['sales.read'],
    {
      source: ctx=>ctx.query.has('stage')?'order_workspace':'customer_orders',
      select: ctx => {
        if (ctx.query.get('fields') === 'notification') return 'id,customer_name,order_no,created_at,total_amount'
        return ctx.query.has('stage') ? '*' : CUSTOMER_ORDER_SELECT
      },
      extra:ctx=>[
        ...(ctx.query.has('order_id')?[f('id','eq',requireUuid(ctx.query.get('order_id'),'order_id'))]:[]),
        ...(ctx.query.has('stage') && ctx.query.get('stage')!=='all' ? [f('stage','eq',parse(z.enum(['pending','partial','waiting','completed','rejected']),ctx.query.get('stage')))] : []),
        ...(ctx.query.get('order_no')?[f('order_no','eq',ctx.query.get('order_no'))]:[]),
        ...(booleanQuery(ctx.query,'invoice_only',false)?[f('status','in','confirmed,in_progress,ready')]:[]),
      ],
      allowed: ['created_at', 'order_no', 'customer_name', 'total_amount', 'status'],
      defaultOrder: 'created_at',
      dateColumn: 'created_at',
      dateIsTimestamp: true,
      searchColumn: 'customer_name',
    },
  ],
  [
    'GET',
    '/quotations',
    ['sales.read'],
    {
      source: 'quotations',
      select: QUOTATION_SELECT,
      allowed: ['quotation_date', 'quotation_no', 'valid_until', 'total_amount', 'created_at'],
      defaultOrder: 'quotation_date',
      dateColumn: 'quotation_date',
      searchColumn: 'quotation_no',
    },
  ],
  [
    'GET',
    '/sales-outstanding',
    ['sales.read'],
    {
      source: 'sales_outstanding',
      allowed: ['sale_date', 'invoice_no', 'balance_due'],
      defaultOrder: 'sale_date',
      dateColumn: 'sale_date',
      searchColumn: 'invoice_no',
      includeStatus: false,
    },
  ],
  [
    'GET',
    '/sales',
    ['sales.read'],
    {
      source: 'sales',
      select: ({ query }) => invoiceSelect(query.get('invoice_category')),
      extra: invoiceFilters,
      fallbackWhen: ({ query }) => !query.has('invoice_category'),
      fallbackSelect: SALE_LEGACY_SELECT,
      allowed: ['sale_date', 'invoice_no', 'reference_no', 'created_at'],
      defaultOrder: 'sale_date',
      dateColumn: 'sale_date',
      searchColumn: 'invoice_no',
    },
  ],
  [
    'GET',
    '/sales/:sale_id/payments',
    ['sales.read'],
    {
      source: 'sale_payments',
      allowed: ['payment_date', 'reference_no', 'created_at'],
      defaultOrder: 'payment_date',
      dateColumn: 'payment_date',
      searchColumn: 'reference_no',
      extra: (ctx) => [f('sale_id', 'eq', requireUuid(ctx.params.sale_id, 'sale_id'))],
    },
  ],
  [
    'GET',
    '/payroll-outstanding',
    ['payroll.read'],
    {
      source: 'payroll_outstanding',
      allowed: ['payroll_date', 'salary_month', 'balance_due'],
      defaultOrder: 'payroll_date',
      dateColumn: 'payroll_date',
      searchColumn: 'reference_no',
      includeStatus: false,
    },
  ],
  [
    'GET',
    '/payroll',
    ['payroll.read'],
    {
      source: 'payrolls',
      select: ctx => ctx.query.get('fields') === 'summary' ? 'id,salary_month,status,net_pay,balance_due' : PAYROLL_SELECT,
      allowed: ['payroll_date', 'salary_month', 'reference_no', 'created_at'],
      defaultOrder: 'payroll_date',
      dateColumn: 'payroll_date',
      searchColumn: 'reference_no',
      extra: (ctx) => [
        ...(ctx.query.get('salary_year') ? [
          f('salary_month', 'gte', safePattern(ctx.query.get('salary_year'), /^\d{4}$/, 'salary_year') + '-01'),
          f('salary_month', 'lte', ctx.query.get('salary_year') + '-12'),
        ] : []),
        ...employeeExtra(ctx),
        ...(ctx.query.get('salary_month') ? [f('salary_month', 'eq', safePattern(ctx.query.get('salary_month'), /^\d{4}-(0[1-9]|1[0-2])$/, 'salary_month'))] : []),
      ],
    },
  ],
  [
    'GET',
    '/payroll/:payroll_id/payments',
    ['payroll.read'],
    {
      source: 'payroll_payments',
      allowed: ['payment_date', 'reference_no', 'created_at'],
      defaultOrder: 'payment_date',
      dateColumn: 'payment_date',
      searchColumn: 'reference_no',
      extra: (ctx) => [f('payroll_id', 'eq', requireUuid(ctx.params.payroll_id, 'payroll_id'))],
    },
  ],
  [
    'GET',
    '/adjustments',
    ['inventory.read'],
    {
      source: 'stock_adjustments',
      allowed: ['adjustment_date', 'reference_no', 'created_at'],
      defaultOrder: 'adjustment_date',
      dateColumn: 'adjustment_date',
      searchColumn: 'reference_no',
    },
  ],
  [
    'GET',
    '/journals',
    ['finance.read'],
    {
      source: 'journal_entries',
      select: '*,journal_lines(*)',
      allowed: ['journal_date', 'reference_no', 'created_at'],
      defaultOrder: 'journal_date',
      dateColumn: 'journal_date',
      searchColumn: 'reference_no',
    },
  ],
  [
    'GET',
    '/reports/inventory',
    ['reports.read'],
    {
      source: 'company_inventory_position',
      allowed: ['item_name', 'stage', 'quantity_on_hand', 'inventory_value'],
      defaultOrder: 'item_name',
      dateColumn: null,
      searchColumn: 'item_name',
      includeStatus: false,
      extra: (ctx) => [...stageExtra(ctx), ...stockFilters(ctx)],
    },
  ],
  [
    'GET',
    '/reports/sales',
    ['reports.read'],
    {
      source: 'sales',
      select: SALE_SELECT,
      fallbackSelect: SALE_LEGACY_SELECT,
      allowed: ['sale_date', 'invoice_no', 'total_amount'],
      defaultOrder: 'sale_date',
      dateColumn: 'sale_date',
      searchColumn: 'invoice_no',
    },
  ],
  [
    'GET',
    '/reports/payroll',
    ['payroll.read'],
    {
      source: 'payrolls',
      select: PAYROLL_SELECT,
      allowed: ['payroll_date', 'salary_month', 'net_pay'],
      defaultOrder: 'payroll_date',
      dateColumn: 'payroll_date',
      searchColumn: 'reference_no',
      extra: (ctx) => [
        ...employeeExtra(ctx),
        ...(ctx.query.get('salary_month') ? [f('salary_month', 'eq', safePattern(ctx.query.get('salary_month'), /^\d{4}-(0[1-9]|1[0-2])$/, 'salary_month'))] : []),
      ],
    },
  ],
  [
    'GET',
    '/reports/ledger',
    ['reports.read'],
    {
      source: 'journal_lines',
      select: '*,journal_entries(*),accounts(*)',
      allowed: ['created_at', 'line_no', 'debit', 'credit'],
      defaultOrder: 'created_at',
      dateColumn: null,
      searchColumn: 'description',
      includeStatus: false,
    },
  ],
]

for (const [method, path, permissions, spec] of listSpecs) {
  add(method, path, { permissions, anyPermission: spec.any }, (ctx) => listHandler(ctx, spec))
}

add('GET', '/ledger', { permissions: ['finance.read'] }, (ctx) =>
  listHandler(ctx, {
    source: 'ledger_view',
    allowed: ['entry_date', 'created_at', 'line_no', 'debit', 'credit'],
    defaultOrder: 'entry_date',
    dateColumn: 'entry_date',
    searchColumn: 'search_text',
    includeStatus: false,
    extra: ledgerExtra,
  }),
)

add('GET', '/account-balances', { permissions: ['finance.read'] }, (ctx) =>
  listHandler(ctx, {
    source: () => (ctx.query.get('year') ? 'account_balances_by_year' : 'account_balances'),
    allowed: ['account_code', 'account_name', 'category', 'balance'],
    defaultOrder: 'account_code',
    dateColumn: null,
    searchColumn: 'account_name',
    includeStatus: false,
    extra: (inner) =>
      inner.query.get('year')
        ? [
            f(
              'fiscal_year',
              'eq',
              numberQuery(inner.query, 'year', {
                minimum: 2000,
                maximum: 2200,
              }),
            ),
          ]
        : [],
  }),
)

add('GET', '/reports/audit-log', { permissions: ['audit.read'] }, (ctx) =>
  listHandler(ctx, {
    source: 'audit_log',
    allowed: ['occurred_at', 'operation', 'action', 'actor_display_name'],
    defaultOrder: 'occurred_at',
    dateColumn: 'occurred_at',
    dateIsTimestamp: true,
    searchColumn: 'operation',
    includeStatus: false,
    extra: auditExtra,
  }),
)

const detailSpecs = [
  ['/employees/:employee_id', ['employees.read'], { source: 'employees', param: 'employee_id' }],
  [
    '/rm-purchases/:purchase_id',
    ['inventory.read'],
    {
      source: 'raw_material_purchase_consignments',
      param: 'purchase_id',
      select: RM_PURCHASE_SELECT,
    },
  ],
  [
    '/conversions/:conversion_id',
    ['inventory.read'],
    {
      source: 'conversions',
      param: 'conversion_id',
      select: CONVERSION_SELECT,
      fallbackSelect: CONVERSION_LEGACY_SELECT,
    },
  ],
  [
    '/production/:production_id',
    ['production.read'],
    {
      source: 'production_runs',
      param: 'production_id',
      select: PRODUCTION_SELECT,
      fallbackSelect: PRODUCTION_LEGACY_SELECT,
    },
  ],
  [
    '/quotations/:quotation_id',
    ['sales.read'],
    { source: 'quotations', param: 'quotation_id', select: QUOTATION_SELECT },
  ],
  [
    '/sales/:sale_id',
    ['sales.read'],
    {
      source: 'sales',
      param: 'sale_id',
      select: SALE_SELECT,
      fallbackSelect: SALE_LEGACY_SELECT,
    },
  ],
  ['/payroll/:payroll_id', ['payroll.read'], { source: 'payrolls', param: 'payroll_id', select: PAYROLL_SELECT }],
  [
    '/journals/:journal_id',
    ['finance.read'],
    {
      source: 'journal_entries',
      param: 'journal_id',
      select: '*,journal_lines(*)',
    },
  ],
]
for (const [path, permissions, spec] of detailSpecs)
  add('GET', path, { permissions }, (ctx) => detailHandler(ctx, spec))

const storeQty=z.number().positive().lt(1e14)
const storeBase={date:z.iso.date(),qty:storeQty,notes:z.string().max(1000).optional()}
const crew=z.array(z.uuid()).min(1).max(100)
const clockFields={machine:z.uuid(),source:z.uuid(),output:storeQty,overhead:z.number().nonnegative(),start:z.iso.time({precision:-1}).optional(),end:z.iso.time({precision:-1}).optional()}
const factoryEntry=z.discriminatedUnion('action',[
 z.strictObject({action:z.literal('rate_method'),rate_id:z.uuid(),method:z.enum(['Machine','Manual']),enabled:z.boolean()}),
 z.strictObject({action:z.literal('enable'),confirm:z.literal(true)}),
 z.strictObject({action:z.literal('label'),kind:z.enum(['RM','Waste']),name:z.string().trim().min(1).max(80)}),
 z.strictObject({...storeBase,action:z.literal('opening'),source:z.uuid(),rm_id:z.uuid(),store:z.enum(['Crushed','Dried']),confirm:z.literal(true)}),
 z.strictObject({...storeBase,action:z.literal('sort'),source:z.uuid(),output:storeQty,crew,confirm:z.literal(true),
  waste:z.array(z.strictObject({category:z.uuid(),kg:storeQty,value:storeQty})).max(100)}),
 z.strictObject({...storeBase,...clockFields,action:z.literal('process'),machine:z.uuid().optional(),method:z.enum(['Machine','Manual']).optional(),process:z.enum(['Shredder','Crusher','Washing','Dryer','Hopper Dryer','Pellet']),type_id:z.uuid(),
  workers:z.array(z.strictObject({employee_id:z.uuid(),task:z.string(),rate_id:z.uuid(),quantity_kg:storeQty,rate_per_kg:storeQty})).min(1).max(100)}),
 z.strictObject({...storeBase,...clockFields,action:z.literal('run'),product:z.uuid(),crew,hours:storeQty.max(24),shift:z.enum(['Day','Night'])}),
 z.strictObject({...storeBase,action:z.literal('qc'),run:z.uuid(),checker:z.uuid(),output:z.int().nonnegative(),damage_kg:storeQty.optional(),route:z.enum(['Crusher','Shredder']).optional(),
   confirmed:z.literal(true).optional(),destination:z.enum(['inventory','pack','sale']).optional(),reason:z.string().trim().min(1).max(500).optional(),
   method:z.string().trim().min(1).max(100).optional(),customer:z.string().trim().min(1).max(160).optional(),price:storeQty.optional()}),
 z.strictObject({...storeBase,action:z.enum(['pellet_pack','pellet_unpack']),source:z.uuid(),crew,method:z.string().trim().min(1).max(100)}),
 z.strictObject({...storeBase,action:z.literal('pack'),product:z.uuid(),output:storeQty,method:z.string().trim().min(1).max(100),crew,revision:z.int().nonnegative(),total:storeQty}),
 z.strictObject({...storeBase,action:z.literal('material_sale'),source:z.uuid(),price:storeQty,customer:z.string().trim().min(1).max(160),method:z.enum(['cash','credit','bank_transfer','cheque','other']),paid:z.number().nonnegative()})
]).superRefine((entry,ctx)=>{
  const reject=(field,message)=>ctx.addIssue({code:'custom',path:[field],message})
  if(entry.action==='sort' && entry.output >= entry.qty) reject('output','Pure RM must be less than input.')
  if(entry.action==='sort'){
    if(new Set(entry.waste.map(w=>w.category)).size!==entry.waste.length) reject('waste','Combine duplicate waste categories.')
    if(entry.output<entry.qty && Number(entry.waste.reduce((n,w)=>n+w.kg,entry.output).toFixed(6))>entry.qty) reject('waste','Pure and waste exceed input.')
  }
  if(entry.action==='qc'){
    if(!Number.isInteger(entry.qty)||entry.output>entry.qty) reject('output','Check inspected and approved units.')
    if(entry.output<entry.qty&&!entry.damage_kg) reject('damage_kg','Weigh the rejected units.')
    if(entry.destination && entry.destination!=='inventory'){
      if(!entry.confirmed||!entry.reason||!entry.output) reject('reason','Enter approved units and an exception reason.')
      if(entry.destination==='pack'&&!entry.method) reject('method','Choose a packing method.')
      if(entry.destination==='sale'&&(!entry.price||!entry.customer)) reject('customer','Enter a customer and unit price.')
    }
  }
  if(entry.action==='run'||entry.action==='process'){
    if(Boolean(entry.start)!==Boolean(entry.end)||(entry.start&&entry.start===entry.end))
      reject('end','Provide both times with different start and end values.')
    if(entry.action==='run'&&!Number.isInteger(entry.output)) reject('output','Enter whole units.')
  }
  if(entry.action==='process'){
    if(entry.method==='Manual' ? entry.machine || !['Washing','Dryer'].includes(entry.process) : !entry.machine)
      reject('machine','Choose an eligible machine or manual washing or drying.')
    if(entry.output>entry.qty) reject('output','Output exceeds input.')
    const kg=entry.workers.reduce((sum,w)=>sum+w.quantity_kg,0)
    if(Number(kg.toFixed(6))!==entry.qty) reject('workers','Assign the full input quantity.')
  }
  const ids=entry.action==='process'?entry.workers.map(w=>w.employee_id):entry.crew
  if(ids&&new Set(ids).size!==ids.length) reject(entry.action==='process'?'workers':'crew','Choose each employee once.')
})
const moldFields = {
  acquired_on: z.iso.date(), status: z.enum(['Active','Maintenance','Damaged','Retired']),
  location: z.string().trim().min(1).max(120), notes: z.string().max(2000),
}
const existingBooking = {id:z.uuid(),revision:z.int().nonnegative()}
const planFields = {
  machine_id:z.uuid(),product_id:z.uuid(),mold_id:z.uuid().optional(),
  starts_at:z.iso.datetime({offset:true}),ends_at:z.iso.datetime({offset:true}),
  units:z.int().positive().max(2147483647),notes:z.string().max(2000),
}
const mutations = [
  ['POST','/molds',['production.write'],z.strictObject({...moldFields,product_id:z.uuid(),quantity:z.int().positive().max(1000)}),'mold.create','body',201],
  ['POST','/molds/update',['production.write'],z.strictObject({...moldFields,...existingBooking}),'mold.update','body',200],
  ['POST','/production-plans',['production.write'],z.union([z.strictObject(planFields),z.strictObject({...planFields,...existingBooking})])
    .refine(p=>Date.parse(p.starts_at)<Date.parse(p.ends_at), 'End time must follow start time'),'plan.save','body',200],
  ['POST','/production-plans/cancel',['production.write'],z.strictObject(existingBooking),'plan.cancel','body',200],
  ['POST', '/field-suggestions/remove', ['sales.write', 'employees.write', 'employees.manage', 'production.write', 'inventory.write', 'system.admin'],
    z.strictObject({ source: z.enum(['factory', 'saved']), id: z.uuid() }), 'suggestion.remove', 'body', 200, true],
  ['POST','/factory',['production.write','inventory.write','sales.write','system.admin'],factoryEntry,'factory.post','body',200,true],
  ['POST','/customer-orders',['sales.write'],z.strictObject({
    date:z.iso.date(),due:z.iso.date().optional(),customer:z.string().trim().min(1).max(160),phone:z.string().trim().min(1).max(40),
    address:z.string().max(500),po:z.string().max(100),terms:z.string().max(500),notes:z.string().max(2000),
    items:z.array(z.strictObject({item_id:z.uuid(),qty:z.int().positive().max(10000),price:storeQty})).min(1).max(100)
  }),'order.create','body',201],
  ['POST','/supplier-settlements',['finance.read','inventory.read','finance.write'],z.union([
    z.strictObject({purchase_id:z.uuid(),date:z.iso.date(),amount:storeQty,method:z.enum(['cash','bank_transfer'])}),
    z.strictObject({purchase_id:z.uuid(),reverse_id:z.uuid(),reason:z.string().trim().min(1).max(500)}),
  ]),'supplier.settle','body',201],
  ['POST','/customer-funds',['sales.write'],z.union([
    z.strictObject({action:z.literal('receive'),date:z.iso.date(),amount:storeQty,order_id:z.uuid(),method:z.enum(['cash','bank_transfer'])}),
    z.strictObject({action:z.literal('receive'),date:z.iso.date(),amount:storeQty,order_id:z.uuid().optional(),sale_id:z.uuid().optional(),
      method:z.literal('cheque'),bank:z.string().trim().min(1).max(100),cheque_no:z.string().trim().min(1).max(80),cheque_date:z.iso.date()})
      .refine(x=>Boolean(x.sale_id)!==Boolean(x.order_id)),
    z.strictObject({action:z.literal('clear'),date:z.iso.date(),id:z.uuid()}),
    z.strictObject({action:z.enum(['bounce','cancel']),date:z.iso.date(),id:z.uuid(),reason:z.string().trim().min(1).max(500)}),
  ]),'customer.fund','body',201],
  ['POST','/order-installments',['sales.write'],z.union([
    z.strictObject({order_id:z.uuid(),due_date:z.iso.date(),amount:storeQty}),
    z.strictObject({order_id:z.uuid(),cancel_id:z.uuid()}),
  ]),'order.installment','body',201],
  ['POST','/order-deliveries',['sales.write'],z.strictObject({
    order_id:z.uuid(),date:z.iso.date(),confirm:z.literal(true),direct_confirmed:z.boolean(),
    cheque:z.strictObject({amount:storeQty,bank:z.string().trim().min(1).max(100),cheque_no:z.string().trim().min(1).max(80),cheque_date:z.iso.date()}).optional(),
    reason:z.string().trim().min(1).max(500).optional(),paid:storeQty.optional(),method:z.enum(['cash','bank_transfer']).optional(),
    items:z.array(z.strictObject({item_id:z.uuid(),qty:z.int().positive(),unpacked:z.int().nonnegative(),revision:z.int().positive()})).min(1).max(100)
  }).refine(x=>!(x.cheque&&x.paid)&&Boolean(x.paid)===Boolean(x.method) && x.items.every(i=>i.unpacked<=i.qty && (!i.unpacked || (x.direct_confirmed && x.reason))),
    'Confirm unpacked units with a reason and check payment details.'),'order.deliver','body',201],
  ['POST','/attendance/short-payroll',['system.admin'],z.strictObject({
    policy_id:z.uuid(),from_date:z.iso.date(),reference:z.string().trim().min(3).max(500),confirmed:z.literal(true),
  }),'leave.payroll','body',200],
  ['POST','/attendance/short-policy',['system.admin'],z.object({
    effective_from:z.iso.date(), effective_to:z.iso.date(), tracking:z.boolean(), category:z.string().trim().min(1).max(80),
    allowance:z.int().min(1).max(10080),minimum:z.int().positive(),step:z.int().positive(),shift:z.enum(['all','day','night']),
    approval:z.enum(['pending','supervisor','automatic']),carry:z.enum(['pending','none','manual']),
    treatment:z.enum(['pending','paid','unpaid']),grace:z.int().min(0).max(180),
    frequency:z.enum(['pending','day','shift','period','never']),late_method:z.enum(['pending','full','excess']),
    interaction:z.enum(['pending','combine','leave_only']),allow_late:z.boolean(),allow_mid:z.boolean(),allow_early:z.boolean(),
    reason:z.string().trim().min(3).max(500),
  }).strict(),'leave.policy','body',200],
  ['POST','/attendance/short-request',['employees.write'],z.object({
    employee_id:z.uuid(),policy_id:z.uuid(),work_date:z.iso.date(),start:z.iso.time({precision:-1}),end:z.iso.time({precision:-1}),
    reason:z.string().trim().min(3).max(500),verified:z.literal(true),
  }).strict(),'leave.request','body',200],
  ['POST','/attendance/short-review',['attendance.supervise'],z.object({
    employee_id:z.uuid(),policy_id:z.uuid(),request_id:z.uuid(),version:z.int().positive(),
    state:z.enum(['approved','rejected','cancelled','consumed']),reason:z.string().trim().min(3).max(500),verified:z.boolean(),
  }).strict(),'leave.review','body',200],
  ['POST','/attendance/short-adjust',['attendance.supervise'],z.object({
    employee_id:z.uuid(),policy_id:z.uuid(),work_date:z.iso.date(),minutes:z.int().min(-10080).max(10080).refine(n=>n!==0),
    remaining:z.int().nonnegative(),carry:z.boolean(),reason:z.string().trim().min(3).max(500),
  }).strict(),'leave.adjust','body',200],
  ['POST','/inventory/packing',['inventory.write'],z.object({
    item_id:z.uuid(),action:z.enum(['classify','pack']),quantity:z.number().nonnegative().lt(1e14),
    revision:z.int().nonnegative(),total:z.number().nonnegative().lt(1e14),
  }).strict(),'inventory.packing','body',200],
  ['POST','/customer-order-fulfilment',['sales.write'],z.object({
    line_id:z.int().positive(),revision:z.int().nonnegative(),quantity:z.number().nonnegative().lt(1e14),
    action:z.enum(['review','reserve','release','dispatch','schedule']),due_date:z.iso.date().nullable().optional(),
    manual_confirmation:z.literal(true).optional(),invoice_confirmation:z.literal(true).optional(),
  }).strict(),'order.fulfil','body',200],
  ['POST','/inventory/minimum',['inventory.write'],
    z.object({item_id:z.uuid(), minimum:z.number().nonnegative().lt(1e14)}).strict(),'inventory.minimum','body',200],
  [
    'POST',
    '/production-options',
    ['production.write'],
    z.object({
      option_id: z.uuid().optional(),
      field: z.enum(['machine_category','machine_type','location','model','product_category','product_type','size']),
      parent: z.string().trim().max(100),
      label: masterText.refine(value => value !== '_', 'Enter a valid option name'),
      active: z.boolean(),
      production: z.boolean(),
      conversion: z.boolean(),
    }).strict().superRefine((option, ctx) => {
      const type = option.field === 'machine_type'
      const parent = option.parent.toLowerCase()
      const label = option.label.toLowerCase().replace(/\s+/g, ' ')
      const issue = (key, message) => ctx.addIssue({code:'custom', path:[key], message})
      if ((type || option.field === 'product_type') !== Boolean(parent))
        issue('parent', 'Only a type must have a parent category')
      if (type && !['production','conversions'].includes(parent))
        issue('parent', 'Choose Production or Conversions')
      if (option.field === 'machine_category' && !['production','conversions'].includes(label))
        issue('label', 'Machine categories are fixed')
      if (option.conversion && (!type || parent !== 'conversions'))
        issue('conversion', 'Only Conversions machine types can be assigned to conversions')
      if (option.production && (!type || parent !== 'production' || label !== 'injection molding machine'))
        issue('production', 'Only Production injection molding machines can be assigned to runs')
    }),
    'option.save',
    'body',
    201,
  ],
  [
    'POST',
    '/machines',
    ['production.write'],
    z
      .object({
        machine_id: z.uuid().optional(),
        name: z.string().trim().max(100),
        category: masterText,
        kind: masterText,
        location: masterText,
        status: z.enum(['Active', 'Inactive', 'Under Repair']),
        model: z.string().max(100),
        capacity: z.string().max(100),
        notes: z.string().max(2000),
        image_url: z.union([z.literal(''), z.string().regex(/^[a-f0-9-]{36}\/[a-f0-9-]{36}\.(jpg|png|webp)$/)]),
      })
      .strict(),
    'machine.save',
    'body',
    201,
  ],
  [
    'POST', '/machine-transitions', ['production.write'],
    machineCommand.extend({
      target: z.enum(['Operational','Breakdown','Maintenance','Idle','Testing']),
      reason: masterText.optional(), impact: z.string().max(500).optional(), priority: priority.optional(),
      expected: z.iso.datetime({offset:true}).optional(), ticket_id: z.uuid().optional(),
      parts: z.string().max(1000).optional(), cost: z.number().nonnegative().optional(),
      requirements: z.string().max(1000).optional(), inspection: z.literal('Passed').optional(),
    }).strict(), 'machine.transition', 'body', 201,
  ],
  [
    'POST', '/machine-decommission', ['system.admin'],
    machineCommand.extend({target:z.literal('Decommissioned')}).strict(), 'machine.decommission', 'body', 201,
  ],
  [
    'POST', '/machine-tickets', ['production.write'],
    machineCommand.extend({
      target: z.enum(['Open','Assigned','In Progress','Waiting for Spare Parts','Resolved','Closed','Cancelled']),
      ticket_id: z.uuid().optional(), technician_id: z.uuid().optional(),
      kind: z.enum(['Corrective','Preventive','Inspection']).optional(), priority: priority.optional(),
      due: z.iso.date().optional(), repeat: z.int().min(1).max(3650).optional(),
    }).strict(), 'machine.ticket', 'body', 201,
  ],
  [
    'POST',
    '/machine-events',
    ['production.write'],
    z
      .object({
        event_id: z.uuid().optional(),
        machine_id: z.uuid(),
        kind: z.enum(['Maintenance', 'Breakdown']),
        started: serviceDate,
        completed: serviceDate.nullable(),
        provider: z.string().max(100),
        description: z.string().trim().min(1).max(2000),
        cost: z.number().nonnegative(),
        status: z.enum(['Serviced', 'Open', 'In Progress', 'Fixed']),
      })
      .strict(),
    'service.save',
    'body',
    201,
  ],
  ['POST', '/employees', ['employees.write'], schemas.employee, 'employee.upsert', 'body', 201],
  ['PATCH', '/employees/:employee_id', ['employees.write'], schemas.employeeUpdate, 'employee.upsert', 'upsert', 200],
  ['DELETE', '/employees/:employee_id', ['employees.write'], null, 'employee.delete', 'delete', 200],
  [
    'POST',
    '/conversion-types',
    ['inventory.write', 'production.write', 'employees.write'],
    schemas.conversionType,
    'conversion_type.upsert',
    'body',
    201,
    true,
  ],
  [
    'PATCH',
    '/conversion-types/:conversion_type_id',
    ['inventory.write', 'production.write', 'employees.write'],
    schemas.conversionType,
    'conversion_type.upsert',
    'upsert',
    200,
    true,
  ],
  [
    'DELETE',
    '/conversion-types/:conversion_type_id',
    ['inventory.write', 'production.write', 'employees.write'],
    null,
    'conversion_type.delete',
    'delete',
    200,
    true,
  ],
  [
    'POST',
    '/piecework-rates',
    ['employees.write', 'inventory.write', 'production.write'],
    schemas.pieceworkRate,
    'piecework_rate.upsert',
    'body',
    201,
    true,
  ],
  [
    'PATCH',
    '/piecework-rates/:rate_id',
    ['employees.write', 'inventory.write', 'production.write'],
    schemas.pieceworkRate,
    'piecework_rate.upsert',
    'upsert',
    200,
    true,
  ],
  [
    'DELETE',
    '/piecework-rates/:rate_id',
    ['employees.write', 'inventory.write', 'production.write'],
    null,
    'piecework_rate.delete',
    'delete',
    200,
    true,
  ],
  ['POST', '/bulk-rm-rates', ['inventory.write'], schemas.bulkRmRate, 'bulk_rm_rate.upsert', 'body', 201],
  ['PATCH', '/bulk-rm-rates/:rate_id', ['inventory.write'], schemas.bulkRmRate, 'bulk_rm_rate.upsert', 'upsert'],
  ['DELETE', '/bulk-rm-rates/:rate_id', ['inventory.write'], null, 'bulk_rm_rate.deactivate', 'delete'],
  ['POST', '/casual-shifts', ['employees.write'], schemas.casualCheckIn, 'casual.check_in', 'body', 201],
  ['POST', '/casual-shifts/:shift_id/checkout', ['employees.write'], schemas.casualCheckOut, 'casual.check_out', 'upsert'],
  ['DELETE', '/casual-shifts/:shift_id', ['employees.write'], schemas.reverse, 'casual.cancel', 'reverse'],
  ['POST', '/manpower-agencies', ['employees.manage', 'payroll.write'], schemas.manpowerAgency, 'manpower.agency', 'body', 201],
  ['PATCH', '/manpower-agencies/:agency_id', ['employees.manage', 'payroll.write'], schemas.manpowerAgency, 'manpower.agency', 'upsert'],
  ['POST', '/manpower-workers', ['employees.manage', 'payroll.write'], schemas.manpowerAssignment, 'manpower.assign', 'body'],
  ['POST', '/manpower-invoices', ['payroll.write'], schemas.manpowerInvoice, 'manpower.invoice', 'body', 201],
  ['DELETE', '/manpower-invoices/:invoice_id', ['payroll.write'], schemas.reverse, 'manpower.reverse_invoice', 'reverse'],
  ['POST', '/manpower-payments', ['payroll.write'], schemas.manpowerPayment, 'manpower.payment', 'body', 201],
  ['DELETE', '/manpower-payments/:payment_id', ['payroll.write'], schemas.reverse, 'manpower.reverse_payment', 'reverse'],
  ['POST', '/casual-wages', ['employees.write', 'payroll.write'], schemas.casualWage, 'daily_work.upsert', 'body', 201],
  ['DELETE', '/casual-wages/:work_id', ['employees.write', 'payroll.write'], schemas.reverse, 'daily_work.reverse', 'reverse'],
  ['POST','/employee-absences',['employees.write'],z.object({
    employee_id:z.uuid(),work_date:z.iso.date(),choice:z.enum(['absent','no_pay']),
    notice:z.boolean().optional(),reason:z.string().trim().min(1).max(500),note:z.string().trim().max(1000).optional(),
  }).strict().refine(row=>(row.choice==='absent')===(row.notice!==undefined),'Check absence notice'),
  'employee.absence','body',201],
  ['POST', '/daily-work', ['employees.write'], schemas.dailyTarget, 'daily_target.upsert', 'body', 201],
  ['PATCH', '/daily-work/:work_id', ['employees.write'], schemas.dailyTarget, 'daily_target.upsert', 'upsert'],
  ['DELETE', '/daily-work/:work_id', ['employees.write'], schemas.reverse, 'daily_target.reverse', 'reverse'],
  ['POST', '/overtime', ['employees.write'], schemas.overtime, 'overtime.upsert', 'body', 201],
  ['PATCH', '/overtime/:overtime_id', ['employees.write'], schemas.overtime, 'overtime.upsert', 'upsert'],
  ['DELETE', '/overtime/:overtime_id', ['employees.write'], schemas.reverse, 'overtime.reverse', 'reverse'],
  ['POST', '/salary-advances', ['payroll.write'], schemas.salaryAdvance, 'salary_advance.upsert', 'body', 201],
  ['DELETE', '/salary-advances/:advance_id', ['payroll.write'], schemas.reverse, 'salary_advance.reverse', 'reverse'],
  ['POST', '/shift-settings', ['employees.write'], schemas.shiftSettings, 'shift_settings.upsert', 'body', 200],
  ['POST', '/products', ['production.write'], schemas.product, 'product.upsert', 'body', 201],
  ['PATCH', '/products/:product_id', ['production.write'], schemas.product, 'product.upsert', 'upsert'],
  ['DELETE', '/products/:product_id', ['production.write'], z.object({ confirmation: z.enum(['reverse','delete']) }).strict(), 'product.reverse', 'upsert'],
  ['POST', '/rm-purchases', ['inventory.write'], schemas.rmPurchase, 'rm_purchase.post', 'body', 201],
  ['PATCH', '/rm-purchases/:purchase_id', ['inventory.write'], schemas.rmPurchase, 'rm_purchase.replace', 'replace'],
  ['DELETE', '/rm-purchases/:purchase_id', ['inventory.write'], schemas.reverse, 'rm_purchase.reverse', 'reverse'],
  ['POST', '/conversions', ['inventory.write'], schemas.conversion, 'conversion.post', 'body', 201],
  ['PATCH', '/conversions/:conversion_id', ['inventory.write'], schemas.conversion, 'conversion.replace', 'replace'],
  ['DELETE', '/conversions/:conversion_id', ['inventory.write'], schemas.reverse, 'conversion.reverse', 'reverse'],
  ['POST', '/production', ['production.write'], schemas.production, 'production.post', 'body', 201],
  ['PATCH', '/production/:production_id', ['production.write'], schemas.production, 'production.replace', 'replace'],
  ['DELETE', '/production/:production_id', ['production.write'], schemas.reverse, 'production.reverse', 'reverse'],
  [
    'PATCH',
    '/customer-orders/:order_id/status',
    ['sales.write'],
    schemas.customerOrderStatus,
    'customer_order.status',
    'status',
  ],
  ['POST', '/quotations', ['sales.write'], schemas.quotation, 'quotation.upsert', 'body', 201],
  ['PATCH', '/quotations/:quotation_id', ['sales.write'], schemas.quotation, 'quotation.upsert', 'upsert'],
  ['DELETE', '/quotations/:quotation_id', ['sales.write'], null, 'quotation.cancel', 'delete'],
  ['POST', '/sales', ['sales.write'], schemas.sale, 'sale.post', 'body', 201],
  ['PATCH', '/sales/:sale_id', ['sales.write'], schemas.sale, 'sale.replace', 'replace'],
  ['DELETE', '/sales/:sale_id', ['sales.write'], schemas.reverse, 'sale.reverse', 'reverse'],
  ['POST', '/sales/:sale_id/payments', ['sales.write'], schemas.salePayment, 'sale_payment.post', 'child', 201],
  [
    'DELETE',
    '/sales/:sale_id/payments/:payment_id',
    ['sales.write'],
    schemas.reverse,
    'sale_payment.reverse',
    'reverseChild',
  ],
  ['POST', '/payroll', ['payroll.write'], schemas.payroll, 'payroll.post', 'body', 201],
  ['PATCH', '/payroll/:payroll_id', ['payroll.write'], schemas.payroll, 'payroll.replace', 'replace'],
  ['DELETE', '/payroll/:payroll_id', ['payroll.write'], schemas.reverse, 'payroll.reverse', 'reverse'],
  [
    'POST',
    '/payroll/:payroll_id/payments',
    ['payroll.write'],
    schemas.payrollPayment,
    'payroll_payment.post',
    'child',
    201,
  ],
  [
    'DELETE',
    '/payroll/:payroll_id/payments/:payment_id',
    ['payroll.write'],
    schemas.reverse,
    'payroll_payment.reverse',
    'reverseChild',
  ],
  ['POST', '/adjustments', ['inventory.write'], schemas.adjustment, 'adjustment.post', 'body', 201],
  ['PATCH', '/adjustments/:adjustment_id', ['inventory.write'], schemas.adjustment, 'adjustment.replace', 'replace'],
  ['DELETE', '/adjustments/:adjustment_id', ['inventory.write'], schemas.reverse, 'adjustment.reverse', 'reverse'],
  ['POST', '/journals', ['finance.write'], schemas.journal, 'journal.post', 'body', 201],
  ['PATCH', '/journals/:journal_id', ['finance.write'], schemas.journal, 'journal.replace', 'replace'],
  ['DELETE', '/journals/:journal_id', ['finance.write'], schemas.reverse, 'journal.reverse', 'reverse'],
  ['PATCH', '/company-profile', ['system.admin'], schemas.companyProfile, 'company_profile.update', 'body'],
]

for (const [
  method,
  path,
  permissions,
  schema,
  operation,
  mode,
  responseStatus = 200,
  anyPermission = false,
] of mutations) {
  add(method, path, { permissions, anyPermission }, async (ctx) => {
    const parsed = schema ? body(ctx, schema) : {}
    const idName =
      Object.keys(ctx.params).find((key) => !['sale_id', 'payroll_id'].includes(key)) || Object.keys(ctx.params)[0]
    const recordId = idName ? requireUuid(ctx.params[idName], idName) : null
    let payload = parsed
    if (operation==='factory.post' && ['process','run'].includes(parsed.action)) {
      const stock=await ctx.gateway.selectOne('factory_stores',parsed.source,{
        token:ctx.principal.token,requestId:ctx.requestId,companyId:ctx.principal.companyId,select:'id,store,detail',
      })
      if(!stock || !acceptsMaterial(parsed.process??'run',stock))
        throw new ApiError(422,'This material cannot enter the selected process. Refresh stock and choose an eligible source.')
    }
    if (mode === 'upsert') payload = { ...parsed, id: recordId }
    if (mode === 'delete') payload = { id: recordId }
    if (mode === 'replace') payload = { target: { id: recordId }, replacement: parsed }
    if (mode === 'reverse') payload = reversePayload(recordId, parsed)
    if (mode === 'status')
      payload = {
        id: requireUuid(ctx.params.order_id, 'order_id'),
        status: parsed.status,
        ...(parsed.reason ? {reason:parsed.reason} : {}),
      }
    if (mode === 'child') {
      const parentKey = ctx.params.sale_id ? 'sale_id' : 'payroll_id'
      const parentId = requireUuid(ctx.params[parentKey], parentKey)
      if (parsed[parentKey] && parsed[parentKey] !== parentId)
        throw new ApiError(422, `${parentKey} does not match the URL`, {
          code: 'parent_id_mismatch',
        })
      payload = { ...parsed, [parentKey]: parentId }
    }
    if (mode === 'reverseChild') payload = reversePayload(requireUuid(ctx.params.payment_id, 'payment_id'), parsed)
    if(operation==='sale_payment.reverse') payload={...payload,sale_id:requireUuid(ctx.params.sale_id,'sale_id')}
    return {
      status: responseStatus,
      body: await execute(ctx, operation, payload),
    }
  })
}

add('GET', '/admin/users', { permissions: ['access.manage'] }, async (ctx) => {
  const page = pagination(ctx.query, ctx.config)
  return {
    body: await ctx.gateway.selectPage('admin_user_access', {
      token: ctx.principal.token,
      requestId: ctx.requestId,
      companyId: ctx.principal.companyId,
      ...page,
      select: '*',
      order: 'display_name.asc',
      filters: [],
    }),
  }
})

add('POST', '/admin/users', { permissions: ['access.manage'] }, async (ctx) => {
  idempotency(ctx)
  requireSuperAdmin(ctx, 'create login accounts')
  const value = body(ctx, schemas.adminUser)
  const companyCodes = value.company_access === 'BOTH' ? ['CK', 'AR'] : [value.company_access]
  const userId = await ctx.gateway.createAuthUser({
    email: value.email,
    password: value.temporary_password,
    displayName: value.display_name,
    requestId: ctx.requestId,
  })
  try {
    const result = await ctx.gateway.provisionUserAccess({
      targetUserId: userId,
      displayName: value.display_name,
      companyCodes,
      roleCodes: value.role_codes,
      isSuperAdmin: value.is_super_admin,
      token: ctx.principal.token,
      requestId: ctx.requestId,
    })
    return { status: 201, body: result }
  } catch (error) {
    await ctx.gateway.deleteAuthUser(userId, ctx.requestId)
    throw error
  }
})

add('PATCH', '/admin/users/:target_user_id/status', { permissions: ['access.manage'] }, async (ctx) => {
  requireSuperAdmin(ctx, 'change login status')
  const value = body(ctx, schemas.adminStatus)
  return {
    body: await ctx.gateway.setUserAccountStatus({
      targetUserId: requireUuid(ctx.params.target_user_id, 'target_user_id'),
      isActive: value.is_active,
      token: ctx.principal.token,
      requestId: ctx.requestId,
      idempotencyKey: idempotency(ctx),
    }),
  }
})

add('DELETE', '/admin/users/:target_user_id', { permissions: ['access.manage'] }, async (ctx) => {
  requireSuperAdmin(ctx, 'remove login accounts')
  const value = body(ctx, schemas.adminRemove)
  return {
    body: await ctx.gateway.removeUserAccount({
      targetUserId: requireUuid(ctx.params.target_user_id, 'target_user_id'),
      confirmationPin: value.confirmation_pin,
      token: ctx.principal.token,
      requestId: ctx.requestId,
      idempotencyKey: idempotency(ctx),
    }),
  }
})

add('POST', '/admin/purge-business-data', { permissions: ['system.admin'] }, async (ctx) => {
  const value = body(ctx, schemas.purge)
  if (value.company_code !== ctx.principal.company.code)
    throw new ApiError(422, 'The purge company does not match the selected portal', {
      code: 'company_confirmation_mismatch',
    })
  return { body: await execute(ctx, 'system.purge_business_data', value) }
})

function employeeExtra(ctx) {
  return ctx.query.get('employee_id')
    ? [f('employee_id', 'eq', requireUuid(ctx.query.get('employee_id'), 'employee_id'))]
    : []
}

function fingerprintEmployeeFilters(query) {
  const conditions = []
  const device = query.get('device_id')
  if (device) conditions.push(f('device_id', 'eq', parse(attendanceDevice, device)))
  const ids = query.get('employee_ids')?.split(',') ?? []
  if (ids.length > 100) throw new ApiError(422, 'Limit the list to 100 employees', { code: 'request_validation_failed' })
  if (ids.length) conditions.push(f('employee_id', 'in', ids.map((id) => requireUuid(id, 'employee_ids')).join(',')))
  return conditions
}

function stageExtra(ctx) {
  const stage = ctx.query.get('stage')
  return stage ? [f('stage', 'eq', safePattern(stage, /^(bulk|chip|finished)$/, 'stage'))] : []
}

function stockFilters(ctx) {
  const stock = ctx.query.get('stock')
  if (!stock) return []
  safePattern(stock, /^(owned|shared)_(in|out)$/, 'stock')
  const column = stock.startsWith('shared_') ? 'shared_quantity_on_hand' : 'quantity_on_hand'
  return [f(column, stock.endsWith('_in') ? 'gt' : 'lte', 0)]
}

function inventoryStageSpec(stage) {
  return {
    source: 'company_inventory_position',
    allowed: ['item_name', 'quantity_on_hand', 'inventory_value', 'last_movement_at'],
    defaultOrder: 'item_name',
    dateColumn: null,
    searchColumn: ['item_name', 'sku', 'product_type'],
    includeStatus: false,
    extra: (ctx) => [
      f('stage', 'eq', stage),
      ...stockFilters(ctx),
      ...(booleanQuery(ctx.query, 'produced_only', false) ? [f('last_movement_at', 'not.is', 'null')] : []),
      ...(booleanQuery(ctx.query, 'available_only', false) ? [f('quantity_on_hand', 'gt', 0)] : []),
    ],
  }
}

function ledgerExtra(ctx) {
  const result = []
  if (ctx.query.get('journal_entry_id'))
    result.push(f('journal_entry_id', 'eq', requireUuid(ctx.query.get('journal_entry_id'), 'journal_entry_id')))
  if (ctx.query.get('source_type'))
    result.push(f('source_type', 'eq', safePattern(ctx.query.get('source_type'), /^[a-z_.]+$/, 'source_type')))
  if (ctx.query.get('category'))
    result.push(
      f(
        'category',
        'eq',
        safePattern(ctx.query.get('category'), /^(asset|liability|equity|revenue|expense)$/, 'category'),
      ),
    )
  const month = ctx.query.get('month')
  if (month) {
    safePattern(month, /^\d{4}-(0[1-9]|1[0-2])$/, 'month')
    const start = `${month}-01`
    const next = new Date(`${start}T00:00:00Z`)
    next.setUTCMonth(next.getUTCMonth() + 1)
    result.push(f('entry_date', 'gte', start), f('entry_date', 'lt', next.toISOString().slice(0, 10)))
  } else if (ctx.query.get('year')) {
    const year = numberQuery(ctx.query, 'year', {
      minimum: 2000,
      maximum: 2200,
    })
    result.push(f('entry_date', 'gte', `${year}-01-01`), f('entry_date', 'lte', `${year}-12-31`))
  }
  return result
}

function auditExtra(ctx) {
  const result = []
  const action = ctx.query.get('action')
  const actor = ctx.query.get('actor')
  const entity = ctx.query.get('entity')
  if (action) result.push(f('action', 'eq', safePattern(action, /^(insert|update|delete|reverse|execute)$/, 'action')))
  if (actor) result.push(f('actor_display_name', 'ilike', `*${actor.replace(/[*%]/g, '').slice(0, 200)}*`))
  if (entity)
    result.push(
      f(
        'entity_table',
        'ilike',
        `*${safePattern(entity, /^[A-Za-z0-9_. -]+$/, 'entity')
          .replace(/[*%]/g, '')
          .slice(0, 100)}*`,
      ),
    )
  return result
}

function safePattern(value, pattern, name) {
  if (!pattern.test(value))
    throw new ApiError(422, `${name} is invalid`, {
      code: 'request_validation_failed',
    })
  return value
}

function requireSuperAdmin(ctx, action) {
  if (!ctx.principal.isSuperAdmin)
    throw new ApiError(403, `Only a group super administrator can ${action}`, {
      code: 'super_admin_required',
    })
}

function num(value) {
  const parsed = Number(value || 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function sum(rows, key) {
  return rows.reduce((total, row) => total + num(row[key]), 0)
}

export function matchRoute(method, path) {
  const candidates = routes
    .filter((route) => route.method === method)
    .sort((a, b) => b.score - a.score || b.path.length - a.path.length)
  for (const route of candidates) {
    const match = route.regex.exec(path)
    if (!match) continue
    const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
    return { route, params }
  }
  return null
}

export function authorize(principal, route) {
  const permissions = route.permissions || []
  if (!permissions.length) return
  const granted = new Set(principal.permissions)
  if (granted.has('system.admin')) return
  const allowed = route.anyPermission
    ? permissions.some((permission) => granted.has(permission))
    : permissions.every((permission) => granted.has(permission))
  if (!allowed) {
    const message = route.anyPermission
      ? `One of these permissions is required: ${[...permissions].sort().join(', ')}`
      : `Permission required: ${permissions[0]}`
    throw new ApiError(403, message, { code: 'permission_denied' })
  }
}

export async function dispatch(ctx) {
  const match = matchRoute(ctx.method, ctx.path)
  if (!match) throw new ApiError(404, 'API route not found', { code: 'http_error' })
  ctx.params = match.params
  if (!match.route.public) {
    authorize(ctx.principal, match.route)
  }
  return match.route.handler(ctx)
}

export function routeManifest() {
  return routes.map(({ method, path }) => ({ method, path }))
}
