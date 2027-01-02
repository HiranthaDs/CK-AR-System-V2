import { useDailyShortLeave } from '../components/ShortLeave'
import { WorkTimeTimeline, OTBreakdown, EarningsBreakdown, PayrollComposition, PaymentProgress, BalanceBar, isReconciled } from '../components/Metrics'
import { attendancePolling, useAttendanceRefresh } from '../lib/attendanceRefresh'
import { PayrollRun } from '../components/PayrollRun'
import { fetchStaffRows, nextEmployeeNumber, salaryMonthRange } from '../lib/staffRows'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  Controller,
  useFieldArray,
  useForm,
  type Resolver,
  type UseFieldArrayReturn,
  type UseFormReturn,
} from 'react-hook-form'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Banknote,
  BriefcaseBusiness,
  CalendarCheck,
  Clock3,
  Download,
  FileBarChart,
  ImagePlus,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  ReceiptText,
  RotateCcw,
  Settings2,
  Trash2,
  UserRound,
  Users,
  WalletCards,
} from 'lucide-react'
import { z } from 'zod/v3'
import { api, getActiveCompanyId } from '../lib/api'
import { useDebouncedSearch } from '../lib/useDebouncedSearch'
import { AttendanceWorkspace, FingerprintScanDetails, FingerprintPunchSuggestions, useAttendanceSettings, useAttendanceRules, type AttendancePrefill } from '../components/AttendanceWorkspace'
import { attendancePayrollTypes, attendanceRuleForDate, deductibleHours, calculateAttendance, payForHours, manualOtMinutes, previewOtPay, type OtPricing, formatFingerprintUid, localPunchTime, isFingerprintCheckoutWithinShift, shiftTimeline, shiftCalendarDate, lateAmount } from '../lib/attendance'
import { supabase } from '../lib/supabase'
import { dateForFiscalYear, monthForFiscalYear } from '../lib/fiscalYear'
import {
  localIsoDate,
  localIsoMonth,
  money,
  monthLabel,
  numberValue,
  quantity,
  shortDate,
  titleCase,
  formatDuration,
} from '../lib/format'
import { downloadPayrollExcel } from '../lib/payrollReportExport'
import { payrollWhatsAppMessage } from '../lib/payrollMessage'
import { normalizePayrollType, paysheetSummary, paysheetSummaryRows } from '../lib/paysheetSummary'
import { sharePayrollPaysheetPdf } from '../lib/payrollPaysheetPdf'
import { normalizeWhatsAppPhone } from '../lib/salesInvoice'
import type {
  AttendanceDay,
  AttendancePunchPair,
  NamedShiftTemplate,
  AttendanceSettings,
  VerifiedPayrollTotals,
  DailyWork,
  Employee,
  EmployeeCompensationHistory,
  FingerprintAssignment,
  FingerprintDeviceManagement,
  FingerprintSyncJob,
  FingerprintSyncSettings,
  MutationReceipt,
  OpenEarning,
  OvertimeRecord,
  Page,
  Payment,
  Payroll,
  PayrollLine,
  SalaryAdvance,
  ShiftSettings,
} from '../types/api'
import { useAppContext } from '../layout/AppShell'
import { useToast } from '../components/Toast'
import { ConfirmDialog, Dialog } from '../components/Dialog'
import { RemoteSelect } from '../components/RemoteSelect'
import { PopupSelect, type RemoveOption } from '../components/PopupSelect'
import { useSavedFieldOptions } from '../lib/fieldSuggestions'
import { SavedSuggestionInput } from '../components/SavedSuggestionInput'
import {
  EmployeeDailyLogDialog,
  EmployeeProfileDialog,
  SalaryAdvanceDialog,
  SalaryAdvancesList,
  ShiftSettingsPanel,
} from '../components/StaffWorkflow'
import { ActionMenu } from '../components/ActionMenu'
import { CasualWorkspace } from '../components/attendance/CasualWorkspace'
import { normalizeNic } from '../lib/casualWorkers'
import { AttendanceReview } from '../components/attendance/AttendanceReview'
import { DailyWorkList } from '../components/attendance/DailyWorkList'
import { calculatePayrollPreview, payrollWageBase, sumPayrollMoney, payrollEmployeeDisplay, seedPayrollForEmployee, refreshRateLines } from './employeesPayroll'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Pagination,
  SearchBox,
  SectionTitle,
  StatCard,
  TableWrap,
  Tabs,
  Textarea,
} from '../components/UI'

type StaffTab =
  | 'employees'
  | 'casual'
  | 'daily-work'
  | 'attendance'
  | 'overtime'
  | 'advances'
  | 'earnings'
  | 'payroll'
  | 'report'
  | 'shift-settings'
interface StaffPage<T> extends Page<T> {
  allRows: T[]
}

function staffPage<T>(rows: T[], allRows: T[], page: number): StaffPage<T> {
  const pages = Math.ceil(rows.length / pageSize)
  const safePage = Math.min(page, Math.max(1, pages))
  return {
    items: rows.slice((safePage - 1) * pageSize, safePage * pageSize),
    allRows,
    page: safePage,
    page_size: pageSize,
    total: rows.length,
    pages,
  }
}

function payrollStatus(row: Payroll) {
  return row.status === 'reversed' ? 'reversed' : row.payment_status ?? 'payable'
}

const pageSize = 30
const paymentMethods = ['cash', 'bank_transfer', 'cheque', 'salary_payable', 'other'] as const
const payrollSettlementMethods = ['cash', 'bank_transfer', 'cheque', 'other'] as const

const staffOptions = {
  job_role: [
    'Manager',
    'Supervisor',
    'Office assistant',
    'Accountant',
    'Machine operator',
    'Production worker',
    'Driver',
    'Storekeeper',
  ],
  department: [
    'Production',
    'Packing',
    'Quality Control',
    'Maintenance',
    'Stores',
    'Sales',
    'Accounts',
    'Administration',
    'Human Resources',
    'Transport',
  ],
  employment_type: ['Permanent', 'Contract', 'Temporary', 'Casual', 'Part time', 'Manpower'],
  shift: ['Day', 'Night', 'Rotating', 'Flexible'],
  bank_name: [
    'Bank of Ceylon',
    'Peoples Bank',
    'Commercial Bank',
    'Hatton National Bank',
    'Sampath Bank',
    'Seylan Bank',
    'National Savings Bank',
  ],
}
const lineTypes = {
  earning: ['monthly_salary', 'attendance_allowance', 'transport_allowance', 'meal_allowance', 'bonus', 'commission'],
  deduction: ['employee_epf', 'loan_repayment', 'tax', 'other_deduction'],
  contribution: ['employer_epf', 'employer_etf', 'insurance', 'other_contribution'],
}
const payrollAccounts = {
  earning: ['WAGES_EXPENSE'] as const,
  deduction: ['PAYROLL_DEDUCTIONS_PAYABLE'] as const,
  contribution: ['EMPLOYER_CONTRIBUTION_PAYABLE'] as const,
}

const employeeSchema = z
  .object({
    employee_no: z.string().max(40),
    name: z.string().min(1, 'Name is required.').max(160),
    nic: z.string().max(40),
    phone: z.string().max(40),
    email: z.string().email('Enter a valid email address.').max(254).or(z.literal('')),
    address: z.string().max(500),
    date_of_birth: z.string(),
    epf_no: z.string().max(60),
    etf_ref: z.string().max(60),
    joined_date: z.string().min(1, 'Joined date is required.'),
    left_date: z.string(),
    job_role: z.string().max(100),
    department: z.string().max(100),
    employment_type: z.string().max(60),
    shift: z.string().max(60),
    pay_model: z.enum(['monthly', 'daily', 'hybrid', 'piecework']),
    monthly_rate: z.coerce.number().min(0),
    daily_rate: z.coerce.number().min(0),
    ot_rate: z.coerce.number().min(0),
    monthly_incentive: z.coerce.number().min(0),
    pay_effective_from: z.string().optional(),
    employee_epf_rate: z.coerce.number().min(0).max(100).optional(),
    employer_epf_rate: z.coerce.number().min(0).max(100).optional(),
    employer_etf_rate: z.coerce.number().min(0).max(100).optional(),
    tax_no: z.string().max(80),
    profile_picture_path: z.string().max(500),
    education_qualifications: z.string().max(4000),
    other_qualifications: z.string().max(4000),
    profile_notes: z.string().max(4000),
    daily_on_conversion: z.boolean(),
    bank_name: z.string().max(100),
    bank_branch: z.string().max(100),
    bank_account_name: z.string().max(160),
    bank_account_number: z.string().max(80),
    status: z.enum(['active', 'inactive']),
  })
  .superRefine((value, context) => {
    if (value.date_of_birth && value.date_of_birth >= value.joined_date)
      context.addIssue({
        code: 'custom',
        path: ['date_of_birth'],
        message: 'Date of birth must be before the joined date.',
      })
    if (value.left_date && value.left_date < value.joined_date)
      context.addIssue({
        code: 'custom',
        path: ['left_date'],
        message: 'Left date cannot be before joined date.',
      })
    if ((value.pay_model === 'monthly' || value.pay_model === 'hybrid') && value.monthly_rate <= 0)
      context.addIssue({
        code: 'custom',
        path: ['monthly_rate'],
        message: 'A monthly rate is required for this pay model.',
      })
    if ((value.pay_model === 'daily' || value.pay_model === 'hybrid') && value.daily_rate <= 0)
      context.addIssue({
        code: 'custom',
        path: ['daily_rate'],
        message: 'A daily rate is required for this pay model.',
      })
  })

const dailyWorkSchema = z
  .object({
    employee_id: z.string().uuid('Select an employee.'),
    work_date: z.string().min(1, 'Select a work date.'),
    is_absent: z.boolean(),
    attendance_choice: z.enum(['present', 'absent', 'no_pay']).optional(),
    absence_notice: z.boolean().optional(),
    scheduled_shift: z.enum(['day', 'night']).optional(),
    punch_ids: z.array(z.string().uuid()).length(2).optional(),
    attendance_reason: z.string().max(500).optional(),
    in_time: z.string(),
    out_time: z.string(),
    target_hours: z.coerce.number().min(0).max(8, 'Daily Target is limited to 8 hours.'),
    target_percent: z.coerce.number().min(0, 'Target % cannot be below 0.').max(100, 'Target % cannot exceed 100.'),
    activity: z.string().max(2000),
    notes: z.string().max(2000),
  })
  .superRefine((value, context) => {
    if (value.attendance_choice === 'absent' && value.absence_notice === undefined)
      context.addIssue({ code: 'custom', path: ['absence_notice'], message: 'Select Yes or No.' })
    if (!value.is_absent && !value.in_time)
      context.addIssue({ code: 'custom', path: ['in_time'], message: 'Enter the arrival time.' })
    if (!value.is_absent && !value.out_time)
      context.addIssue({ code: 'custom', path: ['out_time'], message: 'Enter the departure time.' })
    if (!value.is_absent && value.in_time && value.in_time === value.out_time)
      context.addIssue({ code: 'custom', path: ['out_time'], message: 'In and out times must be different.' })
    if (!value.is_absent && !value.attendance_choice && value.target_hours <= 0)
      context.addIssue({
        code: 'custom',
        path: ['target_hours'],
        message: 'Target Hours must be greater than 0.',
      })
  })

const overtimeSchema = z.object({
  employee_id: z.string().uuid('Select an employee.'),
  work_date: z.string().min(1, 'Select an OT date.'),
  hours: z.coerce
    .number()
    .positive('OT hours must be greater than 0.')
    .max(24, 'OT hours cannot exceed 24 for one record.'),
  target_hours: z.coerce
    .number()
    .min(0, 'OT Target Hours cannot be below 0.')
    .max(24, 'OT Target Hours cannot exceed 24.'),
  notes: z.string().max(1000),
})

const payrollLineSchema = z.object({
  type: z.string().min(1, 'Type is required.').max(160),
  description: z.string().max(300),
  quantity: z.coerce.number().min(0),
  rate: z.coerce.number().min(0),
  amount: z.coerce.number().positive('Amount must be positive.'),
  account_code: z.string().max(40),
})

const payrollSchema = z
  .object({
    payroll_date: z.string().min(1),
    salary_month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Select a salary month.'),
    employee_id: z.string().uuid('Select an employee.'),
    status: z.enum(['payable', 'paid']),
    payment_method: z.enum(paymentMethods),
    earnings: z.array(payrollLineSchema).max(200),
    deductions: z
      .array(
        payrollLineSchema.pick({
          type: true,
          description: true,
          amount: true,
          account_code: true,
        }),
      )
      .max(200),
    employer_contributions: z
      .array(
        payrollLineSchema.pick({
          type: true,
          description: true,
          amount: true,
          account_code: true,
        }),
      )
      .max(100),
    claim_ids: z.array(z.string()),
    overtime_ids: z.array(z.string()),
    daily_target_ids: z.array(z.string()),
  })
  .superRefine((value, context) => {
    if (
      !value.earnings.length &&
      !value.claim_ids.length &&
      !value.overtime_ids.length &&
      !value.daily_target_ids.length
    )
      context.addIssue({
        code: 'custom',
        path: ['earnings'],
        message: 'Add an earning, select a Daily Target, recorded work, or overtime.',
      })
  })

const paymentSchema = z.object({
  payment_date: z.string().min(1),
  amount: z.coerce.number().positive('Amount must be positive.'),
  method: z.enum(payrollSettlementMethods),
  notes: z.string().max(1000),
})

type EmployeeValues = z.infer<typeof employeeSchema>
type DailyWorkValues = z.infer<typeof dailyWorkSchema>
type DailyWorkPayload = Omit<DailyWorkValues, 'in_time' | 'out_time'> & {
  in_time?: string | undefined
  out_time?: string | undefined
  day_type?: DailyWork['day_type']
  covering_type?: DailyWork['covering_type']
  leave_date?: string | undefined
  production_total?: number
  production_cover?: number
  extra_allowance?: number | undefined
  allowance_items?: DailyWork['allowance_items']
  allowance_note?: string | undefined
  manual_ot_minutes?: number | undefined
}
type OvertimeValues = z.infer<typeof overtimeSchema> & {
  daily_work_id?: string
  manual_ot_minutes?: number
  previous_manual_minutes?: number
  adjustment_reason?: string
}
type SalaryAdvanceValues = {
  employee_id: string
  advance_date: string
  amount: number
  notes: string
}
type ShiftSettingsValues = {
  ot_holidays: string[]
  weekday_cover_hours: number
  saturday_cover_hours: number
  saturday_end: string
  day_start: string
  day_end: string
  night_start: string
  night_end: string
}
type PayrollValues = z.infer<typeof payrollSchema>
type PayrollPaymentValues = z.infer<typeof paymentSchema>

function employeePayload(values: EmployeeValues) {
  const bankDetails = {
    bank_name: values.bank_name.trim(),
    branch: values.bank_branch.trim(),
    account_name: values.bank_account_name.trim(),
    account_number: values.bank_account_number.trim(),
  }
  const hasBank = Object.values(bankDetails).some(Boolean)
  return {
    employee_no: values.employee_no || undefined,
    name: values.name,
    nic: values.nic || undefined,
    phone: values.phone || undefined,
    email: values.email || undefined,
    address: values.address || undefined,
    date_of_birth: values.date_of_birth || undefined,
    epf_no: values.epf_no || undefined,
    etf_ref: values.etf_ref || undefined,
    joined_date: values.joined_date,
    left_date: values.left_date || (values.status === 'inactive' ? localIsoDate() : undefined),
    job_role: values.job_role || undefined,
    department: values.department || undefined,
    employment_type: values.employment_type || undefined,
    shift: values.shift || undefined,
    pay_model: values.pay_model,
    monthly_rate: values.monthly_rate || undefined,
    daily_rate: values.daily_rate || undefined,
    ot_rate: values.ot_rate,
    monthly_incentive: values.monthly_incentive || 0,
    pay_effective_from: values.pay_effective_from || undefined,
    employee_epf_rate: values.employee_epf_rate,
    employer_epf_rate: values.employer_epf_rate,
    employer_etf_rate: values.employer_etf_rate,
    tax_no: values.tax_no || undefined,
    profile_picture_path: values.profile_picture_path || undefined,
    education_qualifications: values.education_qualifications || undefined,
    other_qualifications: values.other_qualifications || undefined,
    profile_notes: values.profile_notes || undefined,
    daily_on_conversion: values.daily_on_conversion,
    bank_details: hasBank ? bankDetails : undefined,
    status: values.status,
  }
}

function statusTone(status: string | null | undefined) {
  if (status === 'active' || status === 'posted' || status === 'paid') return 'success' as const
  if (status === 'partial' || status === 'payable') return 'warning' as const
  if (status === 'reversed' || status === 'inactive') return 'danger' as const
  return 'neutral' as const
}

function refreshEmployeeTerms(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: ['employees'] }),
    client.invalidateQueries({ queryKey: ['employee'] }),
    client.invalidateQueries({ queryKey: ['employee-compensation'] }),
    client.invalidateQueries({ queryKey: ['daily-work-ot-rate'] }),
    client.invalidateQueries({ queryKey: ['lookup'], predicate: query => String(query.queryKey[1]).endsWith('-employee') }),
  ])
}

export function EmployeesPage() {
  const { year, me } = useAppContext()
  const admin = me.permission_codes.includes('system.admin')
  const canWriteWork = admin || me.permission_codes.includes('employees.write')
  const canWritePayroll = admin || me.permission_codes.includes('payroll.write')
  const canManageEmployees = admin || me.permission_codes.includes('employees.manage') || (canWriteWork && !(me.role_codes ?? []).some(role => role === 'supervisor' || role === 'data_entry'))
  const attendanceSupervisor = admin || me.permission_codes.includes('attendance.supervise')
  const canViewOtPay = attendanceSupervisor || me.permission_codes.includes('payroll.read') || me.permission_codes.includes('employees.manage')
  const attendanceAccess = canWriteWork || attendanceSupervisor || me.permission_codes.includes('payroll.read')
  const canReadEmployees = canWriteWork || me.permission_codes.includes('employees.read')
  const attendanceSettings = useAttendanceSettings(me.active_company_id, attendanceAccess || canReadEmployees)
  const toast = useToast()
  const queryClient = useQueryClient()
  const [tab, setTab] = useState<StaffTab>('employees')
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const searchTerm = useDebouncedSearch(search)
  const [employeeStatus, setEmployeeStatus] = useState('active')
  const [employeeShift, setEmployeeShift] = useState('')
  const [employeePayModel, setEmployeePayModel] = useState('')
  const [payrollMonthSelection, setPayrollMonthSelection] = useState(() => localIsoMonth())
  const [paymentStatus, setPaymentStatus] = useState('')
  const [payrollPayModel, setPayrollPayModel] = useState('')
  const [casualNic, setCasualNic] = useState('')
  const [payrollPrefill, setPayrollPrefill] = useState<{ employee: Employee; month: string } | null>(null)
  const [employeeOpen, setEmployeeOpen] = useState(false)
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null)
  const [deleteEmployee, setDeleteEmployee] = useState<Employee | null>(null)
  const [reactivatingEmployee, setReactivatingEmployee] = useState(false)
  const [workOpen, setWorkOpen] = useState(false)
  const [editingWork, setEditingWork] = useState<DailyWork | null>(null)
  const [workPrefill, setWorkPrefill] = useState<AttendancePrefill | undefined>()
  const [attendanceRecord, setAttendanceRecord] = useState<AttendanceDay | null>(null)
  const [reverseWork, setReverseWork] = useState<DailyWork | null>(null)
  const [overtimeOpen, setOvertimeOpen] = useState(false)
  const [overtimeEmployee, setOvertimeEmployee] = useState<Employee | null>(null)
  const [overtimePrefillEmployee, setOvertimePrefillEmployee] = useState<Employee | null>(null)
  const [editingOvertime, setEditingOvertime] = useState<OvertimeRecord | null>(null)
  const [reverseOvertime, setReverseOvertime] = useState<OvertimeRecord | null>(null)
  const [dailyLogEmployee, setDailyLogEmployee] = useState<Employee | null>(null)
  const [employeeProfile, setEmployeeProfile] = useState<Employee | null>(null)
  const [profileScope,setProfileScope]=useState(me.active_company_id)
  function viewEmployeeProfile(row:Employee){
    setProfileScope(me.active_company_id)
    setEmployeeProfile(row)
  }
  const [advanceOpen, setAdvanceOpen] = useState(false)
  const [advanceAmount, setAdvanceAmount] = useState<number | undefined>()
  const [advanceDate, setAdvanceDate] = useState<string | undefined>()
  const [advancePrefillEmployee, setAdvancePrefillEmployee] = useState<Employee | null>(null)
  const [reverseAdvance, setReverseAdvance] = useState<SalaryAdvance | null>(null)
  const [runOpen, setRunOpen] = useState(false)
  const [payrollOpen, setPayrollOpen] = useState(false)
  const [editingPayroll, setEditingPayroll] = useState<Payroll | null>(null)
  const [paymentPayroll, setPaymentPayroll] = useState<Payroll | null>(null)
  const [reversePayroll, setReversePayroll] = useState<Payroll | null>(null)
  const [reversePayment, setReversePayment] = useState<{
    payroll: Payroll
    payment: Payment
  } | null>(null)
  const [profilePayroll, setProfilePayroll] = useState<Payroll | null>(null)
  const [postPayroll, setPostPayroll] = useState<Payroll | null>(null)
  const [postPayrollStep, setPostPayrollStep] = useState<'payment' | 'delivery'>('payment')
  const [reportMonthSelection, setReportMonthSelection] = useState(() => localIsoMonth())
  const reportMonth = monthForFiscalYear(year, reportMonthSelection)
  const [exportingPayroll, setExportingPayroll] = useState(false)

  const period = { from_date: `${year}-01-01`, to_date: `${year}-12-31` }
  const employeesQuery = useQuery({
    queryKey: ['employees', me.active_company_id, 'directory'],
    queryFn: ({ signal }) => fetchStaffRows<Employee>('/employees', { descending: false }, signal),
    select: (allRows) => {
      const term = search.trim().toLowerCase()
      const rows = allRows.filter((row) =>
        (!employeeStatus || row.status === employeeStatus) &&
        (!employeeShift || row.shift === employeeShift) &&
        (!employeePayModel || row.pay_model === employeePayModel) &&
        [row.name, row.employee_no, row.nic].some((value) => value?.toLowerCase().includes(term)),
      )
      return staffPage(rows, allRows, page)
    },
    enabled: tab === 'employees' || employeeOpen,
  })
  const today = localIsoDate()
  const presentToday = useQuery({
    queryKey: ['attendance-days', me.active_company_id, today, 'staff-summary'],
    queryFn: ({ signal }) => fetchStaffRows<AttendanceDay>('/attendance/days', {
      from_date: today, to_date: today,
    }, signal),
    enabled: tab === 'employees' && attendanceAccess && attendanceSettings.isSuccess,
    select: (rows) => new Set(rows.filter((row) => row.outcome === 'present').map((row) => row.employee_id)).size,
  })
  const fingerprintSettings = useQuery({
    queryKey: ['fingerprint-settings', me.active_company_id],
    queryFn: ({ signal }) => api.list<FingerprintSyncSettings>('/attendance/fingerprint/settings', { page_size: 1 }, signal),
    select: (result) => result.items[0],
    enabled: tab === 'employees' && canReadEmployees && attendanceSettings.isSuccess,
  })
  const pageEmployees = employeesQuery.data?.items.map((employee) => employee.id).join(',')
  const fingerprintDevice = fingerprintSettings.data?.device_id
  const fingerprintPoll = useAttendanceRefresh(me.active_company_id, tab === 'employees' && !!fingerprintDevice)
  const fingerprintJobs = useQuery({
    queryKey: ['fingerprint-jobs', me.active_company_id, fingerprintDevice, pageEmployees],
    queryFn: ({ signal }) => api.list<FingerprintSyncJob>('/attendance/fingerprint/jobs', {
      device_id: fingerprintDevice, employee_ids: pageEmployees, page_size: 100,
    }, signal),
    enabled: tab === 'employees' && !!fingerprintDevice && !!pageEmployees,
    ...attendancePolling(fingerprintPoll),
    refetchInterval: query => {
      if (!fingerprintPoll) return false
      const syncing = query.state.data?.items.some(job => ['queued', 'checking', 'creating'].includes(job.status))
      return syncing ? fingerprintPoll : 60000
    },
  })
  const fingerprintAssignments = useQuery({
    queryKey: ['attendance-assignments', me.active_company_id, fingerprintDevice, pageEmployees],
    queryFn: ({ signal }) => api.list<FingerprintAssignment>('/attendance/assignments', {
      device_id: fingerprintDevice, employee_ids: pageEmployees, active: true, page_size: 100,
    }, signal),
    enabled: tab === 'employees' && attendanceAccess && !!fingerprintDevice && !!pageEmployees,
    ...attendancePolling(fingerprintPoll, 60000),
  })
  const fingerprintManagement = useQuery({
    queryKey: ['fingerprint-device-management', me.active_company_id],
    queryFn: ({ signal }) => api.get<FingerprintDeviceManagement>('/attendance/device-management', undefined, signal),
    enabled: tab === 'employees' && !!me.is_super_admin && !!fingerprintDevice,
    ...attendancePolling(fingerprintPoll, 120000),
  })
  const syncFingerprint = useMutation({
    mutationFn: (employee: Employee) => api.post('/attendance/fingerprint/jobs', { employee_id: employee.id }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['fingerprint-jobs', me.active_company_id] })
      toast.success('Employee queued for fingerprint sync')
    },
    onError: (error) => toast.error('Fingerprint sync could not be started', error instanceof Error ? error.message : 'Try again.'),
  })
  const dailyWorkQuery = useQuery({
    queryKey: ['daily-work', me.active_company_id, year, page],
    queryFn: ({ signal }) => api.list<DailyWork>('/daily-work', { ...period, page, page_size: pageSize }, signal),
    enabled: tab === 'daily-work',
  })
  const overtimeQuery = useQuery({
    queryKey: ['overtime', me.active_company_id, year, page],
    queryFn: ({ signal }) =>
      api.list<OvertimeRecord>('/overtime', { ...period, page, page_size: pageSize, descending: true }, signal),
    enabled: tab === 'overtime',
  })
  const advancesQuery = useQuery({
    queryKey: ['salary-advances', me.active_company_id, year, page, searchTerm],
    queryFn: ({ signal }) =>
      api.list<SalaryAdvance>(
        '/salary-advances',
        { ...period, page, page_size: pageSize, q: searchTerm, descending: true },
        signal,
      ),
    enabled: tab === 'advances',
  })
  const shiftSettingsQuery = useQuery({
    queryKey: ['shift-settings'],
    queryFn: ({ signal }) => api.list<ShiftSettings>('/shift-settings', { page: 1, page_size: 1 }, signal),
    enabled: tab === 'shift-settings',
  })
  const earningsQuery = useQuery({
    queryKey: ['open-earnings', me.active_company_id, year, page, searchTerm],
    queryFn: ({ signal }) =>
      api.list<OpenEarning>('/open-earnings', { ...period, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'earnings',
  })
  const payrollMonth = payrollMonthSelection ? monthForFiscalYear(year, payrollMonthSelection) : ''
  const selectedSalaryMonth = tab === 'employees' ? monthForFiscalYear(year, localIsoMonth()) : payrollMonth
  const payrollQuery = useQuery({
    queryKey: ['payroll', me.active_company_id, year, selectedSalaryMonth, tab === 'employees' ? 'summary' : 'workspace'],
    queryFn: ({ signal }) => fetchStaffRows<Payroll>('/payroll', {
      ...(selectedSalaryMonth ? { salary_month: selectedSalaryMonth } : { salary_year: year }),
      fields: tab === 'employees' ? 'summary' : undefined,
    }, signal),
    select: (allRows) => {
      const selectedMonth = tab === 'employees' ? monthForFiscalYear(year, localIsoMonth()) : payrollMonth
      const monthRows = allRows.filter((row) => !selectedMonth || row.salary_month === selectedMonth)
      const term = search.trim().toLowerCase()
      const rows = monthRows.filter((row) =>
        (!paymentStatus || payrollStatus(row) === paymentStatus) &&
        (!payrollPayModel || row.employee?.pay_model === payrollPayModel) &&
        [row.reference_no, payrollEmployeeDisplay(row), row.employee?.employee_no, row.employee_no]
          .some((value) => value?.toLowerCase().includes(term)),
      )
      return staffPage(rows, monthRows, page)
    },
    enabled: tab === 'payroll' || (tab === 'employees' && (admin || me.permission_codes.includes('payroll.read'))),
  })
  const reportQuery = useQuery({
    queryKey: ['report', 'payroll', me.active_company_id, reportMonth, 'workspace'],
    queryFn: async ({ signal }) => {
      // Keep the on-screen report aligned with the exported report: only current, posted
      // payroll for the exact selected salary month is allowed into this view.
      const allRows: Payroll[] = []
      for (let apiPage = 1; ; apiPage += 1) {
        const result = await api.list<Payroll>(
          '/reports/payroll',
          {
            salary_month: reportMonth,
            status: 'posted',
            page: apiPage,
            page_size: 100,
            descending: false,
          },
          signal,
        )

        allRows.push(...result.items)
        if (apiPage >= Math.max(1, result.pages || 1)) break
      }

      return allRows.filter((row) => row.salary_month === reportMonth && row.status !== 'reversed')
    },
    select: (exactRows) => {
      const term = search.trim().toLowerCase()
      const filtered = exactRows.filter((row) => [row.reference_no, payrollEmployeeDisplay(row), row.employee?.employee_no]
        .some(value => value?.toLowerCase().includes(term)))
      return staffPage(filtered, exactRows, page)
    },
    enabled: tab === 'report' && Boolean(reportMonth),
  })

  const exportMonthlyPayroll = async () => {
    setExportingPayroll(true)
    try {
      const payrolls: Payroll[] = []
      let exportPage = 1
      let pages = 1
      do {
        const result = await api.list<Payroll>('/reports/payroll', {
          salary_month: reportMonth,
          status: 'posted',
          page: exportPage,
          page_size: 100,
          descending: false,
        })
        payrolls.push(...result.items.filter((row) => row.salary_month === reportMonth && row.status !== 'reversed'))
        pages = result.pages
        exportPage += 1
      } while (exportPage <= pages)
      if (!payrolls.length) {
        toast.error('Nothing to export', `No posted payroll exists for ${monthLabel(reportMonth)}.`)
        return
      }
      await downloadPayrollExcel(payrolls, reportMonth)
      toast.success(
        'Monthly payroll downloaded',
        `${payrolls.length} posted employee payroll record${payrolls.length === 1 ? '' : 's'} included.`,
      )
    } catch (error) {
      toast.error('Payroll export failed', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setExportingPayroll(false)
    }
  }

  const invalidate = async () => {
    await Promise.all([
      refreshEmployeeTerms(queryClient),
      queryClient.invalidateQueries({ queryKey: ['employee-360'] }),
      queryClient.invalidateQueries({ queryKey: ['employee-period'] }),
      queryClient.invalidateQueries({ queryKey: ['field-suggestions'] }),
      queryClient.invalidateQueries({ queryKey: ['daily-work'] }),
      queryClient.invalidateQueries({ queryKey: ['casual-wages'] }),
      queryClient.invalidateQueries({ queryKey: ['attendance-days'] }),
      queryClient.invalidateQueries({ queryKey: ['attendance-history'] }),
      queryClient.invalidateQueries({ queryKey: ['attendance-punch-pairs'] }),
      queryClient.invalidateQueries({ queryKey: ['fingerprint-jobs'] }),
      queryClient.invalidateQueries({ queryKey: ['fingerprint-device-management'] }),
      queryClient.invalidateQueries({ queryKey: ['employee-daily-log'] }),
      queryClient.invalidateQueries({ queryKey: ['employee-paysheet'] }),
      queryClient.invalidateQueries({ queryKey: ['daily-target'] }),
      queryClient.invalidateQueries({ queryKey: ['overtime'] }),
      queryClient.invalidateQueries({ queryKey: ['salary-advances'] }),
      queryClient.invalidateQueries({ queryKey: ['shift-settings'] }),
      queryClient.invalidateQueries({ queryKey: ['open-earnings'] }),
      queryClient.invalidateQueries({ queryKey: ['payroll'] }),
      queryClient.invalidateQueries({ queryKey: ['payroll-outstanding'] }),
      queryClient.invalidateQueries({ queryKey: ['report', 'payroll'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
    ])
  }

  const employeeMutation = useMutation({
    mutationFn: ({ id, values }: { id?: string | undefined; values: EmployeeValues }) => {
      const body = employeePayload(values)
      return id
        ? api.patch<MutationReceipt, typeof body>(`/employees/${id}`, body)
        : api.post<MutationReceipt, typeof body>('/employees', body)
    },
    onSuccess: async (_result, { values }) => {
      const reactivated = editingEmployee?.status === 'inactive' && values.status === 'active'
      if (reactivated) setEmployeeStatus('active')
      setEmployeeOpen(false)
      setCasualNic('')
      setEditingEmployee(null)
      setReactivatingEmployee(false)
      await invalidate()
      toast.success(reactivated ? 'Employee reactivated' : 'Employee saved',
        fingerprintDevice && (reactivated || values.status === 'inactive')
          ? 'Review the linked fingerprint UID on the machine.' : 'The staff master is current.')
    },
    onError: (error) => toast.error('Employee was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const employeeDeleteMutation = useMutation({
    mutationFn: (employee: Employee) => api.delete<MutationReceipt>(`/employees/${employee.id}`),
    onSuccess: async () => {
      setDeleteEmployee(null)
      setEmployeeStatus('active')
      setPage(1)
      await invalidate()
      toast.success('Employee archived', fingerprintDevice ? 'Disable or remove the linked UID at the machine and refresh device inventory.' : 'Historical attendance and payroll records are retained.')
    },
    onError: (error) =>
      toast.error('Employee could not be archived', error instanceof Error ? error.message : 'Try again.'),
  })
  const workMutation = useMutation({
    mutationFn: ({ id, body }: { id?: string | undefined; body: DailyWorkPayload }) =>
      id
        ? api.patch<MutationReceipt, DailyWorkPayload>(`/daily-work/${id}`, body)
        : api.post<MutationReceipt, DailyWorkPayload>('/daily-work', body),
    onSuccess: async () => {
      setWorkOpen(false)
      setEditingWork(null)
      setWorkPrefill(undefined)
      setAttendanceRecord(null)
      await invalidate()
      toast.success('Daily Work saved')
    },
    onError: (error) =>
      toast.error('Daily Work was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const reverseWorkMutation = useMutation({
    mutationFn: (work: DailyWork) =>
      api.delete<MutationReceipt, { reason: string }>(`/daily-work/${work.id}`, {
        reason: 'Reversed from staff workspace',
      }),
    onSuccess: async () => {
      setReverseWork(null)
      await invalidate()
      toast.success('Daily Target reversed')
    },
    onError: (error) =>
      toast.error('Daily Target could not be reversed', error instanceof Error ? error.message : 'Try again.'),
  })
  const overtimeMutation = useMutation({
    mutationFn: ({ id, values }: { id?: string | undefined; values: OvertimeValues }) =>
      id
        ? api.patch<MutationReceipt, OvertimeValues>(`/overtime/${id}`, values)
        : api.post<MutationReceipt, OvertimeValues>('/overtime', values),
    onSuccess: async () => {
      setOvertimeOpen(false)
      setEditingOvertime(null)
      await invalidate()
      toast.success('Overtime saved', 'The OT entry is ready for the employee payroll month.')
    },
    onError: (error) => toast.error('Overtime was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const reverseOvertimeMutation = useMutation({
    mutationFn: (record: OvertimeRecord) =>
      api.delete<MutationReceipt, { reason: string }>(`/overtime/${record.id}`, {
        reason: 'Reversed from overtime workspace',
      }),
    onSuccess: async () => {
      setReverseOvertime(null)
      await invalidate()
      toast.success('Overtime reversed')
    },
    onError: (error) =>
      toast.error('Overtime could not be reversed', error instanceof Error ? error.message : 'Try again.'),
  })
  const salaryAdvanceMutation = useMutation({
    mutationFn: (body: SalaryAdvanceValues) => api.post<MutationReceipt, SalaryAdvanceValues>('/salary-advances', body),
    onSuccess: async () => {
      setAdvanceOpen(false)
      setAdvancePrefillEmployee(null)
      setAdvanceDate(undefined)
      setAdvanceAmount(undefined)
      await invalidate()
      toast.success(
        'Salary advance recorded',
        'It will be deducted automatically from payroll for this date’s salary month.',
      )
    },
    onError: (error) =>
      toast.error('Salary advance was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const reverseAdvanceMutation = useMutation({
    mutationFn: (advance: SalaryAdvance) =>
      api.delete<MutationReceipt, { reason: string }>(`/salary-advances/${advance.id}`, {
        reason: 'Reversed from salary advance workspace',
      }),
    onSuccess: async () => {
      setReverseAdvance(null)
      await invalidate()
      toast.success('Salary advance reversed')
    },
    onError: (error) =>
      toast.error('Salary advance could not be reversed', error instanceof Error ? error.message : 'Try again.'),
  })
  const shiftSettingsMutation = useMutation({
    mutationFn: (body: ShiftSettingsValues) => api.post<MutationReceipt, ShiftSettingsValues>('/shift-settings', body),
    onSuccess: async () => {
      await invalidate()
      toast.success('Shift & OT Settings saved', 'New attendance and OT calculations now use these times.')
    },
    onError: (error) =>
      toast.error('Shift settings were not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const payrollMutation = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id?: string | undefined
      body: Omit<PayrollValues, 'claim_ids'> & {
        expected_totals?: VerifiedPayrollTotals
        daily_work_ids: string[]
        conversion_worker_ids: string[]
        manual_piecework_ids: string[]
      }
    }) =>
      id
        ? api.patch<MutationReceipt, typeof body>(`/payroll/${id}`, body)
        : api.post<MutationReceipt, typeof body>('/payroll', body),
    onSuccess: async (receipt) => {
      setPayrollOpen(false)
      setPayrollPrefill(null)
      setEditingPayroll(null)
      await invalidate()
      toast.success('Payroll posted', 'Earnings, deductions, contributions, and claims were posted atomically.')
      if (!receipt.id) return
      try {
        const saved = await api.get<Payroll>(`/payroll/${receipt.id}`)
        setPostPayroll(saved)
        setPostPayrollStep(numberValue(saved.balance_due) > 0 ? 'payment' : 'delivery')
      } catch (error) {
        toast.error(
          'Payroll saved, but the next-step prompt could not load',
          error instanceof Error ? error.message : 'Open the posted payroll to continue.',
        )
      }
    },
    onError: (error) => toast.error('Payroll was not posted', error instanceof Error ? error.message : 'Try again.'),
  })
  const payrollPaymentMutation = useMutation({
    mutationFn: ({ payrollId, body }: { payrollId: string; body: PayrollPaymentValues }) =>
      api.post<MutationReceipt, PayrollPaymentValues>(`/payroll/${payrollId}/payments`, body),
    onSuccess: async (_receipt, variables) => {
      setPaymentPayroll(null)
      await invalidate()
      toast.success('Payroll payment posted')
      if (!postPayroll || postPayroll.id !== variables.payrollId) return
      try {
        const saved = await api.get<Payroll>(`/payroll/${variables.payrollId}`)
        setPostPayroll(saved)
        setPostPayrollStep('delivery')
      } catch {
        setPostPayrollStep('delivery')
      }
    },
    onError: (error) => toast.error('Payment was not posted', error instanceof Error ? error.message : 'Try again.'),
  })
  const reversePayrollMutation = useMutation({
    mutationFn: (payroll: Payroll) =>
      api.delete<MutationReceipt, { reason: string }>(`/payroll/${payroll.id}`, {
        reason: 'Reversed from payroll workspace',
      }),
    onSuccess: async () => {
      setReversePayroll(null)
      await invalidate()
      toast.success('Payroll reversed')
    },
    onError: (error) =>
      toast.error('Payroll could not be reversed', error instanceof Error ? error.message : 'Try again.'),
  })
  const reversePaymentMutation = useMutation({
    mutationFn: ({ payroll, payment }: { payroll: Payroll; payment: Payment }) =>
      api.delete<MutationReceipt, { reason: string }>(`/payroll/${payroll.id}/payments/${payment.id}`, {
        reason: 'Payroll payment reversed from staff workspace',
      }),
    onSuccess: async () => {
      setReversePayment(null)
      setPaymentPayroll(null)
      await invalidate()
      toast.success('Payroll payment reversed')
    },
    onError: (error) =>
      toast.error('Payment could not be reversed', error instanceof Error ? error.message : 'Try again.'),
  })

  const changeTab = (value: StaffTab) => {
    setTab(value)
    setPage(1)
    setSearch('')
  }
  function openAttendanceWork(prefill?: AttendancePrefill) {
    setEditingWork(null)
    setAttendanceRecord(null)
    setWorkPrefill(prefill)
    setWorkOpen(true)
  }

  async function editAttendanceDay(day: AttendanceDay) {
    try {
      const page = await api.list<DailyWork>('/daily-work', {
        employee_id: day.employee_id, from_date: day.work_date, to_date: day.work_date, page_size: 100,
      })
      const work = page.items.find((row) => row.id === day.daily_work_id)
      if (!work) throw new Error('This Daily Work revision is unavailable.')
      setEditingWork(work)
      setAttendanceRecord(day)
      setWorkPrefill(undefined)
      setWorkOpen(true)
    } catch (error) {
      toast.error('Daily Work could not be opened', error instanceof Error ? error.message : 'Try again.')
    }
  }

  const workTabs = [
    { value: 'daily-work' as const, label: 'Daily Work', icon: CalendarCheck },
    { value: 'overtime' as const, label: 'OT hours', icon: Clock3 },
    { value: 'earnings' as const, label: 'Open earnings', icon: BriefcaseBusiness },
  ]
  const workActive = workTabs.some((item) => item.value === tab)
  const tabItems = [
    { value: 'employees' as const, label: 'Employees', icon: Users },
    ...(canReadEmployees && (admin || me.permission_codes.includes('payroll.read')) ? [{ value: 'casual' as const, label: 'Casual & Manpower', icon: BriefcaseBusiness }] : []),
    ...(attendanceAccess ? [{ value: 'attendance' as const, label: 'Attendance', icon: CalendarCheck }] : []),
    { value: 'daily-work' as const, label: 'Work & OT', icon: Clock3 },
    ...(canWritePayroll || me.permission_codes.includes('payroll.read') ? [
      { value: 'advances' as const, label: 'Advances', icon: WalletCards },
      { value: 'payroll' as const, label: 'Payroll', icon: ReceiptText },
      { value: 'report' as const, label: 'Reports', icon: FileBarChart },
    ] : []),
    ...(canManageEmployees ? [{ value: 'shift-settings' as const, label: 'Settings', icon: Settings2 }] : []),
  ]

  const directory = employeesQuery.data?.allRows
  const monthlyPayroll = payrollQuery.data?.allRows.filter((row) => row.status !== 'reversed')
  const canReadPayroll = admin || me.permission_codes.includes('payroll.read')
  const summaryMonth = monthLabel(monthForFiscalYear(year, localIsoMonth()))

  return (
    <div className="page-stack staff-workspace">
      <PageHeader
        title="Staff & payroll"
        description="Manage employees, attendance, earnings and salary payments."
      />
      <Tabs<StaffTab> value={workActive ? 'daily-work' : tab} onChange={changeTab} ariaLabel="Staff and payroll sections" items={tabItems} />
      {workActive && (
        <div className="staff-subtabs">
          <Tabs<StaffTab> value={tab} onChange={changeTab} ariaLabel="Work and overtime sections" items={workTabs} />
        </div>
      )}
      {tab === 'employees' && (
        <div className="staff-summary">
          <StatCard label="Total staff" value={directory?.length ?? '—'} icon={Users}
            hint={directory ? `${directory.filter((row) => row.status === 'active').length} active · ${directory.filter((row) => row.status === 'inactive').length} inactive` : undefined} />
          {attendanceAccess && <StatCard label="Present today" value={presentToday.data ?? '—'} icon={CalendarCheck} tone="green" />}
          {canReadPayroll && <>
            <StatCard label="Net payroll" value={monthlyPayroll ? money(monthlyPayroll.reduce((sum, row) => sum + numberValue(row.net_pay), 0)) : '—'} hint={summaryMonth} icon={WalletCards} tone="purple" />
            <StatCard label="Outstanding payroll" value={monthlyPayroll ? money(monthlyPayroll.reduce((sum, row) => sum + numberValue(row.balance_due), 0)) : '—'} hint={summaryMonth} icon={Clock3} tone="amber" />
          </>}
        </div>
      )}

      {tab === 'employees' ? (
        <EmployeeList
          query={employeesQuery}
          page={page}
          setPage={setPage}
          search={search}
          setSearch={(value) => {
            setSearch(value)
            setPage(1)
          }}
          status={employeeStatus}
          shift={employeeShift}
          payModel={employeePayModel}
          onStatusChange={(value) => { setEmployeeStatus(value); setPage(1) }}
          onShiftChange={(value) => { setEmployeeShift(value); setPage(1) }}
          onPayModelChange={(value) => { setEmployeePayModel(value); setPage(1) }}
          onAdd={canManageEmployees ? () => {
            setReactivatingEmployee(false)
            setEditingEmployee(null)
            void employeesQuery.refetch()
            setEmployeeOpen(true)
          } : undefined}
          onLog={setDailyLogEmployee}
          onProfile={viewEmployeeProfile}
          onAdvance={canWritePayroll ? (employee) => {
            setAdvancePrefillEmployee(employee)
            setAdvanceDate(undefined)
            setAdvanceOpen(true)
          } : undefined}
          onOvertime={setOvertimeEmployee}
          onEdit={canManageEmployees ? (row) => {
            setReactivatingEmployee(false)
            setEditingEmployee(row)
            setEmployeeOpen(true)
          } : undefined}
          onDelete={canManageEmployees ? setDeleteEmployee : undefined}
          onReactivate={canManageEmployees ? row => {
            setReactivatingEmployee(true)
            setEditingEmployee(row)
            setEmployeeOpen(true)
          } : undefined}
          fingerprintJobs={fingerprintJobs.data?.items ?? []}
          fingerprintConfigured={!!fingerprintDevice}
          fingerprintLoading={fingerprintJobs.isPending && !!fingerprintDevice}
          fingerprintError={fingerprintJobs.isError || fingerprintManagement.isError || (fingerprintManagement.isSuccess && !fingerprintManagement.data.employeeSync)}
          fingerprintSubmitting={syncFingerprint.isPending ? syncFingerprint.variables?.id : undefined}
          fingerprintAssignments={fingerprintAssignments.data?.items}
          fingerprintManagement={fingerprintManagement.data}
          onFingerprintSync={canManageEmployees && fingerprintSettings.data ? (employee) => syncFingerprint.mutate(employee) : undefined}
        />
      ) : null}
      {tab === 'casual' && <CasualWorkspace company={me.active_company_id} year={year} today={dateForFiscalYear(year, today)}
        canRegister={canManageEmployees} canPay={canWritePayroll && canWriteWork} canCheck={canWriteWork}
        onRegister={(nic) => { setCasualNic(nic); setEditingEmployee(null); setReactivatingEmployee(false); setEmployeeOpen(true) }}
        onProfile={viewEmployeeProfile} onEdit={(worker) => { setEditingEmployee(worker); setReactivatingEmployee(worker.status === 'inactive'); setEmployeeOpen(true) }}
        onAdvance={(worker, date, amount) => { setAdvancePrefillEmployee(worker); setAdvanceDate(date); setAdvanceAmount(amount); setAdvanceOpen(true) }} onLog={setDailyLogEmployee} onOvertime={setOvertimeEmployee}
        onPayroll={(employee, month) => { setPayrollPrefill({ employee, month }); setEditingPayroll(null); setPayrollOpen(true) }} onPayment={setPaymentPayroll} />}
      {tab === 'daily-work' ? (
        <>
        {attendanceAccess && attendanceSettings.data && attendanceSettings.data.mode !== 'off' && <Card>
          <FingerprintPunchSuggestions company={me.active_company_id} year={year} canWrite={canWriteWork} onOpen={openAttendanceWork} unrecordedOnly canPrepare={canWriteWork && attendanceSupervisor} autoPrepare={attendanceSettings.data.auto_prepare === true} />
        </Card>}
        <DailyWorkList
          query={dailyWorkQuery}
          canViewOtPay={canViewOtPay}
          page={page}
          setPage={setPage}
          canWrite={canWriteWork}
          supervisor={attendanceSupervisor}
          onAdd={() => {
            setEditingWork(null)
            setWorkOpen(true)
          }}
          onEdit={(row) => {
            setEditingWork(row)
            setWorkOpen(true)
          }}
          onReverse={setReverseWork}
        />
        </>
      ) : null}
      {tab === 'overtime' ? (
        <OvertimeList
          query={overtimeQuery}
          page={page}
          setPage={setPage}
          onAdd={() => {
            setEditingOvertime(null)
            setOvertimePrefillEmployee(null)
            setOvertimeOpen(true)
          }}
          onEdit={(row) => {
            setEditingOvertime(row)
            setOvertimePrefillEmployee(null)
            setOvertimeOpen(true)
          }}
          onReverse={setReverseOvertime}
        />
      ) : null}
      {tab === 'advances' ? (
        <SalaryAdvancesList
          canWrite={canWritePayroll}
          query={advancesQuery}
          page={page}
          setPage={setPage}
          search={search}
          setSearch={(value) => {
            setSearch(value)
            setPage(1)
          }}
          onAdd={() => {
            setAdvancePrefillEmployee(null)
            setAdvanceDate(undefined)
            setAdvanceOpen(true)
          }}
          onReverse={setReverseAdvance}
        />
      ) : null}
      {tab === 'attendance' && (
        attendanceSettings.isError ? <ErrorState error={attendanceSettings.error} onRetry={() => void attendanceSettings.refetch()} />
          : attendanceSettings.isPending ? <LoadingState />
          : <AttendanceWorkspace company={me.active_company_id} companyCode={me.active_company_code} year={year} canWrite={canWriteWork}
            supervisor={attendanceSupervisor} admin={admin} groupAdmin={me.is_super_admin}
            settings={attendanceSettings.data} onEdit={(day) => void editAttendanceDay(day)} onCreate={openAttendanceWork} />
      )}

      {tab === 'shift-settings' ? (
        <ShiftSettingsPanel query={shiftSettingsQuery} mutation={shiftSettingsMutation} />
      ) : null}
      {tab === 'earnings' ? (
        <EarningsList
          query={earningsQuery}
          page={page}
          setPage={setPage}
          search={search}
          setSearch={(value) => {
            setSearch(value)
            setPage(1)
          }}
        />
      ) : null}
      {runOpen && payrollMonth && canWritePayroll && <PayrollRun
        company={me.active_company_id} month={payrollMonth} onClose={() => setRunOpen(false)}
        onPosted={invalidate} onIndividual={employee => {
          setRunOpen(false)
          setPayrollPrefill({ employee, month: payrollMonth })
          setEditingPayroll(null)
          setPayrollOpen(true)
        }} />}
      {tab === 'payroll' || tab === 'report' ? (
        <PayrollList
          canWrite={canWritePayroll}
          query={tab === 'report' ? reportQuery : payrollQuery}
          page={page}
          setPage={setPage}
          search={search}
          setSearch={(value) => {
            setSearch(value)
            setPage(1)
          }}
          report={tab === 'report'}
          reportMonth={tab === 'report' ? reportMonth : payrollMonth}
          paymentStatus={paymentStatus}
          payModel={payrollPayModel}
          onPaymentStatusChange={(value) => { setPaymentStatus(value); setPage(1) }}
          onPayModelChange={(value) => { setPayrollPayModel(value); setPage(1) }}
          onReportMonthChange={(value) => {
            if (tab === 'report') setReportMonthSelection(value)
            else setPayrollMonthSelection(value)
            setPage(1)
          }}
          exporting={exportingPayroll}
          onExport={() => void exportMonthlyPayroll()}
          onRun={() => setRunOpen(true)}
          onProfile={setProfilePayroll}
          onAdd={() => {
            setEditingPayroll(null)
            setPayrollOpen(true)
          }}
          onEdit={(row) => {
            setEditingPayroll(row)
            setPayrollOpen(true)
          }}
          onPayment={setPaymentPayroll}
          onReverse={setReversePayroll}
        />
      ) : null}

      <EmployeeDialog
        nextNumber={employeeOpen && !editingEmployee && directory && !employeesQuery.isError
          ? nextEmployeeNumber(me.active_company_code, directory) : ''}
        open={employeeOpen}
        record={editingEmployee}
        casual={tab === 'casual'}
        initialNic={casualNic}
        reactivating={reactivatingEmployee}
        fingerprintConfigured={!!fingerprintDevice}
        mutation={employeeMutation}
        onClose={() => {
          setEmployeeOpen(false)
          setCasualNic('')
          setEditingEmployee(null)
          setReactivatingEmployee(false)
        }}
      />
      <EmployeeDailyLogDialog
        key={`${dailyLogEmployee?.id ?? 'closed'}-${year}`}
        employee={dailyLogEmployee}
        canViewProduction={admin || me.permission_codes.includes('production.read')}
        companyName={me.active_company_name}
        canViewAdvances={canReadPayroll || canWritePayroll}
        attendanceUnavailable={attendanceAccess && !attendanceSettings.isSuccess}
        canViewOtPay={canViewOtPay}
        year={year}
        attendanceEnabled={attendanceAccess && attendanceSettings.isSuccess}
        company={me.active_company_id}
        supervisor={attendanceSupervisor}
        onEdit={canWriteWork ? (work, attendance) => {
          if (attendance && !attendanceSupervisor) return
          setDailyLogEmployee(null)
          setWorkPrefill(undefined)
          setEditingWork(work)
          setAttendanceRecord(attendance)
          setWorkOpen(true)
        } : undefined}
        onClose={() => setDailyLogEmployee(null)}
      />
      <EmployeeProfileDialog
        key={[me.active_company_id,employeeProfile?.id,me.permission_codes.join('.')].join(':')}
        rights={{
          company:me.active_company_id,companyName:me.active_company_name,year,
          payroll:canReadPayroll,work:canReadEmployees,attendance:attendanceAccess&&attendanceSettings.isSuccess&&!!attendanceSettings.data&&attendanceSettings.data.mode!=='off',
          supervisor:attendanceSupervisor,otPay:canViewOtPay,
          audit:admin||me.permission_codes.includes('audit.read'),production:admin||me.permission_codes.includes('production.read'),
          leave:canWriteWork&&attendanceSettings.isSuccess&&!!attendanceSettings.data&&attendanceSettings.data.mode!=='off',
          edit:canManageEmployees?(row)=>{setEmployeeProfile(null);setEditingEmployee(row);setReactivatingEmployee(false);setEmployeeOpen(true)}:undefined,
          advance: canWritePayroll ? row => {
            setEmployeeProfile(null)
            setAdvancePrefillEmployee(row)
            setAdvanceDate(undefined)
            setAdvanceAmount(undefined)
            setAdvanceOpen(true)
          } : undefined,
          preparePayroll: canWritePayroll ? (employee, month) => {
            setEmployeeProfile(null)
            setPayrollPrefill({ employee, month })
            setEditingPayroll(null)
            setPayrollOpen(true)
          } : undefined,
          log:row=>{setEmployeeProfile(null);setDailyLogEmployee(row)},
          sheet:row=>{setEmployeeProfile(null);setProfilePayroll(row)},close:()=>setEmployeeProfile(null),
        }}
        employee={profileScope===me.active_company_id?employeeProfile:null}
        companyName={me.active_company_name}
        onClose={() => setEmployeeProfile(null)}
      />
      <DailyWorkDialog
        admin={admin}
        canRequestLeave={canWriteWork}
        open={workOpen}
        year={year}
        record={editingWork}
        attendanceRecord={attendanceRecord}
        settings={attendanceSettings.data}
        settingsUnavailable={attendanceSettings.isPending || attendanceSettings.isError}
        prefill={workPrefill}
        canAdjustOt={attendanceSupervisor}
        canViewOtPay={canViewOtPay}
        canReadCompensation={canReadPayroll}
        onAdvance={canWritePayroll ? (employee, date) => {
          setAdvancePrefillEmployee(employee)
          setAdvanceDate(date)
          setAdvanceOpen(true)
        } : undefined}
        mutation={workMutation}
        onClose={() => {
          setWorkOpen(false)
          setEditingWork(null)
          setAttendanceRecord(null)
          setWorkPrefill(undefined)
        }}
      />
      <EmployeeOvertimeDialog
        employee={overtimeEmployee}
        year={year}
        onAdd={() => {
          const employee = overtimeEmployee
          setOvertimeEmployee(null)
          setEditingOvertime(null)
          setOvertimePrefillEmployee(employee)
          setOvertimeOpen(true)
        }}
        onEdit={(record) => {
          setOvertimeEmployee(null)
          setEditingOvertime(record)
          setOvertimePrefillEmployee(null)
          setOvertimeOpen(true)
        }}
        onReverse={(record) => {
          setOvertimeEmployee(null)
          setReverseOvertime(record)
        }}
        onClose={() => setOvertimeEmployee(null)}
      />
      <OvertimeDialog
        canViewOtPay={canViewOtPay}
        supervisor={attendanceSupervisor}
        open={overtimeOpen}
        year={year}
        record={editingOvertime}
        initialEmployee={overtimePrefillEmployee}
        mutation={overtimeMutation}
        onClose={() => {
          setOvertimeOpen(false)
          setEditingOvertime(null)
          setOvertimePrefillEmployee(null)
        }}
      />
      <SalaryAdvanceDialog
        open={advanceOpen}
        year={year}
        initialEmployee={advancePrefillEmployee}
        initialDate={advanceDate}
        initialAmount={advanceAmount}
        mutation={salaryAdvanceMutation}
        onClose={() => {
          setAdvanceOpen(false)
          setAdvancePrefillEmployee(null)
          setAdvanceDate(undefined)
          setAdvanceAmount(undefined)
        }}
      />
      <PayrollDialog
        supervisor={attendanceSupervisor}
        open={payrollOpen}
        year={year}
        record={editingPayroll}
        prefill={payrollPrefill}
        mutation={payrollMutation}
        onClose={() => {
          setPayrollOpen(false)
          setPayrollPrefill(null)
          setEditingPayroll(null)
        }}
      />
      <PayrollPaymentDialog
        payroll={paymentPayroll}
        mutation={payrollPaymentMutation}
        onReverse={(payment) => {
          if (paymentPayroll) setReversePayment({ payroll: paymentPayroll, payment })
        }}
        onClose={() => setPaymentPayroll(null)}
      />
      <PayrollPostFollowupDialog
        payroll={postPayroll}
        step={postPayrollStep}
        companyName={me.active_company_name}
        hidden={Boolean(paymentPayroll)}
        onPayLater={() => setPostPayrollStep('delivery')}
        onPayment={() => {
          if (postPayroll) setPaymentPayroll(postPayroll)
        }}
        onPrint={() => {
          if (postPayroll) setProfilePayroll(postPayroll)
          setPostPayroll(null)
        }}
        onDone={() => setPostPayroll(null)}
      />
      <EmployeePayrollProfileDialog
        key={profilePayroll?.id ?? 'no-paysheet'}
        payroll={canReadPayroll?profilePayroll:null}
        companyName={me.active_company_name}
        onClose={() => setProfilePayroll(null)}
      />
      <ConfirmDialog
        open={Boolean(deleteEmployee)}
        title="Delete employee and keep history?"
        message={`${deleteEmployee?.name ?? 'This employee'} will move to the archive. Their profile, attendance and payroll history will be kept. Restore them from Archived staff.${fingerprintDevice ? ' If a fingerprint UID is linked, disable or delete that UID using the machine menu, then refresh device inventory in Attendance.' : ''}`}
        destructive
        confirmLabel="Delete & archive"
        busy={employeeDeleteMutation.isPending}
        onCancel={() => setDeleteEmployee(null)}
        onConfirm={() => {
          if (deleteEmployee) employeeDeleteMutation.mutate(deleteEmployee)
        }}
      />
      <ConfirmDialog
        open={Boolean(reverseWork)}
        title="Reverse this Daily Target record?"
        message="Only this selected Daily Target is reversed. It remains in the audit trail, its unclaimed incentive is removed from payroll selection, and all other work records remain unchanged."
        destructive
        confirmLabel="Post reversal"
        busy={reverseWorkMutation.isPending}
        onCancel={() => setReverseWork(null)}
        onConfirm={() => {
          if (reverseWork) reverseWorkMutation.mutate(reverseWork)
        }}
      />
      <ConfirmDialog
        open={Boolean(reverseOvertime)}
        title="Reverse this OT record?"
        message="Only this selected OT entry is reversed. It remains in the audit trail, can no longer be claimed by payroll, and all other OT and staff records remain unchanged."
        destructive
        confirmLabel="Reverse OT"
        busy={reverseOvertimeMutation.isPending}
        onCancel={() => setReverseOvertime(null)}
        onConfirm={() => {
          if (reverseOvertime) reverseOvertimeMutation.mutate(reverseOvertime)
        }}
      />
      <ConfirmDialog
        open={Boolean(reverseAdvance)}
        title="Reverse this salary advance?"
        message={`${reverseAdvance?.reference_no ?? 'This advance'} will remain in the audit trail and will no longer be deducted. A salary advance already claimed by payroll cannot be reversed until that payroll is reversed.`}
        destructive
        confirmLabel="Reverse advance"
        busy={reverseAdvanceMutation.isPending}
        onCancel={() => setReverseAdvance(null)}
        onConfirm={() => {
          if (reverseAdvance) reverseAdvanceMutation.mutate(reverseAdvance)
        }}
      />
      <ConfirmDialog
        open={Boolean(reversePayroll)}
        title="Reverse this payroll?"
        message={`${reversePayroll?.reference_no ?? 'This payroll'} will remain in history. Reconcile any posted payments separately first. Reversal releases the claims and offsets the payroll journal.`}
        destructive
        confirmLabel="Post reversal"
        busy={reversePayrollMutation.isPending}
        onCancel={() => setReversePayroll(null)}
        onConfirm={() => {
          if (reversePayroll) reversePayrollMutation.mutate(reversePayroll)
        }}
      />
      <ConfirmDialog
        open={Boolean(reversePayment)}
        title="Reverse this payroll payment?"
        message={`${reversePayment?.payment.reference_no ?? 'This payment'} will remain visible. Only this payment's accounting effect and its parent payroll balance will be updated; other payments and payrolls remain unchanged.`}
        destructive
        confirmLabel="Reverse payment"
        busy={reversePaymentMutation.isPending}
        onCancel={() => setReversePayment(null)}
        onConfirm={() => {
          if (reversePayment) reversePaymentMutation.mutate(reversePayment)
        }}
      />
    </div>
  )
}

function StaffTableLoading() {
  return (
    <div className="staff-table-loading" role="status" aria-label="Loading records">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className="staff-table-loading__row" aria-hidden="true">
          <span /><span /><span /><span />
        </div>
      ))}
    </div>
  )
}

function EmployeeList({
  query,
  page,
  setPage,
  search,
  setSearch,
  status, shift, payModel, onStatusChange, onShiftChange, onPayModelChange,
  onAdd,
  onLog,
  onProfile,
  onAdvance,
  onOvertime,
  onEdit,
  onDelete,
  onReactivate,
  onFingerprintSync,
  fingerprintJobs,
  fingerprintConfigured,
  fingerprintLoading,
  fingerprintError,
  fingerprintSubmitting,
  fingerprintAssignments,
  fingerprintManagement,
}: {
  query: ReturnType<typeof useQuery<StaffPage<Employee>>>
  page: number
  setPage: (page: number) => void
  search: string
  setSearch: (value: string) => void
  status: string
  shift: string
  payModel: string
  onStatusChange: (value: string) => void
  onShiftChange: (value: string) => void
  onPayModelChange: (value: string) => void
  onAdd?: (() => void) | undefined
  onLog: (employee: Employee) => void
  onProfile: (employee: Employee) => void
  onAdvance?: ((employee: Employee) => void) | undefined
  onOvertime: (employee: Employee) => void
  onEdit?: ((employee: Employee) => void) | undefined
  onDelete?: ((employee: Employee) => void) | undefined
  onReactivate?: ((employee: Employee) => void) | undefined
  onFingerprintSync?: ((employee: Employee) => void) | undefined
  fingerprintConfigured: boolean
  fingerprintLoading: boolean
  fingerprintError: boolean
  fingerprintSubmitting?: string | undefined
  fingerprintJobs: FingerprintSyncJob[]
  fingerprintAssignments?: FingerprintAssignment[] | undefined
  fingerprintManagement?: FingerprintDeviceManagement | undefined
}) {
  const rows = query.data?.items ?? []
  return (
    <Card className="staff-employee-list">
      <SectionTitle
        title={`Employees${query.data ? ` (${query.data.total})` : ''}`}
        description="Employee profiles, compensation and fingerprint enrollment."
        actions={onAdd ?
          <Button icon={Plus} onClick={onAdd}>
            New employee
          </Button> : undefined
        }
      />
      <div className="toolbar">
        <SearchBox value={search} onChange={setSearch} placeholder="Name, employee no. or NIC" />
        <select className="input select" aria-label="Employee status" value={status} onChange={(event) => onStatusChange(event.target.value)}>
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Archived staff</option>
        </select>
        <select className="input select" aria-label="Shift" value={shift} onChange={(event) => onShiftChange(event.target.value)}>
          <option value="">All shifts</option>
          {[...new Set((query.data?.allRows ?? []).map((row) => row.shift).filter(Boolean))].sort().map((value) => <option key={value} value={value!}>{value}</option>)}
        </select>
        <select className="input select" aria-label="Pay model" value={payModel} onChange={(event) => onPayModelChange(event.target.value)}>
          <option value="">All pay models</option>
          {['monthly', 'daily', 'hybrid', 'piecework'].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}
        </select>
      </div>
      {query.isLoading ? (
        <StaffTableLoading />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <>
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Role / shift</th>
                  <th>Salary & pay model</th>
                  <th>Status</th>
                  <th>Machine sync</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const sync = fingerprintJobs.find((job) => job.employee_id === row.id)
                  const assignment = fingerprintAssignments?.find((item) => item.employee_id === row.id)
                  const uid = assignment?.device_user_id ?? (
                    fingerprintAssignments && sync?.status === 'verified' ? null : sync?.device_user_id
                  )
                  const inProgress = sync && ['checking', 'creating'].includes(sync.status)
                  const synced = sync?.status === 'verified' && uid != null
                  const inactiveLinked = row.status === 'inactive' && uid != null
                  const inactiveAccount = fingerprintManagement?.employeeSync?.inactiveDeviceUsers?.find(item => item.employee_id === row.id && item.uid === uid)
                  const deviceRemoved = inactiveAccount?.present === false
                  const deviceDisabled = inactiveAccount?.enabled === false
                  const activeDeviceDisabled = row.status === 'active' && fingerprintManagement?.employeeSync?.enrollment?.find(item => item.uid === uid)?.enabled === false
                  const deviceMissing = row.status === 'active' && !!fingerprintManagement?.employeeSync?.inventoryCheckedAt &&
                    !!fingerprintManagement.employeeSync.missingDeviceUsers?.includes(row.id)
                  const syncLabel = !fingerprintConfigured ? 'Not configured' : fingerprintError ? 'Status unavailable' : fingerprintLoading ? 'Checking…' : inactiveLinked ? deviceRemoved ? 'Removed from machine' : deviceDisabled ? 'Disabled on machine' : 'Review machine account' : row.status === 'inactive' ? 'Inactive in ERP' : activeDeviceDisabled ? 'Enable at machine' : deviceMissing ? 'Missing on machine' : synced ? 'Synced'  : sync?.status === 'failed' ? 'Sync failed' : inProgress ? 'Syncing…' : sync?.status === 'queued' ? 'Queued' : assignment ? 'Linked · unverified' : 'Not synced'
                  return (
                  <tr key={row.id}>
                    <td data-label="Employee">
                      <button type="button" className="staff-person" onClick={() => onProfile(row)}>
                        <span className="staff-avatar" aria-hidden="true">{row.name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}</span>
                        <span><strong>{row.name}</strong><small>{row.employee_no || 'Not assigned'}</small></span>
                      </button>
                    </td>
                    <td data-label="Role / shift">
                      <div>
                        {row.job_role || '—'}
                        <span className="table-subtext">{row.shift || 'No shift'}</span>
                      </div>
                    </td>
                    <td data-label="Salary & pay model">
                      <div>
                        <strong>{titleCase(row.pay_model || 'Unspecified')}</strong>
                        {numberValue(row.monthly_rate) > 0 && <span className="table-subtext">{money(row.monthly_rate)} / month</span>}
                        {numberValue(row.daily_rate) > 0 && <span className="table-subtext">{money(row.daily_rate)} / day</span>}
                        {numberValue(row.monthly_incentive) > 0 && <span className="table-subtext">Incentive {money(row.monthly_incentive)}</span>}
                      </div>
                    </td>
                    <td data-label="Status">
                      <Badge tone={statusTone(row.status)}>{titleCase(row.status)}</Badge>
                    </td>
                    <td data-label="Machine sync">
                      <div>
                        <Badge tone={inactiveLinked ? deviceRemoved || deviceDisabled ? 'success' : 'warning' : activeDeviceDisabled || deviceMissing ? 'warning' : synced && row.status === 'active' ? 'success' : sync?.status === 'failed' ? 'danger' : 'neutral'}>{syncLabel}</Badge>
                        {uid != null && <span className="table-subtext">UID {formatFingerprintUid(uid)}</span>}
                        {inactiveLinked && !deviceRemoved && !deviceDisabled && <span className="table-subtext">Check removal in Attendance → Device management.</span>}
                        {activeDeviceDisabled && <span className="table-subtext">Enable the linked UID at the machine.</span>}
                        {sync?.status === 'failed' && sync.detail && <span className="table-subtext" title={sync.detail}>{sync.detail}</span>}
                        {onFingerprintSync && (!synced || deviceMissing) && !activeDeviceDisabled && row.status === 'active' && !fingerprintLoading && !fingerprintError && (
                          <Button size="small" variant="ghost" disabled={!!inProgress || fingerprintSubmitting === row.id} onClick={() => onFingerprintSync(row)}>
                            {fingerprintSubmitting === row.id ? 'Requesting…' : inProgress ? 'Syncing…' : sync?.status === 'failed' ? 'Retry sync' : 'Sync now'}
                          </Button>
                        )}
                      </div>
                    </td>
                    <td data-label="Actions">
                      <ActionMenu>
                        <Button size="small" variant="ghost" icon={CalendarCheck} onClick={() => onLog(row)}>
                          Daily log
                        </Button>
                        <Button size="small" variant="ghost" icon={UserRound} onClick={() => onProfile(row)}>
                          Profile
                        </Button>
                        {onAdvance && <Button
                          size="small"
                          variant="ghost"
                          icon={WalletCards}
                          disabled={row.status === 'inactive'}
                          onClick={() => onAdvance(row)}
                        >
                          Record advance
                        </Button>}
                        <Button size="small" variant="ghost" icon={Clock3} onClick={() => onOvertime(row)}>
                          OT details
                        </Button>
                        {onEdit && <Button size="small" variant="ghost" icon={Pencil} onClick={() => onEdit(row)}>
                          Edit
                        </Button>}
                        {row.status === 'active' && onDelete && <Button size="small" variant="ghost" icon={Trash2}
                          onClick={() => onDelete(row)}>Delete & archive</Button>}
                        {row.status === 'inactive' && onReactivate && <Button size="small" variant="ghost" icon={RotateCcw}
                          onClick={() => onReactivate(row)}>Reactivate employee</Button>}
                      </ActionMenu>
                    </td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={query.data?.page ?? page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={setPage}
          />
        </>
      ) : (
        <EmptyState
          title={search || status || shift || payModel ? 'No matching employees' : 'No employees yet'}
          message={search || status || shift || payModel ? 'Try a different search or clear the filters.' : 'Add an employee to start managing your workforce.'}
          action={search || status || shift || payModel ? (
            <Button variant="secondary" onClick={() => { setSearch(''); onStatusChange(''); onShiftChange(''); onPayModelChange('') }}>Clear filters</Button>
          ) : undefined}
        />
      )}
    </Card>
  )
}

function EmployeeOvertimeDialog({
  employee,
  year,
  onAdd,
  onEdit,
  onReverse,
  onClose,
}: {
  employee: Employee | null
  year: number
  onAdd: () => void
  onEdit: (record: OvertimeRecord) => void
  onReverse: (record: OvertimeRecord) => void
  onClose: () => void
}) {
  const query = useQuery({
    queryKey: ['overtime', 'employee-profile', employee?.id, year],
    queryFn: async ({ signal }) => {
      const rows: OvertimeRecord[] = []
      for (let apiPage = 1; ; apiPage += 1) {
        const result = await api.list<OvertimeRecord>(
          '/overtime',
          {
            employee_id: employee!.id,
            from_date: `${year}-01-01`,
            to_date: `${year}-12-31`,
            page: apiPage,
            page_size: 100,
            descending: true,
          },
          signal,
        )
        rows.push(...result.items)
        if (apiPage >= Math.max(1, result.pages || 1)) break
      }
      return rows
    },
    enabled: Boolean(employee),
  })
  const rows = query.data ?? []
  const activeRows = rows.filter((row) => row.status !== 'reversed')
  const totalHours = activeRows.reduce((sum, row) => sum + numberValue(row.hours), 0)
  const totalAmount = activeRows.reduce(
    (sum, row) => sum + (numberValue(row.amount) || numberValue(row.hours) * numberValue(row.rate)),
    0,
  )

  return (
    <Dialog
      open={Boolean(employee)}
      title={`OT details · ${employee?.name ?? ''}`}
      description={`${year} overtime history for this employee only.`}
      size="workspace"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button icon={Plus} onClick={onAdd}>
            Add OT hours
          </Button>
        </>
      }
    >
      <div className="stats-grid stats-grid--four">
        <Card>
          <span className="table-subtext">Employee</span>
          <strong>{employee?.employee_no || 'No employee number'}</strong>
        </Card>
        <Card>
          <span className="table-subtext">Active OT entries</span>
          <strong>{activeRows.length}</strong>
        </Card>
        <Card>
          <span className="table-subtext">Total OT hours</span>
          <strong>{quantity(totalHours, 2)}</strong>
        </Card>
        <Card>
          <span className="table-subtext">Total OT amount</span>
          <strong>{money(totalAmount)}</strong>
        </Card>
      </div>
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Date / reference</th>
                <th className="numeric">Hours</th>
                <th className="numeric">OT Rate</th>
                <th className="numeric">OT Pay</th>
                <th className="numeric">Target Rate</th>
                <th className="numeric">Target Hours</th>
                <th className="numeric">Target amount</th>
                <th>Payroll / status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const claimed = Boolean(
                  row.claimed_payroll_id ||
                  row.claimed_payroll_reference ||
                  row.status === 'claimed' ||
                  row.status === 'paid',
                )
                return (
                  <tr key={row.id}>
                    <td data-label="Date / reference">
                      <strong className="mono">{row.reference_no}</strong>
                      <span className="table-subtext">{shortDate(row.work_date)}</span>
                    </td>
                    <td className="numeric" data-label="OT hours">{quantity(row.hours, 2)}</td>
                    <td className="numeric" data-label="OT rate">{money(row.rate)}</td>
                    <td className="numeric" data-label="OT pay">
                      <strong>
                        {money(numberValue(row.amount) || numberValue(row.hours) * numberValue(row.rate))}
                      </strong>
                    </td>
                    <td className="numeric" data-label="Target rate">{money(row.target_rate)}</td>
                    <td className="numeric" data-label="Target hours">{quantity(row.target_hours, 2)}</td>
                    <td className="numeric" data-label="Target amount">
                      <strong>{money(row.target_amount)}</strong>
                    </td>
                    <td data-label="Payroll / status">
                      {row.claimed_payroll_reference || (claimed ? 'Claimed' : 'Not claimed')}
                      <span className="table-subtext">
                        <Badge tone={statusTone(claimed ? 'partial' : row.status)}>
                          {titleCase(claimed ? 'claimed' : row.status)}
                        </Badge>
                      </span>
                    </td>
                    <td data-label="Actions">
                      <ActionMenu>
                        <Button
                          size="small"
                          variant="ghost"
                          icon={Pencil}
                          disabled={claimed || row.status === 'reversed'}
                          onClick={() => onEdit(row)}
                        >
                          Edit
                        </Button>
                        <Button
                          size="small"
                          variant="ghost"
                          icon={RotateCcw}
                          disabled={row.status === 'reversed'}
                          onClick={() => onReverse(row)}
                        >
                          Reverse
                        </Button>
                      </ActionMenu>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <EmptyState
          message={`No OT hours have been recorded for ${employee?.name ?? 'this employee'} in ${year}.`}
          action={
            <Button icon={Plus} onClick={onAdd}>
              Add first OT entry
            </Button>
          }
        />
      )}
    </Dialog>
  )
}

function OvertimeList({
  query,
  page,
  setPage,
  onAdd,
  onEdit,
  onReverse,
}: {
  query: ReturnType<typeof useQuery<Page<OvertimeRecord>>>
  page: number
  setPage: (page: number) => void
  onAdd: () => void
  onEdit: (record: OvertimeRecord) => void
  onReverse: (record: OvertimeRecord) => void
}) {
  const rows = query.data?.items ?? []
  return (
    <Card>
      <SectionTitle
        title="OT hours"
        description="Record overtime by employee and date. Each entry keeps the OT rate used on that day and can be claimed once in payroll."
        actions={
          <Button icon={Plus} onClick={onAdd}>
            Add OT hours
          </Button>
        }
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <>
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Date / reference</th>
                  <th>Employee</th>
                  <th className="numeric">Hours</th>
                  <th className="numeric">OT Rate</th>
                  <th className="numeric">OT Pay</th>
                  <th className="numeric">Target Rate</th>
                  <th className="numeric">Target Hours</th>
                  <th className="numeric">Target amount</th>
                  <th>Payroll</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const amount = numberValue(row.amount) || numberValue(row.hours) * numberValue(row.rate)
                  const claimed = Boolean(
                    row.claimed_payroll_id ||
                    row.claimed_payroll_reference ||
                    row.status === 'claimed' ||
                    row.status === 'paid',
                  )
                  return (
                    <tr key={row.id}>
                      <td data-label="Date / reference">
                        <strong className="mono">{row.reference_no || row.id.slice(0, 8)}</strong>
                        <span className="table-subtext">{shortDate(row.work_date)}</span>
                      </td>
                      <td data-label="Employee">
                        <strong>{row.employee_name || row.employee?.name || row.employee_id.slice(0, 8)}</strong>
                        <span className="table-subtext">
                          {row.employee_no || row.employee?.employee_no || 'Employee'}
                        </span>
                      </td>
                      <td className="numeric" data-label="OT hours">{quantity(row.hours, 2)}</td>
                      <td className="numeric" data-label="OT rate">{money(row.rate)}</td>
                      <td className="numeric" data-label="OT pay">
                        <strong>{money(amount)}</strong>
                      </td>
                      <td className="numeric" data-label="Target rate">{money(row.target_rate)}</td>
                      <td className="numeric" data-label="Target hours">{quantity(row.target_hours, 2)}</td>
                      <td className="numeric" data-label="Target amount">
                        <strong>{money(row.target_amount)}</strong>
                      </td>
                      <td data-label="Payroll">{row.claimed_payroll_reference || (claimed ? 'Claimed' : 'Not claimed')}</td>
                      <td data-label="Status">
                        <Badge tone={statusTone(claimed ? 'partial' : row.status || 'active')}>
                          {titleCase(claimed ? 'claimed' : row.status || 'open')}
                        </Badge>
                      </td>
                      <td data-label="Actions">
                        <ActionMenu>
                          <Button
                            size="small"
                            variant="ghost"
                            icon={Pencil}
                            disabled={claimed || row.status === 'reversed'}
                            onClick={() => onEdit(row)}
                          >
                            Edit
                          </Button>
                          <Button
                            size="small"
                            variant="ghost"
                            icon={RotateCcw}
                            disabled={row.status === 'reversed'}
                            onClick={() => onReverse(row)}
                          >
                            Reverse
                          </Button>
                        </ActionMenu>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={setPage}
          />
        </>
      ) : (
        <EmptyState
          message="No overtime has been recorded for this year."
          action={
            <Button icon={Plus} onClick={onAdd}>
              Add first OT entry
            </Button>
          }
        />
      )}
    </Card>
  )
}

function EarningsList({
  query,
  page,
  setPage,
  search,
  setSearch,
}: {
  query: ReturnType<typeof useQuery<Page<OpenEarning>>>
  page: number
  setPage: (page: number) => void
  search: string
  setSearch: (value: string) => void
}) {
  const rows = query.data?.items ?? []
  return (
    <Card>
      <SectionTitle title="Open earnings" description="Unclaimed daily wages and piecework, ready for payroll." />
      <div className="toolbar">
        <SearchBox value={search} onChange={setSearch} placeholder="Search employee name" />
      </div>
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <>
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Date</th>
                  <th>Source</th>
                  <th>Description</th>
                  <th className="numeric">Quantity</th>
                  <th className="numeric">Rate</th>
                  <th className="numeric">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.source_type}-${row.source_id}`}>
                    <td data-label="Employee">
                      <strong>{row.employee_name}</strong>
                      <span className="table-subtext">{row.employee_no || row.employee_id.slice(0, 8)}</span>
                    </td>
                    <td data-label="Date">{shortDate(row.work_date)}</td>
                    <td data-label="Source">
                      <Badge>{row.daily_target_kg ? 'Daily agreement' : titleCase(row.source_type)}</Badge>
                    </td>
                    <td data-label="Description">{row.description}</td>
                    <td className="numeric" data-label="Quantity">{quantity(row.quantity, 3)}</td>
                    <td className="numeric" data-label="Rate">{row.daily_target_kg ? `Target ${quantity(row.daily_target_kg, 3)} kg` : money(row.rate)}</td>
                    <td className="numeric" data-label="Amount">
                      <strong>{money(row.amount)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={setPage}
          />
        </>
      ) : (
        <EmptyState message="No unclaimed earnings match this view." />
      )}
    </Card>
  )
}

function payrollLineAmount(payroll: Payroll, types: string[]) {
  const normalize = (value: string | null | undefined) =>
    (value ?? '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
  const accepted = new Set(types.map(normalize))

  return (payroll.payroll_details ?? []).reduce((sum, line) => {
    // Some API versions expose the payroll line type through earning_type, some through
    // type, while older rows may only have a useful description. Check all three instead
    // of trusting only the first non-null field.
    const candidates = [line.earning_type, line.type, line.description].map(normalize)
    return candidates.some((candidate) => accepted.has(candidate)) ? sum + numberValue(line.amount) : sum
  }, 0)
}

interface PayrollListProps {
  query: ReturnType<typeof useQuery<StaffPage<Payroll>>>
  page: number
  setPage: (page: number) => void
  search: string
  setSearch: (value: string) => void
  report: boolean
  canWrite: boolean
  paymentStatus: string
  payModel: string
  onPaymentStatusChange: (value: string) => void
  onPayModelChange: (value: string) => void
  reportMonth: string
  onReportMonthChange: (value: string) => void
  exporting: boolean
  onExport: () => void
  onRun: () => void
  onProfile: (row: Payroll) => void
  onAdd: () => void
  onEdit: (row: Payroll) => void
  onPayment: (row: Payroll) => void
  onReverse: (row: Payroll) => void
}

function PayrollList({
  query,
  page,
  setPage,
  search,
  setSearch,
  report,
  canWrite,
  paymentStatus, payModel, onPaymentStatusChange, onPayModelChange,
  reportMonth,
  onReportMonthChange,
  exporting,
  onExport,
  onRun,
  onProfile,
  onAdd,
  onEdit,
  onPayment,
  onReverse,
}: PayrollListProps) {
  const rows = query.data?.items ?? []
  const summaryRows = query.data?.allRows.filter((row) => row.status !== 'reversed')
  const total = (key: 'gross_pay' | 'deductions_total' | 'net_pay' | 'paid_amount' | 'balance_due') =>
    summaryRows ? money(summaryRows.reduce((sum, row) => sum + numberValue(row[key]), 0)) : '—'
  return (
    <div className="staff-payroll-content">
      <div className="staff-summary-heading no-print">Payroll summary <span>{reportMonth ? monthLabel(reportMonth) : 'All months in fiscal year'}</span></div>
      <div className="staff-summary staff-summary--payroll no-print">
        <StatCard label="Gross salary" value={total('gross_pay')} icon={Banknote} />
        <StatCard label="Deductions" value={total('deductions_total')} icon={ReceiptText} tone="slate" />
        <StatCard label="Net payroll" value={total('net_pay')} icon={WalletCards} tone="purple" />
        <StatCard label="Paid" value={total('paid_amount')} icon={CalendarCheck} tone="green" />
        <StatCard label="Balance due" value={total('balance_due')} icon={Clock3} tone="amber" />
      </div>
      <Card className={report ? 'print-area staff-payroll-list' : 'staff-payroll-list'}>
        <SectionTitle
          title={report ? 'Monthly payroll report' : 'Posted payroll'}
          description={
            report
              ? 'Open an employee profile from the name, or export the complete selected month for EPF / ETF preparation.'
              : 'Server-calculated gross, deductions, contributions, net pay, and settlement status.'
          }
          actions={
            report ? (
              <div className="row-actions no-print">
                <Button variant="secondary" icon={Download} loading={exporting} onClick={onExport}>
                  Download EPF / ETF Excel
                </Button>
                <Button variant="secondary" onClick={() => window.print()}>
                  Print / save PDF
                </Button>
              </div>
            ) : (
              <div className="row-actions">
                {canWrite && reportMonth && <Button variant="secondary" onClick={onRun}>Monthly run</Button>}
                <Button icon={Plus} disabled={!canWrite} onClick={onAdd}>New payroll</Button>
              </div>
            )
          }
        />
        <div className="toolbar no-print">
          <SearchBox value={search} onChange={setSearch} placeholder="Employee or payroll reference" />
          <label className="payroll-month-filter">
              <span>Salary month</span>
              <Input type="month" value={reportMonth} onChange={(event) => onReportMonthChange(event.target.value)} />
            </label>
          {!report && <>
            <select className="input select" aria-label="Payment status" value={paymentStatus} onChange={(event) => onPaymentStatusChange(event.target.value)}>
              <option value="">All payment statuses</option>
              <option value="paid">Paid</option>
              <option value="partial">Partially paid</option>
              <option value="payable">Payable</option>
              <option value="unpaid">Unpaid</option>
              <option value="reversed">Reversed</option>
            </select>
            <select className="input select" aria-label="Pay model" value={payModel} onChange={(event) => onPayModelChange(event.target.value)}>
              <option value="">All pay models</option>
              {['monthly', 'daily', 'hybrid', 'piecework'].map((value) => <option key={value} value={value}>{titleCase(value)}</option>)}
            </select>
            {reportMonth && <Button size="small" variant="ghost" onClick={() => onReportMonthChange('')}>All months</Button>}
          </>}
        </div>
        {query.isLoading ? (
          <StaffTableLoading />
        ) : query.isError ? (
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
        ) : rows.length ? (
          <>
            <TableWrap>
              <table>
                <thead>
                  <tr>
                    <th>Date / reference</th>
                    <th>Employee</th>
                    <th>Salary month</th>
                    <th className="numeric">Gross</th>
                    {report ? <th className="numeric">Employee EPF</th> : <th className="numeric">Deductions</th>}
                    {report ? <th className="numeric">Employer EPF / ETF</th> : null}
                    <th className="numeric">Net</th>
                    <th className="numeric">Paid / due</th>
                    <th>Status</th>
                    {!report ? (
                      <th className="no-print">
                        Actions
                      </th>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const employeeEpf = payrollLineAmount(row, ['employee_epf', 'epf_employee'])
                    const employerEpf = payrollLineAmount(row, ['employer_epf', 'epf_employer'])
                    const employerEtf = payrollLineAmount(row, ['employer_etf', 'etf_employer'])
                    return (
                      <tr key={row.id}>
                        <td data-label="Payroll / date">
                          <div>
                            <strong className="mono">{row.reference_no}</strong>
                            <span className="table-subtext">{shortDate(row.payroll_date)}</span>
                          </div>
                        </td>
                        <td data-label="Employee">
                          {report ? (
                            <button type="button" className="table-profile-link" onClick={() => onProfile(row)}>
                              <UserRound size={15} aria-hidden="true" />
                              <span>
                                <strong>{payrollEmployeeDisplay(row)}</strong>
                                <small>{row.employee?.employee_no || row.employee_no || 'View employee profile'}</small>
                              </span>
                            </button>
                          ) : (
                            <button type="button" className="staff-person" onClick={() => onProfile(row)}><strong>{payrollEmployeeDisplay(row)}</strong></button>
                          )}
                        </td>
                        <td data-label="Salary month">{monthLabel(row.salary_month)}</td>
                        <td className="numeric" data-label="Gross pay">{money(row.gross_pay)}</td>
                        {report ? (
                          <td className="numeric" data-label="Employee EPF">{money(employeeEpf)}</td>
                        ) : (
                          <td className="numeric" data-label="Deductions">{money(row.deductions_total)}</td>
                        )}
                        {report ? (
                          <td className="numeric" data-label="Employer EPF / ETF">
                            <div>
                              <strong>{money(employerEpf)}</strong>
                              <span className="table-subtext">ETF {money(employerEtf)}</span>
                            </div>
                          </td>
                        ) : null}
                        <td className="numeric" data-label="Net pay">
                          <strong>{money(row.net_pay)}</strong>
                        </td>
                        <td className="numeric" data-label="Paid / due">
                          <div>
                            {money(row.paid_amount)}
                            <span className={numberValue(row.balance_due) > 0 && row.status !== 'reversed' ? "table-subtext staff-balance-due" : "table-subtext"}>Due {money(row.balance_due)}</span>
                          </div>
                        </td>
                        <td data-label="Status">
                          <Badge tone={payrollStatus(row) === 'reversed' ? 'neutral' : payrollStatus(row) === 'unpaid' || payrollStatus(row) === 'payable' ? 'danger' : statusTone(payrollStatus(row))}>
                            {payrollStatus(row) === 'partial' ? 'Partially paid' : titleCase(payrollStatus(row))}
                          </Badge>
                        </td>
                        {!report ? (
                          <td className="no-print" data-label="Actions">
                            <ActionMenu>
                              <Button size="small" variant="ghost" icon={ReceiptText} onClick={() => onProfile(row)}>
                                Paysheet
                              </Button>
                              <Button
                                size="small"
                                variant="ghost"
                                icon={Banknote}
                                disabled={!canWrite || row.status === 'reversed'}
                                onClick={() => onPayment(row)}
                              >
                                Payments
                              </Button>
                              <Button
                                size="small"
                                variant="ghost"
                                icon={Pencil}
                                disabled={!canWrite || row.status === 'reversed'}
                                onClick={() => onEdit(row)}
                              >
                                Correct
                              </Button>
                              <Button
                                size="small"
                                variant="ghost"
                                icon={RotateCcw}
                                disabled={!canWrite || row.status === 'reversed'}
                                onClick={() => onReverse(row)}
                              >
                                Reverse
                              </Button>
                            </ActionMenu>
                          </td>
                        ) : null}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </TableWrap>
            <Pagination
              page={query.data?.page ?? page}
              pages={query.data?.pages ?? 0}
              total={query.data?.total ?? 0}
              onChange={setPage}
            />
          </>
        ) : (
          <EmptyState
            title={search || (!report && (paymentStatus || payModel)) ? 'No matching payroll' : 'No payroll records'}
            message={search || (!report && (paymentStatus || payModel)) ? 'Try a different search or clear the filters.' : reportMonth ? `No payroll records for ${monthLabel(reportMonth)}.` : 'No payroll records in this fiscal year.'}
            action={search || (!report && (paymentStatus || payModel)) ? (
              <Button variant="secondary" onClick={() => { setSearch(''); onPaymentStatusChange(''); onPayModelChange('') }}>Clear filters</Button>
            ) : undefined}
          />
        )}
      </Card>
    </div>
  )
}

type EmployeePayTerms = {
  pay_model: 'monthly' | 'daily' | 'hybrid' | 'piecework'
  monthly_rate: number
  daily_rate: number
  ot_rate: number
  monthly_incentive: number
  daily_on_conversion: boolean
}

function normalizePayModel(value: unknown): EmployeePayTerms['pay_model'] {
  return value === 'daily' || value === 'hybrid' || value === 'piecework' ? value : 'monthly'
}

function employeePayTerms(employee: Employee | null | undefined): EmployeePayTerms {
  return {
    pay_model: normalizePayModel(employee?.pay_model),
    monthly_rate: numberValue(employee?.monthly_rate),
    daily_rate: numberValue(employee?.daily_rate),
    ot_rate: numberValue(employee?.ot_rate),
    monthly_incentive: numberValue(employee?.monthly_incentive),
    daily_on_conversion: employee?.daily_on_conversion ?? false,
  }
}

function employeeValuesWithPayTerms(employee: Employee, terms: EmployeePayTerms): EmployeeValues {
  const bank = employee.bank_details || {}
  return {
    employee_no: employee.employee_no ?? '',
    name: employee.name ?? '',
    nic: employee.nic ?? '',
    phone: employee.phone ?? '',
    email: employee.email ?? '',
    address: employee.address ?? '',
    date_of_birth: employee.date_of_birth ?? '',
    epf_no: employee.epf_no ?? '',
    etf_ref: employee.etf_ref ?? '',
    joined_date: employee.joined_date ?? localIsoDate(),
    left_date: employee.left_date ?? '',
    job_role: employee.job_role ?? '',
    department: employee.department ?? '',
    employment_type: employee.employment_type ?? '',
    shift: employee.shift ?? '',
    pay_model: terms.pay_model,
    monthly_rate: terms.monthly_rate,
    daily_rate: terms.daily_rate,
    ot_rate: terms.ot_rate,
    monthly_incentive: terms.monthly_incentive,
    tax_no: employee.tax_no ?? '',
    profile_picture_path: employee.profile_picture_path ?? '',
    education_qualifications: employee.education_qualifications ?? '',
    other_qualifications: employee.other_qualifications ?? '',
    profile_notes: employee.profile_notes ?? '',
    daily_on_conversion: terms.daily_on_conversion,
    bank_name: bank.bank_name ?? '',
    bank_branch: bank.branch ?? '',
    bank_account_name: bank.account_name ?? '',
    bank_account_number: bank.account_number ?? '',
    status: employee.status === 'inactive' ? 'inactive' : 'active',
  }
}


function PresetOrCustomSelect({
  label,
  value,
  onChange,
  options,
  removeOption,
  placeholder = 'Select an option',
  manualPlaceholder = 'Type manually',
  disabled = false,
  maxLength = 160,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly string[]
  removeOption?: RemoveOption
  placeholder?: string
  manualPlaceholder?: string
  disabled?: boolean
  maxLength?: number
}) {
  return (
    <PopupSelect
      label={label}
      value={value}
      onChange={onChange}
      options={options.map((option) => ({ value: option, label: titleCase(option) }))}
      placeholder={placeholder}
      searchPlaceholder={`Search ${label.toLocaleLowerCase()}…`}
      disabled={disabled}
      removeOption={removeOption}
      allowCustom
      customPlaceholder={manualPlaceholder}
      maxLength={maxLength}
    />
  )
}

const employeeImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const employeeImageMaxSize = 5 * 1024 * 1024

async function signedEmployeePhoto(path: string | null | undefined) {
  if (!path) return ''
  const { data, error } = await supabase.storage.from('employee-profile-images').createSignedUrl(path, 3600)
  if (error) throw new Error(error.message)
  return data.signedUrl
}

async function uploadEmployeePhoto(file: File) {
  if (!employeeImageTypes.has(file.type)) throw new Error('Use a JPG, PNG, or WebP employee photo.')
  if (file.size > employeeImageMaxSize) throw new Error('Employee photos must be 5 MB or smaller.')
  const companyId = getActiveCompanyId()
  if (!companyId) throw new Error('Select a company before uploading a photo.')
  const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
  const path = `${companyId}/employees/${crypto.randomUUID()}.${extension}`
  const { error } = await supabase.storage.from('employee-profile-images').upload(path, file, {
    cacheControl: '3600',
    contentType: file.type,
    upsert: false,
  })
  if (error) throw new Error(error.message)
  return path
}

function EmployeeDialog({
  nextNumber,
  open,
  record,
  casual,
  initialNic,
  reactivating,
  fingerprintConfigured,
  mutation,
  onClose,
}: {
  open: boolean
  record: Employee | null
  casual: boolean
  initialNic: string
  reactivating: boolean
  fingerprintConfigured: boolean
  nextNumber: string | null
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { id?: string | undefined; values: EmployeeValues }>>
  onClose: () => void
}) {
  const jobRoles = useSavedFieldOptions('job_role', { enabled: open && !casual, presets: staffOptions.job_role })
  const departments = useSavedFieldOptions('department', {
    enabled: open && !casual,
    presets: staffOptions.department,
  })
  const bank = record?.bank_details
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const [savedPhotoUrl, setSavedPhotoUrl] = useState('')
  const [saving, setSaving] = useState(false)
  const imagePreview = useMemo(() => (imageFile ? URL.createObjectURL(imageFile) : ''), [imageFile])
  const form = useForm<EmployeeValues>({
    resolver: zodResolver(employeeSchema),
    values: {
      employee_no: record?.employee_no ?? '',
      name: record?.name ?? '',
      nic: record?.nic ?? initialNic,
      phone: record?.phone ?? '',
      email: record?.email ?? '',
      address: record?.address ?? '',
      date_of_birth: record?.date_of_birth ?? '',
      epf_no: record?.epf_no ?? '',
      etf_ref: record?.etf_ref ?? '',
      joined_date: record?.joined_date ?? localIsoDate(),
      left_date: reactivating ? '' : record?.left_date ?? '',
      job_role: record?.job_role ?? '',
      department: record?.department ?? '',
      employment_type: record?.employment_type ?? (casual ? 'Casual' : ''),
      shift: record?.shift ?? '',
      pay_model: record?.pay_model ?? (casual ? 'daily' : 'monthly'),
      monthly_rate: numberValue(record?.monthly_rate),
      daily_rate: numberValue(record?.daily_rate),
      ot_rate: numberValue(record?.ot_rate),
      monthly_incentive: numberValue(record?.monthly_incentive),
      pay_effective_from: record?.pay_effective_from ?? '',
      employee_epf_rate: numberValue(record?.employee_epf_rate),
      employer_epf_rate: numberValue(record?.employer_epf_rate),
      employer_etf_rate: numberValue(record?.employer_etf_rate),
      tax_no: record?.tax_no ?? '',
      profile_picture_path: record?.profile_picture_path ?? '',
      education_qualifications: record?.education_qualifications ?? '',
      other_qualifications: record?.other_qualifications ?? '',
      profile_notes: record?.profile_notes ?? '',
      daily_on_conversion: record?.daily_on_conversion ?? false,
      bank_name: bank?.bank_name ?? '',
      bank_branch: bank?.branch ?? '',
      bank_account_name: bank?.account_name ?? '',
      bank_account_number: bank?.account_number ?? '',
      status: reactivating ? 'active' : record?.status === 'inactive' ? 'inactive' : 'active',
    },
  })
  useEffect(() => {
    if (!open) return
    const currentBank = record?.bank_details
    setImageFile(null)
    setImageError(null)
    setSavedPhotoUrl('')
    if (record?.profile_picture_path) {
      void signedEmployeePhoto(record.profile_picture_path)
        .then(setSavedPhotoUrl)
        .catch(() => setImageError('The saved employee photo could not be loaded.'))
    }
    form.reset({
      employee_no: record?.employee_no ?? '',
      name: record?.name ?? '',
      nic: record?.nic ?? initialNic,
      phone: record?.phone ?? '',
      email: record?.email ?? '',
      address: record?.address ?? '',
      date_of_birth: record?.date_of_birth ?? '',
      epf_no: record?.epf_no ?? '',
      etf_ref: record?.etf_ref ?? '',
      joined_date: record?.joined_date ?? localIsoDate(),
      left_date: reactivating ? '' : record?.left_date ?? '',
      job_role: record?.job_role ?? '',
      department: record?.department ?? '',
      employment_type: record?.employment_type ?? (casual ? 'Casual' : ''),
      shift: record?.shift ?? '',
      pay_model: record?.pay_model ?? (casual ? 'daily' : 'monthly'),
      monthly_rate: numberValue(record?.monthly_rate),
      daily_rate: numberValue(record?.daily_rate),
      ot_rate: numberValue(record?.ot_rate),
      monthly_incentive: numberValue(record?.monthly_incentive),
      pay_effective_from: record?.pay_effective_from ?? '',
      employee_epf_rate: numberValue(record?.employee_epf_rate),
      employer_epf_rate: numberValue(record?.employer_epf_rate),
      employer_etf_rate: numberValue(record?.employer_etf_rate),
      tax_no: record?.tax_no ?? '',
      profile_picture_path: record?.profile_picture_path ?? '',
      education_qualifications: record?.education_qualifications ?? '',
      other_qualifications: record?.other_qualifications ?? '',
      profile_notes: record?.profile_notes ?? '',
      daily_on_conversion: record?.daily_on_conversion ?? false,
      bank_name: currentBank?.bank_name ?? '',
      bank_branch: currentBank?.branch ?? '',
      bank_account_name: currentBank?.account_name ?? '',
      bank_account_number: currentBank?.account_number ?? '',
      status: reactivating ? 'active' : record?.status === 'inactive' ? 'inactive' : 'active',
    })
  }, [open, record?.id, reactivating, casual, initialNic])
  useEffect(
    () => () => {
      if (imagePreview) URL.revokeObjectURL(imagePreview)
    },
    [imagePreview],
  )
  const submit = form.handleSubmit(async (values) => {
    if (nextNumber === null) return
    if (casual && !record && !/^\d{12}$|^\d{9}[VX]$/i.test(values.nic.trim().replace(/[\s-]/g, ''))) {
      form.setError('nic', { message: 'Enter a valid old or new NIC number.' })
      return
    }
    setSaving(true)
    setImageError(null)
    let uploadedPath = ''
    try {
      if (casual && values.nic.trim()) {
        const existing = await fetchStaffRows<Employee>('/employees', {}, new AbortController().signal)
        if (existing.some(worker => worker.id !== record?.id && worker.nic && normalizeNic(worker.nic) === normalizeNic(values.nic))) {
          form.setError('nic', { message: 'This NIC is already registered. Search the existing worker.' })
          return
        }
        if (!record) values.nic = normalizeNic(values.nic)
      }
      uploadedPath = imageFile ? await uploadEmployeePhoto(imageFile) : ''
      const nextPath = uploadedPath || values.profile_picture_path
      await mutation.mutateAsync({
        id: record?.id,
        values: { ...values, profile_picture_path: nextPath },
      })
      if (record?.profile_picture_path && record.profile_picture_path !== nextPath) {
        await supabase.storage.from('employee-profile-images').remove([record.profile_picture_path])
      }
    } catch (error) {
      if (uploadedPath) await supabase.storage.from('employee-profile-images').remove([uploadedPath])
      setImageError(error instanceof Error ? error.message : 'The employee photo could not be saved.')
    } finally {
      setSaving(false)
    }
  })
  const payModel = form.watch('pay_model')
  const hourlyIncentive = hourlyTargetFromIncentive(numberValue(form.watch('monthly_incentive')))
  const currentPhoto = imagePreview || savedPhotoUrl

  if (casual && !record) return (
    <Dialog open={open} title="Register casual worker" size="large" onClose={onClose}
      closeDisabled={mutation.isPending || saving}
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button disabled={nextNumber === null} loading={mutation.isPending || saving} onClick={() => void submit()}>Register worker</Button>
      </>}>
      <form className="form-stack" onSubmit={event => void submit(event)}>
        <div className="form-grid form-grid--two">
          {nextNumber === null && <p role="alert">Employee number limit reached for this company.</p>}
          <Field label="NIC number" required error={form.formState.errors.nic?.message}>
            <Input placeholder="Old or new NIC" {...form.register('nic')} />
          </Field>
          <Field label="Full name" required error={form.formState.errors.name?.message}>
            <Input {...form.register('name')} />
          </Field>
          <Field label="Worker type">
            <select className="input" {...form.register('employment_type')}>
              {['Casual', 'Part time', 'Temporary', 'Manpower'].map(type => <option key={type}>{type}</option>)}
            </select>
          </Field>
          <Field label="Phone number" error={form.formState.errors.phone?.message}>
            <Input type="tel" {...form.register('phone')} />
          </Field>
          <Field label="Daily rate (LKR)" required error={form.formState.errors.daily_rate?.message}>
            <Input type="number" min="0.01" step="0.01" {...form.register('daily_rate')} />
          </Field>
          <Field label="OT rate (LKR/hour)" hint="Enter 0 to use shift or daily pay settings." error={form.formState.errors.ot_rate?.message}>
            <Input type="number" min="0" step="0.01" {...form.register('ot_rate')} />
          </Field>
          <Field label="Job role" error={form.formState.errors.job_role?.message}>
            <SavedSuggestionInput fieldKey="job_role" enabled={open} presets={staffOptions.job_role} maxLength={100} {...form.register('job_role')} />
          </Field>
          <Field label="Department">
            <SavedSuggestionInput fieldKey="department" presets={staffOptions.department} enabled={open} maxLength={100} {...form.register('department')} />
          </Field>
          <Field label="Joined date" required error={form.formState.errors.joined_date?.message}>
            <Input type="date" {...form.register('joined_date')} />
          </Field>
        </div>
        <p className="table-subtext">A worker number is assigned automatically. Add bank details, photo and other profile information later.</p>
        {imageError && <p role="alert" className="field__error">{imageError}</p>}
      </form>
    </Dialog>
  )

  return (
    <Dialog
      open={open}
      title={reactivating ? 'Reactivate employee' : record ? 'Edit employee' : 'Add employee'}
      description="Employee terms are saved once and reused automatically by daily work and payroll."
      size="workspace"
      onClose={onClose}
      closeDisabled={mutation.isPending || saving}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button disabled={nextNumber === null} loading={mutation.isPending || saving} onClick={() => void submit()}>
            {reactivating ? 'Reactivate employee' : 'Save employee'}
          </Button>
        </>
      }
    >
      <style>{`
        .employee-editor-form{gap:13px}.employee-editor-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px 12px}.employee-editor-media{display:grid;grid-template-columns:120px minmax(0,1fr);gap:16px;align-items:center;padding:13px;border:1px solid var(--border,#e5e7eb);border-radius:13px;background:var(--surface-soft,#f8fafc)}.employee-editor-photo{display:grid;width:120px;height:120px;place-items:center;overflow:hidden;color:#718096;background:#fff;border:1px dashed #cbd5e1;border-radius:18px}.employee-editor-photo img{width:100%;height:100%;object-fit:cover}.employee-editor-photo-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.employee-editor-photo-actions>small{flex-basis:100%;color:var(--text-muted,#64748b)}.employee-editor-pay{border:1px solid rgba(99,102,241,.18);background:linear-gradient(180deg,rgba(248,250,255,.98),rgba(255,255,255,.98));border-radius:13px;padding:12px 13px}.preset-custom-select{display:grid;gap:8px}.employee-pay-note{font-size:12px;line-height:1.5;color:var(--text-muted,#64748b);margin-top:8px}@container (max-width:760px){.employee-editor-grid{grid-template-columns:1fr 1fr}}@container (max-width:520px){.employee-editor-grid{grid-template-columns:1fr}.employee-editor-media{grid-template-columns:1fr;justify-items:center}.employee-editor-photo-actions{justify-content:center}.employee-editor-photo-actions>small{text-align:center}}
      `}</style>
      <form className="form-stack employee-editor-form" onSubmit={(event) => void submit(event)}>
        <input type="hidden" {...form.register('profile_picture_path')} />
        <section className="employee-editor-media">
          <div className="employee-editor-photo">
            {currentPhoto ? (
              <img src={currentPhoto} alt="Employee profile preview" />
            ) : (
              <UserRound size={42} aria-hidden="true" />
            )}
          </div>
          <div className="employee-editor-photo-actions">
            <label className="button button--secondary button--small">
              <ImagePlus size={17} />
              {currentPhoto ? 'Replace photo' : 'Choose profile photo'}
              <input
                className="sr-only"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(event) => {
                  const file = event.target.files?.[0] ?? null
                  setImageError(null)
                  if (file && !employeeImageTypes.has(file.type)) {
                    setImageError('Use a JPG, PNG, or WebP employee photo.')
                    event.currentTarget.value = ''
                    return
                  }
                  if (file && file.size > employeeImageMaxSize) {
                    setImageError('Employee photos must be 5 MB or smaller.')
                    event.currentTarget.value = ''
                    return
                  }
                  setImageFile(file)
                  event.currentTarget.value = ''
                }}
              />
            </label>
            {currentPhoto ? (
              <Button
                type="button"
                size="small"
                variant="ghost"
                icon={Trash2}
                onClick={() => {
                  setImageFile(null)
                  setSavedPhotoUrl('')
                  form.setValue('profile_picture_path', '', {
                    shouldDirty: true,
                  })
                }}
              >
                Remove photo
              </Button>
            ) : null}
            <small>One private JPG, PNG, or WebP image · maximum 5 MB.</small>
            {imageError ? <span className="field__error">{imageError}</span> : null}
          </div>
        </section>
        <SectionTitle title="Personal information" />
        <div className="employee-editor-grid">
          <Field
            label="Employee number"
            hint={
              record
                ? 'Generated automatically when this employee was added.'
                : 'Next number for this company. Confirmed when saved.'
            }
            error={nextNumber === null ? 'Employee number limit reached for this company.' : form.formState.errors.employee_no?.message}
          >
            <Input
              readOnly
              value={record ? record.employee_no ?? '' : nextNumber ?? ''}
              placeholder={nextNumber === null ? 'Unavailable' : 'Assigned on save'}
            />
          </Field>
          <Field label="Full name" required error={form.formState.errors.name?.message}>
            <Input {...form.register('name')} />
          </Field>
          <Field label="NIC">
            <Input {...form.register('nic')} />
          </Field>
          <Field label="Phone">
            <Input type="tel" {...form.register('phone')} />
          </Field>
          <Field label="Email" error={form.formState.errors.email?.message}>
            <Input type="email" {...form.register('email')} />
          </Field>
          <Field label="Date of birth" error={form.formState.errors.date_of_birth?.message}>
            <Input type="date" {...form.register('date_of_birth')} />
          </Field>
        </div>
        <SectionTitle title="Employment details" />
        {fingerprintConfigured && record && <p className="table-subtext">ERP status changes retain attendance and payroll history. Any linked fingerprint account must be enabled, disabled or removed on the machine. Check its UID in Attendance → Device management.</p>}
        <div className="employee-editor-grid">
          <Field label="Joined date" required>
            <Input type="date" {...form.register('joined_date')} />
          </Field>
          <Field label="Left date" error={form.formState.errors.left_date?.message}>
            <Input type="date" {...form.register('left_date')} />
          </Field>
          <Field label="Job role" error={form.formState.errors.job_role?.message}>
            <Controller control={form.control} name="job_role" render={({ field }) => (
              <PresetOrCustomSelect label="Job role" value={field.value} onChange={field.onChange}
                {...jobRoles} manualPlaceholder="Type job role" maxLength={100} />
            )} />
          </Field>
          <Field label="Department">
            <Controller control={form.control} name="department" render={({ field }) => (
              <PresetOrCustomSelect label="Department" value={field.value} onChange={field.onChange}
                {...departments} manualPlaceholder="Type department" maxLength={100} />
            )} />
          </Field>
          <Field label="Employment type">
            <Controller
              control={form.control}
              name="employment_type"
              render={({ field }) => (
                <PresetOrCustomSelect
                  label="Employment type"
                  value={field.value}
                  onChange={field.onChange}
                  options={staffOptions.employment_type}
                  manualPlaceholder="Type employment type"
                  maxLength={60}
                />
              )}
            />
          </Field>
          <Field label="Shift">
            <Controller
              control={form.control}
              name="shift"
              render={({ field }) => (
                <PresetOrCustomSelect
                  label="Shift"
                  value={field.value}
                  onChange={field.onChange}
                  options={staffOptions.shift}
                  manualPlaceholder="Type shift"
                  maxLength={60}
                />
              )}
            />
          </Field>
        </div>
        <SectionTitle title="Statutory identifiers & status" />
        <div className="employee-editor-grid">
          <Field label="EPF number">
            <Input {...form.register('epf_no')} />
          </Field>
          <Field label="ETF reference">
            <Input {...form.register('etf_ref')} />
          </Field>
          <Field label="Tax number">
            <Input {...form.register('tax_no')} />
          </Field>
          <Field label="Status">
            <Controller
              control={form.control}
              name="status"
              render={({ field }) => (
                <PopupSelect
                  label="Employee status"
                  value={field.value}
                  onChange={(value) => {
                    field.onChange(value)
                    if (value === 'active') form.setValue('left_date', '', { shouldValidate: true })
                    else if (!form.getValues('left_date')) form.setValue('left_date', localIsoDate(), { shouldValidate: true })
                  }}
                  options={[
                    {
                      value: 'active',
                      label: 'Active',
                      description: 'Available for work and payroll',
                    },
                    {
                      value: 'inactive',
                      label: 'Inactive',
                      description: 'Hidden from active employee choices; history retained',
                    },
                  ]}
                />
              )}
            />
          </Field>
        </div>
        <Field label="Address">
          <Textarea rows={2} {...form.register('address')} />
        </Field>
        <SectionTitle title="Qualifications & additional information" />
        <div className="employee-editor-grid">
          <Field label="Education qualifications">
            <Textarea
              rows={4}
              placeholder="Degrees, diplomas, certificates…"
              {...form.register('education_qualifications')}
            />
          </Field>
          <Field label="Other qualifications">
            <Textarea
              rows={4}
              placeholder="Trade skills, licences, training…"
              {...form.register('other_qualifications')}
            />
          </Field>
        </div>
        <Field label="Additional profile information">
          <Textarea rows={3} placeholder="Other relevant employee information" {...form.register('profile_notes')} />
        </Field>

        <section className="employee-editor-pay">
          <SectionTitle
            title="Pay terms"
            description="These saved rates are loaded automatically when this employee is selected for work or payroll."
          />
          <div className="employee-editor-grid">
            <Field label="Pay model" required>
              <Controller
                control={form.control}
                name="pay_model"
                render={({ field }) => (
                  <PopupSelect
                    label="Pay model"
                    value={field.value}
                    onChange={field.onChange}
                    options={[
                      { value: 'monthly', label: 'Monthly salary', description: 'Fixed monthly salary' },
                      { value: 'daily', label: 'Daily wage', description: 'Paid by attended work day' },
                      { value: 'hybrid', label: 'Hybrid', description: 'Monthly salary plus work claims' },
                      { value: 'piecework', label: 'Piecework', description: 'Paid from recorded output' },
                    ]}
                  />
                )}
              />
            </Field>
            <Field label="Monthly rate" error={form.formState.errors.monthly_rate?.message}>
              <Input
                type="number"
                min="0"
                step="0.01"
                disabled={payModel === 'daily' || payModel === 'piecework'}
                {...form.register('monthly_rate')}
              />
            </Field>
            <Field label="Daily rate" error={form.formState.errors.daily_rate?.message}>
              <Input
                type="number"
                min="0"
                step="0.01"
                disabled={payModel === 'monthly' || payModel === 'piecework'}
                {...form.register('daily_rate')}
              />
            </Field>
            <Field label="OT rate" hint="Enter 0 to use shift or salary settings.">
              <Input type="number" min="0" step="0.01" {...form.register('ot_rate')} />
            </Field>
            <Field label="Rates effective from" hint="Use the start date of this salary revision.">
              <Input type="date" min={form.watch('joined_date')} {...form.register('pay_effective_from')} />
            </Field>
            {(['employee_epf_rate', 'employer_epf_rate', 'employer_etf_rate'] as const).map((key, index) => (
              <Field key={key} label={['Employee EPF (%)', 'Employer EPF (%)', 'Employer ETF (%)'][index]!} error={form.formState.errors[key]?.message}>
                <Input type="number" min="0" max="100" step="0.01" {...form.register(key)} />
              </Field>
            ))}
            <Field label="Monthly Incentive" hint="Hourly Target = Monthly Incentive ÷ 200" error={form.formState.errors.monthly_incentive?.message}>
              <Input type="number" min="0" step="0.01" {...form.register('monthly_incentive')} />
            </Field>
            <Field label="Hourly Target">
              <output className="input">{money(hourlyIncentive)}</output>
            </Field>
            <Field label="8-hour Daily Target">
              <output className="input">{money(payForHours(8, hourlyIncentive))}</output>
            </Field>
          </div>
          <label className="check-field">
            <input type="checkbox" {...form.register('daily_on_conversion')} />
            <span>Count conversion days toward daily work</span>
          </label>
          <p className="employee-pay-note">
            Monthly and Hybrid employees require a monthly rate. Daily and Hybrid employees require a daily rate.
            Piecework is paid from recorded piecework claims. OT remains optional and is available when posting payroll.
          </p>
        </section>

        <SectionTitle title="Bank details" />
        <div className="employee-editor-grid">
          <Field label="Bank">
            <SavedSuggestionInput fieldKey="bank_name" enabled={open} presets={staffOptions.bank_name} maxLength={100} {...form.register('bank_name')} />
          </Field>
          <Field label="Branch">
            <SavedSuggestionInput fieldKey="bank_branch" enabled={open} contextKey={form.watch('bank_name')} maxLength={100} {...form.register('bank_branch')} />
          </Field>
          <Field label="Account name">
            <Input {...form.register('bank_account_name')} />
          </Field>
          <Field label="Account number">
            <Input {...form.register('bank_account_number')} />
          </Field>
        </div>
      </form>
    </Dialog>
  )
}

function timeInputValue(value: string | null | undefined, fallback = '') {
  return value ? value.slice(0, 5) : fallback
}

function clockMinutes(value: string) {
  const [hours = Number.NaN, minutes = Number.NaN] = value.split(':').map(Number)
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : 0
}

// Daily Work rounds the hourly incentive to cents before multiplying by hours.
function hourlyTargetFromIncentive(incentive: number) {
  return Math.round(Math.round(incentive * 100) / 200) / 100
}

function workHourBreakdown(
  inTime: string,
  outTime: string,
  settings: Pick<ShiftSettings, 'day_start' | 'day_end' | 'night_start' | 'night_end'>,
) {
  if (!inTime || !outTime) return { total: 0, day: 0, ot: 0 }
  const start = clockMinutes(inTime)
  let end = clockMinutes(outTime)
  if (end <= start) end += 1440
  const dayStart = clockMinutes(settings.day_start)
  let dayEnd = clockMinutes(settings.day_end)
  if (dayEnd <= dayStart) dayEnd += 1440
  const nightStart = clockMinutes(settings.night_start)
  let nightEnd = clockMinutes(settings.night_end)
  if (nightEnd <= nightStart) nightEnd += 1440
  const overlap = (left: number, right: number) => Math.max(0, Math.min(end, right) - Math.max(start, left)) / 60
  return {
    total: Number(((end - start) / 60).toFixed(2)),
    day: Number(Math.min(8, overlap(dayStart, dayEnd)).toFixed(2)),
    ot: Number((overlap(nightStart - 1440, nightEnd - 1440) + overlap(nightStart, nightEnd)).toFixed(2)),
  }
}

const defaultShiftSettings: ShiftSettings = {
  company_id: '',
  day_start: '08:30',
  day_end: '17:30',
  night_start: '17:30',
  night_end: '08:30',
}

function DailyWorkDialog({
  admin,
  canRequestLeave,
  open,
  year,
  record,
  attendanceRecord: providedAttendance,
  settings,
  settingsUnavailable,
  prefill,
  mutation,
  onAdvance,
  canAdjustOt,
  canViewOtPay,
  canReadCompensation,
  onClose,
}: {
  open: boolean
  year: number
  admin: boolean
  canRequestLeave: boolean
  record: DailyWork | null
  attendanceRecord: AttendanceDay | null
  settings?: AttendanceSettings | undefined
  settingsUnavailable: boolean
  prefill?: AttendancePrefill | undefined
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { id?: string | undefined; body: DailyWorkPayload }>>
  canAdjustOt: boolean
  canViewOtPay: boolean
  canReadCompensation: boolean
  onAdvance?: ((employee: Employee, date: string) => void) | undefined
  onClose: () => void
}) {
  const [manualHours, setManualHours] = useState('')
  const [summaryExpanded, setSummaryExpanded] = useState(false)
  const [recordAdvance, setRecordAdvance] = useState(false)
  const company = getActiveCompanyId() || ''
  const existingAttendance = useQuery({
    queryKey: ['attendance-days', company, record?.id, 'edit'],
    queryFn: ({ signal }) => api.list<AttendanceDay>('/attendance/days', {
      employee_id: record!.employee_id, from_date: record!.work_date, to_date: record!.work_date, page_size: 2,
    }, signal),
    enabled: open && !!record && !!settings && !providedAttendance,
  })
  const attendanceRecord = providedAttendance ?? existingAttendance.data?.items.find((day) => day.daily_work_id === record?.id)
  const form = useForm<DailyWorkValues>({
    resolver: zodResolver(dailyWorkSchema),
    defaultValues: {
      employee_id: record?.employee_id ?? prefill?.employeeId ?? '',
      work_date: record?.work_date ?? prefill?.date ?? dateForFiscalYear(year, localIsoDate()),
      is_absent: record?.is_absent ?? false,
      attendance_choice: attendanceRecord?.choice,
      absence_notice: attendanceRecord?.notice ?? undefined,
      scheduled_shift: attendanceRecord?.scheduled_shift ?? prefill?.scheduledShift,
      punch_ids: prefill?.punchIds,
      attendance_reason: '',
      in_time: timeInputValue(record?.in_time, prefill?.inTime ?? '08:30'),
      out_time: timeInputValue(record?.out_time, prefill?.outTime ?? '17:30'),
      target_hours: numberValue(record?.target_hours) || 8,
      target_percent: record ? numberValue(record.target_percent) : 100,
      activity: record?.activity ?? '',
      notes: record?.notes ?? '',
    },
  })
  const shiftQuery = useQuery({
    queryKey: ['shift-settings', company, 'daily-work-dialog'],
    queryFn: ({ signal }) => api.list<ShiftSettings>('/shift-settings', { page: 1, page_size: 1 }, signal),
    enabled: open,
  })
  const employeeId = form.watch('employee_id')
  const recordEmployeeQuery = useQuery({
    queryKey: ['employee', company, 'daily-target-dialog', employeeId],
    queryFn: ({ signal }) => api.get<Employee & { hourly_target?: number }>('/employees/' + employeeId, { fields: 'daily-work' }, signal),
    enabled: open && !!employeeId,
    staleTime: 0,
  })
  const activeEmployee = recordEmployeeQuery.data ?? null
  const workDate = form.watch('work_date')
  const modern = !!attendanceRecord || (!!settings && settings.mode !== 'off' && workDate >= settings.effective_date)
  const historicalDate = !!activeEmployee?.pay_effective_from && workDate < activeEmployee.pay_effective_from
  const compensationQuery = useQuery({
    queryKey: ['employee-compensation', company, activeEmployee?.id, workDate],
    queryFn: ({ signal }) => fetchStaffRows<EmployeeCompensationHistory>(
      '/employees/' + activeEmployee!.id + '/compensation-history', { to_date: workDate }, signal),
    enabled: open && modern && historicalDate && canReadCompensation && !attendanceRecord,
    select: (rows) => [...rows].sort((a, b) => b.effective_from.localeCompare(a.effective_from)
      || (b.changed_at ?? '').localeCompare(a.changed_at ?? ''))[0],
  })
  const rules = useAttendanceRules(company, open && modern, workDate)
  const rule = attendanceRuleForDate(rules.data?.items, workDate)
  const monthAttendance = useQuery({
    queryKey: ['attendance-days', company, activeEmployee?.id, workDate, 'late-allowance'],
    queryFn: ({signal}) => fetchStaffRows<AttendanceDay>('/attendance/days', {
      employee_id: activeEmployee!.id, from_date: workDate.slice(0,7)+'-01', to_date: workDate,
    }, signal),
    enabled: open && modern && !!activeEmployee?.id && !!rule.monthly_late_allowance,
  })
  const choice = form.watch('attendance_choice') ?? (form.watch('is_absent') ? 'absent' : 'present')
  const lookupScans = open && modern && !!employeeId && !!workDate && !record && !prefill
  const scans = useQuery({
    queryKey: ['attendance-punch-pairs', company, 'daily-work', employeeId, workDate],
    queryFn: async ({signal}) => {
      const result = await api.list<AttendancePunchPair>('/attendance/punch-pairs', {
        employee_id: employeeId, from_date: workDate, to_date: workDate, page_size: 1,
      }, signal)
      return result.items.find(row => row.employee_id === employeeId && row.work_date === workDate) ?? null
    },
    enabled: lookupScans,
    staleTime: 0,
    ...attendancePolling(useAttendanceRefresh(company, lookupScans)),
  })
  const pair = lookupScans ? scans.data : undefined
  const scannedIn = pair?.in_at ? localPunchTime(pair.in_at) : null
  const scannedOut = pair?.out_at ? localPunchTime(pair.out_at) : null
  const editedTimes = useRef({in:false, out:false, shift:false})
  function resetScanSelection() {
    editedTimes.current = {in:false, out:false, shift:false}
    form.setValue('scheduled_shift', undefined)
    form.clearErrors(['in_time','out_time','scheduled_shift'])
  }
  const roster = activeEmployee?.shift?.trim().toLowerCase()
  const scheduledShift = form.watch('scheduled_shift')
  const rosterAssignment = useQuery({
    queryKey: ['attendance-roster', company, activeEmployee?.id, workDate],
    queryFn: ({signal}) => api.list<{ scheduled_shift: 'day' | 'night' | 'off'; scheduled_half?: boolean; template_key?: string | null; holiday_template?: NamedShiftTemplate | null }>('/attendance/roster', {
      effective: true,
      employee_id: activeEmployee!.id, from_date: workDate, to_date: workDate, page_size: 1,
    }, signal),
    enabled: open && modern && !!activeEmployee?.id && !!workDate,
  })
  useEffect(() => {
    const assigned = pair?.scheduled_shift ?? rosterAssignment.data?.items[0]?.scheduled_shift
    if (!record && !prefill?.scheduledShift && !editedTimes.current.shift && (assigned || rosterAssignment.isSuccess))
      form.setValue('scheduled_shift', assigned === 'off' ? undefined : assigned)
  }, [employeeId, workDate, pair?.scheduled_shift, rosterAssignment.data, rosterAssignment.isSuccess, form, record, prefill])
  const requiresShift = modern && (roster === 'rotating' || roster === 'flexible') && choice === 'present'
  const night = (scheduledShift || roster) === 'night'
  const absenceNotice = form.watch('absence_notice')
  const [selectedDay, setSelectedDay] = useState<DailyWork['day_type']>()
  const [coverType, setCoverType] = useState<'weekday' | 'saturday'>('weekday')
  const [leaveDate, setLeaveDate] = useState('')
  const [extras, setExtras] = useState<{description:string,amount:string}[]>([])
  const allowance = Math.round(extras.reduce((sum,row)=>sum+Number(row.amount),0)*100)/100
  const allowanceNote = extras.length===1 ? extras[0]?.description ?? '' : extras.length+' daily allowances'
  const shift = shiftQuery.data?.items[0] ?? defaultShiftSettings
  const holidayTemplate = rosterAssignment.data?.items[0]?.holiday_template
  const selectedTemplate = holidayTemplate ?? rule.shift_templates?.[rosterAssignment.data?.items[0]?.template_key ?? '']
  const namedTemplate = selectedTemplate?.shift === (night ? 'night' : 'day') ? selectedTemplate : undefined
  const namedStart = namedTemplate?.start
  const namedEnd = namedTemplate?.end
  const namedPolicy = namedTemplate?.policy
  const savedPolicy = attendanceRecord?.scheduled_shift === (night ? 'night' : 'day') ? attendanceRecord.template_policy : null
  const shiftPolicy = savedPolicy ?? namedPolicy ?? rule.shift_policies?.[night ? 'night' : 'day']
  const special = shiftPolicy?.special_ot
  const weekday = new Date(workDate).getUTCDay()
  const holiday = (!night && namedTemplate === holidayTemplate && special?.mode === 'full' && !!holidayTemplate) || weekday===0 || !!shift.ot_holidays?.includes(workDate)
  const coverHours = coverType==='saturday' ? shift.saturday_cover_hours ?? 5 : shift.weekday_cover_hours ?? 8
  const fullOt = holiday || special?.mode === 'full'
  const canChooseCovering = holiday && !night && !!employeeId
  const dayType = modern && choice === 'present'
    ? !fullOt ? 'normal' : selectedDay === 'covering' && canChooseCovering ? 'covering' : 'ot'
    : undefined
  useEffect(() => {
    if (rosterAssignment.isSuccess && !fullOt) setSelectedDay(undefined)
  }, [rosterAssignment.isSuccess, fullOt, employeeId, workDate])
  const covering = dayType === 'covering'
  const otOnly = dayType === 'ot'
  const allowExtra = !!employeeId && !!dayType && !otOnly
  const leaveQuery = useQuery({
    queryKey: ['attendance-days', company, employeeId, workDate, 'covering'],
    queryFn: ({ signal }) => fetchStaffRows<AttendanceDay>('/attendance/days', {
      employee_id: employeeId, to_date: workDate,
    }, signal, true),
    enabled: open && covering && !!workDate,
  })
  const eligibleLeaves = (leaveQuery.data ?? []).filter(day => {
    const dow = new Date(day.work_date).getUTCDay()
    return day.employee_id === employeeId && day.choice === 'absent' && day.notice && day.work_date < workDate
      && !day.claimed_payroll_id && (!day.covered || day.work_date === record?.leave_date)
      && day.template_policy?.special_ot?.mode !== 'full' && !shift.ot_holidays?.includes(day.work_date) && dow !== 0
  })
  const leaves = eligibleLeaves.filter(day => (new Date(day.work_date).getUTCDay() === 6) === (coverType === 'saturday'))
  const [coverInput, setCoverInput] = useState<string | null>(null)
  const savedProduction = record?.work_date === workDate ? numberValue(record.production_total) : 0
  useEffect(() => {
    setCoverInput(savedProduction > 0 ? String(numberValue(record?.production_cover)) : null)
  }, [open, employeeId, workDate, record?.production_cover, savedProduction])
  const production = useQuery({
    queryKey: ['open-earnings', company, employeeId, workDate, 'production'],
    queryFn: ({ signal }) => fetchStaffRows<OpenEarning>('/open-earnings', {
      employee_id: employeeId, from_date: workDate, to_date: workDate,
    }, signal, true),
    enabled: open && !!employeeId && !!workDate && canReadCompensation && choice === 'present',
    select: rows => rows.filter(row => row.work_date === workDate && row.employee_id === employeeId &&
      ['conversion_worker','conversion_piecework'].includes(row.source_type)),
  })
  useEffect(() => {
    if (!open) return
    editedTimes.current = {in:false, out:false, shift:false}
    setSummaryExpanded(false)
    setRecordAdvance(false)
    setSelectedDay(record?.day_type ?? undefined)
    setCoverType(record?.covering_type ?? 'weekday')
    setLeaveDate(record?.leave_date ?? '')
    setExtras(record?.allowance_items?.length ? record.allowance_items.map(item=>({...item,amount:String(item.amount)}))
      : Number(record?.extra_allowance)>0 ? [{description:record?.allowance_note ?? '', amount:String(record?.extra_allowance)}] : [])
    const savedAdjustment = attendanceRecord?.manual_ot_minutes ?? 0
    setManualHours(savedAdjustment ? String(Number((savedAdjustment / 60).toFixed(2))) : '')
    form.reset({
      employee_id: record?.employee_id ?? prefill?.employeeId ?? '',
      work_date: record?.work_date ?? prefill?.date ?? dateForFiscalYear(year, localIsoDate()),
      is_absent: record?.is_absent ?? false,
      attendance_choice: attendanceRecord?.choice,
      absence_notice: attendanceRecord?.notice ?? undefined,
      scheduled_shift: attendanceRecord?.scheduled_shift ?? prefill?.scheduledShift,
      punch_ids: prefill?.punchIds,
      attendance_reason: '',
      in_time: timeInputValue(record?.in_time, prefill?.inTime ?? '08:30'),
      out_time: timeInputValue(record?.out_time, prefill?.outTime ?? '17:30'),
      target_hours: numberValue(record?.target_hours) || 8,
      target_percent: record ? numberValue(record.target_percent) : 100,
      activity: record?.activity ?? '',
      notes: record?.notes ?? '',
    })
  }, [open, record, attendanceRecord?.id, attendanceRecord?.choice, attendanceRecord?.manual_ot_minutes,
    attendanceRecord?.notice, attendanceRecord?.scheduled_shift, prefill, year, form])
  useEffect(() => {
    if (!open || record || prefill) return
    // An incomplete scan must not acquire a fabricated IN or OUT from the shift.
    const waiting = lookupScans && !scans.isSuccess
    const start = (pair || waiting) ? scannedIn?.time ?? '' : timeInputValue(namedStart ?? (modern && night ? shift.night_start : shift.day_start))
    const end = (pair || waiting) ? scannedOut?.time ?? '' : timeInputValue(namedEnd ?? (modern && night ? shift.night_end : shift.day_end))
    if (!editedTimes.current.in) form.setValue('in_time', start)
    if (!editedTimes.current.out) form.setValue('out_time', end)
  }, [open, record, prefill, form, modern, night, namedStart, namedEnd, shift, lookupScans,
    scans.isSuccess, pair, scannedIn?.time, scannedOut?.time, employeeId, workDate])
  const isAbsent = form.watch('is_absent')
  const inTime = form.watch('in_time')
  const outTime = form.watch('out_time')
  const scheduledHalfCutoff = rosterAssignment.data?.items[0]?.scheduled_half ? (namedPolicy ?? rule.shift_policies?.[night?'night':'day'])?.half_day_cutoff : undefined
  const effectiveShift = attendanceRecord?.shift_start && attendanceRecord.shift_end && attendanceRecord.scheduled_shift === (night ? 'night' : 'day')
    ? { ...shift, ...(night ? { night_start: attendanceRecord.shift_start, night_end: attendanceRecord.shift_end }
      : { day_start: attendanceRecord.shift_start, day_end: attendanceRecord.shift_end }) }
    : namedTemplate ? {...shift, ...(night ? {night_start:namedTemplate.start,night_end:scheduledHalfCutoff ?? namedTemplate.end} : {day_start:namedTemplate.start,day_end:scheduledHalfCutoff ?? namedTemplate.end})}
    : scheduledHalfCutoff ? {...shift, ...(night ? {night_end:scheduledHalfCutoff} : {day_end:scheduledHalfCutoff})} : shift
  const shiftStart = night ? effectiveShift.night_start : effectiveShift.day_start
  const shiftEnd = night ? effectiveShift.night_end
    : (covering && coverType === 'saturday') || (dayType === 'normal' && weekday === 6)
      ? [effectiveShift.day_end, shift.saturday_end ?? '13:00'].sort()[0]!
      : effectiveShift.day_end
  const timeline = shiftTimeline(inTime, outTime, shiftStart, shiftEnd)
  const arrivalDate = shiftCalendarDate(workDate, timeline.arrival)
  const departureDate = shiftCalendarDate(workDate, timeline.departure)
  const linkedPair = pair && (pair.status === 'ready' || pair.status === 'review') && pair.pair_ids && scannedIn && scannedOut
    && scannedIn.date === workDate && scannedIn.time === inTime && scannedOut.time === outTime
    && (!pair.scheduled_shift || pair.scheduled_shift === (night ? 'night' : 'day'))
  const fingerprint = prefill ?? (linkedPair ? {
    date: workDate, outDate: scannedOut.date, outTime: scannedOut.time, punchIds: pair.pair_ids,
  } : undefined)
  const checkingFingerprintShift = !!fingerprint && (recordEmployeeQuery.isLoading || shiftQuery.isLoading || rosterAssignment.isLoading)
  const checkoutOutsideShift = !!fingerprint?.punchIds && !isAbsent && !checkingFingerprintShift && (
    !isFingerprintCheckoutWithinShift(fingerprint.date, fingerprint.outDate, fingerprint.outTime, shiftStart, shiftEnd)
    || arrivalDate !== fingerprint.date || departureDate !== fingerprint.outDate
  )
  const previewOutTime = checkoutOutsideShift || checkingFingerprintShift ? '' : outTime
  const scheduledHours = calculateAttendance(isAbsent ? '' : inTime, previewOutTime,
    night ? effectiveShift : { ...effectiveShift, day_end: shiftEnd }, night, rule.rounding_minutes, shiftPolicy)
  // Match private.ot_day_minutes. Time outside 08:00–17:00 stays fully payable.
  const daytimeMinutes = Math.min(timeline.departure, 17 * 60) - Math.max(timeline.arrival, 8 * 60)
  const mealMinutes = otOnly && scheduledHours.total > 0 ? Math.max(0, daytimeMinutes - 480) : 0
  const rawAttendance = otOnly
    ? { total: scheduledHours.total, day: 0, ot: scheduledHours.total - mealMinutes / 60, late: 0, blocks: 0 }
    : covering ? { ...scheduledHours, day: Math.min(coverHours, scheduledHours.day) } : scheduledHours
  const otEnabled = otOnly || (shiftPolicy?.ot_enabled ?? !night)
  const showManual = modern && !isAbsent && otEnabled && canAdjustOt
  const adjustment = modern && !isAbsent && otEnabled ? manualOtMinutes(manualHours) : 0
  const autoMinutes = Math.round(rawAttendance.ot * 60)
  const finalMinutes = autoMinutes + (adjustment ?? 0)
  const otError = adjustment === null ? 'Enter signed hours, e.g. +1.5 or -1 (up to 2 decimal places).'
    : finalMinutes < 0 ? 'The deduction exceeds Auto OT.'
    : finalMinutes > 1440 ? 'Final OT cannot exceed 24 hours.' : undefined
  const monthUsed = (monthAttendance.data ?? []).filter(row => row.work_date < workDate)
    .reduce((sum, row) => sum + (row.late_allowance_used ?? 0), 0)
  const allowanceRemaining = Math.max(0, (rule.monthly_late_allowance ?? 0) - monthUsed)
  const eligibleLate = Math.max(0,rawAttendance.late-(shiftPolicy?.late_grace_minutes ?? 0))
  const allowanceCovered = Math.min(eligibleLate, allowanceRemaining)
  const attendancePreview = {
    ...rawAttendance,
    blocks: Math.ceil((eligibleLate - allowanceCovered) / rule.rounding_minutes),
  }
  const worked = isAbsent ? { total: 0, day: 0, ot: 0 } : modern ? attendancePreview : workHourBreakdown(inTime, previewOutTime, shift)
  const showOtPay = canViewOtPay && !isAbsent && (!modern || otEnabled)
  const previewShift = night ? 'night' : 'day'
  const otPricing = useQuery({
    queryKey: ['daily-work-ot-rate', company, activeEmployee?.id, workDate, previewShift, record?.id],
    queryFn: ({ signal }) => api.get<OtPricing>('/attendance/ot-rate', {
      employee_id: activeEmployee!.id, work_date: workDate, shift: previewShift, work_id: record?.id,
    }, signal),
    enabled: open && showOtPay && !!activeEmployee?.id && !!workDate && (!requiresShift || !!scheduledShift),
    retry: false,
  })
  const pricing = otPricing.data
  const validTimes = !!inTime && !!previewOutTime && inTime !== previewOutTime
  const pricingReady = otPricing.isSuccess && !otPricing.isFetching && !existingAttendance.isFetching
    && shiftQuery.isSuccess && (!modern || (rules.isSuccess && !rosterAssignment.isLoading))
  const otPay = showOtPay && pricingReady && pricing && !otError && validTimes
    ? modern
      ? previewOtPay(pricing, timeline, autoMinutes, adjustment ?? 0)
      : { rate: pricing.rate, amount: payForHours(worked.ot, pricing.rate) }
    : null
  const previousHourlyRate = attendanceRecord?.outcome === 'present' ? attendanceRecord.hourly_rate : undefined
  const lateDeduction = previousHourlyRate != null
    ? Math.round(attendancePreview.blocks * numberValue(previousHourlyRate) * rule.rounding_minutes / 60 * 100) / 100
    : historicalDate
      ? compensationQuery.data?.monthly_incentive != null && numberValue(compensationQuery.data.monthly_rate) > 0
        ? lateAmount(attendancePreview.blocks, { ...activeEmployee, monthly_rate: numberValue(compensationQuery.data.monthly_rate), monthly_incentive: compensationQuery.data.monthly_incentive }, rule.rounding_minutes, rule.salary_divisor)
        : null
      : lateAmount(attendancePreview.blocks, activeEmployee, rule.rounding_minutes, rule.salary_divisor)
  useEffect(() => {
    if (isAbsent) {
      form.setValue('target_hours', 0, { shouldValidate: true })
      form.setValue('target_percent', 0, { shouldValidate: true })
      return
    }
    const maximum = modern ? Math.round(worked.day * 100) / 100 : worked.total > 0 ? Math.min(8, worked.total) : 8
    const current = numberValue(form.getValues('target_hours'))
    if (current <= 0 || current > maximum || (!record && !form.formState.dirtyFields.target_hours)) form.setValue('target_hours', maximum, { shouldValidate: true })
    if ((!record || record.is_absent) && !form.formState.dirtyFields.target_percent && numberValue(form.getValues('target_percent')) === 0)
      form.setValue('target_percent', 100, { shouldValidate: true })
  }, [isAbsent, worked.total, worked.day, modern, form, record])
  // An explicit replacement uses the incentive selected by the Daily Work writer.
  const incentive = activeEmployee?.monthly_incentive
  const hourlyTarget = incentive != null ? hourlyTargetFromIncentive(numberValue(incentive)) : activeEmployee?.hourly_target
  const rateChanged = record && !record.is_absent && record.work_date === workDate && hourlyTarget != null
    && record.hourly_target != null && numberValue(record.hourly_target) !== hourlyTarget
  const targetHours = numberValue(form.watch('target_hours'))
  const otTargetRate = hourlyTarget == null ? undefined : hourlyTarget * (special?.target ?? 1)
  const dailyTarget = hourlyTarget == null ? undefined : payForHours(targetHours, hourlyTarget)
  const targetPercent = numberValue(form.watch('target_percent'))
  const grossTarget = dailyTarget == null ? undefined
    : Math.round(Math.round(dailyTarget * 100) * Math.round(targetPercent * 100) / 10000) / 100
  // Saved sources may have been paid since the original entry. Add only new earnings on correction.
  const productionRows = production.data ?? []
  const productionTotal = productionRows.reduce((cents, row) =>
    cents + (savedProduction && record?.production_source_ids?.includes(row.source_id) ? 0 : Math.round(numberValue(row.amount) * 100)),
    Math.round(savedProduction * 100)) / 100
  const canCover = !isAbsent && !otOnly && canReadCompensation
  const autoCover = canCover ? Math.min(productionTotal, grossTarget ?? 0) : 0
  const cover = canCover && coverInput !== null ? Number(coverInput) : autoCover
  const coverError = canCover && (coverInput === '' || !Number.isFinite(cover) || cover < 0 || cover > autoCover || Number(cover.toFixed(2)) !== cover)
    ? 'Enter an amount from 0 to ' + money(autoCover) + ' with up to two decimals.' : undefined
  const targetAmount = grossTarget == null || coverError ? undefined : Math.round((grossTarget - cover) * 100) / 100
  const checkingProduction = canCover && (production.isFetching || production.isError)
  const otTargetAmount = modern && otTargetRate != null ? payForHours(finalMinutes / 60, otTargetRate) : 0
  const fullOtHours = modern ? finalMinutes / 60 : worked.ot
  const fullOtTarget = modern ? otTargetAmount : payForHours(fullOtHours, hourlyTarget ?? 0)
  const fullAmount = checkingProduction || !validTimes || targetAmount == null || otError || (showOtPay && fullOtHours > 0 && !otPay)
    ? undefined
    : productionTotal + (otOnly ? 0 : targetAmount) + (otPay?.amount ?? 0) + fullOtTarget + (allowExtra ? allowance : 0)
  const targetMoney = (value: number | undefined) => isAbsent ? money(0)
    : recordEmployeeQuery.isFetching ? 'Loading…' : recordEmployeeQuery.isError || value == null ? '—' : money(value)
  const reducedCover = canCover && cover < autoCover
  const needsReason = reducedCover || modern && !!((canAdjustOt && adjustment) || record || (prefill && !prefill.punchIds) || (pair && !isAbsent && !linkedPair))
  function confirmReset() {
    const hasDraft = extras.length || manualHours || leaveDate || coverInput !== null ||
      form.getValues('attendance_reason') || editedTimes.current.in || editedTimes.current.out || editedTimes.current.shift
    return !hasDraft || window.confirm('Changing the employee or date resets allowances, manual OT, production cover, leave and correction details. Shift and scan times may also change. Continue?')
  }
  function resetWorkDetails() {
    if (!record && !prefill) resetScanSelection()
    setSelectedDay(undefined)
    setCoverType('weekday')
    setManualHours('')
    setLeaveDate('')
    setExtras([])
    form.setValue('attendance_reason', '')
    form.clearErrors('attendance_reason')
  }
  function saveIssue() {
    if (settingsUnavailable || existingAttendance.isError || (modern && rules.isError) ||
      (modern && !isAbsent && (shiftQuery.isError || rosterAssignment.isError)) ||
      (employeeId && !isAbsent && recordEmployeeQuery.isError) || (canCover && production.isError))
      return 'Resolve the loading error before saving.'
    if (pair?.status === 'recorded') return 'Open the existing daily work record to edit it.'
    if (checkoutOutsideShift) return 'Verify the shift and OUT scan.'
    if (requiresShift && !scheduledShift) return 'Select the actual shift.'
    if (pair && !isAbsent && (!inTime || !outTime)) return 'Complete the missing scan times.'
    if (holiday && dayType === 'normal') return 'Select OT Day or Covering Day.'
    if (covering) {
      if (!holiday) return 'Select a holiday for covering.'
      if (night) return 'Select the day shift for covering.'
      if (leaveQuery.isError) return 'Retry the leave lookup or select OT Day.'
      if (!leaveQuery.isSuccess || leaveQuery.isFetching) return 'Checking eligible leave dates…'
      if (!eligibleLeaves.length) return 'No earlier reported, uncovered and unclaimed absence. Select OT Day or check the absence record.'
      if (!leaves.length) return coverType === 'weekday' ? 'Select Saturday Covering to see eligible leave.' : 'Select Weekday Covering to see eligible leave.'
      if (worked.day < coverHours) return 'Covering requires ' + coverHours + ' regular hours.'
      if (!leaves.some(day => day.work_date === leaveDate)) return 'Select an eligible leave date.'
    }
    if (allowExtra && extras.some(row => !row.description.trim() || !(Number(row.amount) > 0)))
      return 'Enter a description and positive amount for each allowance.'
    if (coverError) return 'Check the amount covered by production.'
    if (otError) return otError
    if ((lookupScans && scans.isPending) || checkingProduction || existingAttendance.isFetching ||
      (employeeId && !isAbsent && recordEmployeeQuery.isFetching) || checkingFingerprintShift ||
      (modern && !rules.isSuccess) || (modern && !isAbsent && (!shiftQuery.isSuccess || rosterAssignment.isLoading)))
      return 'Checking daily work details…'
    return undefined
  }
  const issue = saveIssue()
  const submit = () => {
    if (issue || mutation.isPending) return
    if (needsReason && !form.getValues('attendance_reason')?.trim()) {
      form.setError('attendance_reason', { message: adjustment ? 'Enter an adjustment reason.' : 'Enter a reason for the correction.' }, { shouldFocus: true })
      return
    }
    form.setValue('attendance_choice', modern ? choice : undefined)
    return form.handleSubmit((body) =>
    mutation.mutate({
      id: record?.id,
      body: {
        ...body,
        ...(canCover && productionTotal > 0 ? { production_total: productionTotal, production_cover: cover } : {}),
        day_type: dayType,
        covering_type: covering ? coverType : undefined,
        leave_date: covering ? leaveDate : undefined,
        allowance_items: allowExtra && extras.length ? extras.map(row=>({description:row.description.trim(),amount:Number(row.amount)})) : undefined,
        extra_allowance: allowExtra && allowance ? Number(allowance) : undefined,
        allowance_note: allowExtra && Number(allowance) ? allowanceNote.trim() : undefined,
        attendance_choice: modern ? choice : undefined,
        attendance_reason: needsReason ? body.attendance_reason : undefined,
        manual_ot_minutes: modern && !body.is_absent && canAdjustOt && (adjustment || attendanceRecord?.manual_ot_minutes)
          ? adjustment ?? undefined : undefined,
        scheduled_shift: modern && !body.is_absent ? (scheduledShift || (roster === 'night' ? 'night' : 'day')) : undefined,
        absence_notice: modern && choice === 'absent' ? body.absence_notice : undefined,
        punch_ids: modern && !body.is_absent ? fingerprint?.punchIds ?? undefined : undefined,
        activity: modern && body.is_absent ? '' : body.activity,
        notes: modern && body.is_absent ? '' : body.notes,
        in_time: body.is_absent ? undefined : body.in_time,
        out_time: body.is_absent ? undefined : body.out_time,
        target_hours: body.is_absent ? 0 : body.target_hours,
        target_percent: body.is_absent || otOnly ? 0 : body.target_percent,
      },
    }, {
      onSuccess: () => {
        if (recordAdvance && activeEmployee && onAdvance) onAdvance(activeEmployee, body.work_date)
      },
    }),
    )()
  }

  const shortLeave = useDailyShortLeave({
    open: open && canRequestLeave, admin, company, date: workDate,
    employee: activeEmployee?.id === employeeId ? activeEmployee : null,
    attendanceEnabled: modern && !!settings && settings.mode !== 'off' && workDate >= settings.effective_date,
    present: choice === 'present' && !isAbsent,
    shift: requiresShift && !scheduledShift ? undefined : night ? 'night' : 'day',
    restrictedDay: fullOt || !!holidayTemplate || !!rosterAssignment.data?.items[0]?.scheduled_half ||
      rosterAssignment.data?.items[0]?.scheduled_shift === 'off' || attendanceRecord?.departure_status === 'half_day',
    locked: !!(record?.claimed_payroll_id || record?.attendance_claimed_payroll_id || attendanceRecord?.claimed_payroll_id),
    loadingShift: shiftQuery.isLoading || rosterAssignment.isLoading || existingAttendance.isLoading,
    shiftError: shiftQuery.isError || rosterAssignment.isError || existingAttendance.isError,
  })

  return (
    <>
    <Dialog
      open={open}
      title={record ? 'Correct Daily Work' : 'Record Daily Work'}
      description="Review attendance and earnings before saving."
      size="workspace"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          {issue && <span className="work-issue" role="status">{issue}</span>}
          <Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button loading={mutation.isPending} type="submit" form="daily-work-entry" disabled={!!issue}>
            {recordAdvance ? 'Save & record advance' : 'Save Daily Work'}
          </Button>
        </>
      }
    >
      <form id="daily-work-entry" className="work-entry" onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <div className="work-editor">
          {checkoutOutsideShift && <p role="alert">The OUT scan falls outside this shift. Select the actual OUT scan or enter verified times in Daily Work.</p>}
          <section className="work-fields">
            <h3>Employee and attendance</h3>
            <RemoteSelect<Employee>
              label="Employee"
              endpoint="/employees"
              queryKey="daily-work-employee"
              query={{ status: 'active' }}
              value={employeeId}
              onChange={(value) => {
                if (value === employeeId || !confirmReset()) return
                form.setValue('employee_id', value, { shouldValidate: true })
                resetWorkDetails()
              }}
              optionValue={(employee) => employee.id}
              optionLabel={(employee) => `${employee.name} · ${employee.employee_no || 'No number'}`}
              required
              disabled={Boolean(record || prefill)}
              error={form.formState.errors.employee_id?.message}
              selectedLabel={
                record
                  ? `${record.employee_name || 'Current employee'} · ${record.employee_no || record.employee_id.slice(0, 8)}`
                  : activeEmployee?.name
              }
            />
            <Field label="Work date" required error={form.formState.errors.work_date?.message}>
              <Input type="date" min={`${year}-01-01`} max={`${year}-12-31`} value={workDate}
                {...form.register('work_date')} onChange={event => {
                  const next = event.target.value
                  if (next === workDate || !confirmReset()) return
                  form.setValue('work_date', next, { shouldValidate: true, shouldDirty: true })
                  resetWorkDetails()
                }} />
            </Field>
            {modern ? <Field label="Attendance"> <select className="input" value={choice} onChange={(event) => {
                const next = event.target.value as AttendanceDay['choice']
                form.setValue('attendance_choice', next)
                form.setValue('is_absent', next !== 'present')
                form.setValue('absence_notice', undefined)
                setManualHours('')
              }}>
                <option value="present">Present</option><option value="absent">Absent</option><option value="no_pay">No Pay</option>
              </select></Field> : <label className="work-check">
                <input type="checkbox" {...form.register('is_absent')} />
                <span>Absent / No Pay</span>
              </label>}
            {dayType && <Field label="Day type" required>
              <select className="input" value={dayType} onChange={event => {
                setSelectedDay(event.target.value as DailyWork['day_type'])
                setManualHours('')
              }}>
                <option value="normal" disabled={holiday || special?.mode==='full'}>{special?.mode==='half' ? 'Half OT Day' : 'Normal Day'}</option>
                <option value="ot" disabled={!fullOt}>OT Day</option>
                <option value="covering" disabled={!canChooseCovering}>Covering Day</option>
              </select>
            </Field>}
            {covering && <>
              {worked.day < coverHours && <p role="status">Check the shift times. Covering requires {coverHours} regular hours.</p>}
              <Field label="Covering type" required error={night ? 'Select the day shift for covering.' : undefined}>
                <select className="input" value={coverType} onChange={event => {
                  setCoverType(event.target.value === 'weekday' ? 'weekday' : 'saturday')
                  setLeaveDate('')
                }}>
                  <option value="weekday">Weekday Covering</option>
                  <option value="saturday">Saturday Covering</option>
                </select>
              </Field>
              <Field label="Leave date" required hint={coverHours+' regular hours · OT starts at '+shiftEnd}>
                <select className="input" value={leaveDate} onChange={event => setLeaveDate(event.target.value)}>
                  <option value="">{!employeeId ? 'Select employee first' : leaveQuery.isLoading ? 'Loading…'
                    : leaves.length ? 'Select reported absence' : 'No eligible leave dates'}</option>
                  {leaves.map(day => <option key={day.id} value={day.work_date}>{shortDate(day.work_date)}</option>)}
                </select>
              </Field>
              {leaves.length > 0 && <Field label="Find leave by date" error={leaveDate && !leaves.some(day=>day.work_date===leaveDate) ? 'Choose a reported, unclaimed absence from the list.' : undefined}>
                <Input type="date" value={leaveDate} max={shiftCalendarDate(workDate,-1440)} onChange={event=>setLeaveDate(event.target.value)} />
              </Field>}
              {leaveQuery.isError && <ErrorState error={leaveQuery.error} onRetry={() => void leaveQuery.refetch()} />}
            </>}
            {modern && choice === 'absent' && <Field label="Was the absence reported?" required error={form.formState.errors.absence_notice?.message}>
              <select className="input" value={absenceNotice === undefined ? '' : String(absenceNotice)}
                onChange={(event) => form.setValue('absence_notice', event.target.value === '' ? undefined : event.target.value === 'true')}>
                <option value="">Select Yes or No</option><option value="true">Yes</option><option value="false">No</option>
              </select>
            </Field>}
            {!isAbsent && (namedTemplate || attendanceRecord?.template_label) && <Card>
              <strong>{holidayTemplate && namedTemplate && 'Holiday · '}{namedTemplate?.name ?? attendanceRecord?.template_label}</strong>
              <span className="table-subtext">{shiftStart} – {shiftEnd}</span>
              {special && <small>{special.factor}× {special.basis==='basic'?'basic hourly':'employee OT'} rate · {special.target}× OT target</small>}
            </Card>}
            {modern && !isAbsent && (roster === 'rotating' || roster === 'flexible' || attendanceRecord || !!rosterAssignment.data?.items.length) && <Field label="Scheduled shift" required={requiresShift} error={form.formState.errors.scheduled_shift?.message}>
              <select className="input" value={scheduledShift || (requiresShift ? '' : night ? 'night' : 'day')}
                onChange={(event) => {
                  editedTimes.current.shift = true
                  form.setValue('scheduled_shift', event.target.value ? event.target.value as 'day' | 'night' : undefined, { shouldDirty: true })
                }}>
                <option value="">Select actual shift</option><option value="day">Day</option><option value="night">Night</option>
              </select>
            </Field>}
            {shortLeave.panel}
          </section>
          {(!isAbsent || lookupScans || prefill) && <section className="work-fields">
            <h3>{modern && isAbsent ? 'Fingerprint scans' : 'Working hours'}</h3>
            {prefill && <Badge tone={prefill.punchIds ? "success" : "warning"}>{prefill.punchIds ? "Fingerprint times" : "Manual entry · Verify missing times before saving"}</Badge>}
            {lookupScans && <div className="work-scans" aria-live="polite">
              {scans.isPending && 'Checking fingerprint scans…'}
              {scans.isError && <Button type="button" variant="secondary" onClick={()=>void scans.refetch()}>Could not load scans · Retry</Button>}
              {scans.isSuccess && !pair && 'No scans found for this date. Verify the shift times.'}
              {pair && <>
                <div className="row-actions">
                  <Badge tone={linkedPair && !isAbsent ? 'success' : 'warning'}>Fingerprint · IN {scannedIn?.time ?? '—'} · OUT {scannedOut?.time ?? '—'}</Badge>
                  {pair.status === 'recorded' ? <strong>Already recorded. Open the existing Daily Work record to edit it.</strong>
                    : isAbsent ? <strong>Scans exist for this date. Verify attendance before saving.</strong>
                    : !scannedIn || !scannedOut ? <strong>{!scannedIn && !scannedOut ? 'Review scans' : !scannedIn ? 'Missing IN' : 'Missing OUT'} · Verify missing times before saving.</strong>
                    : pair.status === 'waiting_out' ? <strong>Waiting for final OUT · Verify times before saving.</strong>
                    : !linkedPair ? <strong>Manual times · Verify before saving.</strong>
                    : pair.status === 'review' ? <strong>Review scan times before saving.</strong> : 'Scan times linked'}
                  {!isAbsent && (scannedIn || scannedOut) && (inTime !== (scannedIn?.time ?? '') || outTime !== (scannedOut?.time ?? '')) &&
                    <Button type="button" variant="ghost" size="small" onClick={()=>{
                      editedTimes.current.in = editedTimes.current.out = false
                      form.setValue('in_time', scannedIn?.time ?? '')
                      form.setValue('out_time', scannedOut?.time ?? '')
                    }}>Use scan times</Button>}
                </div>
                <FingerprintScanDetails row={pair} />
                {!scannedIn && !scannedOut && !pair.scan_sequence?.length && pair.first_scan_at &&
                  <small>Scans · {localPunchTime(pair.first_scan_at).time}{pair.last_scan_at && pair.last_scan_at !== pair.first_scan_at && ' / '+localPunchTime(pair.last_scan_at).time}</small>}
              </>}
            </div>}
            {!isAbsent && <>
            <Field label="In time" hint={modern && night && inTime ? shortDate(arrivalDate) : undefined} required={!isAbsent} error={form.formState.errors.in_time?.message}>
              <Input type="time" disabled={isAbsent} {...form.register('in_time', {onChange: () => { editedTimes.current.in = true }})} />
            </Field>
            <Field label="Out time" hint={modern && night && inTime && outTime ? shortDate(departureDate) : undefined} required={!isAbsent} error={form.formState.errors.out_time?.message}>
              <Input type="time" disabled={isAbsent} {...form.register('out_time', {onChange: () => { editedTimes.current.out = true }})} />
            </Field>
              {showManual && <Field label="Manual OT (hours)" className="work-manual-ot" error={otError}>
                <span className="work-auto-ot" aria-live="polite">
                  Auto OT · {validTimes ? quantity(worked.ot, 2) + 'h' : '—'}
                </span>
                <Input type="text" placeholder="+1.5 or -1" value={manualHours}
                  onChange={(event) => setManualHours(event.target.value)} />
              </Field>}
              {showManual && !!adjustment && <Field label="Adjustment reason" required error={form.formState.errors.attendance_reason?.message}>
                <Input maxLength={500} {...form.register('attendance_reason')} />
              </Field>}
            <p className="work-scans">{night ? 'Night' : 'Day'} shift · {timeInputValue(shiftStart)}–{timeInputValue(shiftEnd)}{night && ' next day'}</p>
            </>}
          </section>}
          {!isAbsent && <>
            {!otOnly && <section className="work-fields">
            <h3>Daily target</h3>
            <Field
              label="Target hours"
              required={!isAbsent}
              hint="Up to 8 hours."
              error={form.formState.errors.target_hours?.message}
            >
              <Input
                type="number"
                min={modern && !worked.day ? 0 : 0.01}
                max="8"
                step="0.01"
                disabled={isAbsent}
                {...form.register('target_hours')}
              />
            </Field>
            <Field label="Target %" required={!isAbsent} error={form.formState.errors.target_percent?.message}>
              <Input
                type="number"
                min="0"
                max="100"
                step="0.01"
                disabled={isAbsent}
                {...form.register('target_percent')}
              />
            </Field>
            </section>}
            {allowExtra && <section className="work-allowances">
              <div className="row-actions"><h3>Extra allowances · {money(allowance)}</h3>
                <Button type="button" variant="secondary" size="small" disabled={extras.length>=20}
                  onClick={()=>setExtras([...extras,{description:'',amount:''}])}>Add allowance</Button>
              </div>
              {extras.map((row,index)=><div className="work-allowance" key={index}>
                <Field label="Description" required><Input maxLength={80} required value={row.description}
                  onChange={event=>setExtras(extras.map((item,i)=>i===index?{...item,description:event.target.value}:item))} /></Field>
                <Field label="Amount (LKR)" required><Input type="number" min="0.01" max="1000000" step="0.01" required value={row.amount}
                  onChange={event=>setExtras(extras.map((item,i)=>i===index?{...item,amount:event.target.value}:item))} /></Field>
                <Button type="button" variant="ghost" size="small" onClick={()=>setExtras(extras.filter((_,i)=>i!==index))}>Remove</Button>
              </div>)}
            </section>}
            {canReadCompensation && !isAbsent && production.isFetching && <small role="status">Checking production earnings…</small>}
            {production.isError && <ErrorState error={production.error} onRetry={()=>void production.refetch()} />}
            {!isAbsent && canReadCompensation && productionTotal > 0 && <Card className="work-production">
              <div>
                <span>Production earnings</span>
                <strong>{money(productionTotal)}</strong>
                {productionRows.map(row => <small className="table-subtext" key={row.source_id}>
                  {row.description} · {quantity(row.quantity, 3)} kg{row.daily_target_kg ? ' of ' + quantity(row.daily_target_kg, 3) + ' kg' : ''} · {money(row.amount)}
                </small>)}
                {savedProduction > 0 && <small className="table-subtext">Includes previously linked earnings of {money(savedProduction)}</small>}
              </div>
              {canCover && <>
                <div>
                  <span>Target at {quantity(targetPercent, 2)}%</span>
                  <strong>{targetMoney(grossTarget)}</strong>
                </div>
                <div>
                  <Field label="Covered by production (LKR)" error={coverError} hint={'Auto · ' + money(autoCover)}>
                    <Input type="number" min="0" max={autoCover} step="0.01" value={coverInput ?? autoCover}
                      onChange={event => setCoverInput(event.target.value)} />
                  </Field>
                  {coverInput !== null && <Button type="button" variant="ghost" size="small" onClick={() => setCoverInput(null)}>Use auto</Button>}
                </div>
                <div aria-live="polite">
                  <span>Remaining daily target</span>
                  <strong>{targetMoney(targetAmount)}</strong>
                  <small className="table-subtext">Production is paid separately in full. Only this balance is added as Daily Target.</small>
                </div>
              </>}
            </Card>}
            <details className="work-notes" open={!!(record?.activity || record?.notes || form.formState.errors.activity || form.formState.errors.notes)}>
              <summary>Activity and notes</summary>
              <div className="work-fields">
                <Field label="Daily work / activity" error={form.formState.errors.activity?.message}>
                  <Textarea rows={2} placeholder="Example: Grinding 60 pcs" {...form.register('activity')} />
                </Field>
                <Field label="Notes" error={form.formState.errors.notes?.message}>
                  <Textarea rows={2} {...form.register('notes')} />
                </Field>
              </div>
            </details>
          </>}
          {needsReason && (!showManual || !adjustment) && <Field label={reducedCover ? 'Reason for reduced production cover' : 'Reason for correction'} required error={form.formState.errors.attendance_reason?.message}>
            <Input maxLength={500} {...form.register('attendance_reason')} />
          </Field>}
          {attendanceRecord?.target_pending && <Card><strong>Daily target review required</strong><p>Enter the actual performance percentage and save the correction.</p></Card>}
          {settingsUnavailable && <Card>Attendance settings are unavailable. Reload settings before recording work.</Card>}
          {recordEmployeeQuery.isError && <ErrorState error={recordEmployeeQuery.error} onRetry={() => void recordEmployeeQuery.refetch()} />}
          {existingAttendance.isError && <ErrorState error={existingAttendance.error} onRetry={() => void existingAttendance.refetch()} />}
          {modern && !isAbsent && shiftQuery.isError && <ErrorState error={shiftQuery.error} onRetry={() => void shiftQuery.refetch()} />}
          {modern && !isAbsent && rosterAssignment.isError && <ErrorState error={rosterAssignment.error} onRetry={() => void rosterAssignment.refetch()} />}
          {modern && rules.isError && <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />}
          {onAdvance && activeEmployee && <label className="work-check">
              <input type="checkbox" checked={recordAdvance} onChange={(event) => setRecordAdvance(event.target.checked)} />
              Record a salary advance for this employee and date after saving
          </label>}
        </div>
        <aside className="work-preview" aria-label="Work summary">
          <div className="work-preview-head">
            <h3>Work summary</h3>
            {!isAbsent && <button type="button" aria-expanded={summaryExpanded} aria-controls="work-breakdown"
              onClick={() => setSummaryExpanded(!summaryExpanded)}>{summaryExpanded ? 'Hide details' : 'Show details'}</button>}
          </div>
          {modern && !isAbsent && special && <div className="work-ot-policy" aria-live="polite">
            <div className="row-actions">
              <Badge tone={special.factor === 2 ? 'warning' : 'info'}>
                {special.factor === 2 ? '2× Double OT' : special.factor+'× OT'}
              </Badge>
              <strong>{savedPolicy ? attendanceRecord?.template_label : namedTemplate?.name}</strong>
            </div>
            <span>{covering ? 'Covering Day' : special.mode === 'full' ? 'Full day OT' : 'Half day OT'} · {special.basis === 'basic' ? 'Basic hourly rate' : 'Employee OT rate'} · {special.target}× OT target</span>
            {otPay && finalMinutes > 0 && <strong>
              {formatDuration(finalMinutes)} × {money(otPay.rate)} = {money(otPay.amount)}
            </strong>}
          </div>}
          {canViewOtPay && !!employeeId && !isAbsent &&
            <strong className="work-total" aria-live="polite">Daily full amount · {targetMoney(fullAmount)}</strong>}
          <div id="work-breakdown" className={isAbsent || summaryExpanded ? 'is-expanded' : ''}>
            {modern && <Card>
              {choice === 'no_pay' || (choice === 'absent' && absenceNotice === false)
                ? <strong>No Pay · {money(rule.no_pay_rate)}</strong>
                : choice === 'absent'
                  ? <strong>{absenceNotice === undefined ? 'Select notice' : activeEmployee?.employment_type?.trim().toLowerCase() === 'permanent'
                    ? 'Check available annual leave on save' : 'No Pay · ' + money(rule.no_pay_rate) + ' until covered'}</strong>
                  : <strong>{formatDuration(attendancePreview.late)} late{rule.monthly_late_allowance ? ' · '+formatDuration(allowanceCovered)+' covered by monthly allowance' : ''} · {formatDuration(attendancePreview.blocks * rule.rounding_minutes)} deductible
                    {' · '}{attendancePreview.blocks === 0 ? money(0) : lateDeduction === null ? historicalDate ? 'Historical salary verified on save' : 'Basic salary needs review' : money(lateDeduction)}</strong>}
            </Card>}
            {!isAbsent&&modern&&validTimes&&!checkingFingerprintShift&&<>
              <WorkTimeTimeline timeline={timeline} regular={Math.round(worked.day*60)}
                automatic={autoMinutes} manual={adjustment} final={otError?null:finalMinutes}
                eligible={!otOnly&&dayType!=='covering'&&otEnabled&&!holiday}/>
              {!otOnly&&monthAttendance.isSuccess&&!monthAttendance.isFetching&&rule.monthly_late_allowance!=null&&<>
                <BalanceBar label="Late allowance before this shift" used={monthUsed} remaining={allowanceRemaining} entitlement={rule.monthly_late_allowance} unit="min"/>
                <small>Projected use {allowanceCovered} min · Before rounding {eligibleLate-allowanceCovered} min</small>
              </>}
              {canReadCompensation&&canViewOtPay&&showOtPay&&adjustment===0&&<EarningsBreakdown total={fullAmount} regular={otOnly?0:targetAmount}
                ot={showOtPay&&fullOtHours>0?otPay?.amount:0} target={fullOtTarget} production={checkingProduction?undefined:productionTotal}
                allowance={allowExtra?allowance:0} label="Projected daily amount · before deductions"/>}
            </>}
            {!isAbsent && <div className="work-metrics">
              <Card>
                <span>Attendance</span>
                <strong>
                  {isAbsent
                    ? 'Absent'
                    : modern ? (attendancePreview.late ? 'Late' : 'Present') : inTime && clockMinutes(inTime) > clockMinutes(shift.day_start)
                      ? 'Late'
                      : 'Present'}
                </strong>
              </Card>
              <Card>
                <span>Total hours</span>
                <strong>{quantity(worked.total, 2)}h</strong>
              </Card>
              <Card>
                <span>Day hours</span>
                <strong>{quantity(worked.day, 2)}h</strong>
              </Card>
              <Card>
                <span>{modern ? 'Auto OT' : 'Overtime Hours'}</span>
                <strong>{quantity(worked.ot, 2)}h</strong>
                {mealMinutes > 0 && <small>Meal break · {formatDuration(mealMinutes)} deducted</small>}
                {modern && !otOnly && validTimes && <small>Before shift {quantity(Math.max(0,Math.min(timeline.departure,timeline.start)-timeline.arrival)/60,2)}h · After shift {quantity(Math.max(0,timeline.departure-Math.max(timeline.arrival,timeline.end))/60,2)}h</small>}
                {!canAdjustOt && !!adjustment && <span>Manual OT {quantity(adjustment / 60, 2)}h</span>}
                {modern && otEnabled && <strong aria-live="polite">
                  Final OT {otError ? '—' : quantity(finalMinutes / 60, 2) + 'h'}
                </strong>}
              </Card>
              {(!otOnly || showOtPay) && <h3>Earnings</h3>}
              {showOtPay && <Card className="work-pay" aria-live="polite">
                {otPricing.isError ? <ErrorState error={otPricing.error} onRetry={() => void otPricing.refetch()} /> : <>
                  <div>
                    <span>OT rate</span>
                    <strong>{otPricing.isFetching ? 'Loading…' : otPay ? money(otPay.rate) : '—'}</strong>
                  </div>
                  <div>
                    <span>Total OT amount</span>
                    <strong>{otPay ? money(otPay.amount) : '—'}</strong>
                    {otPay && otPay.rate === 0 && (modern ? finalMinutes : worked.ot) > 0 &&
                      <small>Check the OT rate or salary effective on this date.</small>}
                  </div>
                  {modern && otTargetRate != null && <div>
                    <span>OT target · {quantity(finalMinutes / 60, 2)}h × {money(otTargetRate)}</span>
                    <strong>{money(otTargetAmount)}</strong>
                    <span>Total OT earnings</span>
                    <strong>{otPay ? money(otPay.amount + otTargetAmount) : '—'}</strong>
                  </div>}
                </>}
              </Card>}
              {rateChanged && <p role="status">This correction uses {money(hourlyTarget)} per target hour. The saved rate was {money(record.hourly_target)}.</p>}
              {modern && showOtPay && <Card><span>Projected target amount</span>
                <strong>{targetMoney(targetAmount == null || otError ? undefined : (otOnly ? 0 : targetAmount) + otTargetAmount)}</strong>
              </Card>}
              {!otOnly && incentive != null && <Card>
                <span>Monthly incentive</span>
                <strong>{targetMoney(numberValue(incentive))}</strong>
              </Card>}
              {!otOnly && <>
              <Card>
                <span>Hourly target</span>
                <strong>{targetMoney(hourlyTarget)}</strong>
                {incentive != null && <small>Monthly incentive ÷ 200</small>}
              </Card>
              <Card>
                <span>{quantity(targetHours, 2)}-hour daily target</span>
                <strong>{targetMoney(dailyTarget)}</strong>
              </Card>
              <Card>
                <span>Daily target amount</span>
                <strong>{targetMoney(targetAmount)}</strong>
              </Card></>}
            </div>}
            {allowExtra && extras.length > 0 && <div className="work-line">Allowances <strong>{money(allowance)}</strong></div>}
            {canReadCompensation && !isAbsent && productionTotal > 0 && <div className="work-line">Production <strong>{money(productionTotal)}</strong></div>}
          </div>
        </aside>
      </form>
    </Dialog>
    {shortLeave.dialog}
    </>
  )
}

function OvertimeDialog({
  canViewOtPay,
  supervisor,
  open,
  year,
  record,
  initialEmployee,
  mutation,
  onClose,
}: {
  open: boolean
  year: number
  supervisor: boolean
  canViewOtPay: boolean
  record: OvertimeRecord | null
  initialEmployee: Employee | null
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { id?: string | undefined; values: OvertimeValues }>>
  onClose: () => void
}) {
  const company = getActiveCompanyId()
  const form = useForm<OvertimeValues>({
    resolver: zodResolver(overtimeSchema),
    defaultValues: {
      employee_id: record?.employee_id ?? initialEmployee?.id ?? '',
      work_date: record?.work_date ?? dateForFiscalYear(year, localIsoDate()),
      hours: numberValue(record?.hours),
      target_hours: numberValue(record?.target_hours),
      notes: record?.notes ?? '',
    },
  })

  useEffect(() => {
    form.reset({
      employee_id: record?.employee_id ?? initialEmployee?.id ?? '',
      work_date: record?.work_date ?? dateForFiscalYear(year, localIsoDate()),
      hours: numberValue(record?.hours),
      target_hours: numberValue(record?.target_hours),
      notes: record?.notes ?? '',
    })
  }, [record, initialEmployee?.id, open, year, form])

  const employeeId = form.watch('employee_id')
  const workDate = form.watch('work_date')
  const completedTargetQuery = useQuery({
    queryKey: ['daily-target', 'overtime-check', company, employeeId, workDate],
    queryFn: ({ signal }) =>
      api.list<DailyWork>(
        '/daily-work',
        {
          employee_id: employeeId,
          from_date: workDate,
          to_date: workDate,
          page: 1,
          status: 'posted',
          page_size: 1,
        },
        signal,
      ),
    enabled: open && Boolean(employeeId) && Boolean(workDate),
  })
  const sourceDailyWork = (completedTargetQuery.data?.items ?? []).find(
    (item) => item.work_date === workDate && item.status !== 'reversed' && !item.is_absent,
  )
  const [manual, setManual] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  useEffect(() => {
    setManual(null)
    setReason('')
  }, [open, employeeId, workDate, sourceDailyWork?.id])
  const saved = sourceDailyWork?.manual_ot_minutes ?? 0
  const claimed = record?.claimed_payroll_id || sourceDailyWork?.attendance_claimed_payroll_id || sourceDailyWork?.claimed_payroll_id
  const canAdjust = supervisor && !!sourceDailyWork?.attendance_day_id && !claimed
  const manualValue = manual ?? (saved ? String(Math.round(saved * 100 / 60) / 100) : '')
  const adjustment = canAdjust && manual !== null ? manualOtMinutes(manual) : saved
  const changed = adjustment !== null && adjustment !== saved
  const auto = sourceDailyWork?.auto_ot_minutes ?? Math.round(numberValue(sourceDailyWork?.night_ot_hours) * 60) - saved
  const minutes = auto + (adjustment ?? 0)
  const finalOtHours = Math.round(minutes * 100 / 60) / 100
  const timeline = sourceDailyWork?.in_time && sourceDailyWork.out_time && sourceDailyWork.shift_start && sourceDailyWork.regular_end
    ? shiftTimeline(sourceDailyWork.in_time, sourceDailyWork.out_time, sourceDailyWork.shift_start, sourceDailyWork.regular_end)
    : null
  const pricing = useQuery({
    queryKey:['daily-work-ot-rate',company,employeeId,workDate,sourceDailyWork?.scheduled_shift,sourceDailyWork?.id],
    queryFn:({signal})=>api.get<OtPricing>('/attendance/ot-rate',{
      employee_id:employeeId,work_date:workDate,shift:sourceDailyWork?.scheduled_shift ?? 'day',work_id:sourceDailyWork?.id,
    },signal),
    enabled:open && canAdjust && changed,
  })
  const adjusted = changed && pricing.data && timeline && minutes > 0
    ? previewOtPay(pricing.data, timeline, auto, adjustment)
    : null
  const otRate = adjusted?.rate ?? numberValue(sourceDailyWork?.ot_pay_rate)
  const targetRate = numberValue(sourceDailyWork?.ot_target_rate ?? sourceDailyWork?.hourly_target)
  const otAmount = changed ? adjusted?.amount ?? 0 : sourceDailyWork?.ot_pay_amount == null
    ? payForHours(finalOtHours, otRate) : numberValue(sourceDailyWork.ot_pay_amount)
  const targetAmount = record && !changed && record.work_date === workDate && record.target_amount != null
    ? numberValue(record.target_amount) : payForHours(Math.max(0,minutes)/60, targetRate)
  const error = adjustment===null ? 'Enter signed hours such as +1.5 or -1.'
    : minutes<0 || minutes>1440 ? 'Final OT must be between 0 and 24 hours.'
    : changed && !minutes ? 'Set zero OT in Daily Work. A separate OT entry needs positive hours.'
    : changed && !reason.trim() ? 'Enter an adjustment reason.' : undefined
  const canSave = !claimed && !error && !completedTargetQuery.isFetching && completedTargetQuery.isSuccess
    && (!changed || (!!adjusted && !pricing.isFetching && !pricing.isError))
    && finalOtHours > 0 && (canViewOtPay ? otRate > 0 && otAmount > 0 : sourceDailyWork?.ot_pay_available === true)
  useEffect(() => {
    form.setValue('hours', finalOtHours)
    form.setValue('target_hours', finalOtHours)
  }, [form, finalOtHours, open, record])
  const submit = form.handleSubmit((values) => {
    if (canSave) mutation.mutate({ id: record?.id, values: changed && sourceDailyWork ? {
      ...values, manual_ot_minutes:adjustment, previous_manual_minutes:saved,
      adjustment_reason:reason.trim(),daily_work_id:sourceDailyWork.id,
    } : values })
  })

  return (
    <Dialog
      open={open}
      title={record ? 'Edit OT hours' : 'Add OT hours'}
      description="Select the employee and date. Final OT is Auto OT plus Manual OT. Pay is calculated automatically."
      size="workspace"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={mutation.isPending}
            disabled={!canSave}
            onClick={() => void submit()}
          >
            Save OT
          </Button>
        </>
      }
    >
      <style>{`
        .ot-entry-form{display:grid;grid-template-columns:1fr 1fr;gap:20px;align-items:start}
        .ot-entry-form>*{min-width:0}
        .ot-entry-summary,.ot-entry-grid{display:grid;gap:12px;grid-template-columns:repeat(2,minmax(0,1fr))}
        .ot-entry-summary .card,.ot-readonly,.ot-target-state{padding:12px;background:var(--surface-soft);border-radius:10px}
        .ot-entry-summary span,.ot-entry-summary strong{display:block}
        .ot-entry-summary strong{font-size:18px;overflow-wrap:anywhere}
        .ot-entry-summary .card:last-child{grid-column:1/-1}
        @container(max-width:760px){.ot-entry-form{grid-template-columns:1fr}}
        @container(max-width:450px){.ot-entry-grid,.ot-entry-summary{grid-template-columns:1fr}}
      `}</style>
      <form className="form-stack ot-entry-form" onSubmit={(event) => void submit(event)}>
        <div className="form-stack">
          <RemoteSelect<Employee>
            label="Employee"
            endpoint="/employees"
            queryKey="overtime-employee"
            query={{ status: 'active' }}
            value={form.watch('employee_id')}
            onChange={(value) => form.setValue('employee_id', value, { shouldValidate: true })}
            optionValue={(item) => item.id}
            optionLabel={(item) => `${item.name} · ${item.employee_no || 'No number'}`}
            required
            disabled={Boolean(record)}
            error={form.formState.errors.employee_id?.message}
            selectedLabel={
              record
                ? `${record.employee_name || 'Current employee'} · ${record.employee_no || record.employee_id.slice(0, 8)}`
                : initialEmployee
                  ? `${initialEmployee.name} · ${initialEmployee.employee_no || 'No number'}`
                  : undefined
            }
          />
          <Field label="OT date" required>
            <Input type="date" min={`${year}-01-01`} max={`${year}-12-31`} {...form.register('work_date')} />
          </Field>
          {sourceDailyWork && <div className="ot-target-state">
            <strong>{sourceDailyWork.reference_no} · {sourceDailyWork.scheduled_shift} shift</strong>
            <div>Shift {sourceDailyWork.shift_start ?? '—'} – {sourceDailyWork.regular_end ?? '—'}</div>
            <div>IN {sourceDailyWork.in_time} · OUT {sourceDailyWork.out_time}</div>
          </div>}
          <div className="ot-entry-grid">
            <Field label="Manual OT (Hours)" hint={!sourceDailyWork ? 'Select a saved Daily Work entry.'
              : claimed ? 'Locked by payroll.'
              : !supervisor ? 'Requires attendance supervision permission.'
              : !canAdjust ? 'Requires linked attendance.'
              : 'Use + to add or - to deduct. Enter 0 to reset.'}>
              <Input value={manualValue} disabled={!canAdjust} placeholder="+1.5 or -1"
                onChange={event => setManual(event.target.value)} />
            </Field>
            {canAdjust && <Field label="Adjustment reason" required={changed}>
              <Input value={reason} maxLength={500} disabled={!changed} placeholder="Reason for changing OT"
                onChange={event => setReason(event.target.value)} />
            </Field>}
          </div>
          {error && <span role="alert">{error}</span>}
          {changed && pricing.isError && <ErrorState error={pricing.error} onRetry={() => void pricing.refetch()} />}
        <Field label="Notes" className="ot-entry-note">
          <Textarea rows={2} placeholder="Optional note about the overtime work" {...form.register('notes')} />
        </Field>
        </div>
        <aside className="form-stack" aria-label="OT calculation" aria-live="polite">
          {sourceDailyWork&&<OTBreakdown automatic={auto} manual={adjustment} final={error?null:minutes} label="OT adjustment"/>}
          <strong>Auto OT · {sourceDailyWork ? quantity(auto / 60, 2) + 'h' : '—'}</strong>
          {timeline && sourceDailyWork?.shift_start && sourceDailyWork.regular_end && sourceDailyWork.day_type !== 'ot' && <small>
            Before shift {quantity(Math.max(0, Math.min(timeline.departure, timeline.start) - timeline.arrival) / 60, 2)}h
            {' · '}After shift {quantity(Math.max(0, timeline.departure - Math.max(timeline.arrival, timeline.end)) / 60, 2)}h
          </small>}
          <strong>Final OT · {sourceDailyWork && !error ? quantity(finalOtHours,2)+'h' : '—'}</strong>
          <div className="ot-entry-grid">
          <Field label="OT hours" required error={form.formState.errors.hours?.message}>
            <Input type="number" min="0.01" max="24" step="0.25" readOnly {...form.register('hours')} />
          </Field>
          {canViewOtPay && <><Field label="OT Rate" hint="Rate for this work date">
            <div className="ot-readonly">{money(otRate)}</div>
          </Field>
          <Field label="OT Target Rate" hint="Hourly target from Daily Work">
            <div className="ot-readonly">{money(targetRate)}</div>
          </Field></>}
          <Field label="OT Target Hours" required error={form.formState.errors.target_hours?.message}>
            <Input type="number" min="0" max="24" step="0.25" readOnly {...form.register('target_hours')} />
          </Field>
        </div>
        {completedTargetQuery.isError ? <ErrorState error={completedTargetQuery.error} onRetry={() => void completedTargetQuery.refetch()} /> :
          <div className={`ot-target-state${canSave ? ' ready' : ''}`} role="status">
            {completedTargetQuery.isFetching ? 'Checking Daily Work attendance…'
              : !sourceDailyWork ? 'Record present Daily Work with In and Out times for this employee and date first.'
              : claimed ? 'Locked by payroll.'
              : error ? 'Check manual OT before saving.'
              : changed && pricing.isFetching ? 'Checking OT rate…'
              : finalOtHours <= 0 ? 'Daily Work has zero OT hours for this date.'
              : !canSave ? 'Check the employee OT rate or salary effective on this work date.'
              : `${quantity(finalOtHours, 2)} final OT hours.`}
          </div>}
        {canViewOtPay && <div className="ot-entry-summary">
          <Card>
            <span>OT Pay Amount</span>
            <strong>{money(otAmount)}</strong>
          </Card>
          <Card>
            <span>OT Target Amount</span>
            <strong>{money(targetAmount)}</strong>
          </Card>
          <Card>
            <span>Total OT earnings</span>
            <strong>{money(otAmount + targetAmount)}</strong>
          </Card>
        </div>}
        </aside>
      </form>
    </Dialog>
  )
}

function payrollDetails(record: Payroll | null, kinds: string[]) {
  return (record?.payroll_details ?? []).filter(
    (line) => kinds.includes(line.line_kind ?? '') || kinds.includes(line.type ?? ''),
  )
}

type PayrollEditorSection = 'work' | 'additions' | 'deductions' | 'contributions' | 'review'

function PayrollDialog({
  supervisor,
  open,
  year,
  record,
  prefill,
  mutation,
  onClose,
}: {
  supervisor: boolean
  open: boolean
  year: number
  record: Payroll | null
  prefill: { employee: Employee; month: string } | null
  mutation: ReturnType<
    typeof useMutation<
      MutationReceipt,
      Error,
      {
        id?: string | undefined
        body: Omit<PayrollValues, 'claim_ids'> & {
          expected_totals?: VerifiedPayrollTotals
          daily_work_ids: string[]
          conversion_worker_ids: string[]
          manual_piecework_ids: string[]
        }
      }
    >
  >
  onClose: () => void
}) {
  const [reviewDay, setReviewDay] = useState<AttendanceDay | null>(null)
  const toast = useToast()
  const queryClient = useQueryClient()
  const recordEarningLines = payrollDetails(record, ['earning']).filter((line) =>
    !attendancePayrollTypes.has(String(line.earning_type ?? line.type ?? '').toLowerCase()))
  const payrollCompany = getActiveCompanyId() || ''
  const attendanceSettings = useAttendanceSettings(payrollCompany, open)
  const retainedClaimLines = recordEarningLines.filter((line) =>
    Boolean(line.source_daily_work_id || line.source_conversion_worker_id || line.source_manual_piecework_id),
  )
  const earningLines = recordEarningLines.filter(
    (line) => !line.source_daily_work_id && !line.source_conversion_worker_id && !line.source_manual_piecework_id,
  )
  const retainedDailyWorkIds = retainedClaimLines.flatMap((line) =>
    line.source_daily_work_id ? [line.source_daily_work_id] : [],
  )
  const retainedConversionWorkerIds = retainedClaimLines.flatMap((line) =>
    line.source_conversion_worker_id ? [line.source_conversion_worker_id] : [],
  )
  const retainedManualPieceworkIds = retainedClaimLines.flatMap((line) =>
    line.source_manual_piecework_id ? [line.source_manual_piecework_id] : [],
  )
  const deductionLines = payrollDetails(record, ['deduction']).filter(
    (line) => !['salary_advance', ...attendancePayrollTypes].includes(String(line.earning_type ?? line.type ?? '').toLowerCase()),
  )
  const contributionLines = payrollDetails(record, ['employer_contribution'])
  const recordEmployee = (record?.employee ?? prefill?.employee ?? null) as Employee | null
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(recordEmployee)
  const [payTerms, setPayTerms] = useState<EmployeePayTerms>(() => employeePayTerms(recordEmployee))
  const [editPayTerms, setEditPayTerms] = useState(false)
  const [editorSection, setEditorSection] = useState<PayrollEditorSection>('work')
  const [verified, setVerified] = useState<{ key: string; totals: VerifiedPayrollTotals } | null>(null)
  const [verifying, setVerifying] = useState(false)
  useEffect(() => { setVerified(null) }, [open, record?.id])

  const form = useForm<PayrollValues>({
    resolver: zodResolver(payrollSchema) as Resolver<PayrollValues>,
    defaultValues: {
      payroll_date: record?.payroll_date ?? dateForFiscalYear(year, localIsoDate()),
      salary_month: record?.salary_month ?? prefill?.month ?? monthForFiscalYear(year, localIsoMonth()),
      employee_id: record?.employee_id ?? prefill?.employee.id ?? '',
      status: 'payable',
      payment_method: 'salary_payable',
      earnings: earningLines.map(toEditableLine),
      deductions: deductionLines.map(toEditableDeduction),
      employer_contributions: contributionLines.map(toEditableDeduction),
      claim_ids: [],
      overtime_ids: [],
      daily_target_ids: [],
    },
  })

  const earnings = useFieldArray({ control: form.control, name: 'earnings' })
  const deductions = useFieldArray({
    control: form.control,
    name: 'deductions',
  })
  const contributions = useFieldArray({
    control: form.control,
    name: 'employer_contributions',
  })

  useEffect(() => {
    if (!open) return
    const employee = (record?.employee ?? prefill?.employee ?? null) as Employee | null
    setSelectedEmployee(employee)
    setPayTerms(employeePayTerms(employee))
    setEditPayTerms(false)
    setEditorSection('work')
    const seed = employee && !record ? seedPayrollForEmployee(employee) : null
    form.reset({
      payroll_date: record?.payroll_date ?? dateForFiscalYear(year, localIsoDate()),
      salary_month: record?.salary_month ?? prefill?.month ?? monthForFiscalYear(year, localIsoMonth()),
      employee_id: record?.employee_id ?? prefill?.employee.id ?? '',
      status: 'payable',
      payment_method: 'salary_payable',
      earnings: seed?.earnings ?? payrollDetails(record, ['earning'])
        .filter((line) => !line.source_daily_work_id && !line.source_conversion_worker_id && !line.source_manual_piecework_id
          && !attendancePayrollTypes.has(String(line.earning_type ?? line.type ?? '').toLowerCase()))
        .map(toEditableLine),
      deductions: seed?.deductions ?? payrollDetails(record, ['deduction'])
        .filter((line) => !['salary_advance', ...attendancePayrollTypes].includes(String(line.earning_type ?? line.type ?? '').toLowerCase()))
        .map(toEditableDeduction),
      employer_contributions: seed?.employerContributions ?? payrollDetails(record, ['employer_contribution']).map(toEditableDeduction),
      claim_ids: [],
      overtime_ids: [],
      daily_target_ids: [],
    })
  }, [open, record?.id, year, prefill])

  const employeeId = form.watch('employee_id')
  const salaryMonth = form.watch('salary_month')
  const settlementStatus = form.watch('status')
  const monthRange = salaryMonthRange(salaryMonth)
  const usePriorRates = Boolean(!record && monthRange.to_date && selectedEmployee?.pay_effective_from &&
    monthRange.to_date < selectedEmployee.pay_effective_from)
  const priorRates = useQuery({
    queryKey: ['employee-compensation', payrollCompany, employeeId, monthRange.to_date],
    queryFn: ({ signal }) => fetchStaffRows<EmployeeCompensationHistory>(
      '/employees/' + employeeId + '/compensation-history', { to_date: monthRange.to_date }, signal, true),
    enabled: open && usePriorRates && !!employeeId,
    select: rows => [...rows].sort((a, b) => b.effective_from.localeCompare(a.effective_from)
      || (b.changed_at ?? '').localeCompare(a.changed_at ?? ''))[0] ?? null,
  })
  const rateProfile = useMemo(() => {
    if (!usePriorRates) return selectedEmployee
    if (!selectedEmployee || !priorRates.data) return null
    return { ...selectedEmployee, ...priorRates.data, id: selectedEmployee.id }
  }, [usePriorRates, selectedEmployee, priorRates.data])
  const appliedMonth = useRef('')
  useEffect(() => {
    if (!open || record || !rateProfile || !employeeId) { appliedMonth.current = ''; return }
    const key = employeeId + '/' + salaryMonth
    if (appliedMonth.current === key) return
    appliedMonth.current = key
    const seed = seedPayrollForEmployee(rateProfile)
    setPayTerms(employeePayTerms(rateProfile))
    setEditPayTerms(false)
    earnings.replace(seed.earnings)
    deductions.replace(seed.deductions)
    contributions.replace(seed.employerContributions)
  }, [open, record, employeeId, salaryMonth, rateProfile])


  useEffect(() => {
    if (!record) {
      form.setValue('claim_ids', [], { shouldDirty: false })
      form.setValue('overtime_ids', [], { shouldDirty: false })
      form.setValue('daily_target_ids', [], { shouldDirty: false })
    }
  }, [employeeId, salaryMonth, record?.id])

  const openQuery = useQuery({
    queryKey: ['open-earnings', 'payroll-dialog', payrollCompany, employeeId, salaryMonth],
    queryFn: ({ signal }) =>
      fetchStaffRows<OpenEarning>(
        '/open-earnings',
        {
          employee_id: employeeId,
          ...monthRange,
          descending: false,
        },
        signal, true,
      ).then(items => ({ items })),
    enabled: open && Boolean(employeeId) && Boolean(monthRange.from_date),
  })

  const overtimeQuery = useQuery({
    queryKey: ['overtime', 'payroll-dialog', payrollCompany, employeeId, salaryMonth],
    queryFn: ({ signal }) =>
      fetchStaffRows<OvertimeRecord>(
        '/overtime',
        {
          employee_id: employeeId,
          ...monthRange,
          descending: false,
        },
        signal, true,
      ).then(items => ({ items })),
    enabled: open && Boolean(employeeId) && Boolean(monthRange.from_date),
  })

  const dailyTargetQuery = useQuery({
    queryKey: ['daily-target', 'payroll-dialog', payrollCompany, employeeId, salaryMonth],
    queryFn: ({ signal }) =>
      fetchStaffRows<DailyWork>(
        '/daily-work',
        {
          fields: 'payroll',
          status: 'posted',
          employee_id: employeeId,
          ...monthRange,
          descending: false,
        },
        signal, true,
      ).then(items => ({ items })),
    enabled: open && Boolean(employeeId) && Boolean(monthRange.from_date),
  })

  const salaryAdvancesQuery = useQuery({
    queryKey: ['salary-advances', 'payroll-dialog', payrollCompany, employeeId, salaryMonth],
    queryFn: ({ signal }) => fetchStaffRows<SalaryAdvance>('/salary-advances', {
      employee_id: employeeId, ...monthRange, descending: false,
    }, signal, true),
    enabled: open && Boolean(employeeId) && Boolean(monthRange.from_date),
  })

  const showAttendancePayroll = attendanceSettings.data?.mode === 'preview' || attendanceSettings.data?.mode === 'payroll'
  const attendancePayroll = useQuery({
    queryKey: ['attendance-days', payrollCompany, employeeId, salaryMonth, 'payroll'],
    queryFn: ({ signal }) => fetchStaffRows<AttendanceDay>('/attendance/days', {
      employee_id: employeeId, ...monthRange, page_size: 100,
    }, signal, true).then(items => ({ items })),
    enabled: open && showAttendancePayroll && !!employeeId && !!monthRange.from_date,
  })
  const attendanceRows = (attendancePayroll.data?.items ?? []).filter((row) =>
    row.work_date >= (attendanceSettings.data?.effective_date || '')
    && (!row.claimed_payroll_id || row.claimed_payroll_id === record?.id),
  )
  const attendanceLate = attendanceRows.filter((row) => row.outcome === 'present' && numberValue(row.deduction) > 0)
  const attendanceNoPay = attendanceRows.filter((row) => row.outcome === 'no_pay')
  const attendanceDeductionTotal = [...attendanceLate, ...attendanceNoPay].reduce((sum, row) => sum + numberValue(row.deduction), 0)
  const attendanceOtTotal = attendanceRows.reduce((sum, row) => sum + numberValue(row.overtime_amount) + numberValue(row.ot_target_amount), 0)
  const allowanceTotal = attendanceRows.reduce((sum, row) => sum + numberValue(row.extra_allowance), 0)
  const postingAttendance = attendanceSettings.data?.mode === 'payroll'
  const initialized = useRef(new Set<string>())
  useEffect(() => { initialized.current.clear() }, [open, employeeId, salaryMonth, record?.id])
  const openClaims = (openQuery.data?.items ?? []).filter((item) => {
    const source = String(item.source_type ?? '').toLowerCase()
    const isOvertime = source === 'overtime' || source === 'ot' || source.includes('overtime')
    return !isOvertime && (!item.work_date || item.work_date.startsWith(salaryMonth))
  })

  const overtimeRows = (overtimeQuery.data?.items ?? []).filter((item) => {
    const claimedByThisPayroll = Boolean(record && item.claimed_payroll_id === record.id)
    const claimedElsewhere = Boolean(item.claimed_payroll_id && !claimedByThisPayroll)
    return (
      !claimedElsewhere && item.status !== 'reversed' && (!item.work_date || item.work_date.startsWith(salaryMonth))
    )
  })
  const dailyTargetRows = (dailyTargetQuery.data?.items ?? []).filter((item) => {
    const claimedByThisPayroll = Boolean(record && item.claimed_payroll_id === record.id)
    const claimedElsewhere = Boolean(item.claimed_payroll_id && !claimedByThisPayroll)
    return (
      !claimedElsewhere && item.status !== 'reversed' && (!item.work_date || item.work_date.startsWith(salaryMonth))
    )
  })
  useEffect(() => {
    if (!open || !openQuery.isSuccess) return
    const ids = openClaims.map(item => item.source_id)
    if (ids.join() !== form.getValues('claim_ids').join()) form.setValue('claim_ids', ids)
  }, [open, openQuery.isSuccess, openClaims, form])

  const salaryAdvanceRows = (salaryAdvancesQuery.data ?? []).filter((item) => {
    const claimedByThisPayroll = Boolean(record && item.claimed_payroll_id === record.id)
    return (
      item.status !== 'reversed' &&
      (!item.claimed_payroll_id || claimedByThisPayroll) &&
      item.advance_date.startsWith(salaryMonth)
    )
  })

  useEffect(() => {
    if (!open || !dailyTargetQuery.isSuccess || dailyTargetQuery.isFetching || initialized.current.has('target')) return
    initialized.current.add('target')
    if (!dailyTargetRows.length) {
      if (!record) form.setValue('daily_target_ids', [], { shouldDirty: false })
      return
    }
    if (record) {
      const claimedIds = dailyTargetRows.filter((item) => item.claimed_payroll_id === record.id).map((item) => item.id)
      form.setValue('daily_target_ids', dailyTargetRows.map(row => row.id), {
        shouldDirty: false,
        shouldValidate: true,
      })
      if (claimedIds.length) {
        const withoutTargetLines = form
          .getValues('earnings')
          .filter((line) => String(line.type).toLowerCase() !== 'daily_target_incentive')
        earnings.replace(withoutTargetLines)
      }
    } else {
      form.setValue(
        'daily_target_ids',
        dailyTargetRows.map((item) => item.id),
        { shouldDirty: false, shouldValidate: true },
      )
    }
  }, [open, dailyTargetQuery.isFetching, dailyTargetQuery.dataUpdatedAt, employeeId, salaryMonth, record?.id])

  useEffect(() => {
    if (!open || !overtimeQuery.isSuccess || overtimeQuery.isFetching || initialized.current.has('ot')) return
    initialized.current.add('ot')
    if (!overtimeRows.length) {
      if (!record) form.setValue('overtime_ids', [], { shouldDirty: false })
      return
    }
    if (record) {
      const claimedIds = overtimeRows.filter((item) => item.claimed_payroll_id === record.id).map((item) => item.id)
      form.setValue('overtime_ids', overtimeRows.map(row => row.id), {
        shouldDirty: false,
        shouldValidate: true,
      })
      if (claimedIds.length) {
        const withoutClaimedOt = form
          .getValues('earnings')
          .filter((line) => !['overtime', 'overtime_target_allowance'].includes(String(line.type).toLowerCase()))
        earnings.replace(withoutClaimedOt)
      }
    } else {
      form.setValue(
        'overtime_ids',
        overtimeRows.map((item) => item.id),
        { shouldDirty: false, shouldValidate: true },
      )
    }
  }, [open, overtimeQuery.isFetching, overtimeQuery.dataUpdatedAt, employeeId, salaryMonth, record?.id])

  const selectedClaims = form.watch('claim_ids') ?? []
  const selectedOvertimeIds = form.watch('overtime_ids') ?? []
  const selectedDailyTargetIds = form.watch('daily_target_ids') ?? []
  const watchedEarnings = form.watch('earnings') ?? []
  const watchedDeductions = form.watch('deductions') ?? []
  const watchedContributions = form.watch('employer_contributions') ?? []
  const selectedOpenRows = openClaims.filter((item) => selectedClaims.includes(item.source_id))
  const wageBase = payrollWageBase(watchedEarnings, selectedOpenRows)
  const lastBase = useRef<{ key: string; amount: number } | null>(null)
  useEffect(() => {
    if (!open || record || !rateProfile || !employeeId) { lastBase.current = null; return }
    const key = employeeId + '/' + salaryMonth
    const previous = lastBase.current
    lastBase.current = { key, amount: wageBase }
    if (previous?.key !== key || previous.amount === wageBase) return
    const old = seedPayrollForEmployee(rateProfile, previous.amount)
    const next = seedPayrollForEmployee(rateProfile, wageBase)
    deductions.replace(refreshRateLines(form.getValues('deductions'), old.deductions, next.deductions))
    contributions.replace(refreshRateLines(form.getValues('employer_contributions'), old.employerContributions, next.employerContributions))
  }, [open, record, employeeId, salaryMonth, wageBase, rateProfile, form])

  const selectedOvertimeRows = overtimeRows.filter((item) => selectedOvertimeIds.includes(item.id))
  const selectedDailyTargetRows = dailyTargetRows.filter((item) => selectedDailyTargetIds.includes(item.id))
  const selectedOpenTotal = sumPayrollMoney([...retainedClaimLines, ...selectedOpenRows].map(item => item.amount))
  // Attendance and separate OT are claimed independently. Only regular target belongs here.
  const selectedDailyTargetTotal = sumPayrollMoney(selectedDailyTargetRows.map(item => item.target_amount))
  const selectedOvertimeTotal = sumPayrollMoney(selectedOvertimeRows.flatMap(item => [
    item.amount ?? payForHours(numberValue(item.hours), numberValue(item.rate)), item.target_amount,
  ]))
  const salaryAdvancesTotal = sumPayrollMoney(salaryAdvanceRows.map(item => item.amount))
  const { gross: grossPreview, net: netPreview, deductions: deductionsTotal, employerContributions: contributionsTotal } =
    calculatePayrollPreview(watchedEarnings, [
      ...watchedDeductions, { amount: salaryAdvancesTotal }, { amount: postingAttendance ? attendanceDeductionTotal : 0 },
    ], watchedContributions, [
      selectedOpenTotal, selectedDailyTargetTotal, selectedOvertimeTotal,
      ...(postingAttendance ? [attendanceOtTotal, allowanceTotal] : []),
    ])
  const employerCostPreview = sumPayrollMoney([grossPreview, contributionsTotal])

  const savePayTermsMutation = useMutation({
    mutationFn: ({ employee, terms }: { employee: Employee; terms: EmployeePayTerms }) => {
      const body = employeePayload(employeeValuesWithPayTerms(employee, terms))
      return api.patch<MutationReceipt, typeof body>(`/employees/${employee.id}`, body)
    },
    onSuccess: async (_, variables) => {
      if (form.getValues('employee_id') !== variables.employee.id) return
      syncPayTermsIntoPayroll(variables.terms)
      setSelectedEmployee({ ...variables.employee, ...variables.terms })
      setEditPayTerms(false)
      await refreshEmployeeTerms(queryClient)
      toast.success('Pay terms saved', 'The saved rates will be reused for future payroll and OT entries.')
    },
    onError: (error) => toast.error('Pay terms were not saved', error instanceof Error ? error.message : 'Try again.'),
  })

  const payTermsValid = (() => {
    if (!selectedEmployee) return false
    if ((payTerms.pay_model === 'monthly' || payTerms.pay_model === 'hybrid') && payTerms.monthly_rate <= 0)
      return false
    if ((payTerms.pay_model === 'daily' || payTerms.pay_model === 'hybrid') && payTerms.daily_rate <= 0) return false
    return true
  })()

  const syncPayTermsIntoPayroll = (terms = payTerms) => {
    const existing = form.getValues('earnings').filter((line) => line.type !== 'monthly_salary')
    if ((terms.pay_model === 'monthly' || terms.pay_model === 'hybrid') && terms.monthly_rate > 0) {
      earnings.replace([
        {
          type: 'monthly_salary',
          description: 'Monthly salary',
          quantity: 1,
          rate: terms.monthly_rate,
          amount: terms.monthly_rate,
          account_code: payrollAccounts.earning[0],
        },
        ...existing,
      ])
    } else {
      earnings.replace(existing)
    }
  }

  const loadEmployee = (employee: Employee | null) => {
    setSelectedEmployee(employee)
    const terms = employeePayTerms(employee)
    setPayTerms(terms)
    setEditPayTerms(false)
    setEditorSection('work')
    form.setValue('claim_ids', [], { shouldDirty: false })
    form.setValue('overtime_ids', [], { shouldDirty: false })
    form.setValue('daily_target_ids', [], { shouldDirty: false })
    if (!record) {
      const seed = employee ? seedPayrollForEmployee(employee) : null
      earnings.replace(seed?.earnings ?? [])
      deductions.replace(seed?.deductions ?? [])
      contributions.replace(seed?.employerContributions ?? [])
    }
  }

  const savePayTerms = () => {
    if (!selectedEmployee) return
    if (!payTermsValid) {
      toast.error('Complete pay terms', 'Enter the required monthly and/or daily rate for the selected pay model.')
      return
    }
    savePayTermsMutation.mutate({
      employee: selectedEmployee,
      terms: payTerms,
    })
  }

  const selectAllOvertime = () =>
    form.setValue(
      'overtime_ids',
      overtimeRows.map((item) => item.id),
      { shouldDirty: true, shouldValidate: true },
    )
  const selectAllDailyTargets = () =>
    form.setValue(
      'daily_target_ids',
      dailyTargetRows.map((item) => item.id),
      { shouldDirty: true, shouldValidate: true },
    )

  useEffect(() => {
    const subscription = form.watch(() => setVerified(null))
    return () => subscription.unsubscribe()
  }, [form])

  const sourcesReady = [openQuery, dailyTargetQuery, overtimeQuery, salaryAdvancesQuery, attendanceSettings,
    ...(showAttendancePayroll ? [attendancePayroll] : []), ...(usePriorRates ? [priorRates] : [])]
    .every(q => q.isSuccess && !q.isFetching && !q.isPaused)
  const submit = form.handleSubmit(async (values) => {
    if (usePriorRates && !priorRates.data) {
      toast.error('Salary history required', 'No verified rates are available for this month.')
      return
    }
    if (netPreview < 0) {
      toast.error('Deductions exceed earnings', 'Review work and deductions before posting.')
      return
    }
    if (savePayTermsMutation.isPending || !sourcesReady) {
      toast.error('Payroll inputs incomplete', 'Wait for pay terms, work, overtime and target records to load before verifying.')
      return
    }
    if (values.deductions.some((line) => ['salary_advance', ...attendancePayrollTypes, ...(postingAttendance ? ['no_pay'] : [])].includes(line.type.trim().toLowerCase()))) {
      toast.error('Automatic deduction', 'Use the attendance or salary advance register for these amounts.')
      return
    }
    if (employeeId && !salaryAdvancesQuery.isSuccess) {
      toast.error('Salary advances unavailable', 'Load the employee advances before posting payroll.')
      return
    }
    if (postingAttendance && (!attendancePayroll.isSuccess || attendanceRows.some((row) => row.outcome === 'pending' || row.ot_pending || row.target_pending))) {
      toast.error('Review attendance first', 'Resolve pending attendance for this salary month and retry.')
      return
    }
    if (openClaims.some(item => !values.claim_ids.includes(item.source_id)) ||
        dailyTargetRows.some(item => !values.daily_target_ids.includes(item.id)) ||
        overtimeRows.some(item => !values.overtime_ids.includes(item.id))) {
      toast.error('Incomplete monthly pay', 'Include all work, production and overtime for this employee. Correct any incorrect records first.')
      return
    }
    const claims = openClaims.filter((item) => values.claim_ids.includes(item.source_id))
    const ids = (types: string[]) =>
      claims.filter((item) => types.includes(item.source_type)).map((item) => item.source_id)
    const { claim_ids: _claimIds, ...base } = values
    void _claimIds

    // Overtime is appended and claimed atomically by the payroll backend from overtime_ids.
    // Do not duplicate OT as a manual earning here.
    const earningsWithAccounts = base.earnings.map((line) => ({
      ...line,
      account_code: line.account_code || payrollAccounts.earning[0],
    }))
    const deductionsWithAccounts = base.deductions.map((line) => ({
      ...line,
      account_code: line.account_code || payrollAccounts.deduction[0],
    }))
    const contributionsWithAccounts = base.employer_contributions.map((line) => ({
      ...line,
      account_code: line.account_code || payrollAccounts.contribution[0],
    }))

    const payload = {
        ...base,
        overtime_ids: values.overtime_ids,
        daily_target_ids: values.daily_target_ids,
        earnings: earningsWithAccounts,
        deductions: deductionsWithAccounts,
        employer_contributions: contributionsWithAccounts,
        payment_method: base.status === 'paid' ? base.payment_method : (undefined as never),
        daily_work_ids: [...new Set([...retainedDailyWorkIds, ...ids(['daily_work', 'daily_wage'])])],
        conversion_worker_ids: [...new Set([...retainedConversionWorkerIds, ...ids(['conversion_worker', 'conversion_piecework'])])],
        manual_piecework_ids: [...new Set([...retainedManualPieceworkIds, ...ids(['manual_piecework', 'daily_work_piecework'])])],
    }
    const key = JSON.stringify(payload)
    if (verified?.key === key) {
      if(!isReconciled(verified.totals)){
        setVerified(null)
        toast.error('Payroll verification failed','Refresh the source records and verify the amounts again.')
        return
      }
      mutation.mutate({ id: record?.id, body: { ...payload, expected_totals: verified.totals } }, {
        onError: () => setVerified(null),
      })
      return
    }
    setVerifying(true)
    setVerified(null)
    try {
      const result = await api.post<{ totals: VerifiedPayrollTotals }, typeof payload & { replace_id?: string }>('/payroll/preview', {
        ...payload, ...(record ? { replace_id: record.id } : {}),
      })
      if(!isReconciled(result.totals)) throw new Error('Incomplete or inconsistent payroll totals. Review source records and verify again.')
      setVerified({ key, totals: result.totals })
    } catch (error) {
      toast.error('Payroll verification failed', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setVerifying(false)
    }
  }, (errors) => {
    if (errors.earnings) setEditorSection('additions')
    else if (errors.deductions) setEditorSection('deductions')
    else if (errors.employer_contributions) setEditorSection('contributions')
    toast.error('Check payroll details', 'Complete the required fields and review the amounts before posting.')
  })

  const sectionItems: Array<{
    value: PayrollEditorSection
    label: string
    count?: number
  }> = [
    {
      value: 'work',
      label: 'Work & OT',
      count:
        (record ? retainedClaimLines.length : selectedClaims.length) +
        selectedDailyTargetIds.length +
        selectedOvertimeIds.length,
    },
    { value: 'additions', label: 'Additions', count: earnings.fields.length },
    {
      value: 'deductions',
      label: 'Deductions',
      count: deductions.fields.length,
    },
    {
      value: 'contributions',
      label: 'Employer contributions',
      count: contributions.fields.length,
    },
    { value: 'review', label: 'Review & post' },
  ]
  const currentStep = sectionItems.findIndex((item) => item.value === editorSection)

  return (
    <Dialog
      open={open}
      title={record ? 'Correct payroll' : 'Post payroll'}
      description="Select the employee and month, review recorded work and OT, then add only the adjustments that apply."
      size="workspace"
      onClose={onClose}
      closeDisabled={mutation.isPending || savePayTermsMutation.isPending || verifying}
    >
      <style>{`
        .payroll-editor{display:grid;gap:10px;min-width:0;padding-bottom:2px}.payroll-editor__top{display:grid;grid-template-columns:minmax(330px,1.8fr) repeat(4,minmax(145px,.72fr));gap:9px 11px;align-items:end}.payroll-editor__terms{border:1px solid var(--border,#e5e7eb);border-radius:12px;background:#fff;padding:10px 12px}.payroll-editor__terms-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.payroll-editor__terms-values{display:flex;gap:10px 18px;flex-wrap:wrap;margin-top:6px}.payroll-editor__terms-values span{font-size:11.5px;color:var(--text-muted,#64748b)}.payroll-editor__terms-values b{color:var(--text,#111827);margin-left:4px}.payroll-editor__terms-form{display:grid;grid-template-columns:1.1fr repeat(4,minmax(130px,.75fr)) auto;gap:8px 10px;align-items:end;margin-top:9px}.payroll-editor__summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}.payroll-editor__metric{padding:8px 10px;border:1px solid var(--border,#e5e7eb);border-radius:10px;background:#fff}.payroll-editor__metric span{display:block;font-size:10px;color:var(--text-muted,#64748b);margin-bottom:3px}.payroll-editor__metric strong{font-size:14px}.payroll-editor__nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:5px;padding:6px;border:1px solid var(--border,#e5e7eb);border-radius:12px;background:#fff}.payroll-editor__nav button{min-width:0;border:0;background:transparent;color:var(--text-muted,#64748b);font:inherit;font-size:12.5px;font-weight:700;padding:7px 9px;border-radius:8px;cursor:pointer;white-space:normal}.payroll-editor__nav button:hover{background:var(--surface-soft,#f8fafc);color:var(--text,#111827)}.payroll-editor__nav button.active{background:var(--surface-soft,#f1f5f9);color:var(--text,#111827)}.payroll-editor__nav small{margin-left:5px;font-size:9.5px}.payroll-editor__panel{border:1px solid var(--border,#e5e7eb);border-radius:12px;background:#fff;padding:11px 12px;min-width:0}.payroll-work-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}.payroll-claim-list{display:grid;gap:6px;padding-right:2px}.payroll-claim{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center;border:1px solid var(--border,#e5e7eb);border-radius:9px;padding:7px 9px;background:#fff}.payroll-claim span{min-width:0}.payroll-claim strong,.payroll-claim small{display:block}.payroll-claim small{margin-top:1px;color:var(--text-muted,#64748b);font-size:10.5px}.payroll-editor__footer{position:sticky;bottom:0;z-index:5;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border:1px solid var(--border,#e5e7eb);border-radius:11px;background:rgba(255,255,255,.97);backdrop-filter:blur(10px)}.payroll-editor__footer small{display:block;margin-top:1px;color:var(--text-muted,#64748b)}.payroll-editor__actions{display:flex;gap:7px;flex-wrap:wrap}.payroll-line-list{display:grid;gap:7px}.payroll-line-row{display:grid;grid-template-columns:minmax(190px,1.15fr) minmax(220px,1.45fr) minmax(90px,.45fr) minmax(110px,.55fr) minmax(130px,.65fr) 36px;gap:7px 9px;align-items:end;border:1px solid var(--border,#e5e7eb);border-radius:10px;padding:8px 9px}.payroll-line-row--deduction,.payroll-line-row--contribution{grid-template-columns:minmax(200px,1fr) minmax(250px,1.5fr) minmax(140px,.6fr) 36px}.payroll-line-empty{padding:14px;border:1px dashed var(--border,#d1d5db);border-radius:10px;color:var(--text-muted,#64748b);text-align:center}.payroll-panel-actions{display:flex;gap:6px;flex-wrap:wrap}.payroll-subsection-title{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px}.payroll-subsection-title h4{margin:0;font-size:13.5px}.payroll-subsection-title span{font-size:10.5px;color:var(--text-muted,#64748b)}@container (max-width:1180px){.payroll-editor__top{grid-template-columns:minmax(260px,1.5fr) repeat(2,minmax(150px,1fr))}.payroll-editor__terms-form{grid-template-columns:repeat(3,minmax(150px,1fr))}.payroll-editor__summary{grid-template-columns:repeat(4,1fr)}.payroll-work-grid{grid-template-columns:1fr 1fr}.payroll-line-row{grid-template-columns:repeat(3,minmax(160px,1fr))}.payroll-line-row--deduction,.payroll-line-row--contribution{grid-template-columns:repeat(3,minmax(160px,1fr))}.payroll-line-row>.icon-button{align-self:end}}@container (max-width:850px){.payroll-editor__top{grid-template-columns:1fr 1fr}.payroll-editor__terms-form{grid-template-columns:1fr 1fr}.payroll-editor__summary{grid-template-columns:1fr 1fr}.payroll-work-grid{grid-template-columns:1fr}.payroll-line-row,.payroll-line-row--deduction,.payroll-line-row--contribution{grid-template-columns:1fr 1fr}.payroll-editor__footer{position:static}}@container (max-width:560px){.payroll-editor__top,.payroll-editor__terms-form,.payroll-editor__summary,.payroll-line-row,.payroll-line-row--deduction,.payroll-line-row--contribution{grid-template-columns:1fr}.payroll-editor__footer{align-items:flex-start;flex-direction:column}.payroll-editor__actions{width:100%}.payroll-editor__actions .button{flex:1}}
      `}</style>
      <form className="payroll-editor" onSubmit={(event) => {
        event.preventDefault()
        if (editorSection === 'review') void submit(event)
        else if (employeeId) setEditorSection('review')
      }}>
        <div className="payroll-editor__top">
          <RemoteSelect<Employee>
            label="Employee"
            endpoint="/employees"
            queryKey="payroll-employee"
            query={{ status: 'active' }}
            value={employeeId}
            onChange={(value) => form.setValue('employee_id', value, { shouldValidate: true })}
            onSelectItem={(employee) => loadEmployee(employee ?? null)}
            optionValue={(employee) => employee.id}
            optionLabel={(employee) => `${employee.name} · ${employee.employee_no || 'No number'}`}
            required
            disabled={Boolean(record)}
            error={form.formState.errors.employee_id?.message}
            selectedLabel={
              record
                ? `${payrollEmployeeDisplay(record)} · ${record.employee_no || record.employee_id.slice(0, 8)}`
                : undefined
            }
          />
          <Field label="Salary month" required>
            <Input
              type="month"
              min={`${year}-01`}
              max={`${year}-12`}
              {...form.register('salary_month')}
            />
          </Field>
          <Field label="Payroll date" required>
            <Input
              type="date"
              min={`${year}-01-01`}
              max={`${year}-12-31`}
              {...form.register('payroll_date')}
            />
          </Field>
          <Field label="Settlement">
            <Controller
              control={form.control}
              name="status"
              render={({ field }) => (
                <PopupSelect
                  label="Payroll settlement"
                  value={field.value}
                  onChange={field.onChange}
                  options={[
                    { value: 'payable', label: 'Pay later', description: 'Post as salary payable' },
                    { value: 'paid', label: 'Pay in full now', description: 'Post payroll and payment together' },
                  ]}
                />
              )}
            />
          </Field>
          {settlementStatus === 'paid' ? (
            <Field label="Payment method" required>
              <Controller
                control={form.control}
                name="payment_method"
                render={({ field }) => (
                  <PopupSelect
                    label="Payroll payment method"
                    value={field.value}
                    onChange={field.onChange}
                    options={payrollSettlementMethods.map((method) => ({ value: method, label: titleCase(method) }))}
                  />
                )}
              />
            </Field>
          ) : null}
        </div>

        <section className="payroll-editor__terms">
          <div className="payroll-editor__terms-head">
            <div>
              <strong>{selectedEmployee ? `${selectedEmployee.name} · saved pay terms` : 'Saved pay terms'}</strong>
              <div className="table-subtext">
                {selectedEmployee
                  ? [selectedEmployee.employee_no, selectedEmployee.job_role, selectedEmployee.employment_type]
                      .filter(Boolean)
                      .join(' · ') || 'Employee defaults'
                  : 'Select an employee to load their saved payroll defaults.'}{' '}
                · Recorded work and OT keep their historical rates.
              </div>
            </div>
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={!selectedEmployee || Boolean(record) || usePriorRates}
              onClick={() => setEditPayTerms((value) => !value)}
            >
              {editPayTerms ? 'Done' : 'Edit rates'}
            </Button>
          </div>
          <div className="payroll-editor__terms-values">
            <span>
              Pay model <b>{titleCase(payTerms.pay_model)}</b>
            </span>
            <span>
              Monthly <b>{money(payTerms.monthly_rate)}</b>
            </span>
            <span>
              Daily <b>{money(payTerms.daily_rate)}</b>
            </span>
            <span>
              OT <b>{money(payTerms.ot_rate)}</b>
            </span>
            <span>
              Monthly Incentive <b>{money(payTerms.monthly_incentive)}</b>
            </span>
          </div>
          {editPayTerms ? (
            <div className="payroll-editor__terms-form">
              <Field label="Pay model">
                <PopupSelect
                  label="Saved pay model"
                  value={payTerms.pay_model}
                  onChange={(value) =>
                    setPayTerms((current) => ({
                      ...current,
                      pay_model: normalizePayModel(value),
                    }))
                  }
                  options={['monthly', 'daily', 'hybrid', 'piecework'].map((value) => ({
                    value,
                    label: titleCase(value),
                  }))}
                />
              </Field>
              <Field label="Monthly rate">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={payTerms.monthly_rate}
                  onChange={(event) =>
                    setPayTerms((current) => ({
                      ...current,
                      monthly_rate: numberValue(event.target.value),
                    }))
                  }
                />
              </Field>
              <Field label="Daily rate">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={payTerms.daily_rate}
                  onChange={(event) =>
                    setPayTerms((current) => ({
                      ...current,
                      daily_rate: numberValue(event.target.value),
                    }))
                  }
                />
              </Field>
              <Field label="OT rate">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={payTerms.ot_rate}
                  onChange={(event) =>
                    setPayTerms((current) => ({
                      ...current,
                      ot_rate: numberValue(event.target.value),
                    }))
                  }
                />
              </Field>
              <Field label="Monthly Incentive">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={payTerms.monthly_incentive}
                  onChange={(event) =>
                    setPayTerms((current) => ({
                      ...current,
                      monthly_incentive: numberValue(event.target.value),
                    }))
                  }
                />
              </Field>
              <Button
                type="button"
                size="small"
                disabled={!payTermsValid}
                loading={savePayTermsMutation.isPending}
                onClick={savePayTerms}
              >
                Save rates
              </Button>
            </div>
          ) : null}
        </section>

        {usePriorRates && <p role="status">{priorRates.isPending ? 'Loading historical pay rates…' :
          priorRates.data ? 'Using pay rates effective ' + shortDate(priorRates.data.effective_from) : 'No salary history available for this month. Posting blocked.'}</p>}
        {!record && employeeId && <small>EPF / ETF base · {money(wageBase)} from basic salary and selected daily wages. Review any adjustments before posting.</small>}
        <div className="payroll-editor__summary">
          <div className="payroll-editor__metric">
            <span>Gross earnings</span>
            <strong>{money(grossPreview)}</strong>
          </div>
          <div className="payroll-editor__metric">
            <span>Employee deductions</span>
            <strong>{money(deductionsTotal)}</strong>
          </div>
          <div className="payroll-editor__metric payroll-editor__metric--net">
            <span>Net pay</span>
            <strong>{money(netPreview)}</strong>
          </div>
          <div className="payroll-editor__metric">
            <span>Employer cost</span>
            <strong>{money(employerCostPreview)}</strong>
          </div>
        </div>

        <nav className="payroll-editor__nav" aria-label="Payroll editor sections">
          {sectionItems.map((item) => (
            <button
              type="button"
              key={item.value}
              aria-pressed={editorSection === item.value}
              className={editorSection === item.value ? 'active' : ''}
              onClick={() => setEditorSection(item.value)}
            >
              {item.label}
              {item.count ? <small>{item.count}</small> : null}
            </button>
          ))}
        </nav>

        {editorSection === 'work' ? (
          <section className="payroll-editor__panel">
            <div className="payroll-work-grid">
              <div>
                <div className="payroll-subsection-title">
                  <div>
                    <h4>Daily Target allowance</h4>
                    <span>
                      {monthLabel(salaryMonth)} · {money(selectedDailyTargetTotal)}
                    </span>
                  </div>
                  {dailyTargetRows.length ? (
                    <div className="payroll-panel-actions">
                      <Button type="button" size="small" variant="secondary" onClick={selectAllDailyTargets}>
                        Select all
                      </Button>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        onClick={() =>
                          form.setValue('daily_target_ids', [], {
                            shouldDirty: true,
                          })
                        }
                      >
                        Clear
                      </Button>
                    </div>
                  ) : null}
                </div>
                {dailyTargetQuery.isLoading ? (
                  <LoadingState />
                ) : dailyTargetQuery.isError ? (
                  <ErrorState error={dailyTargetQuery.error} onRetry={() => void dailyTargetQuery.refetch()} />
                ) : dailyTargetRows.length ? (
                  <div className="payroll-claim-list">
                    {dailyTargetRows.map((item) => (
                      <label className="payroll-claim" key={item.id}>
                        <input type="checkbox" value={item.id} {...form.register('daily_target_ids')} />
                        <span>
                          <strong>{shortDate(item.work_date)} · Daily Target</strong>
                          <small>
                            {quantity(item.target_hours, 2)} hours · {quantity(item.target_percent, 2)}% · target{' '}
                            {money(item.daily_target)}
                            {numberValue(item.production_cover) > 0 && ' · Covered by production ' + money(item.production_cover)}
                          </small>
                        </span>
                        <b>{money(item.target_amount)}</b>
                      </label>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    message={
                      employeeId
                        ? `No unclaimed Daily Targets exist for ${monthLabel(salaryMonth)}.`
                        : 'Select an employee first.'
                    }
                  />
                )}
              </div>
              <div>
                <div className="payroll-subsection-title">
                  <div>
                    <h4>Recorded daily / piecework</h4>
                    <span>
                      {monthLabel(salaryMonth)} · {money(selectedOpenTotal)}
                    </span>
                  </div>
                  <Badge>All monthly earnings included</Badge>
                </div>
                {retainedClaimLines.length > 0 && (
                    <div className="payroll-claim-list">
                      {retainedClaimLines.map((line, index) => (
                        <div className="payroll-claim" key={`retained-work-${line.id || index}`}>
                          <span aria-hidden="true">✓</span>
                          <span>
                            <strong>{payrollDetailLabel(line)}</strong>
                            <small>
                              {payrollDetailBasis(line)} · retained from {record?.reference_no}
                            </small>
                          </span>
                          <b>{money(line.amount)}</b>
                        </div>
                      ))}
                    </div>
                )}
                {openQuery.isLoading ? (
                  <LoadingState />
                ) : openQuery.isError ? (
                  <ErrorState error={openQuery.error} onRetry={() => void openQuery.refetch()} />
                ) : openClaims.length ? (
                  <div className="payroll-claim-list">
                    {openClaims.map((item) => (
                      <label className="payroll-claim" key={`${item.source_type}-${item.source_id}`}>
                        <span aria-label="Included">✓</span>
                        <span>
                          <strong>{item.description}</strong>
                          <small>
                            {shortDate(item.work_date)} · {item.daily_target_kg ? `Daily agreement · ${quantity(item.quantity, 3)} / ${quantity(item.daily_target_kg, 3)} kg` : `${titleCase(item.source_type)} · ${quantity(item.quantity, 3)} × ${money(item.rate)}`}
                          </small>
                        </span>
                        <b>{money(item.amount)}</b>
                      </label>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    message={
                      employeeId
                        ? `No unclaimed work exists for ${monthLabel(salaryMonth)}.`
                        : 'Select an employee first.'
                    }
                  />
                )}
              </div>
              <div>
                <div className="payroll-subsection-title">
                  <div>
                    <h4>Recorded overtime</h4>
                    <span>
                      {monthLabel(salaryMonth)} · {money(selectedOvertimeTotal)}
                    </span>
                  </div>
                  {overtimeRows.length ? (
                    <div className="payroll-panel-actions">
                      <Button type="button" size="small" variant="secondary" onClick={selectAllOvertime}>
                        Select all
                      </Button>
                      <Button
                        type="button"
                        size="small"
                        variant="ghost"
                        onClick={() =>
                          form.setValue('overtime_ids', [], {
                            shouldDirty: true,
                          })
                        }
                      >
                        Clear
                      </Button>
                    </div>
                  ) : null}
                </div>
                {overtimeQuery.isLoading ? (
                  <LoadingState />
                ) : overtimeQuery.isError ? (
                  <ErrorState error={overtimeQuery.error} onRetry={() => void overtimeQuery.refetch()} />
                ) : overtimeRows.length ? (
                  <div className="payroll-claim-list">
                    {overtimeRows.map((item) => (
                      <label className="payroll-claim" key={item.id}>
                        <input type="checkbox" value={item.id} {...form.register('overtime_ids')} />
                        <span>
                          <strong>{shortDate(item.work_date)} · Overtime</strong>
                          <small>
                            OT Pay {money(item.amount)} + Target {money(item.target_amount)}
                          </small>
                        </span>
                        <b>
                          {money(
                            (numberValue(item.amount) || numberValue(item.hours) * numberValue(item.rate)) +
                              numberValue(item.target_amount),
                          )}
                        </b>
                      </label>
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    message={
                      employeeId
                        ? `No unclaimed overtime exists for ${monthLabel(salaryMonth)}.`
                        : 'Select an employee first.'
                    }
                  />
                )}
              </div>
            </div>
          </section>
        ) : null}

        {editorSection === 'additions' ? (
          <section className="payroll-editor__panel">
            <SectionTitle
              title="Additions & earnings"
              description="Monthly salary is loaded automatically for Monthly/Hybrid employees. Add only other allowances, bonuses or adjustments."
              actions={
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  icon={Plus}
                  onClick={() =>
                    earnings.append({
                      type: '',
                      description: '',
                      quantity: 1,
                      rate: 0,
                      amount: 0,
                      account_code: payrollAccounts.earning[0],
                    })
                  }
                >
                  Add earning
                </Button>
              }
            />
            <PayrollLines kind="earning" fields={earnings} form={form} />
            {form.formState.errors.earnings?.root?.message ? (
              <span className="field__error">{form.formState.errors.earnings.root.message}</span>
            ) : null}
          </section>
        ) : null}
        {editorSection === 'deductions' ? (
          <section className="payroll-editor__panel">
            <SectionTitle
              title="Employee deductions"
              description="Dated salary advances for this month are loaded and deducted automatically. Add only the other deductions that apply."
              actions={
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  icon={Plus}
                  onClick={() =>
                    deductions.append({
                      type: '',
                      description: '',
                      amount: 0,
                      account_code: payrollAccounts.deduction[0],
                    })
                  }
                >
                  Add deduction
                </Button>
              }
            />
            <div className="payroll-subsection-title">
              <div>
                <h4>Automatic salary advances</h4>
                <span>
                  {monthLabel(salaryMonth)} · {money(salaryAdvancesTotal)}
                </span>
              </div>
            </div>
            {salaryAdvancesQuery.isLoading ? (
              <LoadingState label="Loading salary advances…" />
            ) : salaryAdvancesQuery.isError ? (
              <ErrorState error={salaryAdvancesQuery.error} onRetry={() => void salaryAdvancesQuery.refetch()} />
            ) : salaryAdvanceRows.length ? (
              <div className="payroll-claim-list">
                {salaryAdvanceRows.map((advance) => (
                  <div className="payroll-claim" key={advance.id}>
                    <span aria-hidden="true">✓</span>
                    <span>
                      <strong>{advance.reference_no} · Salary advance</strong>
                      <small>Taken {shortDate(advance.advance_date)} · deducted automatically</small>
                    </span>
                    <b>{money(advance.amount)}</b>
                  </div>
                ))}
              </div>
            ) : (
              <div className="payroll-line-empty">No salary advances were taken in this salary month.</div>
            )}
            {reviewDay && <AttendanceReview row={reviewDay} onClose={() => setReviewDay(null)} />}
            {showAttendancePayroll && <>
              {attendancePayroll.isError && <ErrorState error={attendancePayroll.error} onRetry={() => void attendancePayroll.refetch()} />}
              {attendanceRows.some((row) => row.outcome === 'pending' || row.ot_pending || row.target_pending) && <p role="status">Pending attendance decisions for this month.</p>}
              <div className="payroll-subsection-title">
                <div><h4>Attendance {postingAttendance ? 'deductions' : 'preview'}</h4>
                  <span>{money(attendanceDeductionTotal)} deductions · {money(attendanceOtTotal)} approved OT</span></div>
              </div>
              {[{ name: 'Late', rows: attendanceLate }, { name: 'No Pay', rows: attendanceNoPay }].map(({ name, rows }) => (
                <div key={name} className="payroll-claim-list">
                  <strong>{name} · {money(rows.reduce((sum, row) => sum + numberValue(row.deduction), 0))}</strong>
                  {rows.map((row) => <div className="payroll-claim" key={row.id}><span aria-hidden>✓</span>
                    <span>{shortDate(row.work_date)}{name === 'Late' && <small>{formatDuration(row.late_minutes)} late · {formatDuration(deductibleHours(row) * 60)} deductible</small>}</span>
                    <b>{money(row.deduction)}</b>
                    {supervisor && name === 'No Pay' && !row.claimed_payroll_id &&
                      <Button type="button" variant="ghost" size="small" onClick={() => setReviewDay(row)}>Adjust</Button>}
                  </div>)}
                </div>
              ))}
              {attendanceRows.map(row => <div key={row.id}>
                {numberValue(row.extra_allowance) > 0 && <div className="payroll-claim"><span>✓</span><span>{shortDate(row.work_date)} · {row.allowance_note}</span><b>{money(row.extra_allowance)}</b></div>}
                {numberValue(row.ot_target_amount) > 0 && <div className="payroll-claim"><span>✓</span><span>{shortDate(row.work_date)} · OT Target</span><b>{money(row.ot_target_amount)}</b></div>}
              </div>)}
              {attendanceRows.filter((row) => numberValue(row.overtime_amount) > 0).map((row) =>
                <div className="payroll-claim" key={row.id}><span aria-hidden>✓</span><span>{shortDate(row.work_date)} · {formatDuration(row.ot_minutes)} approved OT</span><b>{money(row.overtime_amount)}</b></div>)}
            </>}
            <div className="payroll-subsection-title" style={{ marginTop: 14 }}>
              <div>
                <h4>Other deductions</h4>
                <span>EPF, loan, no-pay, tax, or another adjustment</span>
              </div>
            </div>
            <PayrollLines kind="deduction" fields={deductions} form={form} />
          </section>
        ) : null}
        {editorSection === 'contributions' ? (
          <section className="payroll-editor__panel">
            <SectionTitle
              title="Employer contributions"
              description="Employer EPF, ETF and other employer-side payroll costs."
              actions={
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  icon={Plus}
                  onClick={() =>
                    contributions.append({
                      type: '',
                      description: '',
                      amount: 0,
                      account_code: payrollAccounts.contribution[0],
                    })
                  }
                >
                  Add contribution
                </Button>
              }
            />
            <PayrollLines kind="contribution" fields={contributions} form={form} />
            <div className="form-total" style={{ marginTop: 10 }}>
              <span>Total employer payroll cost</span>
              <strong>{money(employerCostPreview)}</strong>
            </div>
          </section>
        ) : null}

        {editorSection === 'review' && (
          <section className="payroll-editor__panel staff-payroll-review">
            <SectionTitle title="Review payroll" description="Verify the final amounts with the payroll server before posting." />
            {attendanceSettings.isError && <ErrorState error={attendanceSettings.error} onRetry={() => void attendanceSettings.refetch()} />}
            {openClaims.length > selectedOpenRows.length && (
              <p role="alert">{openClaims.length - selectedOpenRows.length} of {openClaims.length} work records will remain unpaid. Review the selection under Work.</p>
            )}
            {netPreview < 0 && <Card><strong>Deductions exceed estimated gross pay.</strong> Review the deductions before posting.</Card>}
            {verified && <Card><Badge tone="success">Server verified</Badge>
              <PayrollComposition {...verified.totals}/>
              <dl><div><dt>Gross</dt><dd>{money(verified.totals.gross)}</dd></div>
              <div><dt>Deductions</dt><dd>{money(verified.totals.deductions)}</dd></div>
              <div><dt>Employer contributions</dt><dd>{money(verified.totals.contributions)}</dd></div>
              <div><dt>Final net pay</dt><dd><strong>{money(verified.totals.net)}</strong></dd></div></dl>
            </Card>}
            <dl>
              <div><dt>Employee</dt><dd>{selectedEmployee?.name ?? 'Select an employee'}</dd></div>
              <div><dt>Salary month</dt><dd>{monthLabel(salaryMonth)}</dd></div>
              <div><dt>Gross earnings</dt><dd>{money(grossPreview)}</dd></div>
              <div><dt>Employee deductions</dt><dd>{money(deductionsTotal)}</dd></div>
              <div><dt>Employer cost</dt><dd>{money(employerCostPreview)}</dd></div>
              <div className="staff-review-net"><dt>Estimated net pay</dt><dd>{money(netPreview)}</dd></div>
            </dl>
          </section>
        )}
        <div className="payroll-editor__footer">
          <div>
            <strong>Estimated net pay · {money(netPreview)}</strong>
            <small>
              {selectedEmployee
                ? `${selectedEmployee.name} · ${monthLabel(salaryMonth)}`
                : 'Select an employee before posting'}
            </small>
          </div>
          <div className="payroll-editor__actions">
            <Button type="button" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            {currentStep > 0 && <Button type="button" variant="secondary" onClick={() => { setVerified(null); setEditorSection(sectionItems[currentStep - 1]!.value) }}>Back</Button>}
            {editorSection === 'review' ? (
              <Button type="button" loading={mutation.isPending || verifying} disabled={!employeeId || netPreview < 0 || savePayTermsMutation.isPending || !sourcesReady} onClick={() => void submit()}>
                {verified ? (record ? 'Save correction' : 'Post payroll') : 'Verify payroll'}
              </Button>
            ) : (
              <Button type="button" disabled={!employeeId} onClick={() => setEditorSection(sectionItems[currentStep + 1]!.value)}>
                Next · {sectionItems[currentStep + 1]?.label}
              </Button>
            )}
          </div>
        </div>
      </form>
    </Dialog>
  )
}
function toEditableLine(line: PayrollLine) {
  return {
    type: line.earning_type ?? line.type ?? 'earning',
    description: line.description ?? '',
    quantity: numberValue(line.quantity),
    rate: numberValue(line.rate),
    amount: numberValue(line.amount),
    account_code: line.account_code ?? payrollAccounts.earning[0],
  }
}

function toEditableDeduction(line: PayrollLine) {
  return {
    type: line.earning_type ?? line.type ?? 'deduction',
    description: line.description ?? '',
    amount: numberValue(line.amount),
    account_code: line.account_code ?? '',
  }
}

function PayrollLines({
  kind,
  fields,
  form,
}: {
  kind: 'earning' | 'deduction' | 'contribution'
  fields: UseFieldArrayReturn<PayrollValues, 'earnings' | 'deductions' | 'employer_contributions'>
  form: UseFormReturn<PayrollValues>
}) {
  const name = kind === 'earning' ? 'earnings' : kind === 'deduction' ? 'deductions' : 'employer_contributions'
  const options = lineTypes[kind]

  if (!fields.fields.length)
    return (
      <div className="payroll-line-empty">
        No {kind === 'earning' ? 'manual additions' : kind === 'deduction' ? 'deductions' : 'employer contributions'}{' '}
        added.
      </div>
    )

  const recalcEarning = (index: number, quantityValue?: unknown, rateValue?: unknown) => {
    if (kind !== 'earning') return
    const qty = numberValue(quantityValue ?? form.getValues(`earnings.${index}.quantity`))
    const rate = numberValue(rateValue ?? form.getValues(`earnings.${index}.rate`))
    if (qty > 0 && rate > 0)
      form.setValue(`earnings.${index}.amount`, Number((qty * rate).toFixed(2)), {
        shouldDirty: true,
        shouldValidate: true,
      })
  }

  return (
    <div className="payroll-line-list">
      {fields.fields.map((fieldItem, index) => {
        const typePath = `${name}.${index}.type` as const
        const descriptionPath = `${name}.${index}.description` as const
        const amountPath = `${name}.${index}.amount` as const
        const amountError = form.formState.errors[name]?.[index]?.amount?.message
        const typeError = form.formState.errors[name]?.[index]?.type?.message

        return (
          <div className={`payroll-line-row payroll-line-row--${kind}`} key={fieldItem.id}>
            <Field label="Type" required error={typeError}>
              <Controller
                control={form.control}
                name={typePath}
                render={({ field }) => (
                  <PresetOrCustomSelect
                    label={`${kind} type ${index + 1}`}
                    value={field.value}
                    onChange={(nextValue) => {
                      const previousValue = field.value
                      field.onChange(nextValue)
                      const currentDescription = form.getValues(descriptionPath)
                      if (!currentDescription.trim() || currentDescription === titleCase(previousValue)) {
                        form.setValue(descriptionPath, titleCase(nextValue), {
                          shouldDirty: true,
                        })
                      }
                    }}
                    options={options}
                    placeholder="Select type"
                    manualPlaceholder="Type custom payroll item"
                  />
                )}
              />
            </Field>
            <Field label="Description">
              <Input placeholder="Optional description" {...form.register(descriptionPath)} />
            </Field>
            {kind === 'earning'
              ? (() => {
                  const quantityRegister = form.register(`earnings.${index}.quantity`)
                  const rateRegister = form.register(`earnings.${index}.rate`)
                  return (
                    <>
                      <Field label="Qty / hours">
                        <Input
                          type="number"
                          min="0"
                          step="0.001"
                          {...quantityRegister}
                          onChange={(event) => {
                            void quantityRegister.onChange(event)
                            recalcEarning(index, event.target.value, undefined)
                          }}
                        />
                      </Field>
                      <Field label="Rate">
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          {...rateRegister}
                          onChange={(event) => {
                            void rateRegister.onChange(event)
                            recalcEarning(index, undefined, event.target.value)
                          }}
                        />
                      </Field>
                    </>
                  )
                })()
              : null}
            <Field label="Amount" required error={amountError}>
              <Input type="number" min="0.01" step="0.01" {...form.register(amountPath)} />
            </Field>
            <button
              type="button"
              className="icon-button icon-button--danger"
              onClick={() => fields.remove(index)}
              aria-label={`Remove ${kind} line ${index + 1}`}
            >
              <Trash2 size={17} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
function PayrollPaymentDialog({
  payroll,
  mutation,
  onReverse,
  onClose,
}: {
  payroll: Payroll | null
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { payrollId: string; body: PayrollPaymentValues }>>
  onReverse: (payment: Payment) => void
  onClose: () => void
}) {
  const form = useForm<PayrollPaymentValues>({
    resolver: zodResolver(paymentSchema),
    values: {
      payment_date: localIsoDate(),
      amount: numberValue(payroll?.balance_due),
      method: 'cash',
      notes: '',
    },
  })
  const submit = form.handleSubmit((body) => {
    if (payroll) mutation.mutate({ payrollId: payroll.id, body })
  })

  return (
    <Dialog
      open={Boolean(payroll)}
      title={`Payroll payments · ${payroll?.reference_no ?? ''}`}
      description={`Current balance: ${money(payroll?.balance_due)}`}
      size="workspace"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          <Button
            icon={Banknote}
            loading={mutation.isPending}
            disabled={!payroll || numberValue(payroll.balance_due) <= 0}
            onClick={() => void submit()}
          >
            Post payment
          </Button>
        </>
      }
    >
      <style>{`
        .payroll-payment-form{display:grid;grid-template-columns:minmax(150px,.8fr) minmax(170px,.8fr) minmax(180px,1fr) minmax(320px,1.7fr);gap:10px 12px;align-items:end;margin-bottom:12px}.payroll-payment-form .textarea{min-height:41px;height:41px;resize:vertical}@container (max-width:900px){.payroll-payment-form{grid-template-columns:1fr 1fr}}@container (max-width:520px){.payroll-payment-form{grid-template-columns:1fr}.payroll-payment-form .textarea{height:auto;min-height:72px}}
      `}</style>
      <form className="payroll-payment-form" onSubmit={(event) => void submit(event)}>
        <Field label="Payment date" required>
          <Input type="date" {...form.register('payment_date')} />
        </Field>
        <Field label="Amount" required error={form.formState.errors.amount?.message}>
          <Input
            type="number"
            min="0.01"
            max={numberValue(payroll?.balance_due) || undefined}
            step="0.01"
            {...form.register('amount')}
          />
        </Field>
        <Field label="Method" required>
          <Controller
            control={form.control}
            name="method"
            render={({ field }) => (
              <PopupSelect
                label="Payment method"
                value={field.value}
                onChange={field.onChange}
                options={payrollSettlementMethods.map((method) => ({ value: method, label: titleCase(method) }))}
              />
            )}
          />
        </Field>
        <Field label="Notes">
          <Textarea rows={1} placeholder="Optional payment note" {...form.register('notes')} />
        </Field>
      </form>
      <SectionTitle
        title="Payment history"
        description="Every payment remains visible for audit, including reversed entries."
      />
      {payroll?.payroll_payments.length ? (
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Date / reference</th>
                <th>Method</th>
                <th className="numeric">Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {payroll.payroll_payments.map((payment) => (
                <tr key={payment.id}>
                  <td>
                    <strong className="mono">{payment.reference_no}</strong>
                    <span className="table-subtext">{shortDate(payment.payment_date)}</span>
                  </td>
                  <td>{titleCase(payment.method)}</td>
                  <td className="numeric">{money(payment.amount)}</td>
                  <td>
                    <Badge tone={statusTone(payment.status)}>{titleCase(payment.status ?? 'posted')}</Badge>
                  </td>
                  <td>
                    <Button
                      size="small"
                      variant="ghost"
                      icon={RotateCcw}
                      disabled={payment.status === 'reversed'}
                      onClick={() => onReverse(payment)}
                    >
                      Reverse
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      ) : (
        <EmptyState message="No payments have been posted for this payroll." />
      )}
    </Dialog>
  )
}

function PayrollPostFollowupDialog({
  payroll,
  step,
  companyName,
  hidden,
  onPayLater,
  onPayment,
  onPrint,
  onDone,
}: {
  payroll: Payroll | null
  step: 'payment' | 'delivery'
  companyName: string
  hidden: boolean
  onPayLater: () => void
  onPayment: () => void
  onPrint: () => void
  onDone: () => void
}) {
  const toast = useToast()
  const sendWhatsApp = async () => {
    if (!payroll) return
    const phone = normalizeWhatsAppPhone(payroll.employee?.phone)
    if (!phone) {
      toast.error('WhatsApp message not opened', 'Add a valid phone number to the employee profile first.')
      return
    }
    if (!window.confirm(`Share this confidential paysheet with ${phone}? Check the recipient in the sharing app before sending.`)) return
    const message = payrollWhatsAppMessage({
      employeeName: payrollEmployeeDisplay(payroll),
      companyName,
      salaryMonth: payroll.salary_month,
      reference: payroll.reference_no,
      gross: numberValue(payroll.gross_pay),
      deductions: numberValue(payroll.deductions_total),
      net: numberValue(payroll.net_pay),
      paid: numberValue(payroll.paid_amount),
      due: numberValue(payroll.balance_due),
    })
    try {
      const result = await sharePayrollPaysheetPdf(
        {
          payrolls: [payroll],
          employee: payroll.employee ?? null,
          companyName,
          salaryMonth: payroll.salary_month,
        },
        message,
      )
      if (result === 'downloaded') {
        const fallbackMessage = 'Your paysheet is ready. Please see the attached PDF.'
        window.open(
          `https://wa.me/${phone}?text=${encodeURIComponent(fallbackMessage)}`,
          '_blank',
          'noopener,noreferrer',
        )
        toast.success('Paysheet PDF downloaded', 'Attach the downloaded PDF in the WhatsApp chat that just opened.')
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      toast.error('Paysheet PDF could not be shared', error instanceof Error ? error.message : 'Please try again.')
    }
  }

  return (
    <Dialog
      open={Boolean(payroll) && !hidden}
      title={step === 'payment' ? 'Payroll posted · record payment?' : 'Payroll saved · deliver paysheet'}
      description={
        step === 'payment'
          ? 'Choose whether to settle this payroll now or leave it payable.'
          : 'Print the employee paysheet or send a clear salary summary by WhatsApp.'
      }
      size="small"
      onClose={onDone}
      footer={
        step === 'payment' ? (
          <>
            <Button variant="secondary" onClick={onPayLater}>
              Pay later
            </Button>
            <Button icon={Banknote} onClick={onPayment}>
              Record payment
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={onDone}>
            Done
          </Button>
        )
      }
    >
      <div className="form-stack">
        <Card>
          <strong>{payroll ? payrollEmployeeDisplay(payroll) : ''}</strong>
          <span className="table-subtext">
            {payroll ? `${monthLabel(payroll.salary_month)} · ${payroll.reference_no}` : ''}
          </span>
        </Card>
        <div className="stats-grid">
          <Card>
            <span className="table-subtext">Net salary</span>
            <strong>{money(payroll?.net_pay)}</strong>
          </Card>
          <Card>
            <span className="table-subtext">Paid</span>
            <strong>{money(payroll?.paid_amount)}</strong>
          </Card>
          <Card>
            <span className="table-subtext">Balance due</span>
            <strong>{money(payroll?.balance_due)}</strong>
          </Card>
        </div>
        {step === 'delivery' ? (
          <div className="row-actions">
            <Button icon={Printer} onClick={onPrint}>
              Open / print paysheet
            </Button>
            <Button variant="secondary" icon={MessageCircle} onClick={() => void sendWhatsApp()}>
              Share paysheet PDF
            </Button>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}

type DetailedPayrollLine = PayrollLine & {
  line_kind?: string | null
  source_type?: string | null
  source_id?: string | null
  source_reference?: string | null
  reference_no?: string | null
  work_date?: string | null
  date?: string | null
}

function paysheetPaper(value: string | null) {
  return value === 'thermal' || value === 'a5' ? value : 'a4'
}

function CompactPayLines({ title, lines }: { title: string; lines: PayrollLine[] }) {
  const totals = new Map<string, number>()
  for (const line of lines) {
    const type = normalizePayrollType(line)
    const label = type && !type.startsWith('other_')
      ? titleCase(type).replace(/\b(epf|etf|ot)\b/gi, value => value.toUpperCase())
      : payrollDetailLabel(line)
    totals.set(label, (totals.get(label) ?? 0) + numberValue(line.amount))
  }
  return (
    <table className="ps-print-table">
      <thead><tr><th>{title}</th><th className="num">Amount</th></tr></thead>
      <tbody>
        {Array.from(totals, ([label, amount]) => (
          <tr key={label}><td>{label}</td><td className="num">{money(amount)}</td></tr>
        ))}
        {!totals.size && <tr><td colSpan={2}>None recorded</td></tr>}
      </tbody>
    </table>
  )
}

function payrollDetailKind(line: PayrollLine): 'earning' | 'deduction' | 'contribution' {
  const detail = line as DetailedPayrollLine
  const explicit = String(detail.line_kind ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  if (explicit === 'deduction') return 'deduction'
  if (explicit === 'employer_contribution' || explicit === 'contribution') return 'contribution'
  if (explicit === 'earning') return 'earning'

  const type = normalizePayrollType(line)
  if (lineTypes.deduction.some((item) => item === type)) return 'deduction'
  if (lineTypes.contribution.some((item) => item === type)) return 'contribution'
  return 'earning'
}

function payrollDetailBasis(line: PayrollLine) {
  const type = normalizePayrollType(line)
  const detail = line as DetailedPayrollLine
  const source = String(detail.source_type ?? '').toLowerCase()
  if (type === 'attendance_ot_target') return 'OT Target'
  if (type === 'daily_allowance') return 'Allowance'
  if (type.includes('monthly') || source.includes('monthly')) return 'Monthly'
  if (type.includes('overtime') || type === 'ot') return 'Overtime'
  if (type.includes('piecework') || source.includes('piecework') || source.includes('conversion')) return 'Piecework'
  if (type.includes('daily') || source.includes('daily')) return 'Daily'
  if (type.includes('allowance')) return 'Allowance'
  if (type.includes('bonus')) return 'Bonus'
  if (type.includes('commission')) return 'Commission'
  if (payrollDetailKind(line) === 'deduction') return 'Deduction'
  if (payrollDetailKind(line) === 'contribution') return 'Employer contribution'
  return titleCase(type || 'Earning')
}

function payrollDetailLabel(line: PayrollLine) {
  const type = normalizePayrollType(line)
  return line.description?.trim() || titleCase(type || payrollDetailKind(line))
}

function payrollDetailSource(line: PayrollLine) {
  const detail = line as DetailedPayrollLine
  const date = detail.work_date || detail.date
  const source = detail.source_type ? titleCase(detail.source_type) : ''
  const reference = detail.source_reference || detail.reference_no || ''
  return [date ? shortDate(date) : '', source, reference].filter(Boolean).join(' · ')
}

function payrollDetailAccount(line: PayrollLine) {
  const kind = payrollDetailKind(line)
  return line.account_code || payrollAccounts[kind][0]
}

function sumPayrollLines(lines: PayrollLine[]) {
  return lines.reduce((sum, line) => sum + numberValue(line.amount), 0)
}

function PaysheetLines({ title, lines }: { title: string; lines: PayrollLine[] }) {
  if (!lines.length) return <EmptyState message={`No ${title.toLowerCase()} recorded for this payroll.`} />
  return (
    <TableWrap>
      <table className="paysheet-data-table">
        <thead>
          <tr>
            <th>Basis / type</th>
            <th>Description / source</th>
            <th className="numeric">Qty</th>
            <th className="numeric">Rate</th>
            <th>Accounting account</th>
            <th className="numeric">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((line, index) => {
            const source = payrollDetailSource(line)
            return (
              <tr className="paysheet-data-row" key={`${normalizePayrollType(line)}-${index}`}>
                <td>
                  <strong>{payrollDetailBasis(line)}</strong>
                  <span className="table-subtext">
                    {titleCase(normalizePayrollType(line) || payrollDetailKind(line))}
                  </span>
                </td>
                <td>
                  <strong>{payrollDetailLabel(line)}</strong>
                  {source ? <span className="table-subtext">{source}</span> : null}
                </td>
                <td className="numeric">{numberValue(line.quantity) ? quantity(line.quantity, 3) : '—'}</td>
                <td className="numeric">{numberValue(line.rate) ? money(line.rate) : '—'}</td>
                <td>
                  <span className="mono">{payrollDetailAccount(line)}</span>
                </td>
                <td className="numeric">
                  <strong>{money(line.amount)}</strong>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </TableWrap>
  )
}

function isAllowanceOrAdditionalEarning(line: PayrollLine) {
  const type = normalizePayrollType(line)
  return type.includes('allowance') || type.includes('bonus') || type.includes('commission')
}

type MonthlyPaysheetDetail = DetailedPayrollLine & {
  payroll_reference?: string | null
  payroll_date?: string | null
}

type MonthlyPaysheetPayment = Payment & {
  payroll_reference?: string | null
}

type PaysheetSection =
  | 'overview'
  | 'earnings'
  | 'allowances'
  | 'deductions'
  | 'contributions'
  | 'payments'
  | 'accounting'

const paysheetSections: Array<{ value: PaysheetSection; label: string }> = [
  { value: 'overview', label: 'Overview' },
  { value: 'earnings', label: 'Salary & work' },
  { value: 'allowances', label: 'Allowances' },
  { value: 'deductions', label: 'Deductions' },
  { value: 'contributions', label: 'Employer contributions' },
  { value: 'payments', label: 'Payments' },
  { value: 'accounting', label: 'Accounting' },
]

function firstPayrollRate(lines: PayrollLine[], test: (type: string) => boolean) {
  const line = lines.find((item) => test(normalizePayrollType(item)) && numberValue(item.rate) > 0)
  return numberValue(line?.rate)
}

function inferredPayModel(lines: PayrollLine[]) {
  const types = lines.map(normalizePayrollType)
  const hasMonthly = types.some((type) => type.includes('monthly'))
  const hasDaily = types.some((type) => type.includes('daily'))
  const hasPiecework = types.some((type) => type.includes('piecework') || type.includes('conversion'))
  if (hasMonthly && (hasDaily || hasPiecework)) return 'hybrid'
  if (hasMonthly) return 'monthly'
  if (hasDaily) return 'daily'
  if (hasPiecework) return 'piecework'
  return ''
}

function printLineType(line: PayrollLine) {
  return payrollDetailBasis(line)
}

export function EmployeePayrollProfileDialog({
  payroll,
  companyName,
  onClose,
}: {
  payroll: Payroll | null
  companyName: string
  onClose: () => void
}) {
  const toast = useToast()
  const [selectedMonth, setSelectedMonth] = useState(() => payroll?.salary_month ?? localIsoMonth())
  const [section, setSection] = useState<PaysheetSection>('overview')
  const [paper, setPaper] = useState(() => paysheetPaper(localStorage.getItem('paysheet-paper')))

  const employeeId = payroll?.employee_id ?? ''

  const employeeMasterQuery = useQuery({
    queryKey: ['employee-master-paysheet', getActiveCompanyId(), employeeId],
    queryFn: ({ signal }) => api.get<Employee>(`/employees/${employeeId}`, undefined, signal),
    enabled: Boolean(payroll && employeeId),
    staleTime: 60_000,
  })

  const monthlyPayrollQuery = useQuery({
    queryKey: ['employee-paysheet', getActiveCompanyId(), employeeId, selectedMonth],
    queryFn: async ({ signal }) => {
      const rows: Payroll[] = []
      for (let apiPage = 1; ; apiPage += 1) {
        const result = await api.list<Payroll>(
          '/reports/payroll',
          {
            employee_id: employeeId,
            salary_month: selectedMonth,
            status: 'posted',
            page: apiPage,
            page_size: 100,
            descending: false,
          },
          signal,
        )

        rows.push(...result.items)
        if (apiPage >= Math.max(1, result.pages || 1)) break
      }

      return rows
        .filter(
          (row) => row.employee_id === employeeId && row.salary_month === selectedMonth && row.status !== 'reversed',
        )
        .sort((a, b) => String(a.payroll_date).localeCompare(String(b.payroll_date)))
    },
    enabled: Boolean(payroll && employeeId && selectedMonth),
  })

  const attendancePrintQuery = useQuery({
    queryKey: ['attendance-days', getActiveCompanyId(), employeeId, selectedMonth, 'paysheet'],
    queryFn: ({signal}) => {
      const year = Number(selectedMonth.slice(0,4))
      const month = Number(selectedMonth.slice(5,7))
      const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
      return fetchStaffRows<AttendanceDay>('/attendance/days', {
        employee_id: employeeId, from_date: selectedMonth+'-01', to_date: selectedMonth+'-'+last, claimed: true,
      }, signal)
    },
    enabled: Boolean(payroll && employeeId && selectedMonth),
    retry: false,
  })
  if (!payroll) return null

  const monthlyPayrolls = monthlyPayrollQuery.data ?? []
  const attendanceRows = (attendancePrintQuery.data ?? []).filter(row =>
    monthlyPayrolls.some(posting => posting.id === row.claimed_payroll_id))
  const sumAttendance = (pick: (row: AttendanceDay) => number) => attendanceRows.reduce((sum, row) => sum + pick(row), 0)
  const attendanceSummary: Array<[string, number]> = [
    ['Recorded days', attendanceRows.length],
    ['Half days', attendanceRows.filter(row => row.departure_status === 'half_day').length],
    ['Early outs', attendanceRows.filter(row => row.departure_status === 'early_out').length],
    ['No Pay days', attendanceRows.filter(row => row.outcome === 'no_pay').length],
    ['Late (h)', sumAttendance(row => row.late_minutes) / 60],
    ['Allowance used (h)', sumAttendance(row => row.late_allowance_used ?? 0) / 60],
    ['Allowance remaining (h)', ([...attendanceRows].sort((a,b)=>b.work_date.localeCompare(a.work_date))[0]?.late_allowance_remaining ?? 0) / 60],
    ['Deductible late (h)', sumAttendance(row => row.deductible_minutes ?? row.half_hours*30) / 60],
    ['Approved day OT (h)', sumAttendance(row => row.ot_approved && row.scheduled_shift === 'day' ? row.ot_minutes : 0)/60],
    ['Approved night OT (h)', sumAttendance(row => row.ot_approved && row.scheduled_shift === 'night' ? row.ot_minutes : 0)/60],
  ]
  const payrollEmployeeSnapshot: Partial<Employee> = monthlyPayrolls[0]?.employee ?? payroll.employee ?? {}
  const hasSnapshot = Boolean(monthlyPayrolls[0]?.has_employee_snapshot)
  const employee: Partial<Employee> = !hasSnapshot && employeeMasterQuery.data
    ? {
        ...payrollEmployeeSnapshot,
        ...employeeMasterQuery.data,
        bank_details: employeeMasterQuery.data.bank_details ?? payrollEmployeeSnapshot.bank_details ?? null,
      }
    : payrollEmployeeSnapshot
  const bank = employee.bank_details || {}

  const details: PayrollLine[] = monthlyPayrolls.flatMap((row) =>
    (row.payroll_details ?? []).map(
      (line): MonthlyPaysheetDetail => ({
        ...line,
        payroll_reference: row.reference_no,
        payroll_date: row.payroll_date,
      }),
    ),
  )

  const earnings = details.filter((line) => payrollDetailKind(line) === 'earning')
  const workEarnings = earnings.filter((line) => !isAllowanceOrAdditionalEarning(line))
  const allowances = earnings.filter(isAllowanceOrAdditionalEarning)
  const deductions = details.filter((line) => payrollDetailKind(line) === 'deduction')
  const contributions = details.filter((line) => payrollDetailKind(line) === 'contribution')

  const workEarningsTotal = sumPayrollLines(workEarnings)
  const allowanceTotal = sumPayrollLines(allowances)
  const earningsTotal = sumPayrollLines(earnings)
  const deductionsTotal = sumPayrollLines(deductions)
  const contributionsTotal = sumPayrollLines(contributions)

  const gross = monthlyPayrolls.reduce((sum, row) => sum + numberValue(row.gross_pay), 0) || earningsTotal
  const deductionsValue =
    monthlyPayrolls.reduce((sum, row) => sum + numberValue(row.deductions_total), 0) || deductionsTotal
  const net =
    monthlyPayrolls.reduce((sum, row) => sum + numberValue(row.net_pay), 0) || Math.max(0, gross - deductionsValue)
  const paid = monthlyPayrolls.reduce((sum, row) => sum + numberValue(row.paid_amount), 0)
  const due = monthlyPayrolls.reduce((sum, row) => sum + numberValue(row.balance_due), 0)
  const totalEmployerCost = gross + contributionsTotal

  const monthlyRate =
    numberValue(employee.monthly_rate) || firstPayrollRate(workEarnings, (type) => type.includes('monthly'))
  const dailyRate = numberValue(employee.daily_rate) || firstPayrollRate(workEarnings, (type) => type.includes('daily'))
  const otRate =
    numberValue(employee.ot_rate) ||
    firstPayrollRate(workEarnings, (type) => type.includes('overtime') || type === 'ot')
  const payModel = employee.pay_model || inferredPayModel(workEarnings)
  const epfNumber = employee.epf_no?.trim() || ''
  const etfReference = employee.etf_ref?.trim() || ''

  const summaryRows = paysheetSummaryRows(paysheetSummary(details))
  const summaryTable = (
    <table className="ps-print-table ps-funds" aria-label="Overtime and EPF / ETF">
      <tbody>
        {summaryRows.map(([left, leftValue, right, rightValue]) => (
          <tr key={left}>
            <td colSpan={right ? 1 : 3}>{left}</td>
            <td className="num"><strong>{leftValue}</strong></td>
            {right && <><td>{right}</td><td className="num"><strong>{rightValue}</strong></td></>}
          </tr>
        ))}
      </tbody>
    </table>
  )

  const payments: MonthlyPaysheetPayment[] = monthlyPayrolls.flatMap((row) =>
    (row.payroll_payments ?? []).map((payment) => ({
      ...payment,
      payroll_reference: row.reference_no,
    })),
  )

  const initialSettlements = monthlyPayrolls
    .map((row) => {
      const activeSeparatePayments = (row.payroll_payments ?? []).filter((payment) => payment.status !== 'reversed')
      const separateTotal = activeSeparatePayments.reduce((sum, payment) => sum + numberValue(payment.amount), 0)
      const initial = Math.max(0, numberValue(row.paid_amount) - separateTotal)
      const meta = row as Payroll & { payment_method?: string | null }
      return {
        id: `initial-${row.id}`,
        payroll_reference: row.reference_no,
        payment_date: row.payroll_date,
        method: meta.payment_method || 'payroll_settlement',
        status: 'posted',
        amount: initial,
      }
    })
    .filter((payment) => payment.amount > 0)

  const allSettlementRows = [...initialSettlements, ...payments].sort((a, b) =>
    String(a.payment_date ?? '').localeCompare(String(b.payment_date ?? '')),
  )

  const hasMonthlyPayroll = monthlyPayrolls.length > 0
  const sectionClass = (value: PaysheetSection) =>
    `paysheet-section${section === value ? ' paysheet-section--active' : ''}`
  const employeeDisplayName = payrollEmployeeDisplay(monthlyPayrolls[0] || payroll)
  const employeeNumber = employee.employee_no || payroll.employee_no || '—'
  const sendPaysheetWhatsApp = async () => {
    const phone = normalizeWhatsAppPhone(employeeMasterQuery.data?.phone)
    if (!phone) {
      toast.error('WhatsApp message not opened', 'Add a valid phone number to the employee profile first.')
      return
    }
    const references = monthlyPayrolls
      .map((row) => row.reference_no)
      .filter(Boolean)
      .join(', ')
    if (!window.confirm(`Share this confidential paysheet with ${phone}? Check the recipient in the sharing app before sending.`)) return
    const message = payrollWhatsAppMessage({
      employeeName: employeeDisplayName,
      companyName,
      salaryMonth: selectedMonth,
      reference: references || payroll.reference_no,
      gross,
      deductions: deductionsValue,
      net,
      paid,
      due,
    })
    try {
      const result = await sharePayrollPaysheetPdf(
        {
          payrolls: monthlyPayrolls,
          employee,
          companyName,
          salaryMonth: selectedMonth,
          attendanceSummary: attendanceRows.length ? attendanceSummary : [],
        },
        message,
      )
      if (result === 'downloaded') {
        const fallbackMessage = 'Your paysheet is ready. Please see the attached PDF.'
        window.open(
          `https://wa.me/${phone}?text=${encodeURIComponent(fallbackMessage)}`,
          '_blank',
          'noopener,noreferrer',
        )
        toast.success('Paysheet PDF downloaded', 'Attach the downloaded PDF in the WhatsApp chat that just opened.')
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      toast.error('Paysheet PDF could not be shared', error instanceof Error ? error.message : 'Please try again.')
    }
  }

  return (
    <Dialog
      open={Boolean(payroll)}
      title={`Paysheet · ${payrollEmployeeDisplay(payroll)}`}
      description="Select a month, then use the sections below to review the employee's complete salary, allowances, deductions, contributions, payments and accounting detail."
      size="workspace"
      onClose={onClose}
    >
      <style>{`
        .paysheet-window { width: 100%; min-width: 0; gap: 11px !important; }
        .paysheet-topbar {
          position: sticky;
          top: 0;
          z-index: 20;
          display: grid;
          gap: 8px;
          padding: 9px 10px;
          margin-bottom: 11px;
          background: var(--surface, var(--card-background, #fff));
          border: 1px solid var(--border, var(--border-color, #e5e7eb));
          border-radius: 16px;
          box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
        }
        .paysheet-topbar__row { display: flex; align-items: end; justify-content: space-between; gap: 8px 10px; flex-wrap: wrap; }
        .paysheet-month-control { min-width: 190px; flex: 0 1 235px; }
        .paysheet-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
        .paysheet-nav { display: grid; grid-template-columns: repeat(auto-fit, minmax(125px, 1fr)); gap: 7px; padding: 2px 0 4px; }
        .paysheet-nav__button {
          appearance: none;
          border: 1px solid var(--border, var(--border-color, #dbe1e8));
          background: var(--surface, var(--card-background, #fff));
          color: inherit;
          border-radius: 999px;
          padding: 7px 11px;
          font: inherit;
          font-size: 13px;
          font-weight: 700;
          white-space: normal;
          cursor: pointer;
          transition: background .16s ease, border-color .16s ease, box-shadow .16s ease;
        }
        .paysheet-nav__button:hover { background: var(--surface-soft, #f6f7f9); }
        .paysheet-nav__button--active {
          background: var(--text, #111827);
          border-color: var(--text, #111827);
          color: var(--surface, #fff);
          box-shadow: 0 4px 12px rgba(15, 23, 42, 0.14);
        }
        .paysheet-section { display: none; min-width: 0; }
        .paysheet-section--active { display: block; }
        .paysheet-section > * + * { margin-top: 10px; }
        .paysheet-summary-strip { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 7px; margin-bottom: 11px; }
        .paysheet-summary-card {
          min-width: 0;
          padding: 10px 11px;
          border: 1px solid var(--border, var(--border-color, #e5e7eb));
          border-radius: 14px;
          background: var(--surface-soft, #fafafa);
        }
        .paysheet-summary-card span { display: block; font-size: 11px; opacity: .68; margin-bottom: 5px; }
        .paysheet-summary-card strong { display: block; font-size: 15px; overflow-wrap: anywhere; }
.paysheet-overview-breakdown{display:grid;gap:16px}.paysheet-overview-breakdown h4{margin:0 0 8px;font-size:14px}.paysheet-data-table tbody tr td{background:transparent!important}
                .paysheet-master-note { margin: -6px 0 4px; font-size: 12px; opacity: .68; }
        .paysheet-print-document { display: none; }

        @media (max-width: 980px) {
          .paysheet-summary-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        }
        @media (max-width: 640px) {
          .paysheet-topbar { position: static; padding: 10px; }
          .paysheet-topbar__row { align-items: stretch; }
          .paysheet-month-control { min-width: 100%; flex-basis: 100%; }
          .paysheet-actions { width: 100%; justify-content: stretch; }
          .paysheet-actions > * { flex: 1 1 auto; }
          .paysheet-summary-strip { grid-template-columns: 1fr 1fr; }
        }

        .ps-funds .num { text-align: right; white-space: nowrap; }
        .ps-funds td:nth-child(3) { border-left: 1px solid #dfe3e9; }
        @media print {
          ${paper === 'a5' ? '@page { size: A5 landscape; margin: 6mm; }' : paper === "a4" ? "@page { size: A4 portrait; margin: 8mm 9mm 9mm; }" : "@page { size: auto; margin: 2mm; }"}
          html, body { background: #fff !important; }
          /* Remove the scrolling dialog and background page from the print layout. */
          body:has(.paysheet-window) { overflow: visible !important; }
          body :has(.paysheet-window), body .paysheet-window { display: contents !important; }
          body :not(:has(.paysheet-window), .paysheet-window, .paysheet-window *) { display: none !important; }
          .paysheet-print-document, .paysheet-print-document * { visibility: visible !important; }
          .paysheet-print-document {
            display: block !important;
            position: static !important;
            width: 100% !important;
            margin: 0 !important;
            padding: 0 !important;
            color: #111318 !important;
            background: #fff !important;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", Arial, sans-serif !important;
            font-size: 9.2pt !important;
            line-height: 1.25 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          .paysheet-print-document * { box-sizing: border-box !important; }
          .ps-print-shell { width: 100%; }
          .ps-print-header {
            display: flex;
            justify-content: space-between;
            align-items: flex-start;
            gap: 12mm;
            padding-bottom: 4mm;
            margin-bottom: 4mm;
            border-bottom: 1.2px solid #d8dce3;
          }
          .ps-print-kicker { font-size: 7.5pt; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; color: #6b7280; }
          .ps-print-title { margin: 1mm 0 0; font-size: 21pt; line-height: 1.05; font-weight: 760; letter-spacing: -.025em; }
          .ps-print-subtitle { margin-top: 1.2mm; font-size: 9pt; color: #5d6470; }
          .ps-print-month { min-width: 42mm; text-align: right; }
          .ps-print-month strong { display: block; font-size: 14pt; line-height: 1.1; }
          .ps-print-month span { display: block; margin-top: 1mm; font-size: 8pt; color: #6b7280; }
          .ps-print-employee {
            display: grid;
            grid-template-columns: 1.6fr repeat(3, 1fr);
            border: 1px solid #dfe3e9;
            border-radius: 10px;
            overflow: hidden;
            margin-bottom: 3.5mm;
          }
          .ps-print-cell { padding: 2.1mm 2.5mm; min-width: 0; border-right: 1px solid #e6e9ee; border-bottom: 1px solid #e6e9ee; }
          .ps-print-cell:nth-child(4n) { border-right: 0; }
          .ps-print-cell:nth-last-child(-n+4) { border-bottom: 0; }
          .ps-print-cell label { display: block; margin-bottom: .7mm; color: #777e89; font-size: 6.9pt; font-weight: 650; text-transform: uppercase; letter-spacing: .045em; }
          .ps-print-cell strong { display: block; font-size: 9.2pt; font-weight: 690; overflow-wrap: anywhere; }
          .ps-print-summary { display: grid; grid-template-columns: repeat(5, 1fr); gap: 2mm; margin-bottom: 4mm; }
          .ps-print-summary-card { border: 1px solid #dfe3e9; border-radius: 8px; padding: 1.8mm 2.1mm; background: #fff; }
          .ps-print-summary-card span { display: block; color: #6e7480; font-size: 6.9pt; margin-bottom: .7mm; }
          .ps-print-summary-card strong { display: block; font-size: 10.5pt; font-weight: 760; white-space: nowrap; }
          .ps-print-section { margin-top: 2.6mm; break-inside: auto; }
          .ps-print-section-header { display: flex; justify-content: space-between; align-items: end; gap: 6mm; margin-bottom: 1.5mm; }
          .ps-print-section-header h2 { margin: 0; font-size: 10.5pt; line-height: 1.15; font-weight: 760; }
          .ps-print-section-header span { font-size: 7.4pt; color: #747b86; }
          .ps-print-table { width: 100%; border-collapse: separate; border-spacing: 0; border: 1px solid #e0e4ea; border-radius: 8px; overflow: hidden; font-size: 7.9pt; }
          .ps-print-table thead { display: table-header-group; }
          .ps-print-table th { padding: 1.25mm 1.55mm; background: #f4f5f7; border-bottom: 1px solid #dfe3e9; color: #666d78; font-size: 6.6pt; font-weight: 720; letter-spacing: .035em; text-transform: uppercase; text-align: left; }
          .ps-print-table td { padding: 1.25mm 1.55mm; border-bottom: 1px solid #eceef2; vertical-align: top; }
          .ps-print-table tr:last-child td { border-bottom: 0; }
          .ps-print-table tr { break-inside: avoid; }
          .ps-print-table .num { text-align: right; white-space: nowrap; }
          .ps-print-table .muted { color: #777e89; font-size: 7pt; margin-top: .3mm; }
          .ps-print-total-row td { font-weight: 760; background: #f7f8fa; }
          .ps-print-two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; align-items: start; }
          .ps-print-note { margin-top: 3.5mm; padding-top: 2mm; border-top: 1px solid #e5e7eb; color: #7a808a; font-size: 6.8pt; text-align: center; }
          .ps-print-accounting { font-size: 7.4pt; }
          .no-print, .paysheet-window > :not(.paysheet-print-document) { display: none !important; }
          .paysheet-print-document.thermal { width: 72mm !important; font-size: 9pt !important; }
          .a5 .ps-print-header { margin-bottom: 2mm; padding-bottom: 2mm; overflow-wrap: anywhere; }
          .a5 .ps-print-title { font-size: 14pt; }
          .a5 .ps-print-summary { margin-bottom: 2mm; }
          .a5 .ps-print-summary-card strong { font-size: 9pt; }
          .a5 .ps-print-table { font-size: 8pt; }
          .a5 .ps-print-table td { padding: 1mm 1.5mm; overflow-wrap: anywhere; }
          .ps-funds { margin-bottom: 2mm; break-inside: avoid; }
          .thermal .ps-print-title { font-size: 14pt; }
          .thermal .ps-print-header { display: block; text-align: center; }
          .thermal .ps-print-header span { overflow-wrap: anywhere; }
          .thermal .thermal-row { display: flex; justify-content: space-between; gap: 2mm; padding: 1mm 0; break-inside: avoid; }
          .thermal .thermal-row span:first-child { overflow-wrap: anywhere; }
          .thermal .thermal-row strong { white-space: nowrap; }
          .thermal h2 { font-size: 10pt; border-bottom: 1px solid black; padding: 1mm 0; }
          .thermal .thermal-net { border-block: 2px solid black; font-size: 12pt; }
        }
      `}</style>

      <div className="form-stack print-area paysheet-window">
        {monthlyPayrollQuery.isSuccess&&!monthlyPayrollQuery.isFetching&&monthlyPayrolls.length>0&&
          <section className="people-panels no-print" aria-label="Posted payroll summary">
              {monthlyPayrolls.every(row=>row.gross_pay!=null&&row.deductions_total!=null&&row.net_pay!=null)?
              <PayrollComposition gross={gross} net={net} deductions={deductionsTotal} contributions={contributionsTotal} cost={totalEmployerCost}/>:<p>Posting totals unavailable</p>}
              {monthlyPayrolls.every(row=>row.paid_amount!=null&&row.balance_due!=null&&row.net_pay!=null)&&
              <PaymentProgress paid={paid} due={due} net={net}/>}
          </section>}

        <div className="paysheet-topbar no-print">
          <div className="paysheet-topbar__row">
            <label className="payroll-month-filter paysheet-month-control">
              <span>Paysheet month</span>
              <Input type="month" value={selectedMonth} onChange={(event) => setSelectedMonth(event.target.value)} />
            </label>

            <div className="paysheet-actions">
              <div className="input-like">
                <strong>{monthLabel(selectedMonth)}</strong>
                <span className="table-subtext">
                  {monthlyPayrollQuery.isFetching
                    ? 'Loading…'
                    : `${monthlyPayrolls.length} payroll record${monthlyPayrolls.length === 1 ? '' : 's'}`}
                </span>
              </div>
              <Button
                variant="secondary"
                icon={MessageCircle}
                onClick={() => void sendPaysheetWhatsApp()}
                disabled={!hasMonthlyPayroll}
              >
                Share PDF
              </Button>
              <Field label="Paper size">
                <select className="input" value={paper} onChange={event => {
                  const format = paysheetPaper(event.target.value)
                  setPaper(format)
                  localStorage.setItem('paysheet-paper', format)
                }}>
                  <option value="a4">A4</option>
                  <option value="a5">A5 landscape</option>
                  <option value="thermal">Thermal 80 mm</option>
                </select>
              </Field>
              <Button variant="secondary" icon={Printer} onClick={() => window.print()} disabled={!hasMonthlyPayroll || monthlyPayrollQuery.isFetching || attendancePrintQuery.isFetching}>
                Print / save PDF
              </Button>
              <Button variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>

          <nav className="paysheet-nav" aria-label="Paysheet sections">
            {paysheetSections.map((item) => (
              <button
                key={item.value}
                type="button"
                className={`paysheet-nav__button${section === item.value ? ' paysheet-nav__button--active' : ''}`}
                onClick={() => setSection(item.value)}
                aria-pressed={section === item.value}
              >
                {item.label}
              </button>
            ))}
          </nav>
        </div>

        {monthlyPayrollQuery.isLoading || (monthlyPayrollQuery.isFetching && !monthlyPayrollQuery.data) ? (
          <LoadingState />
        ) : monthlyPayrollQuery.isError ? (
          <ErrorState error={monthlyPayrollQuery.error} onRetry={() => void monthlyPayrollQuery.refetch()} />
        ) : !hasMonthlyPayroll ? (
          <EmptyState
            message={`No posted payroll exists for ${payrollEmployeeDisplay(payroll)} in ${monthLabel(selectedMonth)}.`}
          />
        ) : (
          <>
            <div className="paysheet-summary-strip">
              <div className="paysheet-summary-card">
                <span>Gross earnings</span>
                <strong>{money(gross)}</strong>
              </div>
              <div className="paysheet-summary-card">
                <span>Deductions</span>
                <strong>{money(deductionsValue)}</strong>
              </div>
              <div className="paysheet-summary-card">
                <span>Net pay</span>
                <strong>{money(net)}</strong>
              </div>
              <div className="paysheet-summary-card">
                <span>Paid</span>
                <strong>{money(paid)}</strong>
              </div>
              <div className="paysheet-summary-card">
                <span>Balance due</span>
                <strong>{money(due)}</strong>
              </div>
            </div>

            <section className={sectionClass('overview')}>
              <SectionTitle
                title="Monthly paysheet overview"
                description={`Complete posted payroll for ${monthLabel(selectedMonth)}. Multiple payroll postings in the month are combined without hiding their individual references.`}
              />
              {hasSnapshot ? (
                <div className="paysheet-master-note">Employee details were saved at posting.</div>
              ) : employeeMasterQuery.isFetching ? (
                <div className="paysheet-master-note">Loading the latest employee master record…</div>
              ) : employeeMasterQuery.data ? (
                <div className="paysheet-master-note">
                  Rates, EPF/ETF references and staff details are read from the employee master record.
                </div>
              ) : (
                <div className="paysheet-master-note">
                  Employee master details were not returned; the payroll snapshot and recorded payroll rates are being
                  used.
                </div>
              )}

              <div className="form-grid form-grid--four">
                <Field label="Employee">
                  <div className="input-like">
                    <strong>{employeeDisplayName}</strong>
                  </div>
                </Field>
                <Field label="Employee number">
                  <div className="input-like">{employeeNumber}</div>
                </Field>
                <Field label="Paysheet month">
                  <div className="input-like">
                    <strong>{monthLabel(selectedMonth)}</strong>
                  </div>
                </Field>
                <Field label="Pay model">
                  <div className="input-like">
                    <strong>{payModel ? titleCase(payModel) : '—'}</strong>
                  </div>
                </Field>
                <Field label="NIC">
                  <div className="input-like">{employee.nic || '—'}</div>
                </Field>
                <Field label="Job role">
                  <div className="input-like">{employee.job_role || '—'}</div>
                </Field>
                <Field label="Employment type">
                  <div className="input-like">
                    {employee.employment_type ? titleCase(employee.employment_type) : '—'}
                  </div>
                </Field>
                <Field label="Shift">
                  <div className="input-like">{employee.shift || '—'}</div>
                </Field>
                <Field label="Monthly rate">
                  <div className="input-like">
                    <strong>{money(monthlyRate)}</strong>
                  </div>
                </Field>
                <Field label="Daily rate">
                  <div className="input-like">
                    <strong>{money(dailyRate)}</strong>
                  </div>
                </Field>
                <Field label="OT rate">
                  <div className="input-like">
                    <strong>{money(otRate)}</strong>
                  </div>
                </Field>
                <Field label="EPF / ETF">
                  <div className="input-like">
                    <strong>
                      {epfNumber || 'No EPF'} · {etfReference || 'No ETF'}
                    </strong>
                  </div>
                </Field>
              </div>

              <SectionTitle title="Overtime and EPF / ETF" />
              <TableWrap>{summaryTable}</TableWrap>
              <SectionTitle
                title="Payroll records in this month"
                description="Every active payroll posting used to build this monthly paysheet."
              />
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>Date / reference</th>
                      <th>Status</th>
                      <th className="numeric">Gross</th>
                      <th className="numeric">Deductions</th>
                      <th className="numeric">Net</th>
                      <th className="numeric">Paid</th>
                      <th className="numeric">Due</th>
                    </tr>
                  </thead>
                  <tbody>
                    {monthlyPayrolls.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <strong className="mono">{row.reference_no || row.id.slice(0, 8)}</strong>
                          <span className="table-subtext">{shortDate(row.payroll_date)}</span>
                        </td>
                        <td>
                          <Badge tone={statusTone(row.payment_status)}>
                            {titleCase(row.payment_status ?? 'payable')}
                          </Badge>
                        </td>
                        <td className="numeric">{money(row.gross_pay)}</td>
                        <td className="numeric">{money(row.deductions_total)}</td>
                        <td className="numeric">
                          <strong>{money(row.net_pay)}</strong>
                        </td>
                        <td className="numeric">{money(row.paid_amount)}</td>
                        <td className="numeric">{money(row.balance_due)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>

              <SectionTitle title="Monthly pay calculation" />
              <TableWrap>
                <table>
                  <tbody>
                    <tr>
                      <td>Salary / work earnings</td>
                      <td className="numeric">{money(workEarningsTotal)}</td>
                    </tr>
                    <tr>
                      <td>Allowances & additional earnings</td>
                      <td className="numeric">{money(allowanceTotal)}</td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Gross earnings</strong>
                      </td>
                      <td className="numeric">
                        <strong>{money(gross)}</strong>
                      </td>
                    </tr>
                    <tr>
                      <td>Employee deductions</td>
                      <td className="numeric">({money(deductionsValue)})</td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Net pay</strong>
                      </td>
                      <td className="numeric">
                        <strong>{money(net)}</strong>
                      </td>
                    </tr>
                    <tr>
                      <td>Employer contributions</td>
                      <td className="numeric">{money(contributionsTotal)}</td>
                    </tr>
                    <tr>
                      <td>
                        <strong>Total employer payroll cost</strong>
                      </td>
                      <td className="numeric">
                        <strong>{money(totalEmployerCost)}</strong>
                      </td>
                    </tr>
                    <tr>
                      <td>Amount paid</td>
                      <td className="numeric">{money(paid)}</td>
                    </tr>
                    <tr>
                      <td>Balance due</td>
                      <td className="numeric">
                        <strong>{money(due)}</strong>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </TableWrap>

              <SectionTitle
                title="Detailed monthly breakdown"
                description="Every earning, allowance and deduction used in this paysheet is shown below instead of only showing summary totals."
              />
              <div className="paysheet-overview-breakdown">
                <div>
                  <h4>Salary & work earnings</h4>
                  <PaysheetLines title="Salary & work earnings" lines={workEarnings} />
                </div>
                <div>
                  <h4>Allowances & additional earnings</h4>
                  <PaysheetLines title="Allowances & additional earnings" lines={allowances} />
                </div>
                <div>
                  <h4>Employee deductions</h4>
                  <PaysheetLines title="Employee deductions" lines={deductions} />
                </div>
              </div>

              <SectionTitle title="Bank details" />
              <div className="form-grid form-grid--four">
                <Field label="Bank">
                  <div className="input-like">{bank.bank_name || '—'}</div>
                </Field>
                <Field label="Branch">
                  <div className="input-like">{bank.branch || '—'}</div>
                </Field>
                <Field label="Account name">
                  <div className="input-like">{bank.account_name || '—'}</div>
                </Field>
                <Field label="Account number">
                  <div className="input-like">{bank.account_number || '—'}</div>
                </Field>
              </div>
            </section>

            <section className={sectionClass('earnings')}>
              <SectionTitle
                title="Salary & work earnings"
                description="Monthly salary, daily wages, overtime, piecework and other direct work earnings recorded for the selected month."
              />
              <PaysheetLines title="Salary & work earnings" lines={workEarnings} />
              <div className="form-total">
                <span>Salary / work earnings total</span>
                <strong>{money(workEarningsTotal)}</strong>
              </div>
            </section>

            <section className={sectionClass('allowances')}>
              <SectionTitle
                title="Allowances & additional earnings"
                description="Every allowance and additional earning is listed separately so the employee can clearly see how gross pay was built."
              />
              <PaysheetLines title="Allowances & additional earnings" lines={allowances} />
              <div className="form-total">
                <span>Total allowances & additional earnings</span>
                <strong>{money(allowanceTotal)}</strong>
              </div>
            </section>

            <section className={sectionClass('deductions')}>
              <SectionTitle
                title="Employee deductions"
                description="EPF, salary advances, loan repayments, no-pay, tax and every other deduction applied in the selected month."
              />
              <PaysheetLines title="Employee deductions" lines={deductions} />
              <div className="form-total">
                <span>Total employee deductions</span>
                <strong>{money(deductionsValue)}</strong>
              </div>
            </section>

            <section className={sectionClass('contributions')}>
              <SectionTitle
                title="Employer contributions"
                description="Employer EPF, ETF, insurance and other employer-side contributions. These do not reduce employee net pay."
              />
              <PaysheetLines title="Employer contributions" lines={contributions} />
              <div className="form-total">
                <span>Total employer contributions</span>
                <strong>{money(contributionsTotal)}</strong>
              </div>
            </section>

            <section className={sectionClass('payments')}>
              <SectionTitle
                title="Payment / settlement history"
                description="All payments for the selected month are shown with their payroll reference. Reversed payments remain visible for audit history."
              />
              {allSettlementRows.length ? (
                <TableWrap>
                  <table>
                    <thead>
                      <tr>
                        <th>Payment date</th>
                        <th>Payroll reference</th>
                        <th>Payment reference</th>
                        <th>Method</th>
                        <th>Status</th>
                        <th className="numeric">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allSettlementRows.map((payment, index) => (
                        <tr key={`${payment.id}-${index}`}>
                          <td>{shortDate(payment.payment_date)}</td>
                          <td className="mono">{payment.payroll_reference || '—'}</td>
                          <td className="mono">
                            {'reference_no' in payment && payment.reference_no
                              ? payment.reference_no
                              : 'Initial settlement'}
                          </td>
                          <td>{titleCase(payment.method)}</td>
                          <td>
                            <Badge tone={statusTone(payment.status)}>{titleCase(payment.status ?? 'posted')}</Badge>
                          </td>
                          <td className="numeric">
                            <strong>{money(payment.amount)}</strong>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              ) : (
                <EmptyState message="No payment has been settled against this month's payroll." />
              )}
            </section>

            <section className={sectionClass('accounting')}>
              <SectionTitle
                title="Accounting posting detail"
                description="Each payroll component keeps its accounting account mapping. This view reads the posted payroll data and does not create a second journal entry."
              />
              <TableWrap>
                <table>
                  <thead>
                    <tr>
                      <th>Payroll component</th>
                      <th>Category</th>
                      <th>Account code</th>
                      <th className="numeric">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {workEarnings.map((line, index) => (
                      <tr key={`acc-w-${index}`}>
                        <td>{payrollDetailLabel(line)}</td>
                        <td>Salary / work earning</td>
                        <td className="mono">{payrollDetailAccount(line)}</td>
                        <td className="numeric">{money(line.amount)}</td>
                      </tr>
                    ))}
                    {allowances.map((line, index) => (
                      <tr key={`acc-a-${index}`}>
                        <td>{payrollDetailLabel(line)}</td>
                        <td>Allowance / additional earning</td>
                        <td className="mono">{payrollDetailAccount(line)}</td>
                        <td className="numeric">{money(line.amount)}</td>
                      </tr>
                    ))}
                    {deductions.map((line, index) => (
                      <tr key={`acc-d-${index}`}>
                        <td>{payrollDetailLabel(line)}</td>
                        <td>Employee deduction / payable</td>
                        <td className="mono">{payrollDetailAccount(line)}</td>
                        <td className="numeric">{money(line.amount)}</td>
                      </tr>
                    ))}
                    {contributions.map((line, index) => (
                      <tr key={`acc-c-${index}`}>
                        <td>{payrollDetailLabel(line)}</td>
                        <td>Employer contribution / payable</td>
                        <td className="mono">{payrollDetailAccount(line)}</td>
                        <td className="numeric">{money(line.amount)}</td>
                      </tr>
                    ))}
                    {!details.length ? (
                      <tr>
                        <td colSpan={4}>No payroll detail lines were returned for this month.</td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </TableWrap>
            </section>
          </>
        )}

        {hasMonthlyPayroll && paper === 'thermal' ? (
          <div className="paysheet-print-document thermal" aria-hidden="true">
            <header className="ps-print-header">
              <strong>{companyName}</strong>
              <h1 className="ps-print-title">Monthly Paysheet</h1>
              <div>{employeeDisplayName} · {employeeNumber}</div>
              <div>{monthLabel(selectedMonth)}</div>
              <span>{monthlyPayrolls.map(row => row.reference_no).join(' · ')}</span>
            </header>
            {!!attendanceRows.length && <section>
              <h2>Attendance summary</h2>
              {attendanceSummary.map(([label,value]) => <div className="thermal-row" key={label}><span>{label}</span><strong>{Number(value.toFixed(2))}</strong></div>)}
            </section>}
            <h2>Overtime and EPF / ETF</h2>
            {summaryRows.map(([left, leftValue, right, rightValue]) => (
              <div key={left}>
                <div className="thermal-row"><span>{left}</span><strong>{leftValue}</strong></div>
                {right && <div className="thermal-row"><span>{right}</span><strong>{rightValue}</strong></div>}
              </div>
            ))}
            {[
              { title: 'Earnings', lines: earnings },
              { title: 'Deductions', lines: deductions },
              { title: 'Employer contributions', lines: contributions },
            ].map(group => <section key={group.title}>
              <h2>{group.title}</h2>
              {group.lines.map((line, index) => <div className="thermal-row" key={index}>
                <span>{line.description || titleCase(normalizePayrollType(line))}
                  {numberValue(line.quantity)>0 && numberValue(line.rate)>0 && <small className="table-subtext">{numberValue(line.quantity)} × {money(line.rate)}</small>}
                </span>
                <strong>{money(line.amount)}</strong>
              </div>)}
            </section>)}
            {[
              ['Gross pay', gross], ['Total deductions', deductionsValue],
              ['Net pay', net], ['Paid', paid], ['Balance due', due],
            ].map(([label, amount]) => <div key={label} className={'thermal-row' + (label === 'Net pay' ? ' thermal-net' : '')}>
              <span>{label}</span><strong>{money(amount)}</strong>
            </div>)}
            <div className="ps-print-note">Confidential employee payroll</div>
          </div>
        ) : hasMonthlyPayroll ? (
          <div className={`paysheet-print-document ${paper}`} aria-hidden="true">
            <div className="ps-print-shell">
              <header className="ps-print-header">
                <div>
                  <div className="ps-print-kicker">{companyName} · Confidential</div>
                  <h1 className="ps-print-title">Monthly Paysheet</h1>
                  <div className="ps-print-subtitle">
                    {employeeDisplayName} · {employeeNumber}
                  </div>
                </div>
                <div className="ps-print-month">
                  <strong>{monthLabel(selectedMonth)}</strong>
                  <span>
                    {monthlyPayrolls
                      .map((row) => row.reference_no)
                      .filter(Boolean)
                      .join(' · ') ||
                      `${monthlyPayrolls.length} payroll record${monthlyPayrolls.length === 1 ? '' : 's'}`}
                  </span>
                </div>
              </header>

              {paper === 'a4' && <>
              <section className="ps-print-employee">
                <div className="ps-print-cell">
                  <label>Employee</label>
                  <strong>{employeeDisplayName}</strong>
                </div>
                <div className="ps-print-cell">
                  <label>Employee no.</label>
                  <strong>{employeeNumber}</strong>
                </div>
                <div className="ps-print-cell">
                  <label>NIC</label>
                  <strong>{employee.nic || '—'}</strong>
                </div>
                <div className="ps-print-cell">
                  <label>Role</label>
                  <strong>{employee.job_role || '—'}</strong>
                </div>
                <div className="ps-print-cell">
                  <label>Pay model</label>
                  <strong>{payModel ? titleCase(payModel) : '—'}</strong>
                </div>
                <div className="ps-print-cell">
                  <label>Monthly rate</label>
                  <strong>{money(monthlyRate)}</strong>
                </div>
                <div className="ps-print-cell">
                  <label>Daily / OT rate</label>
                  <strong>
                    {money(dailyRate)} / {money(otRate)}
                  </strong>
                </div>
                <div className="ps-print-cell">
                  <label>EPF / ETF</label>
                  <strong>
                    {epfNumber || 'No EPF'} · {etfReference || 'No ETF'}
                  </strong>
                </div>
              </section>

              {!!attendanceRows.length && <section>
                <h2>Attendance summary</h2>
                <div className="ps-print-employee">
                  {attendanceSummary.map(([label,value]) => <div className="ps-print-cell" key={label}><label>{label}</label><strong>{Number(value.toFixed(2))}</strong></div>)}
                </div>
              </section>}
              </>}
              <section className="ps-print-summary">
                <div className="ps-print-summary-card">
                  <span>Gross earnings</span>
                  <strong>{money(gross)}</strong>
                </div>
                <div className="ps-print-summary-card">
                  <span>Deductions</span>
                  <strong>{money(deductionsValue)}</strong>
                </div>
                <div className="ps-print-summary-card">
                  <span>Net pay</span>
                  <strong>{money(net)}</strong>
                </div>
                <div className="ps-print-summary-card">
                  <span>Paid</span>
                  <strong>{money(paid)}</strong>
                </div>
                <div className="ps-print-summary-card">
                  <span>Balance due</span>
                  <strong>{money(due)}</strong>
                </div>
              </section>

              {summaryTable}
              {paper === 'a5' ? (
                <section className="ps-print-two-col">
                  <CompactPayLines title="Earnings & additions" lines={earnings} />
                  <CompactPayLines title="Employee deductions" lines={deductions} />
                </section>
              ) : <>
              <section className="ps-print-section">
                <div className="ps-print-section-header">
                  <h2>Earnings & additions</h2>
                  <span>Gross {money(gross)}</span>
                </div>
                <table className="ps-print-table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th>Description / source</th>
                      <th className="num">Qty</th>
                      <th className="num">Rate</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...workEarnings, ...allowances].length ? (
                      [...workEarnings, ...allowances].map((line, index) => (
                        <tr key={`print-earning-${index}`}>
                          <td>{isAllowanceOrAdditionalEarning(line) ? 'Allowance / addition' : printLineType(line)}</td>
                          <td>
                            <strong>{payrollDetailLabel(line)}</strong>
                            {payrollDetailSource(line) ? (
                              <div className="muted">{payrollDetailSource(line)}</div>
                            ) : null}
                          </td>
                          <td className="num">{numberValue(line.quantity) ? quantity(line.quantity, 3) : '—'}</td>
                          <td className="num">{numberValue(line.rate) ? money(line.rate) : '—'}</td>
                          <td className="num">
                            <strong>{money(line.amount)}</strong>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={5}>No earnings recorded.</td>
                      </tr>
                    )}
                    <tr className="ps-print-total-row">
                      <td colSpan={4}>Gross earnings</td>
                      <td className="num">{money(gross)}</td>
                    </tr>
                  </tbody>
                </table>
              </section>

              <section className="ps-print-section">
                <div className="ps-print-section-header">
                  <h2>Employee deductions</h2>
                  <span>Total {money(deductionsValue)}</span>
                </div>
                <table className="ps-print-table">
                  <thead>
                    <tr>
                      <th>Deduction</th>
                      <th>Description</th>
                      <th>Account</th>
                      <th className="num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deductions.length ? (
                      deductions.map((line, index) => (
                        <tr key={`print-ded-${index}`}>
                          <td>{titleCase(normalizePayrollType(line) || 'Deduction')}</td>
                          <td>{payrollDetailLabel(line)}</td>
                          <td>{payrollDetailAccount(line)}</td>
                          <td className="num">
                            <strong>{money(line.amount)}</strong>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={4}>No employee deductions recorded.</td>
                      </tr>
                    )}
                    <tr className="ps-print-total-row">
                      <td colSpan={3}>Total employee deductions</td>
                      <td className="num">{money(deductionsValue)}</td>
                    </tr>
                    <tr className="ps-print-total-row">
                      <td colSpan={3}>Net pay</td>
                      <td className="num">{money(net)}</td>
                    </tr>
                  </tbody>
                </table>
              </section>

              <section className="ps-print-section ps-print-two-col">
                <div>
                  <div className="ps-print-section-header">
                    <h2>Employer / statutory</h2>
                    <span>{money(contributionsTotal)}</span>
                  </div>
                  <table className="ps-print-table">
                    <tbody>
                      <tr>
                        <td>Employer contributions</td>
                        <td className="num">{money(contributionsTotal)}</td>
                      </tr>
                      <tr className="ps-print-total-row">
                        <td>Total employer payroll cost</td>
                        <td className="num">{money(totalEmployerCost)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div>
                  <div className="ps-print-section-header">
                    <h2>Settlement</h2>
                    <span>{titleCase(monthlyPayrolls[monthlyPayrolls.length - 1]?.payment_status ?? 'payable')}</span>
                  </div>
                  <table className="ps-print-table">
                    <tbody>
                      <tr>
                        <td>Net pay</td>
                        <td className="num">
                          <strong>{money(net)}</strong>
                        </td>
                      </tr>
                      <tr>
                        <td>Paid</td>
                        <td className="num">{money(paid)}</td>
                      </tr>
                      <tr>
                        <td>Balance due</td>
                        <td className="num">
                          <strong>{money(due)}</strong>
                        </td>
                      </tr>
                      <tr>
                        <td>Bank</td>
                        <td className="num">{bank.bank_name || '—'}</td>
                      </tr>
                      <tr>
                        <td>Account</td>
                        <td className="num">{bank.account_number || '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>

              {allSettlementRows.length ? (
                <section className="ps-print-section">
                  <div className="ps-print-section-header">
                    <h2>Payment history</h2>
                    <span>
                      {allSettlementRows.length} record
                      {allSettlementRows.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  <table className="ps-print-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Reference</th>
                        <th>Method</th>
                        <th>Status</th>
                        <th className="num">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {allSettlementRows.map((payment, index) => (
                        <tr key={`print-pay-${index}`}>
                          <td>{shortDate(payment.payment_date)}</td>
                          <td>
                            {'reference_no' in payment && payment.reference_no
                              ? payment.reference_no
                              : payment.payroll_reference || 'Initial settlement'}
                          </td>
                          <td>{titleCase(payment.method)}</td>
                          <td>{titleCase(payment.status ?? 'posted')}</td>
                          <td className="num">{money(payment.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              ) : null}

              </>}
              <div className="ps-print-note">
                {monthLabel(selectedMonth)} · {employeeDisplayName} · Payroll accounting detail remains available in the
                system record.
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
