import { allocationError } from '../shared/conversionAllocations.js'
import { z } from 'zod'
import { validationError } from './errors.js'

const trim = (schema) => z.preprocess((value) => (typeof value === 'string' ? value.trim() : value), schema)
const optional = (schema) => schema.nullable().optional()
const text = (maximum = 160, minimum = 1) => trim(z.string().min(minimum).max(maximum))
const uuid = trim(z.string().uuid())
const date = trim(
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .refine((value) => {
      const parsed = new Date(`${value}T00:00:00Z`)
      return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
    }, 'Invalid date'),
)
const time = trim(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/))
const number = (minimum = 0, maximum = 1e16) => z.coerce.number().finite().min(minimum).max(maximum)
const positiveMoney = number(Number.EPSILON, 1e16)
const money = number(0, 1e16)
const positiveQuantity = number(Number.EPSILON, 1e16)
const reference = text(80).refine((value) => /^[A-Za-z0-9._/-]+$/.test(value), 'Invalid reference number')
const status = z.enum(['active', 'inactive'])
const paymentMethod = z.enum([
  'cash',
  'bank_transfer',
  'cheque',
  'credit',
  'accounts_receivable',
  'salary_payable',
  'other',
])
const settlementMethod = z.enum(['cash', 'bank_transfer', 'cheque', 'other'])

const payrollComponent = z
  .object({
    type: text(),
    description: text(300, 0).default(''),
    amount: positiveMoney,
    account_code: text(40, 0).default(''),
  })
  .strict()

const payrollDefaults = z
  .object({
    earnings: z.array(payrollComponent).max(50).default([]),
    deductions: z.array(payrollComponent).max(50).default([]),
    employer_contributions: z.array(payrollComponent).max(50).default([]),
  })
  .strict()

const emergencyContact = z
  .object({
    name: text(160, 0).default(''),
    relationship: text(100, 0).default(''),
    phone: text(40, 0).default(''),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.name || value.relationship || value.phone) && !(value.name && value.phone)) {
      ctx.addIssue({
        code: 'custom',
        message: 'emergency contact name and phone are required together',
      })
    }
  })

const employeeSchema = (creating) => z
  .object({
    id: optional(uuid),
    employee_no: optional(text(40)),
    name: text(),
    nic: optional(text(40, 0)),
    phone: optional(text(40, 0)),
    email: optional(trim(z.string().email().max(254))),
    date_of_birth: optional(date),
    address: optional(text(500, 0)),
    epf_no: optional(text(60, 0)),
    etf_ref: optional(text(60, 0)),
    joined_date: date,
    left_date: optional(date),
    job_role: optional(text(100, 0)),
    department: optional(text(100, 0)),
    employment_type: optional(text(60, 0)),
    shift: optional(text(60, 0)),
    tax_no: optional(text(80, 0)),
    emergency_contact: optional(emergencyContact),
    pay_model: z.enum(['monthly', 'daily', 'hybrid', 'piecework']),
    monthly_rate: optional(money),
    daily_rate: optional(money),
    ot_rate: optional(money),
    monthly_incentive: money.default(0),
    pay_effective_from: optional(date),
    standard_hours_per_day: creating ? number(0, 24).default(0) : number(0, 24).optional(),
    standard_days_per_month: creating ? number(0, 31).default(0) : number(0, 31).optional(),
    employee_epf_rate: creating ? number(0, 100).default(0) : number(0, 100).optional(),
    employer_epf_rate: creating ? number(0, 100).default(0) : number(0, 100).optional(),
    employer_etf_rate: creating ? number(0, 100).default(0) : number(0, 100).optional(),
    payroll_defaults: creating ? payrollDefaults.default({}) : payrollDefaults.optional(),
    pay_notes: optional(text(2000, 0)),
    daily_on_conversion: z.boolean().default(false),
    profile_picture_path: optional(text(500, 0)),
    education_qualifications: optional(text(4000, 0)),
    other_qualifications: optional(text(4000, 0)),
    profile_notes: optional(text(4000, 0)),
    bank_details: optional(z.record(z.string(), z.unknown())),
    status: status.default('active'),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.date_of_birth && value.date_of_birth >= value.joined_date)
      ctx.addIssue({
        code: 'custom',
        message: 'date_of_birth must be earlier than joined_date',
      })
    if (value.left_date && value.left_date < value.joined_date)
      ctx.addIssue({
        code: 'custom',
        message: 'left_date cannot be earlier than joined_date',
      })
    if (value.pay_effective_from && value.pay_effective_from < value.joined_date)
      ctx.addIssue({
        code: 'custom',
        message: 'pay_effective_from cannot be earlier than joined_date',
      })
    if (value.status === 'inactive' && !value.left_date)
      ctx.addIssue({
        code: 'custom',
        message: 'left_date is required for an inactive employee',
      })
    if (['monthly', 'hybrid'].includes(value.pay_model) && !value.monthly_rate)
      ctx.addIssue({
        code: 'custom',
        message: 'monthly_rate is required for monthly or hybrid pay',
      })
    if (['daily', 'hybrid'].includes(value.pay_model) && !value.daily_rate)
      ctx.addIssue({
        code: 'custom',
        message: 'daily_rate is required for daily or hybrid pay',
      })
  })

const conversionType = z
  .object({
    id: optional(uuid),
    name: text(),
    default_chip_name: optional(text()),
    status: status.default('active'),
    notes: optional(text(1000, 0)),
  })
  .strict()

const pieceworkRate = z
  .object({
    id: optional(uuid),
    conversion_type_id: uuid,
    work_type: text(),
    rate_per_kg: positiveMoney,
    effective_from: date,
    effective_to: optional(date),
    status: status.default('active'),
    notes: optional(text(1000, 0)),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.effective_to && value.effective_to < value.effective_from)
      ctx.addIssue({
        code: 'custom',
        message: 'effective_to cannot be earlier than effective_from',
      })
  })

const bulkRmRate = z
  .object({
    id: optional(uuid),
    material_type: text(160),
    rate_per_kg: positiveMoney,
    effective_from: date,
    effective_to: optional(date),
    status: status.default('active'),
    notes: optional(text(2000, 0)),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.effective_to && value.effective_to < value.effective_from)
      ctx.addIssue({
        code: 'custom',
        message: 'effective_to cannot be earlier than effective_from',
      })
  })

const rmPurchaseItem = z
  .object({
    bulk_rm_rate_id: uuid,
    quantity_kg: positiveQuantity,
    rate_per_kg: positiveMoney,
    total_cost: optional(positiveMoney),
    notes: optional(text(2000, 0)),
  })
  .strict()

const rmPurchase = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    purchase_date: date,
    supplier_name: optional(text()),
    supplier_phone: optional(text(40, 0)),
    lorry_no: optional(text(80, 0)),
    payment_method: z.enum(['cash', 'bank_transfer', 'cheque', 'credit']),
    notes: optional(text(2000, 0)),
    items: z.array(rmPurchaseItem).min(1).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    const rateIds = value.items.map((item) => item.bulk_rm_rate_id)
    if (new Set(rateIds).size !== rateIds.length)
      ctx.addIssue({
        code: 'custom',
        message: 'Each Bulk RM type may appear only once per consignment',
        path: ['items'],
      })
  })

const companyProfile = z
  .object({
    address: optional(text(500, 0)),
    phone: optional(text(40, 0)),
    email: optional(trim(z.string().email().max(254).or(z.literal('')))),
    logo_url: optional(trim(z.string().url().max(1000).startsWith('https://').or(z.literal('')))),
  })
  .strict()

const conversionWorker = z
  .object({
    employee_id: uuid,
    rate_id: optional(uuid),
    task: optional(text()),
    quantity_kg: positiveQuantity,
    daily_target_kg: number(0.001, 1e9).multipleOf(0.001).optional(),
    daily_pay: number(0.01, 1e9).multipleOf(0.01).optional(),
    rate_per_kg: optional(positiveMoney),
    amount: optional(positiveMoney),
  })
  .strict()
  .refine(
    (value) => value.daily_target_kg != null || value.daily_pay != null
      ? value.task && value.daily_target_kg && value.daily_pay && !value.rate_id && value.rate_per_kg == null && value.amount == null
      : value.rate_id || (value.task && value.rate_per_kg != null),
    'Enter the task and either a rate per kg or both daily target kg and daily pay',
  )

function checkRunTimes(value, ctx) {
  if (!!value.start_time !== !!value.end_time || (value.start_time && value.start_time === value.end_time))
    ctx.addIssue({code:'custom', path:['end_time'],message:'Enter two different start and end times.'})
}

const conversion = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    machine_id: uuid,
    start_time: optional(time),
    end_time: optional(time),
    conversion_date: date,
    conversion_type_id: optional(uuid),
    source_item_id: optional(uuid),
    source_material_name: optional(text()),
    output_item_id: optional(uuid),
    chip_name: optional(text()),
    chip_type: optional(text(100, 0)),
    input_kg: positiveQuantity,
    output_kg: positiveQuantity,
    overhead_cost: money.default(0),
    workers: z.array(conversionWorker).min(1).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    checkRunTimes(value, ctx)
    if (!value.source_item_id && !value.source_material_name)
      ctx.addIssue({
        code: 'custom',
        message: 'source_item_id or source_material_name is required',
      })
    if (!value.output_item_id && !value.chip_name)
      ctx.addIssue({
        code: 'custom',
        message: 'output_item_id or chip_name is required',
      })
    const issue = allocationError(value.input_kg, value.workers)
    if (issue) ctx.addIssue({ code: 'custom', path: ['workers'], message: issue })
    if (value.output_kg > value.input_kg * 1.02)
      ctx.addIssue({
        code: 'custom',
        message: 'output_kg cannot exceed input_kg by more than 2%',
      })
  })

const dailyTarget = z
  .object({
    id: optional(uuid),
    employee_id: uuid,
    work_date: date,
    is_absent: z.boolean().default(false),
    attendance_choice: z.enum(['present', 'absent', 'no_pay']).optional(),
    absence_notice: z.boolean().optional(),
    day_type: z.enum(['normal','ot','covering']).optional(),
    covering_type: z.enum(['weekday','saturday']).optional(),
    leave_date: date.optional(),
    production_cover: number(0).multipleOf(0.01).optional(),
    production_total: number(0).multipleOf(0.01).optional(),
    extra_allowance: number(0, 1000000).optional(),
    allowance_items: z.array(z.object({description: text(80,1), amount: number(0.01,1000000)}).strict()).max(20).optional(),
    allowance_note: optional(text(150, 0)),
    manual_ot_minutes: z.number().int().min(-1440).max(1440).optional(),
    scheduled_shift: z.enum(['day', 'night']).optional(),
    punch_ids: z.array(uuid).length(2).optional(),
    attendance_reason: optional(text(500, 0)),
    in_time: optional(time),
    out_time: optional(time),
    target_hours: number(0, 8),
    target_percent: number(0, 100),
    activity: optional(text(2000, 0)),
    notes: optional(text(2000, 0)),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.production_cover != null || value.production_total != null) &&
        (value.is_absent || value.day_type === 'ot' || value.production_total == null ||
          value.production_cover == null || value.production_cover > value.production_total))
      ctx.addIssue({ code: 'custom', message: 'Check production earnings and target coverage' })
    if (value.day_type && value.attendance_choice !== 'present')
      ctx.addIssue({ code: 'custom', message: 'Day type requires present attendance' })
    if (value.day_type === 'covering' ? !value.covering_type || !value.leave_date || value.leave_date >= value.work_date
      : value.covering_type || value.leave_date)
      ctx.addIssue({ code: 'custom', message: 'Select a matching earlier absence for covering' })
    if (value.manual_ot_minutes !== undefined && !value.attendance_reason?.trim())
      ctx.addIssue({code:'custom',message:'Manual OT requires a reason'})
    if (value.extra_allowance && (!value.allowance_note?.trim() || !value.day_type || value.day_type === 'ot'))
      ctx.addIssue({ code: 'custom', message: 'Enter an allowance description for a regular or covering day' })
    if (value.manual_ot_minutes !== undefined && value.attendance_choice !== 'present')
      ctx.addIssue({ code: 'custom', message: 'Manual OT requires present attendance' })
    if (value.attendance_choice && (
      value.is_absent !== (value.attendance_choice !== 'present') ||
      (value.attendance_choice === 'absent') !== (value.absence_notice !== undefined) ||
      (value.is_absent && (value.punch_ids || value.activity || value.notes || value.scheduled_shift))
    )) ctx.addIssue({ code: 'custom', message: 'Attendance details do not match the selected status' })
    if (value.is_absent) {
      if (value.in_time || value.out_time)
        ctx.addIssue({
          code: 'custom',
          message: 'Absent Daily Work cannot include In or Out times',
        })
      if (value.target_hours !== 0 || value.target_percent !== 0)
        ctx.addIssue({
          code: 'custom',
          message: 'Absent Daily Work requires zero Target Hours and Target %',
        })
    } else {
      if (value.in_time && value.in_time === value.out_time)
        ctx.addIssue({ code: 'custom', message: 'Enter distinct In and Out times' })
      if (!value.in_time || !value.out_time)
        ctx.addIssue({
          code: 'custom',
          message: 'In Time and Out Time are required for present employees',
        })
      if (value.target_hours <= 0 && !value.day_type)
        ctx.addIssue({
          code: 'custom',
          message: 'Target Hours must be greater than zero when present',
        })
    }
  })

const overtime = z
  .object({
    id: optional(uuid),
    employee_id: uuid,
    work_date: date,
    manual_ot_minutes: z.number().int().min(-1440).max(1440).optional(),
    previous_manual_minutes: z.number().int().min(-1440).max(1440).optional(),
    daily_work_id: uuid.optional(),
    adjustment_reason: optional(text(500,1)),
    hours: number(Number.EPSILON, 24),
    rate: optional(positiveMoney),
    target_hours: number(0, 24).default(0),
    notes: optional(text(1000, 0)),
  })
  .strict()
  .refine(v=>v.manual_ot_minutes===undefined || (v.daily_work_id && v.previous_manual_minutes!==undefined && v.adjustment_reason?.trim()), 'Manual OT requires a reason and saved attendance')

const shiftSettings = z
  .object({
    day_start: time,
    day_end: time,
    ot_holidays: z.array(date).max(1000).optional(),
    weekday_cover_hours: z.number().int().min(1).max(8).optional(),
    saturday_cover_hours: z.number().int().min(1).max(8).optional(),
    saturday_end: time.optional(),
    night_start: time,
    night_end: time,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.saturday_end && (value.saturday_end <= value.day_start || value.saturday_end > value.day_end))
      ctx.addIssue({ code: 'custom', message: 'Saturday cutoff must fall within the day shift' })
    if (value.day_start === value.day_end)
      ctx.addIssue({
        code: 'custom',
        message: 'Day Shift start and end must be different',
      })
    if (value.night_start === value.night_end)
      ctx.addIssue({
        code: 'custom',
        message: 'Night Shift start and end must be different',
      })
    if (value.day_end !== value.night_start)
      ctx.addIssue({
        code: 'custom',
        message: 'Night Shift must start when Day Shift ends',
      })
    if (value.night_end !== value.day_start)
      ctx.addIssue({
        code: 'custom',
        message: 'Night Shift must end when the next Day Shift starts',
      })
  })

const salaryAdvance = z
  .object({
    employee_id: uuid,
    advance_date: date,
    amount: positiveMoney,
    notes: optional(text(1000, 0)),
  })
  .strict()

const product = z
  .object({
    id: optional(uuid),
    sku: optional(text(80, 0)),
    name: text(),
    product_category: text(100),
    size_inches: optional(z.number().positive()),
    product_type: text(100),
    selling_price: positiveMoney,
    image_url: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
      optional(trim(z.string().max(1000).url().startsWith('https://'))),
    ),
    description: optional(text(500, 0)),
    show_in_catalog: z.boolean().optional(),
    catalog_colours: text(300, 0).optional(),
    catalog_material: text(150, 0).optional(),
    catalog_dimensions: text(150, 0).optional(),
    catalog_specs: text(1000, 0).optional(),
    catalog_packaging: text(300, 0).optional(),
    catalog_images: z.array(z.string().url().startsWith('https://').max(1000)).max(5).optional(),
    is_active: z.boolean().default(true),
  })
  .strict()

const publicOrder = z
  .object({
    customer_name: text(),
    customer_phone: text(40),
    customer_email: optional(trim(z.string().email().max(254))),
    customer_address: optional(text(500, 0)),
    notes: optional(text(2000, 0)),
    items: z
      .array(z.object({ item_id: uuid, quantity: number(Number.EPSILON, 10_000) }).strict())
      .min(1)
      .max(50),
    website: text(200, 0).default(''),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.website) ctx.addIssue({ code: 'custom', message: 'Order could not be submitted' })
    if (new Set(value.items.map((item) => item.item_id)).size !== value.items.length)
      ctx.addIssue({
        code: 'custom',
        message: 'Order product IDs must be unique',
      })
  })

const production = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    production_date: date,
    shift: optional(z.enum(['Day', 'Night'])),
    machine_id: uuid,
    start_time: optional(time),
    end_time: optional(time),
    product_category: text(100),
    operator_employee_id: uuid,
    chip_item_id: optional(uuid),
    chip_name: optional(text()),
    finished_item_id: uuid,
    finished_item_name: optional(text()),
    product_type: optional(text(100, 0)),
    input_kg: positiveQuantity,
    output_quantity: positiveQuantity,
    working_hours: optional(money),
    overhead_cost: money.default(0),
    selling_price: optional(positiveMoney),
    notes: optional(text(2000, 0)),
  })
  .strict()
  .superRefine((value, ctx) => {
    checkRunTimes(value, ctx)
    if (!value.chip_item_id && !value.chip_name)
      ctx.addIssue({
        code: 'custom',
        message: 'chip_item_id or chip_name is required',
      })
  })

const saleItem = z
  .object({
    item_id: optional(uuid),
    item_name: optional(text()),
    quantity: positiveQuantity,
    unit_price: positiveMoney,
    discount: money.default(0),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.item_id && !value.item_name)
      ctx.addIssue({
        code: 'custom',
        message: 'item_id or item_name is required',
      })
    if (value.discount >= value.quantity * value.unit_price)
      ctx.addIssue({
        code: 'custom',
        message: 'discount must be less than the line gross amount',
      })
  })

const sale = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    invoice_no: optional(reference),
    sale_date: date,
    customer_name: text(),
    customer_phone: optional(text(40, 0)),
    payment_method: paymentMethod,
    document_status: z.enum(['issued', 'delivered', 'completed']).default('issued'),
    amount_paid: money.default(0),
    items: z.array(saleItem).min(1).max(500),
  })
  .strict()

const quotationItem = z
  .object({
    item_id: optional(uuid),
    product_name: optional(text(160, 0)),
    product_type: optional(text(100, 0)),
    manual: z.boolean().optional(),
    quantity: positiveQuantity,
    unit_price: positiveMoney,
    discount: money.default(0),
    notes: optional(text(500, 0)),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.item_id && !value.product_name)
      ctx.addIssue({
        code: 'custom',
        message: 'item_id or product_name is required',
      })
    if (value.discount >= value.quantity * value.unit_price)
      ctx.addIssue({
        code: 'custom',
        message: 'discount must be less than the line gross amount',
      })
  })

const quotation = z
  .object({
    id: optional(uuid),
    quotation_no: optional(reference),
    quotation_date: date,
    valid_until: date,
    customer_name: text(),
    customer_phone: optional(text(40, 0)),
    customer_email: optional(text(254, 0)),
    customer_address: optional(text(500, 0)),
    payment_method: paymentMethod.default('accounts_receivable'),
    status: z.enum(['draft', 'sent', 'accepted', 'rejected', 'expired', 'cancelled']).default('draft'),
    terms: optional(text(4000, 0)),
    notes: optional(text(4000, 0)),
    items: z.array(quotationItem).min(1).max(100),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.valid_until < value.quotation_date)
      ctx.addIssue({
        code: 'custom',
        message: 'valid_until cannot be before quotation_date',
      })
    const productIds = value.items.flatMap((item) => (item.item_id ? [item.item_id] : []))
    if (new Set(productIds).size !== productIds.length)
      ctx.addIssue({
        code: 'custom',
        message: 'quotation product IDs must be unique',
      })
  })

const salePayment = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    sale_id: optional(uuid),
    installment_id: optional(uuid),
    payment_date: date,
    amount: positiveMoney,
    method: paymentMethod,
    notes: optional(text(1000, 0)),
  })
  .strict()

const saleInstallmentPlan = z
  .object({
    installments: z.array(z.object({
      due_date: date,
      amount: positiveMoney.refine(
        (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-7,
        'amount must have at most two decimal places',
      ),
    }).strict()).min(2).max(36),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (let index = 1; index < value.installments.length; index += 1) {
      if (value.installments[index].due_date <= value.installments[index - 1].due_date) {
        ctx.addIssue({
          code: 'custom',
          path: ['installments', index, 'due_date'],
          message: 'Installment due dates must be in ascending order',
        })
      }
    }
  })

const earning = z
  .object({
    type: text(),
    description: optional(text(300, 0)),
    quantity: optional(money),
    rate: optional(money),
    amount: positiveMoney,
    account_code: optional(text(40, 0)),
  })
  .strict()
const deduction = z
  .object({
    type: text(),
    description: optional(text(300, 0)),
    amount: positiveMoney,
    account_code: optional(text(40, 0)),
  })
  .strict()
const uniqueIds = (maximum) =>
  z
    .array(uuid)
    .max(maximum)
    .refine((items) => new Set(items).size === items.length, 'claim IDs must be unique')
    .default([])
const payroll = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    payroll_date: date,
    salary_month: trim(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)),
    employee_id: uuid,
    status: z.enum(['payable', 'paid']),
    payment_method: optional(paymentMethod),
    earnings: z.array(earning).max(200).default([]),
    deductions: z.array(deduction).max(200).default([]),
    employer_contributions: z.array(deduction).max(100).default([]),
    daily_work_ids: uniqueIds(500),
    conversion_worker_ids: uniqueIds(500),
    manual_piecework_ids: uniqueIds(500),
    overtime_ids: uniqueIds(500),
    daily_target_ids: uniqueIds(500),
    expected_totals: z.object({ gross: money, deductions: money, contributions: money, net: money }).strict().optional(),
    replace_id: uuid.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.status === 'paid' && !value.payment_method)
      ctx.addIssue({
        code: 'custom',
        message: 'payment_method is required when payroll status is paid',
      })
    if (
      value.status === 'paid' &&
      value.payment_method &&
      !['cash', 'bank_transfer', 'cheque', 'other'].includes(value.payment_method)
    )
      ctx.addIssue({
        code: 'custom',
        message: 'paid payroll requires cash, bank_transfer, cheque, or other',
      })
    if (
      !value.earnings.length &&
      !['daily_work_ids', 'conversion_worker_ids', 'manual_piecework_ids', 'overtime_ids', 'daily_target_ids'].some(
        (key) => value[key].length,
      )
    )
      ctx.addIssue({
        code: 'custom',
        message: 'payroll needs an earning or an open-work claim',
      })
  })

const payrollPayment = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    payroll_id: optional(uuid),
    payment_date: date,
    amount: positiveMoney,
    method: settlementMethod,
    notes: optional(text(1000, 0)),
  })
  .strict()

const adjustment = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    adjustment_date: date,
    item_id: optional(uuid),
    item_name: optional(text()),
    direction: z.enum(['positive', 'negative']),
    quantity: positiveQuantity,
    value: positiveMoney,
    notes: optional(text(2000, 0)),
  })
  .strict()
  .refine((value) => value.item_id || value.item_name, 'item_id or item_name is required')

const journalLine = z
  .object({
    account_code: optional(text(40, 0)),
    account: optional(text(160, 0)),
    description: optional(text(500, 0)),
    debit: money.default(0),
    credit: money.default(0),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.account_code && !value.account)
      ctx.addIssue({
        code: 'custom',
        message: 'account_code or account is required',
      })
    if (value.debit > 0 === value.credit > 0)
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one of debit or credit must be greater than zero',
      })
  })
const journal = z
  .object({
    id: optional(uuid),
    reference_no: optional(reference),
    journal_date: date,
    memo: text(500),
    lines: z.array(journalLine).min(2).max(500),
    allow_control_accounts: z.boolean().default(false),
    control_account_override_acknowledged: z.boolean().default(false),
  })
  .strict()
  .refine((value) => {
    const cents = (amount) => Math.round(amount * 100)
    return (
      value.lines.reduce((total, line) => total + cents(line.debit), 0) ===
      value.lines.reduce((total, line) => total + cents(line.credit), 0)
    )
  }, 'journal is not balanced')

const reverse = z.object({ reason: optional(text(1000, 3)) }).strict()
const customerOrderStatus = z
  .object({
    status: z.enum(['pending', 'confirmed', 'in_progress', 'ready', 'completed', 'cancelled']),
  })
  .strict()
const purge = z
  .object({
    confirmation: z.literal('DELETE ALL BUSINESS DATA'),
    acknowledge_irreversible: z.literal(true),
    delete_conversion_rates: z.literal(true),
    company_code: z.enum(['CK', 'AR']),
  })
  .strict()
const adminStatus = z.object({ is_active: z.boolean() }).strict()
const adminRemove = z.object({ confirmation_pin: trim(z.string().regex(/^\d{4}$/)) }).strict()
const adminUser = z
  .object({
    email: trim(z.string().email().min(3).max(320)).transform((value) => value.toLowerCase()),
    display_name: text(200),
    temporary_password: trim(z.string().min(10).max(72)),
    company_access: z.enum(['CK', 'AR', 'BOTH']),
    role_codes: z.array(z.enum(['admin', 'accountant', 'operations', 'payroll', 'supervisor', 'data_entry', 'viewer'])),
    is_super_admin: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.is_super_admin && !value.role_codes.length)
      ctx.addIssue({
        code: 'custom',
        message: 'Select at least one access role',
      })
    if (!/[a-z]/.test(value.temporary_password))
      ctx.addIssue({
        code: 'custom',
        message: 'Password requires a lowercase letter',
      })
    if (!/[A-Z]/.test(value.temporary_password))
      ctx.addIssue({
        code: 'custom',
        message: 'Password requires an uppercase letter',
      })
    if (!/\d/.test(value.temporary_password)) ctx.addIssue({ code: 'custom', message: 'Password requires a number' })
    if (!/[^A-Za-z0-9]/.test(value.temporary_password))
      ctx.addIssue({ code: 'custom', message: 'Password requires a symbol' })
  })
  .transform((value) =>
    value.is_super_admin
      ? { ...value, company_access: 'BOTH', role_codes: ['admin'] }
      : { ...value, role_codes: [...new Set(value.role_codes)] },
  )

export const schemas = {
  employee: employeeSchema(true),
  employeeUpdate: employeeSchema(false),
  conversionType,
  pieceworkRate,
  bulkRmRate,
  rmPurchase,
  companyProfile,
  conversion,
  dailyTarget,
  casualCheckIn: z.object({
    employee_id: uuid, work_date: date,
    checked_in_at: optional(z.iso.datetime({ offset: true })), notes: optional(text(2000, 0)),
  }).strict(),
  casualCheckOut: z.object({
    checked_out_at: optional(z.iso.datetime({ offset: true })),
    work_units: optional(number(0.0001, 1)), notes: optional(text(2000, 0)),
  }).strict(),
  manpowerAgency: z.object({
    name: text(160), phone: optional(text(40, 0)), contact_name: optional(text(160, 0)),
    default_daily_rate: number(0.01, 100000000), status: status.default('active'),
  }).strict(),
  manpowerAssignment: z.object({
    employee_id: uuid, agency_id: optional(uuid), daily_rate: optional(number(0.01, 100000000)),
  }).strict(),
  manpowerInvoice: z.object({
    agency_id: uuid, reference_no: text(100), invoice_date: date, shift_ids: z.array(uuid).min(1).max(500)
      .refine(ids => new Set(ids).size === ids.length, 'Duplicate shift'),
  }).strict(),
  manpowerPayment: z.object({
    invoice_id: uuid, payment_date: date, amount: positiveMoney, method: z.enum(['cash', 'bank_transfer', 'cheque']),
    notes: optional(text(1000, 0)),
  }).strict(),
  casualWage: z.object({
    employee_id: uuid,
    work_date: date,
    work_units: number(0.0001, 1),
    daily_rate: number(0.01, 100000000),
    notes: optional(text(2000, 0)),
  }).strict().refine(value => Math.round(Math.round(value.work_units * 10000) / 10000 * Math.round(value.daily_rate * 100)) >= 1, {
    message: 'Daily wage must round to at least one cent',
    path: ['daily_rate'],
  }),
  overtime,
  shiftSettings,
  salaryAdvance,
  product,
  publicOrder,
  production,
  sale,
  quotation,
  salePayment,
  saleInstallmentPlan,
  payroll: payroll.refine(value => !!value.expected_totals, {
    message: 'Verify payroll before posting', path: ['expected_totals'],
  }),
  payrollPreview: payroll,
  payrollPayment,
  adjustment,
  journal,
  reverse,
  customerOrderStatus,
  purge,
  adminStatus,
  adminRemove,
  adminUser,
}

export function parse(schema, value) {
  const result = schema.safeParse(value ?? {})
  if (!result.success) throw validationError(result.error)
  return removeNulls(result.data)
}

function removeNulls(value) {
  if (Array.isArray(value)) return value.map(removeNulls)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null && item !== undefined)
      .map(([key, item]) => [key, removeNulls(item)]),
  )
}
