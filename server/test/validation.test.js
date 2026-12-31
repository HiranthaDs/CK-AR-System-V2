// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parse, schemas } from '../validation.js'

const ids = {
  employee: '00000000-0000-4000-8000-000000000001',
  item: '00000000-0000-4000-8000-000000000002',
  product: '00000000-0000-4000-8000-000000000003',
}

describe('Node request validation', () => {
  it('enforces employee compensation and lifecycle rules', () => {
    expectValidation(() => parse(schemas.employee, {
      name: 'Nimali Perera', joined_date: '2025-01-15', pay_model: 'daily', daily_rate: 0,
    }), /daily_rate is required/)
    expectValidation(() => parse(schemas.employee, {
      name: 'Nimali Perera', joined_date: '2025-01-15', pay_model: 'monthly', monthly_rate: 85000,
      status: 'inactive',
    }), /left_date is required/)
  })

  it('validates casual daily wage fractions and rate snapshots', () => {
    const wage = { employee_id: ids.employee, work_date: '2026-12-23', work_units: 0.5, daily_rate: 2500 }
    expect(parse(schemas.casualWage, wage)).toEqual(wage)
    expectValidation(() => parse(schemas.casualWage, { ...wage, work_units: 0 }), /Too small/)
    expectValidation(() => parse(schemas.casualWage, { ...wage, work_units: 2 }), /Too big/)
    expectValidation(() => parse(schemas.casualWage, { ...wage, daily_rate: 0 }), /Too small/)
  })

  it('validates ordered installment dates and currency precision', () => {
    const schedule = {
      installments: [
        { due_date: '2027-02-01', amount: 150 },
        { due_date: '2027-03-01', amount: 150 },
      ],
    }
    expect(parse(schemas.saleInstallmentPlan, schedule)).toEqual(schedule)
    expectValidation(() => parse(schemas.saleInstallmentPlan, {
      installments: [
        { due_date: '2027-03-01', amount: 150 },
        { due_date: '2027-02-01', amount: 150 },
      ],
    }), /ascending order/)
    expectValidation(() => parse(schemas.saleInstallmentPlan, {
      installments: [
        { due_date: '2027-02-01', amount: 150.001 },
        { due_date: '2027-03-01', amount: 149.999 },
      ],
    }), /two decimal places/)
  })

  it('accepts independent conversion targets and pay without mixing per-kg rates', () => {
    const worker = { employee_id: ids.employee, task: 'Grinding', daily_target_kg: 100, quantity_kg: 83, daily_pay: 1500 }
    const batch = { machine_id: ids.product, conversion_date: '2026-12-20', source_item_id: ids.item, chip_name: 'ABS Chip', input_kg: 100, output_kg: 90 }
    expect(parse(schemas.conversion, {...batch, workers:[worker]}).workers).toEqual([worker])
    for (const change of [{daily_pay: undefined}, {rate_id: ids.item}, {rate_per_kg: 20}])
      expectValidation(() => parse(schemas.conversion, {...batch, workers:[{...worker,...change}]}), /daily target/)
  })

  it('keeps shifts and manual OT exclusive to present attendance', () => {
    const absent = { employee_id: ids.employee, work_date: '2026-12-20', is_absent: true,
      attendance_choice: 'absent', absence_notice: false, target_hours: 0, target_percent: 0 }
    expect(parse(schemas.dailyTarget, absent).absence_notice).toBe(false)
    expect(parse(schemas.dailyTarget, { ...absent, attendance_choice: 'no_pay', absence_notice: undefined }).is_absent).toBe(true)
    expectValidation(() => parse(schemas.dailyTarget, { ...absent, scheduled_shift: 'day' }), /Attendance details/)
    expectValidation(() => parse(schemas.dailyTarget, { ...absent, manual_ot_minutes: 30 }), /Manual OT/)
    const work = { employee_id: ids.employee, work_date: '2026-12-26', is_absent: false, attendance_choice: 'present',
      in_time: '06:00', out_time: '22:00', scheduled_shift: 'day', target_hours: 8, target_percent: 100 }
    expectValidation(() => parse(schemas.dailyTarget, { ...work, production_total: 1500, production_cover: 1501 }), /coverage/)
    expectValidation(() => parse(schemas.dailyTarget, { ...work, manual_ot_minutes: -60 }), /reason/)
    expectValidation(() => parse(schemas.dailyTarget, { ...work, day_type:'covering',covering_type:'weekday',leave_date:work.work_date }), /earlier absence/)
    expectValidation(() => parse(schemas.dailyTarget, { ...work, day_type:'ot',extra_allowance:100,allowance_note:'Meal' }), /allowance/)
    for (const minutes of [-60, 0, 90])
      expect(parse(schemas.dailyTarget, { ...work, manual_ot_minutes: minutes, attendance_reason: 'Verified' }).manual_ot_minutes).toBe(minutes)
  })

  it('validates attendance, shift settings, and dated salary advances', () => {
    const work = parse(schemas.dailyTarget, {
      employee_id: ids.employee, work_date: '2026-11-20', is_absent: false,
      in_time: '08:30', out_time: '18:30', target_hours: 8, target_percent: 100,
      activity: 'Machine operation',
    })
    expect(work.out_time).toBe('18:30')
    expect(parse(schemas.salaryAdvance, {
      employee_id: ids.employee, advance_date: '2026-11-20', amount: 5000, notes: 'Emergency request',
    }).amount).toBe(5000)
    expect(parse(schemas.shiftSettings, {
      day_start: '08:30', day_end: '17:30', night_start: '17:30', night_end: '08:30',
    }).night_start).toBe('17:30')
    expectValidation(() => parse(schemas.dailyTarget, {
      employee_id: ids.employee, work_date: '2026-11-20', is_absent: true,
      in_time: '08:30', target_hours: 0, target_percent: 0,
    }), /Absent Daily Work/)
    expectValidation(() => parse(schemas.salaryAdvance, {
      employee_id: ids.employee, advance_date: '2026-11-20', amount: 0,
    }), /Too small|greater than zero/)
  })

  it('checks repeated daily payments and caps kg per normalized task', () => {
    const worker = { employee_id: ids.employee, task: 'Bulk grinding', quantity_kg: 60, daily_target_kg: 100, daily_pay: 1500 }
    const batch = { machine_id: ids.product, conversion_date: '2026-12-20', source_item_id: ids.item, chip_name: 'ABS Chip', input_kg: 100, output_kg: 90 }
    const save = workers => parse(schemas.conversion, { ...batch, workers })
    expectValidation(() => save([worker, {...worker, task:'BULK   Grinding'}]), /same worker/)
    expectValidation(() => save([worker, {...worker, task:'Sorting'}]), /one daily/)
    expectValidation(() => save([{...worker,quantity_kg:830}]), /input kg/)
    expectValidation(() => save([worker, {...worker,employee_id:ids.item}]), /input kg/)
    expect(save([worker, {...worker,employee_id:ids.item,quantity_kg:40}]).workers).toHaveLength(2)
    expect(save([worker, {...worker,employee_id:ids.item,task:'Sorting'}]).workers).toHaveLength(2)
  })

  it('accepts a saved conversion rate and rejects unsafe output yield', () => {
    const value = parse(schemas.conversion, {
      machine_id: ids.product, conversion_date: '2026-09-21', source_item_id: ids.item, chip_name: 'PP chips',
      input_kg: 100, output_kg: 95,
      workers: [{ employee_id: ids.employee, rate_id: ids.product, quantity_kg: 95 }],
    })
    expect(value.workers[0].rate_id).toBe(ids.product)
    expectValidation(() => parse(schemas.conversion, { ...value, output_kg: 103 }), /more than 2%/)
  })

  it('requires both a saved conversion type and a salary-sheet work type for rates', () => {
    const rate = {
      conversion_type_id: ids.product, work_type: 'Grinding', rate_per_kg: 12.5,
      effective_from: '2026-11-20', status: 'active',
    }
    expect(parse(schemas.pieceworkRate, rate).work_type).toBe('Grinding')
    expectValidation(() => parse(schemas.pieceworkRate, {
      ...rate, conversion_type_id: undefined,
    }), /Required|Invalid input/)
    expectValidation(() => parse(schemas.pieceworkRate, {
      ...rate, work_type: undefined,
    }), /Required|Invalid input/)
  })

  it('requires a Product Master item and a supported production shift', () => {
    const production = {
      machine_id: ids.item, product_category: 'Custom', production_date: '2026-11-19', shift: 'Day', operator_employee_id: ids.employee,
      chip_item_id: ids.item, finished_item_id: ids.product, finished_item_name: 'Frame stand',
      product_type: 'Frame Stand', selling_price: 1250, input_kg: 10, output_quantity: 100,
      working_hours: 8, overhead_cost: 500,
    }
    expect(parse(schemas.production, production).finished_item_id).toBe(ids.product)
    expectValidation(() => parse(schemas.production, {
      ...production, finished_item_id: undefined,
    }), /Required|Invalid input/)
    expectValidation(() => parse(schemas.production, {
      ...production, shift: 'Morning',
    }), /Day|Night|Invalid option/)
  })

  it('accepts a multi-material lorry purchase and rejects duplicate material rates', () => {
    const anotherRate = '00000000-0000-4000-8000-000000000004'
    const purchase = {
      purchase_date: '2026-11-19', payment_method: 'credit', supplier_name: 'Polymer Supplier',
      lorry_no: 'WP AB-1234',
      items: [
        { bulk_rm_rate_id: ids.item, quantity_kg: 500, rate_per_kg: 320 },
        { bulk_rm_rate_id: anotherRate, quantity_kg: 250, rate_per_kg: 280 },
      ],
    }
    expect(parse(schemas.rmPurchase, purchase).items).toHaveLength(2)
    expectValidation(() => parse(schemas.rmPurchase, {
      ...purchase, items: [purchase.items[0], purchase.items[0]],
    }), /only once/)
  })

  it('validates effective Bulk RM rates and HTTPS company invoice branding', () => {
    expect(parse(schemas.bulkRmRate, {
      material_type: 'ABS', rate_per_kg: 310.5, effective_from: '2026-11-01', status: 'active',
    }).material_type).toBe('ABS')
    expectValidation(() => parse(schemas.bulkRmRate, {
      material_type: 'ABS', rate_per_kg: 310.5, effective_from: '2026-11-20', effective_to: '2026-11-01', status: 'active',
    }), /cannot be earlier/)
    expectValidation(() => parse(schemas.companyProfile, { logo_url: 'http://example.com/logo.png' }), /Invalid URL|must start with/)
  })

  it('rejects duplicate public order products and honeypot submissions', () => {
    const item = { item_id: ids.product, quantity: 1 }
    expectValidation(() => parse(schemas.publicOrder, {
      customer_name: 'Customer', customer_phone: '+94 77 123 4567', items: [item, item],
    }), /unique/)
    expectValidation(() => parse(schemas.publicOrder, {
      customer_name: 'Customer', customer_phone: '+94 77 123 4567', items: [item], website: 'spam',
    }), /could not be submitted/)
  })

  it('accepts a single product image and short catalogue description', () => {
    const value = parse(schemas.product, {
      name: 'Frame stand', product_category:'Custom', product_type: 'Frame Stand', selling_price: 1250,
      image_url: '', description: 'A stable photo frame stand.',
    })
    expect(value.image_url).toBeUndefined()
    expectValidation(() => parse(schemas.product, {
      name: 'Frame stand', product_category:'Custom', product_type: 'Frame Stand', selling_price: 1250,
      image_url: 'https://example.com/frame.webp', description: 'x'.repeat(501),
    }), /500/)
  })

  it('accepts automatic invoice numbers and manual quotation products', () => {
    const sale = parse(schemas.sale, {
      sale_date: '2026-11-20', customer_name: 'Retail Customer', customer_phone: '0771234567',
      payment_method: 'cash', document_status: 'delivered', amount_paid: 1000,
      items: [{ item_id: ids.product, quantity: 2, unit_price: 500, discount: 0 }],
    })
    expect(sale.invoice_no).toBeUndefined()
    expect(sale.document_status).toBe('delivered')

    const quotation = parse(schemas.quotation, {
      quotation_date: '2026-11-20', valid_until: '2026-11-27', customer_name: 'Pre-order Customer',
      payment_method: 'bank_transfer', status: 'sent',
      items: [{ manual: true, product_name: 'Custom moulded part', product_type: 'Custom', quantity: 3, unit_price: 750, discount: 50 }],
    })
    expect(quotation.items[0].item_id).toBeUndefined()
    expectValidation(() => parse(schemas.quotation, {
      ...quotation, items: [{ manual: true, product_name: '', product_type: '', quantity: 1, unit_price: 100, discount: 0 }],
    }), /item_id or product_name/)
  })

  it('requires balanced journals and settlement-safe payroll methods', () => {
    expectValidation(() => parse(schemas.journal, {
      journal_date: '2026-09-30', memo: 'Unbalanced',
      lines: [
        { account_code: 'CASH', debit: 100, credit: 0 },
        { account_code: 'SALES', debit: 0, credit: 99 },
      ],
    }), /not balanced/)
    const override = parse(schemas.journal, {
      journal_date: '2026-09-30', memo: 'Approved control-account correction',
      allow_control_accounts: true, control_account_override_acknowledged: true,
      lines: [
        { account_code: 'CASH', debit: 100, credit: 0 },
        { account_code: 'ACCOUNTS_PAYABLE', debit: 0, credit: 100 },
      ],
    })
    expect(override.allow_control_accounts).toBe(true)
    expectValidation(() => parse(schemas.payroll, {
      payroll_date: '2026-09-30', salary_month: '2026-09', employee_id: ids.employee,
      status: 'paid', payment_method: 'salary_payable', earnings: [{ type: 'salary', amount: 1000 }],
    }), /paid payroll requires/)
  })
})

function expectValidation(callback, message) {
  try {
    callback()
    throw new Error('Expected validation to fail')
  } catch (error) {
    expect(error.errors?.map((issue) => issue.msg).join(' ')).toMatch(message)
  }
}

describe('Staff record integrity', () => {
  it('does not erase compensation settings omitted by the employee editor', () => {
    const profile = { name: 'Demo', joined_date: '2026-01-01', pay_model: 'monthly', monthly_rate: 60000 }
    const edit = parse(schemas.employeeUpdate, profile)
    for (const key of ['employee_epf_rate', 'employer_epf_rate', 'employer_etf_rate', 'payroll_defaults', 'standard_days_per_month', 'standard_hours_per_day'])
      expect(edit).not.toHaveProperty(key)
    expect(parse(schemas.employeeUpdate, { ...profile, employee_epf_rate: 0 })).toHaveProperty('employee_epf_rate', 0)
  })

  it('accepts unverified drafts only at preview', () => {
    const draft = { employee_id: ids.employee, status: 'payable', salary_month: '2026-12',
      payroll_date: '2027-01-03', earnings: [{ type: 'monthly_salary', amount: 60000 }] }
    expect(parse(schemas.payrollPreview, draft).salary_month).toBe('2026-12')
    expectValidation(() => parse(schemas.payroll, draft), /Verify payroll/)
  })
})
