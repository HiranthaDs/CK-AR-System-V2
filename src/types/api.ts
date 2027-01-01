export type Id = string
export type Numeric = number | string
export type JsonRecord = Record<string, unknown>

export interface Page<T> {
  items: T[]
  total: number
  page: number
  page_size: number
  pages: number
  next_cursor?: string | null
  pagination_mode?: string
  total_is_estimate?: boolean
  count_is_estimate?: boolean
}

export interface MutationReceipt extends JsonRecord {
  ok: boolean
  operation: string
  id: Id | null
  reference_no?: string | null
  idempotent: boolean
  reversed?: boolean | null
}

export interface Me extends JsonRecord {
  user_id: Id
  email?: string | null
  display_name?: string | null
  is_active: boolean
  active_company_id: Id
  active_company_code: string
  active_company_name: string
  is_super_admin: boolean
  role_codes: string[]
  permission_codes: string[]
  companies?: Array<{
    company_id: Id
    code: string
    name: string
    is_primary: boolean
    role_codes: string[]
    permission_codes: string[]
  }>
}

export interface AdminUserAccess extends JsonRecord {
  company_id: Id
  company_code: string
  company_name: string
  user_id: Id
  display_name?: string | null
  email?: string | null
  profile_active: boolean
  is_super_admin: boolean
  membership_active: boolean
  is_primary: boolean
  role_codes: string[]
}

export interface AuditLogEntry extends JsonRecord {
  id: number
  occurred_at: string
  actor_user_id: Id
  actor_display_name?: string | null
  actor_email?: string | null
  operation: string
  entity_table: string
  entity_id?: string | null
  action: 'insert' | 'update' | 'delete' | 'reverse' | 'execute'
  before_data?: unknown
  after_data?: unknown
  idempotency_key?: string | null
  request_id?: string | null
  company_id: Id
}

export interface InventoryPosition extends JsonRecord {
  item_id: Id
  sku?: string | null
  item_name: string
  stage: 'bulk' | 'chip' | 'finished'
  unit: string
  quantity_on_hand: Numeric
  shared_quantity_on_hand: Numeric
  inventory_value: Numeric
  average_unit_cost: Numeric
  selling_price?: Numeric
  product_type?: string | null
  last_movement_at?: string | null
  is_active: boolean
}

export interface InventoryItem extends JsonRecord {
  show_in_catalog?: boolean
  catalog_colours?: string | null
  catalog_material?: string | null
  catalog_dimensions?: string | null
  catalog_packaging?: string | null
  catalog_specs?: string | null
  catalog_images?: string[]
  product_category?: string | null
  size_inches?: number | null
  id: Id
  sku: string
  name: string
  stage: 'bulk' | 'chip' | 'finished'
  unit: string
  is_active: boolean
  created_at?: string
  updated_at?: string
  item_id?: Id
  item_name?: string
  material_name?: string
  quantity_on_hand?: Numeric
  current_quantity?: Numeric
  available?: Numeric
  average_unit_cost?: Numeric
  selling_price?: Numeric
  product_type?: string | null
  image_url?: string | null
  description?: string | null
  average_cost?: Numeric
  avg_cost?: Numeric
  inventory_value?: Numeric
  asset_value?: Numeric
  value?: Numeric
}

export type CustomerOrderStatus = 'waiting' | 'pending' | 'confirmed' | 'in_progress' | 'ready' | 'completed' | 'cancelled'

export interface CustomerOrderItem extends JsonRecord {
  id: number
  order_id: Id
  item_id: Id
  product_name: string
  product_category: string
  product_image_url?: string | null
  product_description?: string | null
  quantity: Numeric
  unit_price: Numeric
  line_total: Numeric
}

export interface CustomerOrder extends JsonRecord {
  order_date?: string | null
  customer_po?: string | null
  payment_terms?: string | null
  id: Id
  order_no: string
  customer_name: string
  customer_phone: string
  customer_email?: string | null
  customer_address?: string | null
  notes?: string | null
  stage?: 'pending'|'partial'|'waiting'|'completed'|'rejected'
  ordered?: number
  delivered?: number
  activity?: {status:string;recorded_at:string;reason:string|null}[]
  installments?: {id:string;amount:number;due_date:string;cancelled_at:string|null}[]
  status: CustomerOrderStatus
  subtotal: Numeric
  total_amount: Numeric
  source: 'catalogue' | 'staff'
  created_at: string
  updated_at: string
  status_updated_at: string
  customer_order_items: CustomerOrderItem[]
}

export interface InventorySummary {
  bulk: InventoryStageSummary
  chips: InventoryStageSummary
  finished: InventoryStageSummary
  total_quantity: Numeric
  shared_total_quantity: Numeric
  total_value: Numeric
}

export interface InventoryStageSummary {
  line_count?: number
  in_stock?: number
  shared_in_stock?: number
  item_count: number
  total_quantity: Numeric
  shared_total_quantity: Numeric
  total_value: Numeric
}

export interface DashboardSummary extends JsonRecord {
  year: number
  inventory: {
    bulk: JsonRecord[]
    chip: JsonRecord[]
    finished: JsonRecord[]
  } & JsonRecord
  finance: {
    revenue: Numeric
    cogs: Numeric
    expenses: Numeric
    receivables: Numeric
    payables: Numeric
    cash_bank: Numeric
  } & JsonRecord
  workforce: {
    active_employees: number
    open_daily_wages: Numeric
    open_piecework: Numeric
  } & JsonRecord
  operations: {
    purchases: Numeric
    conversions: Numeric
    production: Numeric
    sales: Numeric
    payroll: Numeric
  } & JsonRecord
  generated_at: string
}

export interface PayrollDefaultComponent extends JsonRecord {
  type: string
  description?: string | null
  amount: Numeric
  account_code?: string | null
}

export interface EmployeePayrollDefaults extends JsonRecord {
  earnings: PayrollDefaultComponent[]
  deductions: PayrollDefaultComponent[]
  employer_contributions: PayrollDefaultComponent[]
}

export interface EmergencyContact extends JsonRecord {
  name?: string | null
  relationship?: string | null
  phone?: string | null
}

export interface Employee extends JsonRecord {
  id: Id
  employee_no?: string | null
  name: string
  nic?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  date_of_birth?: string | null
  epf_no?: string | null
  etf_ref?: string | null
  tax_no?: string | null
  joined_date?: string | null
  left_date?: string | null
  job_role?: string | null
  department?: string | null
  employment_type?: string | null
  shift?: string | null
  pay_model?: 'monthly' | 'daily' | 'hybrid' | 'piecework' | null
  pay_effective_from?: string | null
  monthly_rate?: Numeric | null
  daily_rate?: Numeric | null
  ot_rate?: Numeric | null
  monthly_incentive?: Numeric | null
  daily_on_conversion?: boolean
  standard_hours_per_day?: Numeric | null
  standard_days_per_month?: Numeric | null
  employee_epf_rate?: Numeric | null
  employer_epf_rate?: Numeric | null
  employer_etf_rate?: Numeric | null
  pay_notes?: string | null
  emergency_contact?: EmergencyContact | null
  payroll_defaults?: EmployeePayrollDefaults | null
  bank_details?: {
    bank_name?: string
    branch?: string
    account_name?: string
    account_number?: string
  } | null
  profile_picture_path?: string | null
  education_qualifications?: string | null
  other_qualifications?: string | null
  profile_notes?: string | null
  status: 'active' | 'inactive'
  created_at?: string | null
  updated_at?: string | null
}

export interface EmployeeCompensationHistory extends JsonRecord {
  id?: Id
  employee_id?: Id
  effective_from: string
  pay_model: 'monthly' | 'daily' | 'hybrid' | 'piecework'
  monthly_rate?: Numeric | null
  monthly_incentive?: Numeric | null
  daily_rate?: Numeric | null
  ot_rate?: Numeric | null
  standard_hours_per_day?: Numeric | null
  standard_days_per_month?: Numeric | null
  employee_epf_rate?: Numeric | null
  employer_epf_rate?: Numeric | null
  employer_etf_rate?: Numeric | null
  payroll_defaults?: EmployeePayrollDefaults | null
  changed_at?: string | null
}

export interface PieceworkRate extends JsonRecord {
  id: Id
  conversion_type_id?: Id | null
  work_type: string
  rate_per_kg: Numeric
  effective_from: string
  effective_to?: string | null
  status: 'active' | 'inactive'
  notes?: string | null
  type?: string
  conversion_type?: {
    id?: Id
    name: string
    default_chip_name?: string | null
    status?: 'active' | 'inactive'
  } | null
}

export interface BulkRmRate extends JsonRecord {
  id: Id
  company_id: Id
  material_type: string
  rate_per_kg: Numeric
  effective_from: string
  effective_to?: string | null
  status: 'active' | 'inactive'
  notes?: string | null
  created_at?: string
  updated_at?: string
}

export interface CompanyProfile extends JsonRecord {
  id: Id
  code: string
  name: string
  address?: string | null
  phone?: string | null
  email?: string | null
  logo_url?: string | null
  is_active: boolean
  updated_at?: string
}

export interface ConversionType extends JsonRecord {
  id: Id
  name: string
  default_chip_name?: string | null
  status: 'active' | 'inactive'
  notes?: string | null
  created_at?: string
  updated_at?: string
}

export interface RawMaterialPurchaseItem extends JsonRecord {
  id: Id
  reference_no: string
  consignment_id?: Id | null
  line_no?: number | null
  item_id: Id
  bulk_rm_rate_id?: Id | null
  quantity_kg: Numeric
  rate_per_kg?: Numeric | null
  total_cost: Numeric
  notes?: string | null
  status: string
  material_name?: string
  item_name?: string
  qty?: Numeric
  inventory_items?: { name: string; sku?: string | null } | null
}

export interface RawMaterialPurchase extends JsonRecord {
  id: Id
  company_id: Id
  reference_no: string
  invoice_no: string
  purchase_date: string
  supplier_name?: string | null
  supplier_phone?: string | null
  lorry_no?: string | null
  payment_method: string
  notes?: string | null
  grand_total: Numeric
  status: 'posted' | 'reversed'
  replaces_id?: Id | null
  purchase_items: RawMaterialPurchaseItem[]
  created_at?: string
  updated_at?: string
}

export interface ConversionWorker extends JsonRecord {
  daily_target_kg?: Numeric | null
  id: Id
  conversion_id?: Id
  employee_id: Id
  rate_id?: Id | null
  work_date?: string
  task: string
  quantity_kg: Numeric
  rate_per_kg: Numeric
  amount: Numeric
}

export interface Conversion extends JsonRecord {
  machine?: string | null
  machine_id?: Id | null
  id: Id
  reference_no: string
  conversion_date: string
  conversion_type_id?: Id | null
  source_item_id: Id
  output_item_id: Id
  chip_type?: string | null
  input_kg: Numeric
  output_kg: Numeric
  waste_kg?: Numeric
  material_cost?: Numeric
  labor_cost?: Numeric
  overhead_cost?: Numeric
  total_converted_cost?: Numeric
  output_unit_cost?: Numeric
  status: string
  replaces_id?: Id | null
  reversed_at?: string | null
  reversal_reason?: string | null
  conversion_workers: ConversionWorker[]
  workers?: ConversionWorker[]
  date?: string
  source_quantity_kg?: Numeric
  output_quantity_kg?: Numeric
  waste_quantity_kg?: Numeric
  source_item_name?: string
  source_material_name?: string
  output_item_name?: string
  source_item?: { name: string; sku?: string | null } | null
  output_item?: { name: string; sku?: string | null } | null
  conversion_type?: {
    id?: Id
    name: string
    default_chip_name?: string | null
  } | null
}

export interface DailyPiecework extends JsonRecord {
  id: Id
  daily_work_id?: Id
  task: string
  quantity_kg: Numeric
  rate_per_kg: Numeric
  amount: Numeric
}

export type AttendanceChoice = 'present' | 'absent' | 'no_pay'

export interface FingerprintSyncSettings extends JsonRecord {
  company_id: Id
  device_id: string
  auto_sync: boolean
}

export interface FingerprintAssignment extends JsonRecord {
  id: Id
  employee_id: Id
  device_id: string
  device_user_id: number
}

export interface FingerprintSyncJob extends JsonRecord {
  id: Id
  employee_id: Id
  device_id: string
  device_user_id: number | null
  status: 'queued' | 'checking' | 'creating' | 'verified' | 'failed'
  detail: string | null
}

export interface AttendanceSettings extends JsonRecord {
  company_id: Id
  mode: 'off' | 'attendance' | 'preview' | 'payroll'
  refresh_seconds?: number
  auto_prepare?: boolean
  effective_date: string
}

export interface AttendanceReviewEvent extends JsonRecord {
  before_ot_minutes?: number | null
  after_ot_minutes?: number | null
  id: Id
  actor_name: string
  reason: string
  before_deduction: Numeric
  after_deduction: Numeric
  before_outcome: string
  after_outcome: string
  overtime_decision?: string | null
  reviewed_at: string
}

export interface EmployeeShiftRoster extends JsonRecord {
  template_key?: string | null
  scheduled_half?: boolean
  employee_id: Id
  work_date: string
  scheduled_shift: 'day' | 'night' | 'off'
}

export interface DepartureBand {
  from_minute: number
  to_minute: number
  action: 'paid' | 'half_pay' | 'no_pay' | 'missing_hours' | 'fixed'
  amount: number
}
export interface OvertimeBand {
  from_minute: number
  to_minute: number
  hourly_rate: number
}
export interface SpecialOt {
  mode: 'full' | 'half'
  basis: 'employee' | 'basic'
  factor: 1 | 1.5 | 2 | 3
  target: 1 | 2
}
export interface ShiftAttendancePolicy {
  special_ot?: SpecialOt
  late_grace_minutes?: number
  early_grace_minutes?: number
  departure_bands?: DepartureBand[]
  ot_bands?: OvertimeBand[]
  ot_multiplier?: number | null
  ot_minimum_minutes?: number
  ot_rounding_minutes?: number
  half_day_cutoff: string
  half_day: 'paid' | 'half_pay' | 'no_pay' | 'missing_hours'
  early_out: 'paid' | 'half_pay' | 'no_pay' | 'missing_hours'
  ot_enabled: boolean
  ot_window_minutes: number
  sync_delay_minutes: number
  ot_rate: number | null
}

export interface NamedShiftTemplate {
  name: string
  shift: 'day' | 'night'
  start: string
  end: string
  policy: ShiftAttendancePolicy
}
export interface AttendanceRule extends JsonRecord {
  shift_templates?: Record<string, NamedShiftTemplate>
  monthly_late_allowance?: number
  shift_policies?: Partial<Record<'day' | 'night', ShiftAttendancePolicy>>
  company_id: Id
  effective_date: string
  rounding_minutes: number
  salary_divisor: number
  no_pay_rate: Numeric
  annual_leave: number
}

export interface VerifiedPayrollTotals {
  gross: number
  deductions: number
  contributions: number
  net: number
}

export interface AttendanceDay extends JsonRecord {
  auto_ot_minutes?: number | null
  day_type?: 'normal' | 'ot' | 'covering' | null
  covering_type?: 'weekday' | 'saturday' | null
  leave_date?: string | null
  extra_allowance?: Numeric
  allowance_note?: string | null
  ot_target_amount?: Numeric
  template_key?: string | null
  template_label?: string | null
  template_policy?: ShiftAttendancePolicy | null
  id: Id
  daily_work_id: Id
  punch_ids?: Id[]
  punch_source?: string
  employee_id: Id
  employee_name: string
  work_date: string
  choice: AttendanceChoice
  notice: boolean | null
  covered: boolean | null
  permanent: boolean | null
  outcome: 'present' | 'paid_leave' | 'covered' | 'no_pay' | 'pending'
  late_minutes: number
  half_hours: number
  hourly_rate: Numeric
  calculated_deduction: Numeric
  override_deduction: Numeric | null
  deduction: Numeric
  ot_minutes: number
  manual_ot_minutes?: number
  ot_calculated_amount?: Numeric | null
  ot_approved: boolean
  ot_reviewed?: boolean
  ot_pending?: boolean
  target_pending?: boolean
  late_allowance_used?: number
  late_allowance_remaining?: number
  departure_status?: string
  departure_deduction?: Numeric
  leave_impact?: { policy_id: string; paid: number; unpaid: number; grace: number; late_leave: number; early_leave: number; eligible: number; unpaid_amount: number } | null
  deductible_minutes?: number
  no_pay_rate?: Numeric
  overtime_amount: Numeric
  leave_remaining: Numeric | null
  claimed_payroll_id: Id | null
  shift_start: string | null
  shift_end: string | null
  scheduled_shift: 'day' | 'night'
  reason: string | null
  updated_at: string
}

export type DepartureChoice = 'full_day' | 'half_day' | 'early_out'

export interface ScanPreview {
  shift: 'day' | 'night'
  balance: number
  suggested: DepartureChoice
  options: Record<DepartureChoice, {
    amount: Numeric | null
    covered: number
    remaining: number
    minutes: number
    departure: Numeric | null
  }>
}

export interface AttendanceHistoryEntry {
  scan_preview?: ScanPreview | null
  departure_status?: string | null
  id: Id
  employee_id?: Id
  work_date: string
  employee_name: string
  in_time: string | null
  out_time: string | null
  is_absent: boolean
  is_late: boolean
  attendance: AttendanceDay | null
  fingerprint_status?: AttendancePunchPair['status'] | null
  preview_late_minutes?: number | null
  preview_ot_minutes?: number | null
  first_scan_at?: string | null
  last_scan_at?: string | null
  scan_sequence?: AttendanceFingerprintScan[] | null
  break_minutes?: number | null
  worked_minutes?: number | null
}

export interface AttendancePunch extends JsonRecord {
  system_direction?: string | null
  marked_by?: Id | null
  id: Id
  device_id: string | null
  device_user_id: number | null
  employee_id: Id | null
  punch_at: string
  employee?: Pick<Employee, 'name' | 'employee_no'> | null
  io_mode: number | null
}

export interface FingerprintDeviceManagement {
  device: string | null
  company: { id: Id; code: string | null; name: string | null }
  connection: {
    status: 'reported' | 'unavailable'
    reportedAt: string | null
    collectorPaused: boolean | null
    lastTraffic: string | null
    lastPunch: string | null
    lastAttempt: string | null
    lastHeartbeat: string | null
    lastUpload: string | null
    pending: number | null
    failed: number | null
    unmapped: number | null
    needsReview: number | null
    duplicate: number | null
    lastError: string | null
    clockSync?: boolean | null
    lastClockSync?: string | null
    clockError?: string | null
    historicalRecovery?: boolean | null
    lastRecovery?: string | null
    recoveryNextDay?: string | null
    recoveryError?: string | null
    inventoryError?: string | null
    inventorySync?: boolean | null
    inventoryRefreshing?: boolean | null
  }
  employeeSync: {
    erpCount: number
    employees: Array<{ id: Id; name: string; employee_no: string | null; device_user_id?: number | null }>
    deviceUserCount: number | null
    inventoryCheckedAt?: string | null
    inactiveDeviceUsers?: Array<{ employee_id: Id; name: string; uid: number; present?: boolean | null; enabled: boolean | null }> | null
    enrollment?: Array<{ uid: number; fingerprints: number; face: boolean; card: boolean; pin: boolean; enabled?: boolean | null; privilege?: string }> | null
    matchedCount: number
    missingDeviceUsers: Id[]
    unmatchedDeviceUsers: number[] | null
    conflictingMappings: Array<{ employee_id: Id; device_user_id: number }>
    jobs: Array<{
      id: Id
      employee_id: Id
      device_user_id: number | null
      status: FingerprintSyncJob['status']
      detail: string | null
      updated_at: string
    }>
  }
  attendance: {
    recent: AttendancePunch[]
    unmapped: number
    invalidTimestamp: number | null
    identityConflicts: number
    duplicate: number
    lastSuccessfulImport: string | null
  }
}

export interface AttendanceReconciliationPreview {
  deviceIdentity: string | null
  fromDate: string
  toDate: string
  historicalSource: 'disabled' | 'verified'
  totalRecords: number
  existingRecords: number
  missingRecords: number
  eligibleRecords: number
  pendingRecords: number
  invalidRecords: number
  unmappedRecords: number
  conflictingRecords: number
  finalizedPayrollWarnings: number
}

export interface AttendanceFingerprintScan {
  source?: string
  system_direction?: string | null
  id: Id
  at: string
  direction: 'in' | 'out' | 'break_out' | 'break_in' | 'unclassified'
}

export interface AttendancePunchPair {
  departure_status?: string | null
  id: Id
  employee_id: Id
  employee_name: string
  work_date: string
  scheduled_shift: 'day' | 'night' | null
  status: 'ready' | 'incomplete' | 'waiting_out' | 'missing_out' | 'missing_in' | 'break_review' | 'review' | 'shift_required' | 'recorded'
  in_at: string | null
  out_at: string | null
  pair_ids: [Id, Id] | null
  first_scan_at?: string | null
  last_scan_at?: string | null
  scan_sequence?: AttendanceFingerprintScan[] | null
  break_minutes?: number | null
  worked_minutes?: number | null
  shift_start?: string | null
  shift_end?: string | null
  late_minutes?: number | null
  ot_minutes?: number | null
}

export interface DailyWork extends JsonRecord {
  total_target_amount?: Numeric
  ot_target_status?: string
  display_ot_pay?: Numeric
  ot_pay_available?: boolean
  production_total?: Numeric
  production_cover?: Numeric
  production_source_ids?: string[]
  ot_target_rate?: Numeric
  allowance_items?: {description:string, amount:number}[]
  manual_ot_minutes?: number
  auto_ot_minutes?: number
  scheduled_shift?: 'day' | 'night'
  shift_start?: string
  regular_end?: string
  day_type?: 'normal' | 'ot' | 'covering' | null
  covering_type?: 'weekday' | 'saturday' | null
  leave_date?: string | null
  extra_allowance?: Numeric
  allowance_note?: string | null
  ot_target_amount?: Numeric
  attendance_day_id?: Id | null
  attendance_outcome?: AttendanceDay['outcome'] | null
  attendance_claimed_payroll_id?: Id | null
  target_pending?: boolean
  id: Id
  reference_no: string
  employee_id: Id
  employee_no?: string | null
  employee_name?: string | null
  work_date: string
  target_hours: Numeric
  hourly_target: Numeric
  daily_target: Numeric
  target_percent: Numeric
  target_amount: Numeric
  is_absent?: boolean
  in_time?: string | null
  out_time?: string | null
  total_hours?: Numeric
  day_hours?: Numeric
  night_ot_hours?: Numeric
  ot_pay_rate?: Numeric | null
  ot_pay_amount?: Numeric | null
  is_late?: boolean
  activity?: string | null
  notes?: string | null
  status: string
  claimed_payroll_id?: Id | null
  claimed_payroll_reference?: string | null
}

export interface ShiftSettings extends JsonRecord {
  ot_holidays?: string[]
  weekday_cover_hours?: number
  saturday_cover_hours?: number
  saturday_end?: string
  company_id: Id
  day_start: string
  day_end: string
  night_start: string
  night_end: string
  updated_at?: string | null
}

export interface SalaryAdvance extends JsonRecord {
  id: Id
  reference_no: string
  employee_id: Id
  employee_no?: string | null
  employee_name?: string | null
  advance_date: string
  amount: Numeric
  notes?: string | null
  status: 'posted' | 'reversed'
  claimed_payroll_id?: Id | null
  claimed_payroll_reference?: string | null
  created_at?: string | null
}

export interface OvertimeRecord extends JsonRecord {
  id: Id
  reference_no: string
  employee_id: Id
  employee_no?: string | null
  employee_name?: string | null
  work_date: string
  hours: Numeric
  rate: Numeric
  amount: Numeric
  target_rate?: Numeric
  target_hours?: Numeric
  target_amount?: Numeric
  notes?: string | null
  revision?: number
  status: string
  replaces_id?: Id | null
  claimed_payroll_id?: Id | null
  claimed_payroll_reference?: string | null
  employee?: Pick<Employee, 'name' | 'employee_no'> | null
  created_at?: string | null
  updated_at?: string | null
}

export interface ProductionRun extends JsonRecord {
  id: Id
  reference_no: string
  production_date: string
  shift?: string | null
  machine?: string | null
  operator_employee_id: Id
  chip_item_id: Id
  finished_item_id: Id
  input_kg: Numeric
  output_quantity: Numeric
  working_hours?: Numeric
  material_cost?: Numeric
  overhead_cost?: Numeric
  total_cost?: Numeric
  output_unit_cost?: Numeric
  notes?: string | null
  status: string
  date?: string
  quantity?: Numeric
  qty?: Numeric
  operator_name?: string
  employee_name?: string
  finished_item_name?: string
  item_name?: string
  output_item_name?: string
  chip_name?: string
  raw_material_name?: string
  input_item_name?: string
  raw_material_quantity_kg?: Numeric
  unit_cost?: Numeric
  chip_item?: { name: string; sku?: string | null } | null
  finished_item?: {
    product_category?: string | null
    name: string
    sku?: string | null
    product_type?: string | null
    selling_price?: Numeric
  } | null
  operator?: { name: string; employee_no?: string | null } | null
}

export interface ProductionDailySummary extends JsonRecord {
  production_date: string
  run_count: number
  input_kg: Numeric
  output_quantity: Numeric
  total_cost: Numeric
}

export interface ProductionSummary extends JsonRecord {
  as_of: string
  month: string
  today_runs: number
  today_input_kg: Numeric
  today_output_quantity: Numeric
  month_runs: number
  month_input_kg: Numeric
  month_output_quantity: Numeric
  bulk_item_count: number
  chip_item_count: number
  bulk_value: Numeric
  chip_value: Numeric
  recent_daily: ProductionDailySummary[]
}

export interface SaleLine extends JsonRecord {
  id: Id
  sale_id?: Id
  item_id: Id
  quantity: Numeric
  unit_price: Numeric
  discount: Numeric
  line_total?: Numeric
  unit_cost?: Numeric
  line_cogs?: Numeric
  item_name?: string | null
  item?: {
    id?: Id
    stage?: string
    bin?: { store: string; detail: string } | null
    name: string
    sku?: string | null
    unit?: string | null
  } | null
}

export interface Payment extends JsonRecord {
  id: Id
  reference_no: string
  payment_date: string
  amount: Numeric
  method: string
  notes?: string | null
  status?: string | null
  is_initial?: boolean
}

export interface Sale extends JsonRecord {
  company_id?: Id
  order_id?: string | null
  order_no?: string | null
  id: Id
  reference_no: string
  invoice_no: string
  sale_date: string
  customer_name: string
  customer_phone?: string | null
  payment_method?: string | null
  total_amount?: Numeric | null
  total_cogs?: Numeric | null
  paid_amount?: Numeric | null
  balance_due?: Numeric | null
  payment_status?: string
  document_status?: 'issued' | 'delivered' | 'completed'
  status: string
  sale_items: SaleLine[]
  sale_payments: Payment[]
}

export interface QuotationLine extends JsonRecord {
  id: Id
  quotation_id?: Id
  item_id?: Id | null
  product_name: string
  product_type?: string | null
  quantity: Numeric
  unit_price: Numeric
  discount: Numeric
  line_total: Numeric
  notes?: string | null
  item?: {
    id?: Id
    name: string
    sku?: string | null
    unit?: string | null
    product_type?: string | null
    selling_price?: Numeric
  } | null
}

export interface Quotation extends JsonRecord {
  id: Id
  reference_no: string
  quotation_no: string
  quotation_date: string
  valid_until: string
  customer_name: string
  customer_phone?: string | null
  customer_email?: string | null
  customer_address?: string | null
  payment_method?: string | null
  subtotal: Numeric
  discount_total: Numeric
  total_amount: Numeric
  status: 'draft' | 'sent' | 'accepted' | 'rejected' | 'expired' | 'cancelled'
  terms?: string | null
  notes?: string | null
  quotation_items: QuotationLine[]
  created_at?: string
  updated_at?: string
}

export interface PayrollLine extends JsonRecord {
  id: Id
  payroll_id?: Id
  line_no?: number
  line_kind?: string
  earning_type?: string
  type?: string
  description: string
  quantity?: Numeric | null
  rate?: Numeric | null
  amount: Numeric
  account_code?: string | null
  source_daily_work_id?: Id | null
  source_conversion_worker_id?: Id | null
  source_manual_piecework_id?: Id | null
}

export interface Payroll extends JsonRecord {
  id: Id
  reference_no: string
  payroll_date: string
  salary_month: string
  employee_id: Id
  regular_earnings?: Numeric
  daily_wages?: Numeric
  piecework_earnings?: Numeric
  gross_pay?: Numeric | null
  deductions_total?: Numeric | null
  employer_contributions?: Numeric
  net_pay?: Numeric | null
  paid_amount?: Numeric
  balance_due?: Numeric | null
  payment_status?: string
  status: string
  employee?:
    | (Partial<
        Pick<
          Employee,
          | 'id'
          | 'employee_no'
          | 'name'
          | 'nic'
          | 'phone'
          | 'address'
          | 'epf_no'
          | 'etf_ref'
          | 'joined_date'
          | 'job_role'
          | 'employment_type'
          | 'shift'
          | 'pay_model'
          | 'monthly_rate'
          | 'daily_rate'
          | 'ot_rate'
          | 'monthly_incentive'
          | 'bank_details'
          | 'status'
        >
      > & { name: string })
    | null
  employee_name?: string | null
  employee_no?: string | null
  payroll_details: PayrollLine[]
  payroll_payments: Payment[]
}

export interface OpenEarning extends JsonRecord {
  daily_target_kg?: Numeric | null
  employee_id: Id
  employee_no?: string | null
  employee_name: string
  work_date: string
  source_type: string
  source_id: Id
  description: string
  quantity: Numeric
  rate: Numeric
  amount: Numeric
}

export interface InventoryAdjustment extends JsonRecord {
  id: Id
  reference_no: string
  adjustment_date: string
  item_id: Id
  direction: 'positive' | 'negative'
  quantity: Numeric
  value: Numeric
  notes?: string | null
  status: string
}

export interface JournalLine extends JsonRecord {
  id?: Id
  journal_entry_id?: Id
  line_no?: number
  account_id?: number | string
  account_code?: string
  account?: string
  description?: string | null
  debit: Numeric
  credit: Numeric
  accounts?: {
    id?: number | string
    code?: string
    name?: string
    category?: string
  } | null
}

export interface Journal extends JsonRecord {
  id: Id
  reference_no: string
  journal_date: string
  memo: string
  source_type?: string | null
  source_module?: string | null
  source_id?: Id | null
  reversal_of_id?: Id | null
  status?: string
  journal_lines: JournalLine[]
  entry_date?: string
  date?: string
}

export interface LedgerRow extends JournalLine {
  journal_id?: Id
  reference_no?: string
  entry_date?: string
  date?: string
  source_module?: string
  source_type?: string
  account_name?: string
  category?: string
  balance?: Numeric
  journal_entries?: {
    id?: Id
    reference_no?: string
    journal_date?: string
    source_type?: string
    memo?: string
    reversal_of_id?: Id | null
  } | null
}

export interface AccountBalance extends JsonRecord {
  account_id?: number | string
  account_code: string
  account_name: string
  category: string
  debit_total: Numeric
  credit_total: Numeric
  balance: Numeric
  debit?: Numeric
  credit?: Numeric
  is_control?: boolean
  allow_manual_posting?: boolean
}

export interface CatalogApiCredential extends JsonRecord {
  id: Id
  public_id: Id
  key_prefix: string
  status: 'active' | 'revoked'
  last_used_at?: string | null
  created_at: string
  updated_at: string
  rotated_at: string
}

export interface CatalogApiCredentialResponse {
  credential: CatalogApiCredential | null
  endpoint: string
}

export interface CatalogApiKeyReceipt extends MutationReceipt {
  api_id: Id
  api_key: string
}

export interface EmployeePayload {
  employee_no?: string | null
  name: string
  nic?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  date_of_birth?: string | null
  epf_no?: string | null
  etf_ref?: string | null
  tax_no?: string | null
  joined_date: string
  left_date?: string | null
  job_role?: string | null
  department?: string | null
  employment_type?: string | null
  shift?: string | null
  pay_model: 'monthly' | 'daily' | 'hybrid' | 'piecework'
  pay_effective_from: string
  monthly_rate: number
  daily_rate: number
  ot_rate: number
  monthly_incentive: number
  daily_on_conversion: boolean
  standard_hours_per_day: number
  standard_days_per_month: number
  employee_epf_rate: number
  employer_epf_rate: number
  employer_etf_rate: number
  pay_notes?: string | null
  emergency_contact?: EmergencyContact | null
  payroll_defaults: EmployeePayrollDefaults
  bank_details?: JsonRecord | null
  status: 'active' | 'inactive'
}

export interface ReportPayload extends JsonRecord {
  generated_at?: string
  filters?: JsonRecord
  totals?: JsonRecord
  items?: JsonRecord[]
}
