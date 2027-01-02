import { SummaryProgress } from '../components/SummaryProgress'
import { SuggestionInput } from '../components/SuggestionInput'
import { SearchSelect as Select } from '../components/SearchSelect'
import './erpV2.css'
import { ProductionCenter, type CenterTarget } from '../components/ProductionCenter'
import { productionHours, splitKilograms } from '../lib/productionInputs'
import { MoldMaster, ProductionPlans } from '../components/Molds'
import { FactoryMaster, FactoryPanel, RateMethods } from '../components/Factory'
import './inventory.css'
import { allocationError } from '../../shared/conversionAllocations.js'
import { useFactory, useMaster, useProductionShift } from '../lib/productionMaster'
import {MasterNavigation} from '../components/MasterNavigation'
import {MachineOutput} from '../components/MachineOutput'
import { mergeFieldOptions } from '../lib/fieldSuggestions'
import {keyOf, MasterSettings, productTabs, useOptions} from '../components/ProductionOptions'
import {ProgressMetric} from '../components/Metrics'
import {Machines, MachineSelect, ProductPicker} from '../components/MachineMaster'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type ReactNode } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import {
  CircleCheck, CircleOff, ImageOff, Tags,
  AlertTriangle,
  Boxes,
  CalendarDays,
  ChevronDown,
  CircleHelp,
  Factory,
  Gauge,
  FileText,
  PackagePlus,
  Pencil,
  Plus,
  Recycle,
  RotateCcw,
  Trash2,
  Wrench,
} from 'lucide-react'
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { z } from 'zod/v3'
import { api } from '../lib/api'
import { useDebouncedSearch } from '../lib/useDebouncedSearch'
import { autoChipStockNameForConversion, conversionTypeForBulkMaterial } from '../lib/conversionSetup'
import { localIsoDate, money, numberValue, quantity, recordValue, shortDate, titleCase } from '../lib/format'
import type { BulkRmRate, Conversion, ConversionType, Employee, InventoryItem, InventoryPosition, MutationReceipt, Page, PieceworkRate, ProductionRun, ProductionSummary, RawMaterialPurchase } from '../types/api'
import { useToast } from '../components/Toast'
import { ConfirmDialog, Review, TransactionDialog as Dialog } from '../components/TransactionDialog'
import { RemoteSelect } from '../components/RemoteSelect'
import { ConversionTypeDialog, PieceworkRateDialog } from '../components/ConversionSetupDialogs'
import { ActionMenu } from '../components/ActionMenu'
import { DeleteProductDialog, ProductCards, ProductDialog, type ProductValues } from '../components/ProductSetup'
import { BulkRmInvoiceDialog, BulkRmPurchaseDialog, BulkRmRateDialog, BulkRmRateListEmpty, type BulkRmPurchaseMutationInput } from '../components/BulkRmSetup'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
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

type ProductionTab = 'dashboard' | 'products' | 'purchases' | 'stores' | 'conversions' | 'qc' | 'plans' | 'runs'
type ReverseTarget = { type: 'rm-purchases' | 'conversions' | 'piecework-rates' | 'production'; id: string; reference: string }

const workerSchema = z.object({
  employee_id: z.string().uuid('Select an employee.'),
  rate_id: z.string().optional(),
  task: z.string().min(2),
  quantity_kg: z.coerce.number().positive(),
  rate_per_kg: z.coerce.number().nonnegative(),
  daily: z.boolean().optional(),
  daily_target_kg: z.coerce.number().optional(),
  daily_pay: z.coerce.number().optional(),
}).refine(row => row.daily ? Number(row.daily_target_kg) > 0 && Number(row.daily_pay) > 0 : row.rate_per_kg > 0, {
  message: 'Enter a positive rate or daily target and pay.',
})

const colomboTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit',
})

const times = { start_time: z.string().optional(), end_time: z.string().optional() }
function checkTimes(value: {start_time?: string | undefined;end_time?: string | undefined}, ctx:z.RefinementCtx) {
  if (!!value.start_time !== !!value.end_time || (value.start_time && value.start_time === value.end_time))
    ctx.addIssue({ code:'custom', path:['end_time'], message:'Enter two different start and end times.' })
}
function initialTimes(record?: Conversion | ProductionRun | null) {
  return { start_time: typeof record?.start_time === 'string' ? record.start_time.slice(0,5) : '', end_time: typeof record?.end_time === 'string' ? record.end_time.slice(0,5) : '' }
}
const conversionSchema = z.object({
  ...times,
  machine_id: z.string().uuid('Select an active machine.'),
  conversion_date: z.string().min(1),
  conversion_type_id: z.string().optional(),
  source_item_id: z.string().uuid('Select bulk material.'),
  chip_name: z.string().min(2, 'Chip stock name is required.'),
  chip_type: z.string().max(100).optional(),
  input_kg: z.coerce.number().positive(),
  output_kg: z.coerce.number().positive(),
  overhead_cost: z.coerce.number().min(0),
  workers: z.array(workerSchema).min(1, 'Allocate at least one worker.'),
}).superRefine((value, context) => {
  checkTimes(value, context)
  const issue = allocationError(value.input_kg, value.workers)
  if (issue) context.addIssue({ code: 'custom', path: ['workers'], message: issue })
  if (value.output_kg > value.input_kg * 1.02) {
    context.addIssue({ code: 'custom', message: 'Output may not exceed input by more than 2%.', path: ['output_kg'] })
  }
  if (!value.conversion_type_id && (!value.chip_type || value.chip_type.trim().length < 2)) {
    context.addIssue({ code: 'custom', message: 'Enter a manual conversion type.', path: ['chip_type'] })
  }
})

const productionSchema = z.object({
  id: z.string().optional(),
  reference_no: z.string().optional(),
  production_date: z.string().min(1),
  shift: z.enum(['', 'Day', 'Night']).optional(),
  ...times,
  machine_id: z.string().uuid('Select an active machine.'),
  product_category: z.string().min(1),
  operator_employee_id: z.string().uuid('Select an operator.'),
  chip_item_id: z.string().uuid('Select converted chip stock.'),
  finished_item_id: z.string().uuid('Select a Product Master product.'),
  finished_item_name: z.string().min(2, 'Finished product name is required.'),
  product_type: z.string().min(1, 'Product type is required.').max(100),
  selling_price: z.coerce.number().positive('Selling price must be greater than zero.'),
  input_kg: z.coerce.number().positive(),
  output_quantity: z.coerce.number().positive(),
  working_hours: z.coerce.number().min(0),
  overhead_cost: z.coerce.number().min(0),
  notes: z.string().max(2000).optional(),
}).superRefine(checkTimes)

type ConversionValues = z.infer<typeof conversionSchema>
type ProductionValues = z.infer<typeof productionSchema>
type ConversionMutationInput = { id?: string; body: Record<string, unknown> }

function workerPay(row: ConversionValues['workers'][number]) {
  return row.daily ? numberValue(row.daily_pay) : Math.round(numberValue(row.quantity_kg) * numberValue(row.rate_per_kg) * 100) / 100
}

function conversionDefaults(record?: Conversion | null): ConversionValues {
  const workers = record?.conversion_workers ?? record?.workers ?? []
  return {
    ...initialTimes(record), machine_id: recordValue<string>(record??{},'machine_id')??'',
    conversion_date: record?.conversion_date ?? record?.date ?? localIsoDate(),
    conversion_type_id: record?.conversion_type_id ?? '',
    source_item_id: record?.source_item_id ?? '',
    chip_name: record?.output_item?.name ?? record?.output_item_name ?? '',
    chip_type: record?.conversion_type?.name ?? record?.chip_type ?? '',
    input_kg: numberValue(record?.input_kg ?? record?.source_quantity_kg),
    output_kg: numberValue(record?.output_kg ?? record?.output_quantity_kg),
    overhead_cost: numberValue(record?.overhead_cost),
    workers: workers.length ? workers.map((worker) => ({
      employee_id: worker.employee_id,
      rate_id: worker.rate_id ?? '',
      task: worker.task,
      quantity_kg: numberValue(worker.quantity_kg),
      rate_per_kg: worker.daily_target_kg ? 0 : numberValue(worker.rate_per_kg),
      daily: !!worker.daily_target_kg,
      daily_target_kg: numberValue(worker.daily_target_kg),
      daily_pay: worker.daily_target_kg ? numberValue(worker.amount) : 0,
    })) : [{ employee_id: '', rate_id: '', task: '', quantity_kg: 0, rate_per_kg: 0 }],
  }
}

const pageSize = 30

export function ProductionPage({company,year,permissions,initial}: {initial?:string|null; company:string; year:number; permissions:string[]}) {
  const production = permissions.includes('system.admin') || permissions.includes('production.write')
  const inventory = permissions.includes('system.admin') || permissions.includes('inventory.write')
  const rates = inventory || production || permissions.includes('employees.write')
  const period = {from_date: year+'-01-01', to_date: year+'-12-31'}
  const asOf = localIsoDate().startsWith(year+'-') ? localIsoDate() : period.to_date
  const toast = useToast()
  const queryClient = useQueryClient()
  const factory = useFactory(company)
  const staged = factory.data?.some(x=>x.kind==='Workflow')
  const [bulkTab,setBulkTab]=useState<'Purchases'|'Sorting'|'Waste sales'>(initial==='sorting'?'Sorting':'Purchases')
  const masterTabs=['Products','Machines','Molds','RM types','Waste categories','Bulk RM rates','Rate master','Master Settings'] as const
  const [master, setMaster] = useState<typeof masterTabs[number]>(initial==='machines'?'Machines':'Products')
  const [moldProduct, setMoldProduct] = useState('')
  function addMold(productId: string) {
    setMoldProduct(productId)
    setMaster('Molds')
    changeSection('products')
  }
  const [category, setCategory] = useState('')
  const [active, setActive] = useState('')
  const [tab, setTab] = useState<ProductionTab>(initial==='sorting'?'purchases':initial==='plans'||initial==='stores'||initial==='qc'||initial==='runs'||initial==='conversions'||initial==='purchases'?initial:initial==='machines'?'products':'dashboard')
  const [launch,setLaunch]=useState<{stage:string;source:string;rm:string}>()
  const processViews = ['Operations', 'Posted records', 'Machine totals'] as const
  const [selectedView, setSelectedView] = useState<typeof processViews[number]>()
  const processView = selectedView ?? (staged === false ? 'Posted records' : 'Operations')
  function changeSection(value: ProductionTab) {
    setSelectedView(undefined)
    setLaunch(undefined)
    setTab(value)
    setPage(1)
    setSearch('')
    setCategory('')
    setActive('')
    setCheck('')
  }
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const searchTerm = useDebouncedSearch(search)
  const [purchaseOpen, setPurchaseOpen] = useState(false)
  const [bulkRateOpen, setBulkRateOpen] = useState(false)
  const [invoicePurchaseId, setInvoicePurchaseId] = useState<string | null>(null)
  const [conversionOpen, setConversionOpen] = useState(false)
  const [conversionTypeOpen, setConversionTypeOpen] = useState(false)
  const [rateOpen, setRateOpen] = useState(false)
  const [runOpen, setRunOpen] = useState(false)
  const [productOpen, setProductOpen] = useState(false)
  const [editingPurchase, setEditingPurchase] = useState<RawMaterialPurchase | null>(null)
  const [editingBulkRate, setEditingBulkRate] = useState<BulkRmRate | null>(null)
  const [deactivatingBulkRate, setDeactivatingBulkRate] = useState<BulkRmRate | null>(null)
  const [editingConversion, setEditingConversion] = useState<Conversion | null>(null)
  const [editingRate, setEditingRate] = useState<PieceworkRate | null>(null)
  const [editingRun, setEditingRun] = useState<ProductionRun | null>(null)
  const [editingProduct, setEditingProduct] = useState<InventoryItem | null>(null)
  const [productionProduct, setProductionProduct] = useState<InventoryItem | null>(null)
  const [deletingProduct, setDeletingProduct] = useState<InventoryItem | null>(null)
  const [reverseTarget, setReverseTarget] = useState<ReverseTarget | null>(null)

  const summaryQuery = useQuery({
    queryKey: ['production', company, 'summary', asOf],
    queryFn: ({ signal }) => api.get<ProductionSummary>('/production/summary', { as_of: asOf }, signal),
    enabled: tab === 'dashboard',
  })
  const ratesQuery = useQuery({
    queryKey: ['piecework-rates', company, year, page, searchTerm],
    queryFn: ({ signal }) => api.list<PieceworkRate>('/piecework-rates', { page, page_size: pageSize, q: searchTerm, descending: false }, signal),
    enabled: tab === 'products' && master === 'Rate master',
  })
  const purchasesQuery = useQuery({
    queryKey: ['rm-purchases', company, year, page, searchTerm],
    queryFn: ({ signal }) => api.list<RawMaterialPurchase>('/rm-purchases', { ...period, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'purchases',
  })
  const bulkRatesQuery = useQuery({
    queryKey: ['bulk-rm-rates', company, year, page, searchTerm],
    queryFn: ({ signal }) => api.list<BulkRmRate>('/bulk-rm-rates', { page, page_size: pageSize, q: searchTerm, descending: false }, signal),
    enabled: tab === 'products' && master === 'Bulk RM rates',
  })
  const conversionsQuery = useQuery({
    queryKey: ['conversions', company, year, page, searchTerm],
    queryFn: ({ signal }) => api.list<Conversion>('/conversions', { ...period, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'conversions',
  })
  const runsQuery = useQuery({
    queryKey: ['production', company, year, page, searchTerm],
    queryFn: ({ signal }) => api.list<ProductionRun>('/production', { ...period, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'runs',
  })
  const viewingProducts = tab === 'products' && master === 'Products'
  const catalogue = useMaster<InventoryItem>(company, '/products', viewingProducts)
  const options = useOptions(company, viewingProducts)
  const [check, setCheck] = useState('')
  const products = catalogue.data ?? []
  const checks = [
    { key: 'photo', label: 'Missing photo', icon: ImageOff, tone: 'purple', matches: (p: InventoryItem) => !p.image_url },
    { key: 'class', label: 'Unclassified', icon: Tags, tone: 'amber', matches: (p: InventoryItem) => !p.product_category?.trim() || !p.product_type?.trim() },
    { key: 'price', label: 'Missing price', icon: AlertTriangle, tone: 'red', matches: (p: InventoryItem) => !(Number(p.selling_price) > 0) },
  ] as const
  const selectedCheck = checks.find(c => c.key === check)
  const resetProducts = (status = '', issue = '') => {
    setActive(status)
    setCheck(issue)
    setCategory('')
    setSearch('')
    setPage(1)
  }
  const savedCategories = (options.data ?? [])
    .filter(option => option.active && option.field === 'product_category' && !option.parent)
    .map(option => option.label)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  // Keep existing products filterable even when their category has been retired.
  const categories = mergeFieldOptions(['All Products', ...productTabs], [
    ...savedCategories, ...products.map(p => p.product_category?.trim() || 'Unclassified'),
  ])
  const selectedCategory = categories.find(label => keyOf(label) === keyOf(category)) ?? ''
  const hasFilters = Boolean(active || check || selectedCategory || search)
  const filtered = products.filter(
    (item) =>
      (!selectedCheck || selectedCheck.matches(item)) &&
      (!selectedCategory || keyOf(selectedCategory) === keyOf(item.product_category?.trim() || 'Unclassified')) &&
      (!active || String(item.is_active) === active) &&
      [item.name, item.product_category, item.product_type, item.sku].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
  )
  const productsQuery = {
    isLoading: catalogue.isLoading,
    isError: catalogue.isError,
    error: catalogue.error,
    refetch: catalogue.refetch,
    data: catalogue.data
      ? {
          items: filtered.slice((page - 1) * pageSize, page * pageSize),
          page,
          total: filtered.length,
          page_size: pageSize,
          pages: Math.ceil(filtered.length / pageSize),
        }
      : undefined,
  }
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['field-suggestions'] }),
      queryClient.invalidateQueries({ queryKey: ['rm-purchases'] }),
      queryClient.invalidateQueries({ queryKey: ['bulk-rm-rates'] }),
      queryClient.invalidateQueries({ queryKey: ['conversions'] }),
      queryClient.invalidateQueries({ queryKey: ['piecework-rates'] }),
      queryClient.invalidateQueries({ queryKey: ['production'] }),
      queryClient.invalidateQueries({ queryKey: ['master'] }),
      queryClient.invalidateQueries({ queryKey: ['employee-360'] }),
      queryClient.invalidateQueries({ queryKey: ['fulfilment'] }),
      queryClient.invalidateQueries({ queryKey: ['factory'] }),
      queryClient.invalidateQueries({ queryKey: ['products'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory'] }),
      queryClient.invalidateQueries({ queryKey: ['report', 'inventory'] }),
      queryClient.invalidateQueries({ queryKey: ['lookup'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['open-earnings'] }),
      queryClient.invalidateQueries({ queryKey: ['payroll-run'] }),
      queryClient.invalidateQueries({ queryKey: ['employee-360'] }),
      queryClient.invalidateQueries({ queryKey: ['employee-period'] }),
    ])
  }

  const purchaseMutation = useMutation({
    mutationFn: ({ id, body }: BulkRmPurchaseMutationInput) => id
      ? api.patch<MutationReceipt, Record<string, unknown>>(`/rm-purchases/${id}`, body)
      : api.post<MutationReceipt, Record<string, unknown>>('/rm-purchases', body),
    onSuccess: async (receipt) => { setPurchaseOpen(false); setEditingPurchase(null); await invalidate(); if (receipt.id) setInvoicePurchaseId(receipt.id); toast.success('Purchase posted', 'Every raw-material line, stock value, accounting entry, and supplier invoice is ready.') },
    onError: (error) => toast.error('Purchase not saved', error.message),
  })
  const deactivateBulkRateMutation = useMutation({
    mutationFn: (rate: BulkRmRate) => api.delete<MutationReceipt>(`/bulk-rm-rates/${rate.id}`),
    onSuccess: async () => { setDeactivatingBulkRate(null); await invalidate(); toast.success('Bulk RM rate deactivated', 'Historical purchase lines retain the rate snapshot.') },
    onError: (error) => toast.error('Bulk RM rate not deactivated', error instanceof Error ? error.message : 'Try again.'),
  })
  const conversionMutation = useMutation({
    mutationFn: ({ id, body }: ConversionMutationInput) => id
      ? api.patch<MutationReceipt, Record<string, unknown>>(`/conversions/${id}`, body)
      : api.post<MutationReceipt, Record<string, unknown>>('/conversions', body),
    onSuccess: async (_, variables) => {
      setConversionOpen(false)
      setEditingConversion(null)
      await invalidate()
      toast.success(variables.id ? 'Conversion corrected' : 'Conversion posted', variables.id
        ? 'The original remains reversed in history while stock, accounting, and open earnings use the corrected replacement.'
        : 'Bulk stock, chip stock, and piecework accruals are updated.')
    },
    onError: (error) => {void queryClient.invalidateQueries({queryKey:['master',company]});toast.error('Conversion not saved',error.message)},
  })
  const runMutation = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: Record<string, unknown> }) => id
      ? api.patch<MutationReceipt, Record<string, unknown>>(`/production/${id}`, body)
      : api.post<MutationReceipt, Record<string, unknown>>('/production', body),
    onSuccess: async () => { setRunOpen(false); setEditingRun(null); setProductionProduct(null); await invalidate(); toast.success('Production posted', 'Chip consumption and finished-goods stock are updated.') },
    onError: (error) => {void queryClient.invalidateQueries({queryKey:['master',company]});toast.error('Production not saved',error.message)},
  })
  const productMutation = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: ProductValues }) => id
      ? api.patch<MutationReceipt, ProductValues>(`/products/${id}`, body)
      : api.post<MutationReceipt, ProductValues>('/products', body),
    onSuccess: async (_, { id, body }) => {
      setProductOpen(false)
      setEditingProduct(null)
      if (!id && viewingProducts) {
        resetProducts()
        setCategory(body.product_category)
      }
      await invalidate()
      toast.success('Product saved', 'The product is ready for production, quotations, and invoices.')
    },
    onError: (error) => {
      const duplicate = error.message.includes('finished_configuration') || error.message.includes('already exists')
      toast.error('Product not saved', duplicate ? 'Check All Products, including inactive items. Edit the existing product to reactivate it.' : error.message)
    },
  })
  const deleteProductMutation = useMutation({
    mutationFn: (product: InventoryItem) => api.delete<MutationReceipt>(`/products/${product.id}`, { confirmation: 'reverse' }),
    onSuccess: async () => { setDeletingProduct(null); await invalidate(); toast.success('Product deactivated') },
    onError: (error) => toast.error('Product could not be deactivated', error instanceof Error ? error.message : 'Try again.'),
  })
  const reverseMutation = useMutation({
    mutationFn: (target: ReverseTarget) => api.delete<MutationReceipt, { reason: string }>(`/${target.type}/${target.id}`, { reason: `Reversed from ${titleCase(target.type)} workspace` }),
    onSuccess: async () => { setReverseTarget(null); await invalidate(); toast.success('Record reversed', 'The original remains visible in the audit trail.') },
    onError: (error) => toast.error('Unable to reverse record', error.message),
  })

  const openPurchase = (record?: RawMaterialPurchase) => { setEditingPurchase(record ?? null); setPurchaseOpen(true) }
  const openBulkRate = (record?: BulkRmRate) => { setEditingBulkRate(record ?? null); setBulkRateOpen(true) }
  const openConversion = (record?: Conversion) => { setEditingConversion(record ?? null); setConversionOpen(true) }
  const openRate = (record?: PieceworkRate) => { setEditingRate(record ?? null); setRateOpen(true) }
  const openRun = (record?: ProductionRun, product?: InventoryItem) => { if(staged){setProductionProduct(product??null);changeSection('runs');setLaunch({stage:'run',source:'',rm:''});return} setEditingRun(record ?? null); setProductionProduct(product ?? null); setRunOpen(true) }

  function openCenter(target:CenterTarget, source='', rm='') {
    if (target==='machines') { setMaster('Machines'); changeSection('products'); return }
    if (target==='orders'||target==='shortages'||target==='packing'||target==='pellets') {
      window.location.assign((target==='packing'||target==='pellets'?'inventory':'sales')+'?tab='+target)
      return
    }
    if(target==='qc') { changeSection('qc');return }
    if(target==='stores'||target==='Damaged'){
      changeSection('stores')
      setLaunch({stage:'',source:target==='Damaged'?'Damaged':source,rm})
      return
    }
    if(target==='run') setProductionProduct(null)
    if(target==='Sorting') setBulkTab('Sorting')
    changeSection(target==='Sorting'?'purchases':target==='run'?'runs':'conversions')
    if(staged) setLaunch({stage:target,source,rm})
  }
  const inMaster = tab === 'products'
  const machineView = tab === 'products' && master === 'Machines'
  return (
    <div className={"erp-v2 "+(inMaster ? 'page-stack production-master' : tab==='dashboard'?'page-stack production-center':'page-stack')}>
       {tab==='dashboard' ? <PageHeader title="Production Command Center" description="Material flow, work queues and dispatch readiness." actions={<div className="row-actions">
        {inventory&&<Button variant="secondary" icon={Plus} onClick={()=>openPurchase()}>Purchase RM</Button>}
        {production&&<Button icon={Plus} onClick={()=>staged ? openCenter('run') : staged===false ? openRun() : changeSection('runs')}>Record production</Button>}
      </div>}/> : inMaster ? <PageHeader title="Production & conversion" description="Manage products, machines, molds and production settings." /> : <PageHeader title={tab==='qc'?'Quality Control':tab==='stores'?'Material stores':tab==='plans'?'Production plan':'Production & conversion'} description={{purchases:'Bulk RM procurement, sorting and recoverable waste.',conversions:'Select a process, source stock, machine and effective worker rates.',runs:'Use hopper-dried chips or available loose pellets for final products.',stores:'Inventory by processing stage and RM type.',plans:'Schedule machines and molds for production.',qc:'Inspect partial batches, approve goods and route rejects to recycling.'}[tab]} />}
      <Tabs value={tab} onChange={changeSection} ariaLabel="Production sections" items={[
        { value: 'dashboard', label: 'Dashboard', icon: Gauge },
        { value: 'purchases', label: 'Bulk RM', icon: PackagePlus },
        { value: 'conversions', label: 'Conversions', icon: Recycle },
        { value: 'stores', label: 'Stores', icon: Boxes },
        { value: 'plans', label: 'Production plan', icon: CalendarDays },
        { value: 'runs', label: 'Production runs', icon: Factory },
        { value: 'qc', label: 'Quality Control', icon: Wrench },
        { value: 'products', label: 'Master', icon: Boxes },
      ]} />

      {tab==='dashboard'&&<ProductionCenter key={company} company={company} staged={staged} permissions={permissions} open={openCenter} output={summaryQuery.data?numberValue(summaryQuery.data.today_output_quantity):undefined}/>}
      {tab === 'dashboard' ? summaryQuery.isLoading ? <LoadingState label="Calculating manufacturing position…" /> : summaryQuery.isError ? <ErrorState error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} /> : summaryQuery.data ? <ProductionDashboard summary={summaryQuery.data} /> : null : null}
      {inMaster && <>
        <header className="attendance-heading">
          <h2>Master</h2>
          {production && master === 'Products' && <Button icon={Plus} onClick={() => { setEditingProduct(null); setProductOpen(true) }}>Add New Product</Button>}
        </header>
        <MasterNavigation label="Master" items={masterTabs} value={master}
          onChange={value=>{setMaster(value);setPage(1);setSearch('')}}/>
      </>}
      {tab === 'products' && master === 'Master Settings' && <MasterSettings key={company} company={company} write={production} />}
      {inMaster && master==='Molds' && <MoldMaster company={company} key={company} write={production} initialProduct={moldProduct} onDismiss={() => setMoldProduct('')} />}
      {tab==='plans' && <ProductionPlans company={company} key={company+year} write={production} year={year} />}
      {machineView && <Machines key={company} company={company} write={production} admin={permissions.includes('system.admin')} />}
      {tab === 'products' && master === 'Products' && <>
        {catalogue.data && <div className="staff-summary attendance-summary">
          <StatCard label="All products" icon={Boxes} tone="blue" value={products.length} pressed={!hasFilters} onClick={() => resetProducts()} />
          <StatCard label="Active" icon={CircleCheck} tone="green" value={products.filter(p => p.is_active).length} pressed={active === 'true'} onClick={() => resetProducts('true')} />
          <StatCard label="Inactive" icon={CircleOff} tone="slate" value={products.filter(p => !p.is_active).length} pressed={active === 'false'} onClick={() => resetProducts('false')} />
          {checks.map(c => <StatCard key={c.key} label={c.label} icon={c.icon} tone={c.tone} value={products.filter(c.matches).length} pressed={check === c.key} onClick={() => resetProducts('', check === c.key ? '' : c.key)} />)}
        </div>}
        <MasterNavigation secondary label="Product categories" items={categories}
          value={selectedCategory || 'All Products'} onChange={v => { setCategory(v === 'All Products' ? '' : v); setPage(1) }} />
        <div className="toolbar product-filters">
          <SearchBox value={search} onChange={v => { setSearch(v); setPage(1) }} placeholder="Search products by name, type or SKU" />
          <Select aria-label="Product status" value={active} onChange={e => { setActive(e.target.value); setPage(1) }}>
            <option value="">All statuses</option><option value="true">Active</option><option value="false">Inactive</option>
          </Select>
          {selectedCheck && <Button size="small" variant="secondary" onClick={() => { setCheck(''); setPage(1) }}>{selectedCheck.label} ×</Button>}
          {hasFilters && <Button size="small" variant="ghost" icon={RotateCcw} onClick={() => resetProducts()}>Reset filters</Button>}
          <small role="status">{filtered.length} of {products.length} products</small>
        </div>
      </>}
      {tab === 'products' && master === 'Products' ? <ProductList onMold={addMold} canWrite={production} query={productsQuery} hasFilters={hasFilters} page={page} setPage={setPage} onAdd={() => { setEditingProduct(null); setProductOpen(true) }} onEdit={(product) => { setEditingProduct(product); setProductOpen(true) }} onDelete={setDeletingProduct} onProduce={(product) => openRun(undefined, product)} /> : null}
      {inMaster && (master==='RM types'||master==='Waste categories') && <FactoryMaster key={master+company} company={company} kind={master==='RM types'?'RM':'Waste'} write={production} admin={permissions.includes('system.admin')}/>}
      {inMaster&&master==='Rate master'&&permissions.includes('system.admin')&&<RateMethods company={company} rates={ratesQuery.data?.items??[]}/>}
      {inMaster&&master==='Rate master'&&rates&&<Button onClick={()=>setConversionTypeOpen(true)}>Add conversion type</Button>}
      {tab==='purchases'&&<MasterNavigation label="Bulk RM" value={bulkTab} items={['Purchases','Sorting','Waste sales'] as const} onChange={setBulkTab}/>}
      {tab==='purchases'&&bulkTab!=='Purchases'&&<FactoryPanel company={company} key={bulkTab+company} launch={launch} readSales={permissions.includes('sales.read')||permissions.includes('system.admin')} area={bulkTab==='Sorting'?'sort':'waste'} write={bulkTab==='Sorting'?production:permissions.includes('sales.write')||permissions.includes('system.admin')}/>}
      {(tab==='stores'||tab==='qc')&&<FactoryPanel company={company} key={company+tab} canPack={inventory} canSell={permissions.includes('sales.write')||permissions.includes('system.admin')} area={tab} launch={launch} write={production}/>}
      {(tab==='runs'||tab==='conversions')&&factory.isError&&<ErrorState error={factory.error} onRetry={()=>void factory.refetch()}/>}
      {(tab==='runs'||tab==='conversions')&&staged===false&&permissions.includes('system.admin')&&<small>Using the original workflow. Configure staged production under Master → RM types.</small>}
      {(tab === 'runs' || tab === 'conversions') && (
        <MasterNavigation secondary label={tab === 'runs' ? 'Production views' : 'Conversion views'}
          items={processViews} value={processView} onChange={(view) => {
            setLaunch(undefined)
            setSelectedView(view)
          }} />
      )}
      {(tab==='runs'||tab==='conversions')&&processView === 'Operations' && <FactoryPanel canProcess={inventory} company={company} key={company+tab} launch={launch} area={tab==='runs'?'run':'process'} write={tab==='runs'?production:inventory} initialProduct={productionProduct}/>}
      {tab === 'purchases' && bulkTab==='Purchases' ? <PurchaseList canWrite={inventory} query={purchasesQuery} search={search} setSearch={setSearch} page={page} setPage={setPage} onAdd={() => openPurchase()} onAddRate={() => openBulkRate()} onEdit={openPurchase} onInvoice={(record) => setInvoicePurchaseId(record.id)} onReverse={(record) => setReverseTarget({ type: 'rm-purchases', id: record.id, reference: record.invoice_no ?? record.reference_no ?? record.id })} /> : null}
      {tab === 'products' && master === 'Bulk RM rates' ? <BulkRateList canWrite={inventory} query={bulkRatesQuery} search={search} setSearch={setSearch} page={page} setPage={setPage} onAdd={() => openBulkRate()} onEdit={openBulkRate} onDeactivate={setDeactivatingBulkRate} /> : null}
      {(tab === 'conversions' || tab === 'runs') && processView === 'Machine totals' && <MachineOutput company={company} year={year} conversion={tab === 'conversions'} />}
      {tab === 'conversions' && processView === 'Posted records' ? <ConversionList canWrite={inventory&&staged===false} canSetRates={rates} query={conversionsQuery} search={search} setSearch={setSearch} page={page} setPage={setPage} onAdd={() => openConversion()} onAddType={() => setConversionTypeOpen(true)} onAddRate={() => openRate()} onEdit={openConversion} onReverse={(record) => setReverseTarget({ type: 'conversions', id: record.id, reference: record.reference_no ?? record.id })} /> : null}
      {tab === 'products' && master === 'Rate master' ? <RateList canWrite={rates} query={ratesQuery} search={search} setSearch={setSearch} page={page} setPage={setPage} onAdd={() => openRate()} onEdit={openRate} onReverse={(record) => setReverseTarget({ type: 'piecework-rates', id: record.id, reference: record.work_type ?? record.id })} /> : null}
      {tab === 'runs' && processView === 'Posted records' ? <RunList canWrite={production&&staged===false} query={runsQuery} search={search} setSearch={setSearch} page={page} setPage={setPage} onAdd={() => openRun()} onEdit={openRun} onReverse={(record) => setReverseTarget({ type: 'production', id: record.id, reference: record.reference_no ?? record.id })} /> : null}

      <BulkRmPurchaseDialog company={company} key={company+String(purchaseOpen)} open={purchaseOpen} record={editingPurchase} mutation={purchaseMutation} onClose={() => { setPurchaseOpen(false); setEditingPurchase(null) }} />
      {bulkRateOpen && <BulkRmRateDialog key={company + (editingBulkRate?.id ?? 'new')} open record={editingBulkRate} onClose={() => { setBulkRateOpen(false); setEditingBulkRate(null) }} />}
      <BulkRmInvoiceDialog purchaseId={invoicePurchaseId} onClose={() => setInvoicePurchaseId(null)} />
      <ConversionDialog company={company} open={conversionOpen} record={editingConversion} mutation={conversionMutation} onClose={() => { setConversionOpen(false); setEditingConversion(null) }} />
      <ConversionTypeDialog open={conversionTypeOpen} record={null} onClose={() => setConversionTypeOpen(false)} />
      <PieceworkRateDialog open={rateOpen} record={editingRate} onClose={() => { setRateOpen(false); setEditingRate(null) }} />
      {productOpen ? <ProductDialog onMold={addMold} company={company} open record={editingProduct} mutation={productMutation} onClose={() => { setProductOpen(false); setEditingProduct(null) }} /> : null}
      {runOpen && <ProductionDialog key={"run-" + company} company={company} open record={editingRun} initialProduct={productionProduct} mutation={runMutation} onClose={() => { setRunOpen(false); setEditingRun(null); setProductionProduct(null) }} />}
      {deletingProduct && <DeleteProductDialog key={deletingProduct.id} product={deletingProduct} busy={deleteProductMutation.isPending} onCancel={() => setDeletingProduct(null)} onConfirm={() => deleteProductMutation.mutate(deletingProduct)} />}
      <ConfirmDialog open={Boolean(deactivatingBulkRate)} title="Deactivate this Bulk RM rate?" message={`${deactivatingBulkRate?.material_type ?? 'This rate'} will no longer be available for new purchases. Existing purchase and invoice values remain unchanged.`} destructive confirmLabel="Deactivate rate" busy={deactivateBulkRateMutation.isPending} onCancel={() => setDeactivatingBulkRate(null)} onConfirm={() => { if (deactivatingBulkRate) deactivateBulkRateMutation.mutate(deactivatingBulkRate) }} />
      <ConfirmDialog open={Boolean(reverseTarget)} title="Reverse this posted record?" message={`${reverseTarget?.reference ?? 'This record'} will remain in the audit trail. Inventory and financial effects will be offset atomically.`} destructive confirmLabel="Post reversal" busy={reverseMutation.isPending} onCancel={() => setReverseTarget(null)} onConfirm={() => { if (reverseTarget) reverseMutation.mutate(reverseTarget) }} />
    </div>
  )
}

function ProductionDashboard({ summary }: { summary: ProductionSummary }) {
  const chart = summary.recent_daily.map((row) => ({
    date: row.production_date.slice(5),
    output: numberValue(row.output_quantity),
  }))
  return <div className="page-stack">
    <div className="dashboard-grid">
      <Card className="chart-card"><SectionTitle title="Recent production" description="Finished units by production date" />{chart.length ? <div className="chart-frame"><ResponsiveContainer width="100%" height="100%"><BarChart data={chart}><CartesianGrid vertical={false} strokeDasharray="3 3" /><XAxis dataKey="date" /><YAxis /><Tooltip /><Bar dataKey="output" name="Output" fill="#2563eb" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer></div> : <EmptyState message="Production trends appear after runs are posted." />}</Card>
      <Card><SectionTitle title="Current pipeline" description="Database-calculated totals across the complete catalogue" /><dl className="metric-list"><div><dt>Bulk materials</dt><dd>{summary.bulk_item_count}</dd></div><div><dt>Bulk value</dt><dd>{money(summary.bulk_value)}</dd></div><div><dt>Chip materials</dt><dd>{summary.chip_item_count}</dd></div><div><dt>Chip value</dt><dd>{money(summary.chip_value)}</dd></div></dl></Card>
    </div>
  </div>
}

function ProductList({ onMold, canWrite, query, hasFilters, page, setPage, onAdd, onEdit, onDelete, onProduce }: {
  canWrite: boolean; query:{isLoading:boolean;isError:boolean;error:Error|null;refetch:()=>Promise<unknown>;data:Page<InventoryItem>|undefined}
  hasFilters: boolean
  page: number
  setPage: (value: number) => void
  onAdd: () => void
  onEdit: (product: InventoryItem) => void
  onDelete: (product: InventoryItem) => void
  onMold: (productId: string) => void
  onProduce: (product: InventoryItem) => void
}) {
  const rows = query.data?.items ?? []
  return <Card>
    <SectionTitle title="Product catalogue" />
    {query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : rows.length ? <>
      <ProductCards onMold={onMold} canWrite={canWrite} products={rows} onEdit={onEdit} onDelete={onDelete} onProduce={onProduce} />
      <Pagination page={query.data?.page ?? page} pages={query.data?.pages ?? 0} total={query.data?.total ?? 0} onChange={setPage} />
    </> : hasFilters ? <EmptyState message="No products match these filters." /> : <EmptyState message="No finished products have been saved yet." action={canWrite && <Button icon={Plus} onClick={onAdd}>Create first product</Button>} />}
  </Card>
}

function PurchaseList({ canWrite, query, search, setSearch, page, setPage, onAdd, onAddRate, onEdit, onInvoice, onReverse }: { canWrite: boolean; query: ReturnType<typeof useQuery<Page<RawMaterialPurchase>>>; search: string; setSearch: (value: string) => void; page: number; setPage: (value: number) => void; onAdd: () => void; onAddRate: () => void; onEdit: (record: RawMaterialPurchase) => void; onInvoice: (record: RawMaterialPurchase) => void; onReverse: (record: RawMaterialPurchase) => void }) {
  const rows = query.data?.items ?? []
  return <Card><SectionTitle title="Raw-material procurement" description="Post one lorry or bill with multiple raw materials, then generate one supplier invoice." actions={canWrite && <div className="row-actions"><Button variant="secondary" icon={Wrench} onClick={onAddRate}>Add Bulk RM rate</Button><Button icon={Plus} onClick={onAdd}>New purchase</Button></div>} /><div className="toolbar"><SearchBox value={search} onChange={(value) => { setSearch(value); setPage(1) }} placeholder="Search invoice number" /></div>{query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : rows.length ? <><TableWrap><table><thead><tr><th>Date / invoice</th><th>Supplier / lorry</th><th>Raw materials</th><th className="numeric">Total quantity</th><th className="numeric">Grand total</th><th>Method</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{rows.map((row) => {
    const items = [...(row.purchase_items ?? [])].sort(
      (left, right) => (left.line_no ?? Number.MAX_SAFE_INTEGER) - (right.line_no ?? Number.MAX_SAFE_INTEGER),
    )
    const names = items.map((item) => item.inventory_items?.name || item.material_name || 'Raw material')
    const totalQuantity = items.reduce((sum, item) => sum + numberValue(item.quantity_kg), 0)
    return <tr key={row.id}><td><strong className="mono">{row.invoice_no}</strong><span className="table-subtext">{shortDate(row.purchase_date)} · {row.reference_no}</span></td><td>{row.supplier_name ?? '—'}<span className="table-subtext">{row.supplier_phone || 'No phone'} · {row.lorry_no || 'No lorry / bill no.'}</span></td><td><strong>{names.slice(0, 2).join(', ') || 'No materials'}</strong><span className="table-subtext">{items.length} material line{items.length === 1 ? '' : 's'}{names.length > 2 ? ` · +${names.length - 2} more` : ''}</span></td><td className="numeric">{quantity(totalQuantity)} kg</td><td className="numeric"><strong>{money(row.grand_total)}</strong></td><td><Badge>{titleCase(row.payment_method)}</Badge></td><td><Badge tone={row.status === 'reversed' ? 'danger' : 'success'}>{titleCase(row.status)}</Badge></td><td><ActionMenu><Button variant="ghost" size="small" icon={FileText} onClick={() => onInvoice(row)}>Invoice</Button>{canWrite && <><Button variant="ghost" size="small" icon={Pencil} disabled={row.status === 'reversed'} onClick={() => onEdit(row)}>Edit</Button><Button variant="ghost" size="small" icon={RotateCcw} disabled={row.status === 'reversed'} onClick={() => onReverse(row)}>Reverse</Button></>}</ActionMenu></td></tr>
  })}</tbody></table></TableWrap><Pagination page={query.data?.page ?? page} pages={query.data?.pages ?? 0} total={query.data?.total ?? 0} onChange={setPage} /></> : <EmptyState message="No material consignments match the current search." action={canWrite && <Button icon={Plus} onClick={onAdd}>Post first purchase</Button>} />}</Card>
}

function BulkRateList({ canWrite, query, search, setSearch, page, setPage, onAdd, onEdit, onDeactivate }: { canWrite: boolean; query: ReturnType<typeof useQuery<Page<BulkRmRate>>>; search: string; setSearch: (value: string) => void; page: number; setPage: (value: number) => void; onAdd: () => void; onEdit: (record: BulkRmRate) => void; onDeactivate: (record: BulkRmRate) => void }) {
  const rates = query.data?.items ?? []
  return <Card><SectionTitle title="Bulk RM rate master" description="Optional fallback prices for materials without a previous purchase." actions={canWrite && <Button icon={Plus} onClick={onAdd}>Add rate</Button>} /><div className="toolbar"><SearchBox value={search} onChange={(value) => { setSearch(value); setPage(1) }} placeholder="Search Bulk RM type" /></div>{query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : rates.length ? <><TableWrap><table><thead><tr><th>Bulk RM type</th><th className="numeric">Rate / kg</th><th>Effective period</th><th>Status</th><th>Notes</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{rates.map((rate) => <tr key={rate.id}><td><strong>{rate.material_type}</strong></td><td className="numeric">{money(rate.rate_per_kg)}</td><td>{shortDate(rate.effective_from)}<span className="table-subtext">to {rate.effective_to ? shortDate(rate.effective_to) : 'Open ended'}</span></td><td><Badge tone={rate.status === 'active' ? 'success' : 'neutral'}>{titleCase(rate.status)}</Badge></td><td>{rate.notes || '—'}</td><td>{canWrite && <ActionMenu><Button variant="ghost" size="small" icon={Pencil} onClick={() => onEdit(rate)}>Edit</Button><Button variant="ghost" size="small" icon={RotateCcw} disabled={rate.status === 'inactive'} onClick={() => onDeactivate(rate)}>Deactivate</Button></ActionMenu>}</td></tr>)}</tbody></table></TableWrap><Pagination page={query.data?.page ?? page} pages={query.data?.pages ?? 0} total={query.data?.total ?? 0} onChange={setPage} /></> : !canWrite ? <EmptyState message="No bulk rates." /> : <BulkRmRateListEmpty onAdd={onAdd} />}</Card>
}

function ConversionList({ canWrite, canSetRates, query, search, setSearch, page, setPage, onAdd, onAddType, onAddRate, onEdit, onReverse }: { canWrite: boolean; canSetRates: boolean; query: ReturnType<typeof useQuery<Page<Conversion>>>; search: string; setSearch: (value: string) => void; page: number; setPage: (value: number) => void; onAdd: () => void; onAddType: () => void; onAddRate: () => void; onEdit: (record: Conversion) => void; onReverse: (record: Conversion) => void }) {
  const rows = query.data?.items ?? []
  return <Card><SectionTitle title="Bulk-to-chip conversions" description="Each batch consumes bulk material, produces chip stock, and creates dated employee earnings for payroll." actions={<div className="row-actions">{canSetRates && <><Button variant="secondary" icon={Plus} onClick={onAddType}>Add type</Button><Button variant="secondary" icon={Plus} onClick={onAddRate}>Add rate</Button></>}{canWrite && <Button icon={Plus} onClick={onAdd}>New conversion</Button>}</div>} /><InlineNotice tone="success" title="Worker allocations flow to payroll">Every posted worker amount appears in Staff & payroll → Open earnings for that employee and can be claimed in a daily or monthly payroll.</InlineNotice><div className="toolbar"><SearchBox value={search} onChange={(value) => { setSearch(value); setPage(1) }} placeholder="Material, chip, worker, or reference" /></div>{query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : rows.length ? <><TableWrap><table><thead><tr><th>Date / reference</th><th>Conversion</th><th>Conversion type</th><th className="numeric">Input</th><th className="numeric">Output</th><th className="numeric">Waste</th><th className="numeric">Labor earning</th><th>Workers</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{rows.map((row) => { const workers = row.conversion_workers ?? row.workers ?? []; const input = numberValue(row.input_kg ?? row.source_quantity_kg); const output = numberValue(row.output_kg ?? row.output_quantity_kg); return <tr key={row.id}><td><strong className="mono">{row.reference_no ?? '—'}</strong><span className="table-subtext">{shortDate(row.conversion_date ?? row.date)}</span>{row.replaces_id ? <span className="table-subtext">Correction entry</span> : null}</td><td><strong>{recordValue<string>(row, 'source_item_name', 'source_material_name') ?? row.source_item?.name ?? 'Bulk material'} → {recordValue<string>(row, 'output_item_name', 'chip_name') ?? row.output_item?.name ?? 'Chip'}</strong><span className="table-subtext">{row.machine || 'No machine recorded'}</span></td><td><strong>{row.conversion_type?.name ?? row.chip_type ?? 'Manual'}</strong></td><td className="numeric">{quantity(input)} kg</td><td className="numeric">{quantity(output)} kg</td><td className="numeric">{quantity(row.waste_quantity_kg ?? input - output)} kg</td><td className="numeric">{money(row.labor_cost ?? workers.reduce((sum, worker) => sum + numberValue(worker.amount), 0))}</td><td><Badge tone="purple">{workers.length} earning{workers.length === 1 ? '' : 's'}</Badge></td><td><Badge tone={row.status === 'reversed' ? 'danger' : 'success'}>{titleCase(row.status ?? 'posted')}</Badge>{row.reversal_reason ? <span className="table-subtext">{row.reversal_reason}</span> : null}</td><td>{canWrite && <ActionMenu><Button variant="ghost" size="small" icon={Pencil} disabled={row.status === 'reversed'} onClick={() => onEdit(row)}>Edit</Button><Button variant="ghost" size="small" icon={RotateCcw} disabled={row.status === 'reversed'} onClick={() => onReverse(row)}>Reverse</Button></ActionMenu>}</td></tr> })}</tbody></table></TableWrap><Pagination page={query.data?.page ?? page} pages={query.data?.pages ?? 0} total={query.data?.total ?? 0} onChange={setPage} /></> : <EmptyState message="No conversion batches match the current search." />}</Card>
}

function RateList({ canWrite, query, search, setSearch, page, setPage, onAdd, onEdit, onReverse }: { canWrite: boolean; query: ReturnType<typeof useQuery<Page<PieceworkRate>>>; search: string; setSearch: (value: string) => void; page: number; setPage: (value: number) => void; onAdd: () => void; onEdit: (record: PieceworkRate) => void; onReverse: (record: PieceworkRate) => void }) {
  const rates = query.data?.items ?? []
  return <Card><SectionTitle title="Conversion rate master" description="Rates are effective-dated; historical worker earnings retain their original rate snapshots." actions={canWrite && <Button icon={Plus} onClick={onAdd}>Add type / rate</Button>} /><div className="toolbar"><SearchBox value={search} onChange={(value) => { setSearch(value); setPage(1) }} placeholder="Search conversion work type" /></div>{query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : rates.length ? <><TableWrap><table><thead><tr><th>Conversion / work type</th><th className="numeric">Rate / kg</th><th>Effective period</th><th>Status</th><th>Notes</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{rates.map((rate) => <tr key={rate.id}><td><strong>{rate.conversion_type?.name ?? 'Conversion type unavailable'}</strong><span className="table-subtext">{rate.work_type ?? rate.type}</span></td><td className="numeric">{money(rate.rate_per_kg)}</td><td>{shortDate(rate.effective_from)}<span className="table-subtext">to {rate.effective_to ? shortDate(rate.effective_to) : 'Open ended'}</span></td><td><Badge tone={rate.status === 'active' ? 'success' : 'neutral'}>{titleCase(rate.status)}</Badge></td><td>{rate.notes ?? '—'}</td><td>{canWrite && <ActionMenu><Button variant="ghost" size="small" icon={Pencil} onClick={() => onEdit(rate)}>Edit</Button><Button variant="ghost" size="small" icon={RotateCcw} disabled={rate.status === 'inactive'} onClick={() => onReverse(rate)}>Deactivate</Button></ActionMenu>}</td></tr>)}</tbody></table></TableWrap><Pagination page={query.data?.page ?? page} pages={query.data?.pages ?? 0} total={query.data?.total ?? 0} onChange={setPage} /></> : <EmptyState message="No conversion rates are configured. Add a type and rate, or use Manual while posting a conversion." action={canWrite && <Button icon={Plus} onClick={onAdd}>Add first rate</Button>} />}</Card>
}

function RunList({ canWrite, query, search, setSearch, page, setPage, onAdd, onEdit, onReverse }: { canWrite: boolean; query: ReturnType<typeof useQuery<Page<ProductionRun>>>; search: string; setSearch: (value: string) => void; page: number; setPage: (value: number) => void; onAdd: () => void; onEdit: (record: ProductionRun) => void; onReverse: (record: ProductionRun) => void }) {
  const rows = query.data?.items ?? []
  return <Card><SectionTitle title="Master production log" description="Posted chip consumption and finished-goods output with immutable costing snapshots." actions={canWrite && <Button icon={Plus} onClick={onAdd}>Record production</Button>} /><div className="toolbar"><SearchBox value={search} onChange={(value) => { setSearch(value); setPage(1) }} placeholder="Product, machine, operator, or reference" /></div>{query.isLoading ? <LoadingState /> : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : rows.length ? <><TableWrap><table><thead><tr><th>Date / reference</th><th>Machine / operator</th><th>Output</th><th className="numeric">Quantity</th><th>Chip input</th><th className="numeric">Total cost</th><th className="numeric">Unit cost</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{rows.map((row) => { const output = numberValue(row.output_quantity ?? row.quantity ?? row.qty); const total = numberValue(row.total_cost); return <tr key={row.id}><td><strong className="mono">{row.reference_no ?? '—'}</strong><span className="table-subtext">{shortDate(row.production_date ?? row.date)}</span></td><td><strong>{row.machine ?? 'No machine'}</strong><span className="table-subtext">{row.operator_name ?? recordValue<string>(row, 'employee_name') ?? '—'} · {row.shift ?? 'No shift'}</span></td><td><strong>{row.finished_item_name ?? row.finished_item?.name ?? row.item_name ?? recordValue<string>(row, 'output_item_name') ?? 'Finished item'}</strong><span className="table-subtext">{row.finished_item?.product_type || 'No type'} · {money(row.finished_item?.selling_price)} selling</span></td><td className="numeric">{quantity(output)}</td><td>{row.chip_name ?? row.raw_material_name ?? recordValue<string>(row, 'input_item_name') ?? 'Chip'}<span className="table-subtext">{quantity(row.input_kg ?? row.raw_material_quantity_kg)} kg</span></td><td className="numeric">{money(total)}</td><td className="numeric">{money(row.unit_cost ?? (output ? total / output : 0))}</td><td><Badge tone={row.status === 'reversed' ? 'danger' : 'success'}>{titleCase(row.status ?? 'posted')}</Badge></td><td>{canWrite && <ActionMenu><Button variant="ghost" size="small" icon={Pencil} disabled={row.status === 'reversed'} onClick={() => onEdit(row)}>Edit</Button><Button variant="ghost" size="small" icon={RotateCcw} disabled={row.status === 'reversed'} onClick={() => onReverse(row)}>Reverse</Button></ActionMenu>}</td></tr> })}</tbody></table></TableWrap><Pagination page={query.data?.page ?? page} pages={query.data?.pages ?? 0} total={query.data?.total ?? 0} onChange={setPage} /></> : <EmptyState message="No production runs match the current search." />}</Card>
}

async function activeConversionOptions<T>(path: string, signal: AbortSignal) {
  const items: T[] = []
  for (let page = 1; ; page++) {
    const result = await api.list<T>(path, { page, page_size: 100, status: 'active', descending: false }, signal)
    items.push(...result.items)
    if (!result.items.length || page >= result.pages) return items
  }
}

function stockMaterialLabel(item: InventoryPosition) {
  return [item.item_name, item.sku, item.product_type, quantity(item.quantity_on_hand, 6) + ' kg available']
    .filter(Boolean).join(' · ')
}

function ConversionDialog({ company, open, record, mutation, onClose }: { company:string; open: boolean; record: Conversion | null; mutation: ReturnType<typeof useMutation<MutationReceipt, Error, ConversionMutationInput>>; onClose: () => void }) {
  const [addingType,setAddingType] = useState(false)
  const [selectedBulk, setSelectedBulk] = useState<InventoryPosition | undefined>()
  const form = useForm<ConversionValues>({ resolver: zodResolver(conversionSchema), defaultValues: conversionDefaults(record) })
  const fields = useFieldArray({ control: form.control, name: 'workers' })
  const typesQuery = useQuery({
    queryKey: ['conversion-types', 'conversion-entry', company],
    queryFn: ({ signal }) => activeConversionOptions<ConversionType>('/conversion-types', signal),
    enabled: open,
    staleTime: 30_000,
  })
  const ratesQuery = useQuery({
    queryKey: ['piecework-rates', 'conversion-entry', company],
    queryFn: ({ signal }) => activeConversionOptions<PieceworkRate>('/piecework-rates', signal),
    enabled: open,
    staleTime: 30_000,
  })
  useEffect(() => {
    if (open) {
      form.reset(conversionDefaults(record))
      setSelectedBulk(undefined)
    }
  }, [open, record?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const dayShift = useProductionShift(company, open && !record)
  useEffect(() => {
    if (!open || record || form.getFieldState('start_time').isDirty || form.getFieldState('end_time').isDirty) return
    form.resetField('start_time', { defaultValue: dayShift.start })
    form.resetField('end_time', { defaultValue: dayShift.end })
  }, [form, open, record, dayShift.start, dayShift.end])
  const watched = form.watch()
  const types = typesQuery.data ?? []
  const selectedTypeId = watched.conversion_type_id ?? ''
  const selectedType = types.find((item) => item.id === selectedTypeId)
  const effectiveRates = (ratesQuery.data ?? []).filter((rate) => (
    rate.status === 'active'
    && rate.effective_from <= watched.conversion_date
    && (!rate.effective_to || rate.effective_to >= watched.conversion_date)
  ))
  const visibleRates = selectedTypeId
    ? effectiveRates.filter((rate) => rate.conversion_type_id === selectedTypeId || (!rate.conversion_type_id && rate.work_type === selectedType?.name))
    : effectiveRates
  const tasks = visibleRates.map(rate => ({
    id: rate.id,
    value: rate.work_type ?? rate.type ?? '',
    detail: money(rate.rate_per_kg) + ' / kg',
  })).filter(task => !!task.value)
  const allocationMessage = form.formState.errors.workers?.root?.message ?? form.formState.errors.workers?.message
  const sameTask = new Set(watched.workers.map(row=>row.task?.trim().toLowerCase() || row.rate_id)).size === 1
  const assigned = watched.workers.reduce((sum,row)=>sum+numberValue(row.quantity_kg),0)
  const splitInput = () => {
    splitKilograms(numberValue(watched.input_kg), watched.workers.length).forEach((kg,index)=>{
      form.setValue(`workers.${index}.quantity_kg`,kg,{shouldDirty:true,shouldValidate:true})
    })
  }
  const labor = watched.workers.reduce((sum, worker) => sum + workerPay(worker), 0)
  const waste = numberValue(watched.input_kg) - numberValue(watched.output_kg)
  const availableInputKg = selectedBulk
    ? numberValue(selectedBulk.quantity_on_hand) + (record?.source_item_id === selectedBulk.item_id ? numberValue(record.input_kg) : 0)
    : undefined
  const chooseRate = (index: number, rateId: string) => {
    form.setValue(`workers.${index}.daily`, rateId === '__daily__')
    if (rateId === '__manual__' || rateId === '__daily__') {
      form.setValue(`workers.${index}.rate_id`, '', { shouldValidate: true })
      return
    }
    const rate = effectiveRates.find((item) => item.id === rateId)
    form.setValue(`workers.${index}.rate_id`, rateId, { shouldValidate: true })
    if (rate) {
      form.setValue(`workers.${index}.task`, rate.work_type ?? rate.type ?? '', { shouldValidate: true })
      form.setValue(`workers.${index}.rate_per_kg`, numberValue(rate.rate_per_kg), { shouldValidate: true })
    }
  }
  const chooseType = (value: string, created?: ConversionType) => {
    if (value === '__manual__') {
      form.setValue('conversion_type_id', '')
      form.setValue('chip_type', '', { shouldValidate: true })
      form.setValue('chip_name', '', { shouldValidate: true })
      return
    }
    const type = created ?? types.find((item) => item.id === value)
    form.setValue('conversion_type_id', value, { shouldValidate: true })
    if (!type) return
    form.setValue('chip_type', type.name, { shouldValidate: true })
    form.setValue('chip_name', autoChipStockNameForConversion(type.name, type.default_chip_name), { shouldValidate: true })
    const matchingRates = effectiveRates.filter((rate) => rate.conversion_type_id === value || (!rate.conversion_type_id && rate.work_type === type.name))
    const validIds = new Set(matchingRates.map((rate) => rate.id))
    watched.workers.forEach((worker, index) => {
      if (worker.daily) return
      if (matchingRates.length === 1) {
        chooseRate(index, matchingRates[0]!.id)
      } else if (worker.rate_id && !validIds.has(worker.rate_id)) {
        form.setValue(`workers.${index}.rate_id`, '')
        form.setValue(`workers.${index}.task`, '')
        form.setValue(`workers.${index}.rate_per_kg`, 0)
      }
    })
  }
  useEffect(() => {
    if (!selectedBulk || !types.length || form.getValues('conversion_type_id')) return
    const matchingType = conversionTypeForBulkMaterial(types, selectedBulk.item_name)
    if (matchingType && matchingType.id !== form.getValues('conversion_type_id')) chooseType(matchingType.id)
  }, [selectedBulk?.item_id, typesQuery.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const appendWorker = () => {
    const onlyRate = visibleRates.length === 1 ? visibleRates[0] : undefined
    fields.append({
      employee_id: '',
      rate_id: onlyRate?.id ?? '',
      task: onlyRate?.work_type ?? onlyRate?.type ?? selectedType?.name ?? '',
      quantity_kg: 0,
      rate_per_kg: numberValue(onlyRate?.rate_per_kg),
    })
  }
  const submit = form.handleSubmit((values) => {
    if (availableInputKg != null && values.input_kg > availableInputKg) {
      form.setError('input_kg', { type: 'max', message: `Input cannot exceed the available ${quantity(availableInputKg)} kg.` })
      return
    }
    mutation.mutate({
      ...(record ? { id: record.id } : {}),
      body: { machine_id: values.machine_id, ...(values.start_time ? {start_time: values.start_time, end_time: values.end_time} : {}), conversion_date: values.conversion_date, conversion_type_id: values.conversion_type_id || null, source_item_id: values.source_item_id, chip_name: values.chip_name, chip_type: selectedType?.name ?? (values.chip_type || null), input_kg: values.input_kg, output_kg: values.output_kg, overhead_cost: values.overhead_cost, workers: values.workers.map(worker => ({
        employee_id: worker.employee_id, task: worker.task, quantity_kg: worker.quantity_kg,
        ...(worker.daily
          ? { daily_target_kg: worker.daily_target_kg, daily_pay: worker.daily_pay }
          : { rate_id: worker.rate_id || null, rate_per_kg: worker.rate_per_kg, amount: workerPay(worker) }),
      })) },
    })
  })
  if (addingType) return <ConversionTypeDialog open record={null} onCreated={item=>chooseType(item.id,item)} onClose={()=>setAddingType(false)}/>
  const input = numberValue(watched.input_kg)
  const output = numberValue(watched.output_kg)
  const material = selectedBulk ? input * numberValue(selectedBulk.average_unit_cost) : undefined
  const total = material === undefined ? undefined : material + labor + numberValue(watched.overhead_cost)
  const kg = (value: number) => quantity(value, 6) + ' kg'
  return (
    <Dialog summary={
      <Review label="Conversion output" value={kg(output)} subtitle={selectedBulk?.item_name ?? record?.source_item?.name}
        rows={[]} warning={waste < 0 ? 'Review output greater than input.' : undefined}>
        <section className="review-card">
          <SummaryProgress yieldBar label="Process yield" max={input} value={output} />
          <div><span className="yield-output">Output</span><b>{kg(output)}</b></div>
          <div><span className="yield-loss">{waste < 0 ? 'Process gain' : 'Process loss'}</span><b>{kg(Math.abs(waste))}</b></div>
        </section>
        <section className="review-card">
          <h4>Conversion cost estimate</h4>
          <div><span>Material cost</span><b>{material === undefined ? '—' : money(material)}</b></div>
          <div><span>Estimated labor</span><b>{money(labor)}</b></div>
          <div><span>Overhead</span><b>{money(watched.overhead_cost)}</b></div>
          <div><span>Total estimated cost</span><b>{total === undefined ? '—' : money(total)}</b></div>
          <div><span>Cost per output kg</span><b>{total !== undefined && output > 0 ? money(total / output) : '—'}</b></div>
          <div><span>Worker allocation</span><b>{kg(assigned)} / {kg(input)}</b></div>
        </section>
        <section className="review-card">
          <h4>Posting position</h4>
          <div><span>Source remaining</span><b>{availableInputKg == null ? '—' : kg(availableInputKg - input)}</b></div>
          <div><span>Destination</span><b>{watched.chip_name || '—'}</b></div>
        </section>
      </Review>
    } open={open} onClose={onClose} title={record ? 'Correct bulk-to-chip conversion' : 'Post bulk-to-chip conversion'} description={record ? 'The original record and its accounting trail remain intact as a reversal; this saves a linked corrected replacement.' : 'Choose saved setup values for fast entry, or select Manual to type one-off data.'} size="wide" closeDisabled={mutation.isPending} footer={<><Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>Cancel</Button><Button icon={Recycle} loading={mutation.isPending} onClick={() => void submit()}>{record ? 'Save correction' : 'Post conversion & earnings'}</Button></>}>
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <div className="form-grid form-grid--three">
          <RemoteSelect<InventoryPosition>
            label="Bulk material"
            endpoint="/inventory/bulk"
            queryKey="conversion-bulk"
            query={record ? undefined : { available_only: true }}
            value={form.watch('source_item_id')}
            onChange={(value) => form.setValue('source_item_id', value, { shouldValidate: true })}
            onSelectItem={(item) => {
              setSelectedBulk(item)
              if (!item) {
                form.setValue('input_kg', 0)
                chooseType('')
                return
              }
              if (record && record.source_item_id === item.item_id) {
                form.setValue('input_kg', numberValue(record.input_kg), { shouldValidate: true })
                chooseType(record.conversion_type_id ?? '')
                return
              }
              const available = numberValue(item.quantity_on_hand)
              form.setValue('input_kg', available, { shouldValidate: true })
              const matchingType = conversionTypeForBulkMaterial(types, item.item_name)
              chooseType(matchingType?.id ?? '__manual__')
            }}
            optionValue={(item) => item.item_id}
            optionLabel={stockMaterialLabel}
            selectedLabel={record?.source_item?.name ?? record?.source_item_name ?? record?.source_material_name}
            required
            error={form.formState.errors.source_item_id?.message}
          />
          <div className="mo-choice"><Field label="Conversion type" required hint={typesQuery.isError ? 'Saved types could not be loaded. Choose Manual to continue.' : undefined}>
            <Select aria-label="Conversion type" value={selectedTypeId || '__manual__'} onChange={(event) => chooseType(event.target.value)}>
              <option value="__manual__">Manual — type your own</option>
              {typesQuery.isLoading ? <option value="" disabled>Loading saved types…</option> : null}
              {types.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </Select>
          </Field>
          <Button type="button" size="small" variant="ghost" icon={Plus} onClick={()=>setAddingType(true)}>Add new conversion type</Button></div>
          <MachineSelect company={company} conversion value={form.watch('machine_id')} error={form.formState.errors.machine_id?.message} change={id=>form.setValue('machine_id',id,{shouldValidate:true})}/>
          <Field label="Conversion date"  required><Input type="date" {...form.register('conversion_date')} /></Field>
          <Field label="Input kg" required error={form.formState.errors.input_kg?.message} hint={availableInputKg != null ? `${quantity(availableInputKg)} kg available for this entry; a lower quantity is allowed.` : undefined}><Input aria-label="Input kg" type="number" min="0.000001" max={availableInputKg} step="0.000001" {...form.register('input_kg')} /></Field>
          <Field label="Chip stock name" required className="field--span-2" error={form.formState.errors.chip_name?.message}><Input {...form.register('chip_name')} readOnly /></Field>
          {!selectedTypeId ? <Field label="Manual conversion type" required error={form.formState.errors.chip_type?.message}><Input value={form.watch('chip_type')} onChange={(event) => { const value = event.target.value; form.setValue('chip_type', value, { shouldValidate: true }); form.setValue('chip_name', autoChipStockNameForConversion(value), { shouldValidate: true }) }} placeholder="Describe this conversion" /></Field> : null}
          <Field label="Output kg" required error={form.formState.errors.output_kg?.message}><Input type="number" min="0.000001" step="0.000001" {...form.register('output_kg')} /></Field>
          <Field label="Start time (Colombo)"><Input type="time" {...form.register('start_time')} />
              <button type="button" className="entry-now" onClick={() => {
                form.setValue('start_time', colomboTime.format(new Date()), { shouldDirty: true, shouldValidate: true })
              }}>Use current time</button>
            </Field>
          <Field label="End time" hint="Earlier end means next day. Leave both blank if unknown." error={form.formState.errors.end_time?.message}><Input type="time" {...form.register('end_time')} />
              <button type="button" className="entry-now" onClick={() => {
                form.setValue('end_time', colomboTime.format(new Date()), { shouldDirty: true, shouldValidate: true })
              }}>Use current time</button>
            </Field>
          <OverheadCostField inputId="conversion-overhead-cost"><Input id="conversion-overhead-cost" type="number" min="0" step="0.01" {...form.register('overhead_cost')} /></OverheadCostField>
          <div className="calculated-field"><span>Waste / gain</span><strong className={waste < 0 ? 'text-danger' : ''}>{quantity(waste)} kg</strong><small>Maximum output: {quantity(numberValue(watched.input_kg) * 1.02)} kg</small></div>
          <div className="calculated-field"><span>Labor allocation</span><small>{sameTask ? quantity(assigned,6)+' / '+quantity(watched.input_kg,6)+' kg assigned' : 'Each task has its own allocation'}</small></div>
        </div>
        <div className="setup-guidance-list">
          {(typesQuery.isError || ratesQuery.isError) ? <SetupGuidance tone="warning" title="Some saved setup values are unavailable">Manual type, task, and rate entry remains available. Saved selections will return after the database request succeeds.</SetupGuidance> : null}
          {!ratesQuery.isLoading && !ratesQuery.isError && !effectiveRates.length ? <SetupGuidance title="No effective conversion rates for this date">Choose Manual in Rate source and enter the task and rate. Use Add rate on the Conversions page to save it for future entries.</SetupGuidance> : null}
        </div>
        <SectionTitle title="Worker allocation & employee earnings" description="Split input kg between workers doing the same task. Enter a daily payment once per employee per day. Each row creates one earning for this date." actions={<Button type="button" variant="secondary" size="small" icon={Plus} onClick={appendWorker}>Add worker</Button>} />
        {sameTask && numberValue(watched.input_kg)>0 && <Button type="button" variant="secondary" onClick={splitInput}>{watched.workers.length===1?'Assign full input':'Split kg equally'}</Button>}
        <InlineNotice tone="success" title="Conversion earnings">After posting, check Open earnings. If Daily Work was saved earlier, review its production cover before verifying payroll.</InlineNotice>
        <TableWrap>
          <table className="entry-table">
            <thead><tr><th>Employee</th><th>Rate source</th><th>Task / earning</th><th className="numeric">Actual kg</th><th className="numeric">Rate / kg or daily target</th><th className="numeric">Income amount</th><th /></tr></thead>
            <tbody>{fields.fields.map((field, index) => {
              const row = watched.workers[index]
              const taskField = form.register(`workers.${index}.task`)
              const rateField = form.register(`workers.${index}.rate_per_kg`)
              const switchToManual = () => {
                if (row?.rate_id) form.setValue(`workers.${index}.rate_id`, '', { shouldValidate: true })
              }
              return <tr key={field.id}>
                <td><RemoteSelect<Employee> compact label={`Worker ${index + 1}`} endpoint="/employees" queryKey={`conversion-worker-${index}`} query={{ status: 'active' }} value={row?.employee_id ?? ''} onChange={(value) => form.setValue(`workers.${index}.employee_id`, value, { shouldValidate: true })} optionValue={(employee) => employee.id} optionLabel={(employee) => `${employee.name} · ${employee.employee_no ?? 'No ID'}`} placeholder="Select employee" /></td>
                <td><Select aria-label={`Rate source ${index + 1}`} value={row?.daily ? '__daily__' : row?.rate_id || '__manual__'} onChange={(event) => chooseRate(index, event.target.value)}><option value="__manual__">Manual rate / kg</option><option value="__daily__">Daily amount</option>{ratesQuery.isLoading ? <option value="" disabled>Loading rates…</option> : null}{visibleRates.map((rate) => <option value={rate.id} key={rate.id}>{rate.work_type ?? rate.type ?? 'Rate'} · {money(rate.rate_per_kg)}</option>)}</Select></td>
                <td>
                  <SuggestionInput
                    aria-label={`Task ${index + 1}`} {...taskField}
                    options={row?.daily ? mergeFieldOptions([], tasks.map(task => task.value)) : tasks}
                    onChange={event => { void taskField.onChange(event); switchToManual() }}
                    onPick={task => {
                      if (row?.daily) form.setValue(`workers.${index}.task`, task.value, { shouldValidate: true })
                      else chooseRate(index, task.id)
                    }}
                    title={row?.daily ? 'Daily pay stays unchanged.' : 'Select a task to fill its rate or type for a manual rate.'}
                  />
                </td>
                <td><Input aria-label={`Worker quantity ${index + 1}`} type="number" min="0.000001" step="0.000001" {...form.register(`workers.${index}.quantity_kg`)} /></td>
                <td>{row?.daily
                  ? <div> <Field label="Daily target (kg)"><Input aria-label={`Daily target kg ${index + 1}`} type="number" required min="0.001" step="0.001" {...form.register(`workers.${index}.daily_target_kg`)} /></Field><ProgressMetric label="Worker output" unit="kg" actual={row.quantity_kg} target={row.daily_target_kg}/></div>
                  : <Input aria-label={`Worker rate ${index + 1}`} type="number" min="0.01" step="0.01" {...rateField} onChange={(event) => { void rateField.onChange(event); switchToManual() }} title={row?.rate_id ? 'Editing this saved value switches the rate source to Manual.' : undefined} />}</td>
                <td className="numeric">{row?.daily
                  ? <Field label="Daily pay (LKR)"><Input aria-label={`Daily pay ${index + 1}`} type="number" required min="0.01" step="0.01" {...form.register(`workers.${index}.daily_pay`)} /></Field>
                  : <strong>{row && money(workerPay(row))}</strong>}</td>
                <td><button type="button" className="icon-button icon-button--danger" disabled={fields.fields.length <= 1} onClick={() => fields.remove(index)} aria-label={`Remove worker ${index + 1}`}><Trash2 size={16} /></button></td>
              </tr>
            })}</tbody>
          </table>
        </TableWrap>
        {fields.fields.map((field, i) => form.formState.errors.workers?.[i] && <span key={field.id} role="alert" className="field__error">Worker {i + 1} · Check employee, task, quantity and pay.</span>)}
        {allocationMessage ? <span className="field__error" role="alert">{allocationMessage}</span> : null}
      </form>
    </Dialog>
  )
}

function ProductionDialog({ company, open, record, initialProduct, mutation, onClose }: { company:string; open: boolean; record: ProductionRun | null; initialProduct: InventoryItem | null; mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { id?: string; body: Record<string, unknown> }>>; onClose: () => void }) {
  const [selectedChip, setSelectedChip] = useState<InventoryPosition | undefined>()
  const form = useForm<ProductionValues>({ resolver: zodResolver(productionSchema), values: { id: record?.id, reference_no: record?.reference_no ?? '', production_date: record?.production_date ?? record?.date ?? localIsoDate(), shift: !record ? 'Day' : record.shift === 'Day' || record.shift === 'Night' ? record.shift : undefined, ...initialTimes(record), machine_id: recordValue<string>(record??{},'machine_id')??'', product_category: initialProduct?.product_category??String(record?.finished_item?.product_category??''), operator_employee_id: record?.operator_employee_id ?? '', chip_item_id: record?.chip_item_id ?? '', finished_item_id: record?.finished_item_id ?? initialProduct?.id ?? '', finished_item_name: record?.finished_item_name ?? record?.finished_item?.name ?? initialProduct?.name ?? record?.item_name ?? recordValue<string>(record ?? {}, 'output_item_name') ?? '', product_type: record?.finished_item?.product_type ?? initialProduct?.product_type ?? '', selling_price: numberValue(record?.finished_item?.selling_price ?? initialProduct?.selling_price), input_kg: numberValue(record?.input_kg ?? record?.raw_material_quantity_kg), output_quantity: numberValue(record?.output_quantity ?? record?.quantity ?? record?.qty), working_hours: numberValue(record?.working_hours), overhead_cost: numberValue(record?.overhead_cost), notes: record?.notes ?? '' } })
  const watched = form.watch()
  const shift = useProductionShift(company, open && !record, watched.shift)
  useEffect(() => {
    if (!open || record || !watched.shift || form.getFieldState('start_time').isDirty || form.getFieldState('end_time').isDirty) return
    form.resetField('start_time', { defaultValue: shift.start })
    form.resetField('end_time', { defaultValue: shift.end })
    if (!form.getFieldState('working_hours').isDirty) form.resetField('working_hours', { defaultValue: shift.hours })
  }, [form, open, record, watched.shift, shift.start, shift.end, shift.hours])
  const updateHours = () => {
    const {start_time:start,end_time:end} = form.getValues()
    if(start && end) form.setValue('working_hours', productionHours(start,end), {shouldDirty:true,shouldValidate:true})
  }
  const chipAvailable = selectedChip
    ? numberValue(selectedChip.quantity_on_hand) + (record?.chip_item_id === selectedChip.item_id ? numberValue(record.input_kg) : 0)
    : undefined
  const estimatedMaterial = selectedChip
    ? numberValue(watched.input_kg) * numberValue(selectedChip.average_unit_cost)
    : numberValue(record?.material_cost)
  const estimatedTotal = estimatedMaterial + numberValue(watched.overhead_cost)
  const submit = form.handleSubmit((values) => {
    if (chipAvailable != null && values.input_kg > chipAvailable) {
      form.setError('input_kg', { message: 'Input cannot exceed the available ' + quantity(chipAvailable, 6) + ' kg.' })
      return
    }
    mutation.mutate({ ...(values.id ? { id: values.id } : {}), body: { ...(values.reference_no ? { reference_no: values.reference_no } : {}), production_date: values.production_date, shift: values.shift || null, machine_id: values.machine_id, ...(values.start_time ? {start_time: values.start_time, end_time: values.end_time} : {}), product_category: values.product_category, operator_employee_id: values.operator_employee_id, chip_item_id: values.chip_item_id, ...(values.finished_item_id ? { finished_item_id: values.finished_item_id } : {}), finished_item_name: values.finished_item_name, product_type: values.product_type, selling_price: values.selling_price, input_kg: values.input_kg, output_quantity: values.output_quantity, working_hours: values.working_hours, overhead_cost: values.overhead_cost, notes: values.notes || null } })
  })
  return (
    <Dialog summary={<Review label={watched.finished_item_name||'Finished output'} value={quantity(watched.output_quantity)+' units'} rows={[['Input',quantity(watched.input_kg,6)+' kg'],['Chip balance',chipAvailable!=null ? quantity(chipAvailable-numberValue(watched.input_kg),6)+' kg':'—'],['Estimated total cost',money(estimatedTotal)],['Estimated unit cost',numberValue(watched.output_quantity)?money(estimatedTotal/numberValue(watched.output_quantity)):'—']]} progressLabel="Chip stock used" progress={chipAvailable?numberValue(watched.input_kg)/chipAvailable:undefined} warning={chipAvailable!=null&&numberValue(watched.input_kg)>chipAvailable?'Input exceeds available stock.':undefined}/>} open={open} onClose={onClose} title={record ? 'Correct production run' : 'Record production run'} description={record ? 'Saving replaces the original entry and retains its history.' : 'Find a product by name or SKU to fill its category, type and selling price.'} size="large" closeDisabled={mutation.isPending} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={Factory} loading={mutation.isPending} onClick={() => void submit()}>Save production</Button></>}>
      <form className="form-grid form-grid--three" onSubmit={(event) => void submit(event)}>
        <h3 className="field--span-3">Production information</h3>
        <Field label="Production date" required><Input type="date" {...form.register('production_date')} /></Field>
        <Field label="Shift"><Select {...form.register('shift')}><option value="">Select shift</option><option value="Day">Day shift</option><option value="Night">Night shift</option></Select></Field>
        <MachineSelect company={company} value={form.watch('machine_id')} error={form.formState.errors.machine_id?.message} change={id=>form.setValue('machine_id',id,{shouldValidate:true})}/>
          <Field label="Start time (Colombo)"><Input type="time" {...form.register('start_time',{onChange:updateHours})} />
              <button type="button" className="entry-now" onClick={() => {
                form.setValue('start_time', colomboTime.format(new Date()), { shouldDirty: true, shouldValidate: true })
                updateHours()
              }}>Use current time</button>
            </Field>
          <Field label="End time" hint="Earlier end means next day. Leave both blank if unknown." error={form.formState.errors.end_time?.message}><Input type="time" {...form.register('end_time',{onChange:updateHours})} />
              <button type="button" className="entry-now" onClick={() => {
                form.setValue('end_time', colomboTime.format(new Date()), { shouldDirty: true, shouldValidate: true })
                updateHours()
              }}>Use current time</button>
            </Field>
        <RemoteSelect<Employee> label="Operator" endpoint="/employees" queryKey="production-operator" query={{ status: 'active' }} value={form.watch('operator_employee_id')} onChange={(value) => form.setValue('operator_employee_id', value, { shouldValidate: true })} optionValue={(employee) => employee.id} optionLabel={(employee) => `${employee.name} · ${employee.employee_no ?? 'No ID'}`} required error={form.formState.errors.operator_employee_id?.message} selectedLabel={record?.operator?.name} />
        <Field label="Working hours" hint="Calculated from times. Adjust for breaks."><Input type="number" min="0" step="0.01" {...form.register('working_hours')} /></Field>
        <OverheadCostField inputId="production-overhead-cost"><Input id="production-overhead-cost" type="number" min="0" step="0.01" {...form.register('overhead_cost')} /></OverheadCostField>
        <h3 className="field--span-3">Product information</h3>
        <ProductPicker
          key={record?.id ?? initialProduct?.id ?? 'empty'}
          company={company}
          id={form.watch('finished_item_id')}
          error={form.formState.errors.finished_item_id?.message}
          select={(item) => {
            form.setValue('finished_item_id', item?.id ?? '', {shouldValidate: !!item || !!form.getValues('finished_item_id')})
            form.setValue('finished_item_name', item?.name ?? '')
            form.setValue('product_type', item?.product_type ?? '')
            form.setValue('product_category', item?.product_category ?? '')
            form.setValue('selling_price', numberValue(item?.selling_price))
          }}
        />
        <Field label="Selling price" required hint="Auto-filled from the selected Product Master record." error={form.formState.errors.selling_price?.message}><Input type="number" min="0.01" step="0.01" {...form.register('selling_price')} readOnly /></Field>
        <h3 className="field--span-3">Materials and output</h3>
        <RemoteSelect<InventoryPosition> label="Converted chip" endpoint="/inventory/chips" queryKey="production-chip" query={record ? undefined : { available_only: true }}
          value={form.watch('chip_item_id')} onChange={(value) => form.setValue('chip_item_id', value, { shouldValidate: true })} onSelectItem={(item) => { setSelectedChip(item)
            form.setValue('input_kg', !item ? 0 : record?.chip_item_id === item.item_id ? numberValue(record.input_kg) : numberValue(item.quantity_on_hand), { shouldValidate: true }) }} optionValue={(item) => item.item_id} optionLabel={stockMaterialLabel} required error={form.formState.errors.chip_item_id?.message} selectedLabel={record?.chip_item?.name} />
        <Field label="Chip input (kg)" required error={form.formState.errors.input_kg?.message} hint={chipAvailable != null ? `${quantity(chipAvailable, 6)} kg available for this entry.` : undefined}><Input type="number" min="0.000001" max={chipAvailable} step="0.000001" {...form.register('input_kg')} /></Field>
        <Field label="Output quantity" required error={form.formState.errors.output_quantity?.message}><Input type="number" min="0.000001" step="0.000001" {...form.register('output_quantity')} /></Field>
        <Field label="Notes" className="field--span-3"><Textarea rows={2} {...form.register('notes')} /></Field>
      </form>
    </Dialog>
  )
}

function SetupGuidance({ title, children, tone = 'info' }: { title: string; children: ReactNode; tone?: 'info' | 'warning' }) {
  return (
    <details className={`setup-guidance setup-guidance--${tone}`}>
      <summary>
        <span><AlertTriangle size={16} aria-hidden="true" /><strong>{title}</strong></span>
        <ChevronDown className="setup-guidance__chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="setup-guidance__body">{children}</div>
    </details>
  )
}

function OverheadCostField({ inputId, children }: { inputId: string; children: ReactNode }) {
  return (
    <div className="field overhead-cost-field">
      <div className="field__label-row">
        <label className="field__label" htmlFor={inputId}>Overhead cost</label>
        <details className="field-info">
          <summary aria-label="What is overhead cost?" title="What is overhead cost?">
            <CircleHelp size={16} aria-hidden="true" />
            <span>Info</span>
          </summary>
          <div className="field-info__popover" role="dialog" aria-label="Overhead cost explanation">
            <section>
              <span className="field-info__language">English</span>
              <strong>What is overhead cost?</strong>
              <p>Indirect factory costs for this batch that are not already included as material or worker piece-rate costs.</p>
              <p>Examples: electricity, fuel, machine wear or maintenance, and shared production supplies. Enter only the amount attributable to this batch; it is added to total and unit cost.</p>
            </section>
            <section lang="si">
              <span className="field-info__language">සිංහල</span>
              <strong>පොදු නිෂ්පාදන පිරිවැය යනු කුමක්ද?</strong>
              <p>මෙම කාණ්ඩයට අදාළ, අමුද්‍රව්‍ය හෝ සේවක කැබලි-අනුපාත ගෙවීම්වලට දැනටමත් ඇතුළත් නොවන වක්‍ර කර්මාන්තශාලා වියදම් වේ.</p>
              <p>උදාහරණ: විදුලිය, ඉන්ධන, යන්ත්‍ර ක්ෂය හෝ නඩත්තුව සහ පොදු නිෂ්පාදන සැපයුම්. මෙම කාණ්ඩයට පමණක් අදාළ මුදල ඇතුළත් කරන්න; එය මුළු පිරිවැයට සහ ඒකක පිරිවැයට එකතු වේ.</p>
            </section>
          </div>
        </details>
      </div>
      {children}
    </div>
  )
}
