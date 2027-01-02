import { SummaryProgress } from '../components/SummaryProgress'
import { SearchSelect as Select } from '../components/SearchSelect'
import { ReceiptDownload } from '../components/ReceiptDownload'
import { fetchStaffRows } from '../lib/staffRows'
import type { Line as Coverage } from '../components/Fulfilment'
import './erpV2.css'
import { MasterNavigation } from '../components/MasterNavigation'
import { SaleActions } from '../components/SaleActions'
import { useMaster } from '../lib/productionMaster'
import './inventory.css'
import { CustomerInput } from '../components/CustomerInput'
import { NewInvoice, NewOrder, OrderProfile, type ProfileSection } from '../components/OrderFlow'
import { FactoryPanel } from '../components/Factory'
import { InvoiceActionsDialog } from '../components/InvoiceActionsDialog'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useFieldArray, useForm } from 'react-hook-form'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Banknote,
  ClipboardList,
  Download,
  ExternalLink,
  FileBarChart,
  FileText,
  MessageCircle,
  Pencil,
  Plus,
  Printer,
  ReceiptText,
  RotateCcw,
  ShoppingCart,
  Trash2,
  WalletCards,
} from 'lucide-react'
import { z } from 'zod/v3'
import { api, ApiError, type ApiQuery } from '../lib/api'
import { useDebouncedSearch } from '../lib/useDebouncedSearch'
import { localIsoDate, money, numberValue, quantity, shortDate, titleCase } from '../lib/format'
import {
  invoiceCategory,
  paymentMethods,
  statusTone,
  saleLines,
  normalizeWhatsAppPhone,
  saleLineName,
  suggestedUnitPrice,
} from '../lib/salesInvoice'
import {
  downloadQuotationPdf,
  printQuotationPdf,
  quotationWhatsAppMessage,
  shareQuotationPdf,
} from '../lib/quotationPdf'
import { printCustomerOrderPdf } from '../lib/customerOrderPdf'
import type {
  CompanyProfile,
  CustomerOrder,
  CustomerOrderStatus,
  InventoryPosition,
  MutationReceipt,
  Page,
  Quotation,
  Sale,
} from '../types/api'
import { Shortages } from '../components/Fulfilment'
import { useAppContext } from '../layout/AppShell'
import { useToast } from '../components/Toast'
import { ConfirmDialog, TransactionDialog as Dialog, Review } from '../components/TransactionDialog'
import { RemoteSelect } from '../components/RemoteSelect'
import { ActionMenu } from '../components/ActionMenu'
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

const invoiceTabs = {
  'All invoices': 'all',
  'Direct sales': 'direct',
  'Customer orders': 'order',
  Waste: 'waste',
  Pellets: 'pellet',
} as const
type InvoiceTab = keyof typeof invoiceTabs

type SalesTab =
  | 'waste'
  | 'pellet'
  | 'shortages'
  | 'orders'
  | 'invoices'
  | 'quotations'
  | 'outstanding'
  | 'report'
const salesTabs: SalesTab[] = [
  'waste',
  'pellet',
  'orders',
  'shortages',
  'invoices',
  'quotations',
  'outstanding',
  'report',
]

const lineSchema = z
  .object({
    item_id: z.string().uuid('Select a finished item.'),
    quantity: z.coerce.number().positive('Quantity must be greater than zero.'),
    unit_price: z.coerce.number().positive('Price must be greater than zero.'),
    discount: z.coerce.number().min(0, 'Discount cannot be negative.'),
  })
  .refine((line) => line.discount < line.quantity * line.unit_price, {
    message: 'Discount must be less than line gross.',
    path: ['discount'],
  })

const saleSchema = z
  .object({
    invoice_no: z.string().max(80).optional(),
    sale_date: z.string().min(1, 'Select a sale date.'),
    customer_name: z.string().min(1, 'Customer name is required.').max(160),
    customer_phone: z.string().max(40),
    payment_method: z.enum(paymentMethods),
    document_status: z.enum(['issued', 'delivered', 'completed']),
    amount_paid: z.coerce.number().min(0),
    items: z.array(lineSchema).min(1, 'Add at least one invoice item.').max(500),
  })
  .refine(
    (sale) =>
      sale.amount_paid <=
      Number(
        sale.items.reduce((sum, line) => sum + line.quantity * line.unit_price - line.discount, 0).toFixed(2),
      ),
    {
      message: 'Initial payment cannot exceed the invoice total.',
      path: ['amount_paid'],
    },
  )

const quotationLineSchema = z
  .object({
    manual: z.boolean(),
    item_id: z.string().optional(),
    product_name: z.string().trim().max(160),
    product_type: z.string().trim().max(100),
    quantity: z.coerce.number().positive('Quantity must be greater than zero.'),
    unit_price: z.coerce.number().positive('Price must be greater than zero.'),
    discount: z.coerce.number().min(0, 'Discount cannot be negative.'),
  })
  .superRefine((line, context) => {
    if (line.manual && !line.product_name)
      context.addIssue({
        code: 'custom',
        message: 'Manual product name is required.',
        path: ['product_name'],
      })
    if (!line.manual && !z.string().uuid().safeParse(line.item_id).success)
      context.addIssue({ code: 'custom', message: 'Select a finished product.', path: ['item_id'] })
    if (line.discount >= line.quantity * line.unit_price)
      context.addIssue({
        code: 'custom',
        message: 'Discount must be less than line gross.',
        path: ['discount'],
      })
  })

const quotationSchema = z
  .object({
    quotation_no: z.string().max(80).optional(),
    quotation_date: z.string().min(1, 'Select a quotation date.'),
    valid_until: z.string().min(1, 'Select a validity date.'),
    customer_name: z.string().min(1, 'Customer name is required.').max(160),
    customer_phone: z.string().max(40),
    customer_email: z.string().email('Enter a valid email address.').max(254).or(z.literal('')),
    customer_address: z.string().max(500),
    payment_method: z.enum(paymentMethods),
    status: z.enum(['draft', 'sent', 'accepted', 'rejected', 'expired']),
    terms: z.string().max(4000),
    notes: z.string().max(4000),
    items: z.array(quotationLineSchema).min(1, 'Add at least one quotation item.').max(100),
  })
  .refine((quotation) => quotation.valid_until >= quotation.quotation_date, {
    message: 'Valid until cannot be before the quotation date.',
    path: ['valid_until'],
  })

type SaleValues = z.infer<typeof saleSchema>

type QuotationValues = z.infer<typeof quotationSchema>
const pageSize = 30

function dateAfter(days: number) {
  const value = new Date()
  value.setDate(value.getDate() + days)
  const offset = value.getTimezoneOffset()
  return new Date(value.getTime() - offset * 60_000).toISOString().slice(0, 10)
}

export function SalesPage() {
  const { year, me } = useAppContext()
  const admin = me.permission_codes.includes('system.admin')
  const canVerify =
    admin ||
    (me.permission_codes.includes('inventory.read') && me.permission_codes.includes('inventory.write'))
  const canWrite = admin || me.permission_codes.includes('sales.write')
  const reports = admin || me.permission_codes.includes('reports.read')
  const toast = useToast()
  const queryClient = useQueryClient()
  const [searchParams, setSearchParams] = useSearchParams()
  const orderNo = searchParams.get('order_no')
  const requestedTab = searchParams.get('tab')
  const tab: SalesTab =
    requestedTab && (requestedTab !== 'report' || reports) && salesTabs.includes(requestedTab as SalesTab)
      ? (requestedTab as SalesTab)
      : 'orders'
  const setTab = (value: SalesTab) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.set('tab', value)
        next.delete('order_no')
        return next
      },
      { replace: true },
    )
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const searchTerm = useDebouncedSearch(search)
  const [newInvoice, setNewInvoice] = useState(false)
  const [saleOpen, setSaleOpen] = useState(false)
  const [editingSale, setEditingSale] = useState<Sale | null>(null)
  const [invoiceActionId, setInvoiceActionId] = useState<string | null>(null)
  const [quotationOpen, setQuotationOpen] = useState(false)
  const [editingQuotation, setEditingQuotation] = useState<Quotation | null>(null)
  const [quotationActionId, setQuotationActionId] = useState<string | null>(null)
  const [cancelQuotation, setCancelQuotation] = useState<Quotation | null>(null)
  const [stage, setStage] = useState('all')
  const [allOrderYears, setAllOrderYears] = useState(true)
  const profileNo = searchParams.get('profile')
  const section = searchParams.get('section')
  const profileSection =
    section === 'Deliver & invoice' || section === 'Invoices & payments' ? section : 'Overview'
  const profile = useQuery({
    queryKey: ['customer-orders', me.active_company_id, 'profile', profileNo],
    enabled: !!profileNo,
    queryFn: async ({ signal }) => {
      const result = await api.list<CustomerOrder>(
        '/customer-orders',
        { stage: 'all', order_no: profileNo, page: 1, page_size: 1 },
        signal,
      )
      const row = result.items.find((o) => o.order_no === profileNo)
      if (!row) throw Error('Order unavailable for this company.')
      return row
    },
  })
  const selectedOrder = profile.data
  const closeProfile = () => {
    const next = new URLSearchParams(searchParams)
    next.delete('profile')
    next.delete('section')
    setSearchParams(next, { replace: true })
  }
  const [printingOrderId, setPrintingOrderId] = useState<string | null>(null)
  const [paymentSale, setPaymentSale] = useState<Sale | null>(null)
  const [reverseSale, setReverseSale] = useState<Sale | null>(null)

  const dateQuery = { from_date: `${year}-01-01`, to_date: `${year}-12-31` }
  const [category, setCategory] = useState<InvoiceTab>('All invoices')
  const salesQuery = useQuery({
    queryKey: ['sales', me.active_company_id, year, page, searchTerm, category],
    queryFn: ({ signal }) =>
      api.list<Sale>(
        '/sales',
        { ...dateQuery, invoice_category: invoiceTabs[category], page, page_size: pageSize, q: searchTerm },
        signal,
      ),
    enabled: tab === 'invoices',
  })
  const [paymentView, setPaymentView] = useState('Outstanding invoices')
  const history = tab === 'outstanding' && paymentView !== 'Outstanding invoices'
  const outstandingQuery = useQuery({
    queryKey: ['sales-outstanding', me.active_company_id, year, page, searchTerm],
    queryFn: ({ signal }) =>
      api.list<Sale>('/sales-outstanding', { ...dateQuery, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'outstanding' && !history,
  })
  const reportQuery = useQuery({
    queryKey: ['report', 'sales', me.active_company_id, year, page, searchTerm],
    queryFn: ({ signal }) =>
      api.list<Sale>('/reports/sales', { ...dateQuery, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'report',
  })
  const quotationsQuery = useQuery({
    queryKey: ['quotations', me.active_company_id, year, page, searchTerm],
    queryFn: ({ signal }) =>
      api.list<Quotation>('/quotations', { ...dateQuery, page, page_size: pageSize, q: searchTerm }, signal),
    enabled: tab === 'quotations',
  })
  const viewOrder = (order: CustomerOrder, section: ProfileSection = 'Overview') => {
    const next = new URLSearchParams(searchParams)
    next.set('profile', order.order_no)
    next.set('section', section)
    setSearchParams(next)
  }
  const linkedOrder = useMutation({
    mutationFn: async (sale: Sale) => {
      const page = await api.list<CustomerOrder>('/customer-orders', {
        stage: 'all',
        order_no: sale.order_no,
        page: 1,
        page_size: 1,
      })
      const row = page.items.find((o) => o.id === sale.order_id)
      if (!row) throw Error('Could not find the linked order.')
      return row
    },
    onSuccess: (row) => viewOrder(row),
    onError: (error) => toast.error('Order unavailable', error.message),
  })
  const numberSearch = /^#?\d+$/.test(searchTerm) ? searchTerm.replace(/^#/, '').padStart(4, '0') : null
  const orderFilters = {
    ...(allOrderYears ? {} : dateQuery),
    ...(orderNo || numberSearch ? { order_no: orderNo || numberSearch } : {}),
    q: numberSearch ? '' : searchTerm,
  }
  const ordersQuery = useQuery({
    queryKey: ['customer-orders', me.active_company_id, orderFilters, page, stage],
    queryFn: ({ signal }) =>
      api.list<CustomerOrder>(
        '/customer-orders',
        { stage, ...orderFilters, page, page_size: pageSize },
        signal,
      ),
    enabled: tab === 'orders' && !profileNo,
  })
  const ordersCompanyQuery = useQuery({
    queryKey: ['company-profile', me.active_company_id],
    queryFn: ({ signal }) => api.get<CompanyProfile>('/company-profile', undefined, signal),
    enabled: tab === 'orders',
    staleTime: 60_000,
  })

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['fulfilment'] }),
      queryClient.invalidateQueries({ queryKey: ['master'] }),
      queryClient.invalidateQueries({ queryKey: ['sales'] }),
      queryClient.invalidateQueries({ queryKey: ['quotations'] }),
      queryClient.invalidateQueries({ queryKey: ['customer-orders'] }),
      queryClient.invalidateQueries({ queryKey: ['sales-outstanding'] }),
      queryClient.invalidateQueries({ queryKey: ['report', 'sales'] }),
      queryClient.invalidateQueries({ queryKey: ['inventory'] }),
      queryClient.invalidateQueries({ queryKey: ['lookup'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      queryClient.invalidateQueries({ queryKey: ['ledger'] }),
      queryClient.invalidateQueries({ queryKey: ['account-balances'] }),
      queryClient.invalidateQueries({ queryKey: ['journals'] }),
    ])
  }

  const editSaleMutation = useMutation({
    mutationFn: (saleId: string) => api.get<Sale>(`/sales/${saleId}`),
    onSuccess: (sale) => {
      setEditingSale(sale)
      setSaleOpen(true)
    },
    onError: (error) =>
      toast.error('Invoice could not be opened', error instanceof Error ? error.message : 'Try again.'),
  })

  const saleMutation = useMutation({
    mutationFn: ({ id, body }: { id?: string | undefined; body: SaleValues }) =>
      id
        ? api.patch<MutationReceipt, SaleValues>(`/sales/${id}`, body)
        : api.post<MutationReceipt, SaleValues>('/sales', body),
    onSuccess: async (receipt) => {
      setSaleOpen(false)
      setEditingSale(null)
      setTab('invoices')
      setCategory('All invoices')
      setSearch('')
      setPage(1)
      if (receipt.id) setInvoiceActionId(receipt.id)
      await invalidate()
      toast.success('Invoice saved', 'Review the invoice, print it, or send it to the customer on WhatsApp.')
    },
    onError: (error) =>
      toast.error('Invoice was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const editQuotationMutation = useMutation({
    mutationFn: (quotationId: string) => api.get<Quotation>(`/quotations/${quotationId}`),
    onSuccess: (quotation) => {
      setEditingQuotation(quotation)
      setQuotationOpen(true)
    },
    onError: (error) =>
      toast.error('Quotation could not be opened', error instanceof Error ? error.message : 'Try again.'),
  })
  const quotationMutation = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: QuotationValues }) =>
      id
        ? api.patch<MutationReceipt, QuotationValues>(`/quotations/${id}`, body)
        : api.post<MutationReceipt, QuotationValues>('/quotations', body),
    onSuccess: async (receipt) => {
      setQuotationOpen(false)
      setEditingQuotation(null)
      setTab('quotations')
      setPage(1)
      if (receipt.id) setQuotationActionId(receipt.id)
      await invalidate()
      toast.success('Quotation saved', 'The customer-ready PDF is ready to preview, download, or share.')
    },
    onError: (error) =>
      toast.error('Quotation was not saved', error instanceof Error ? error.message : 'Try again.'),
  })
  const cancelQuotationMutation = useMutation({
    mutationFn: (quotation: Quotation) =>
      api.delete<MutationReceipt, { reason: string }>(`/quotations/${quotation.id}`, {
        reason: 'Cancelled from sales workspace',
      }),
    onSuccess: async () => {
      setCancelQuotation(null)
      await invalidate()
      toast.success('Quotation cancelled', 'It remains available in the quotation history.')
    },
    onError: (error) =>
      toast.error('Unable to cancel quotation', error instanceof Error ? error.message : 'Try again.'),
  })
  const orderStatusMutation = useMutation({
    mutationFn: ({ order, status, reason }: StatusUpdate) =>
      api.patch<MutationReceipt, Omit<StatusUpdate, 'order'>>(`/customer-orders/${order.id}/status`, {
        status,
        ...(reason ? { reason } : {}),
      }),
    onSuccess: async (_, variables) => {
      await Promise.all(
        ['customer-orders', 'fulfilment', 'inventory'].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      )
      toast.success(
        'Order status updated',
        `${variables.order.order_no} is now ${titleCase(variables.status)}.`,
      )
    },
    onError: (error) =>
      toast.error('Order status was not updated', error instanceof Error ? error.message : 'Try again.'),
  })
  const pageData =
    tab === 'outstanding'
      ? outstandingQuery.data
      : tab === 'report'
        ? reportQuery.data
        : tab === 'quotations' ||
            tab === 'orders' ||
            tab === 'shortages' ||
            tab === 'waste' ||
            tab === 'pellet'
          ? undefined
          : salesQuery.data
  const visibleRows = (pageData?.items ?? []).filter((sale) => sale.status !== 'reversed')
  const visibleRevenue = visibleRows.reduce((sum, sale) => sum + numberValue(sale.total_amount), 0)
  const visiblePaid = visibleRows.reduce((sum, sale) => sum + numberValue(sale.paid_amount), 0)
  const visibleDue = visibleRows.reduce((sum, sale) => sum + numberValue(sale.balance_due), 0)
  const changeTab = (value: SalesTab) => {
    setTab(value)
    setPage(1)
    setSearch('')
  }
  const printOrder = async (order: CustomerOrder) => {
    setPrintingOrderId(order.id)
    try {
      const opened = await printCustomerOrderPdf({
        order,
        ...(ordersCompanyQuery.data ? { company: ordersCompanyQuery.data } : {}),
      })
      if (!opened) toast.error('Shipping PDF was blocked', 'Allow pop-ups for this site, then try again.')
    } catch (error) {
      toast.error('Shipping PDF was not prepared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setPrintingOrderId(null)
    }
  }

  return (
    <div className="page-stack erp-v2">
      {!profileNo && (
        <>
          <PageHeader
            title={tab === 'orders' ? 'Customer orders' : 'Sales & Orders'}
            description={
              tab === 'orders'
                ? 'Manage order fulfilment, releases and payments.'
                : 'Track stock coverage, reservations, dispatch and production shortages.'
            }
            actions={
              <div className="row-actions">
                {canWrite && (
                  <>
                    {tab === 'orders' ? (
                      <NewOrder company={me.active_company_id} />
                    ) : (
                      <Button
                        variant="secondary"
                        icon={FileText}
                        onClick={() => {
                          setEditingQuotation(null)
                          setQuotationOpen(true)
                        }}
                      >
                        New quotation
                      </Button>
                    )}
                    {tab !== 'orders' && (
                      <Button icon={Plus} onClick={() => setNewInvoice(true)}>
                        New invoice
                      </Button>
                    )}
                  </>
                )}
              </div>
            }
          />
          <Tabs
            value={tab}
            onChange={changeTab}
            ariaLabel="Sales sections"
            items={[
              { value: 'waste', label: 'Waste sales', icon: ShoppingCart },
              { value: 'pellet', label: 'Pellet sales', icon: ShoppingCart },
              { value: 'orders', label: 'Customer orders', icon: ClipboardList },
              { value: 'shortages', label: 'Order shortages', icon: ClipboardList },
              { value: 'invoices', label: 'Invoices', icon: ReceiptText },
              { value: 'outstanding', label: 'Payments', icon: WalletCards },
              { value: 'quotations', label: 'Quotations', icon: FileText },
              ...(reports ? [{ value: 'report' as const, label: 'Sales report', icon: FileBarChart }] : []),
            ]}
          />

          {tab === 'invoices' && (
            <MasterNavigation
              label="Invoice categories"
              secondary
              items={Object.keys(invoiceTabs) as InvoiceTab[]}
              value={category}
              onChange={(next) => {
                setCategory(next)
                setPage(1)
                setSearch('')
              }}
            />
          )}
          {tab === 'outstanding' && (
            <MasterNavigation
              label="Payment records"
              secondary
              items={['Outstanding invoices', 'Receipts', 'Advances & cheques']}
              value={paymentView}
              onChange={(v) => {
                setPaymentView(v)
                setSearch('')
                setPage(1)
              }}
            />
          )}
          {!history && tab !== 'quotations' && tab !== 'orders' && pageData ? (
            <div className="stats-grid stats-grid--four">
              <StatCard
                label="Matching invoices"
                hint="All pages, including reversals"
                value={pageData?.total ?? 0}
                icon={ReceiptText}
                tone="blue"
              />
              <StatCard
                label="Sales"
                hint="This page"
                value={money(visibleRevenue)}
                icon={ShoppingCart}
                tone="green"
              />
              <StatCard
                label="Receipts"
                hint="This page"
                value={money(visiblePaid)}
                icon={Banknote}
                tone="purple"
              />
              <StatCard
                label="Balance"
                hint="This page"
                value={money(visibleDue)}
                icon={WalletCards}
                tone="amber"
              />
            </div>
          ) : null}
          {tab === 'orders' && orderNo && (
            <div className="row-actions">
              <Button variant="secondary" onClick={() => changeTab('orders')}>
                Clear order filter · {orderNo} ×
              </Button>
            </div>
          )}
          {history ? (
            <PaymentRecords
              key={paymentView}
              company={me.active_company_id}
              year={year}
              receipts={paymentView === 'Receipts'}
              invoice={setInvoiceActionId}
              order={(o) => viewOrder(o, 'Invoices & payments')}
            />
          ) : tab === 'pellet' || tab === 'waste' ? (
            <FactoryPanel
              key={tab + me.active_company_id}
              company={me.active_company_id}
              area={tab}
              write={canWrite}
            />
          ) : tab === 'shortages' ? (
            <Shortages company={me.active_company_id} write={canWrite} />
          ) : tab === 'orders' ? (
            <CustomerOrdersList
              filters={orderFilters}
              year={year}
              setAllYears={setAllOrderYears}
              company={me.active_company_id}
              stage={stage}
              setStage={setStage}
              query={ordersQuery}
              page={page}
              setPage={setPage}
              search={search}
              setSearch={setSearch}
              canWrite={canWrite}
              onOpen={viewOrder}
              onPrint={(order) => void printOrder(order)}
              printingOrderId={printingOrderId}
            />
          ) : tab === 'quotations' ? (
            <QuotationList
              canWrite={canWrite}
              query={quotationsQuery}
              page={page}
              setPage={setPage}
              search={search}
              setSearch={setSearch}
              editingId={editQuotationMutation.isPending ? editQuotationMutation.variables : undefined}
              onAdd={() => {
                setEditingQuotation(null)
                setQuotationOpen(true)
              }}
              onPreview={(quotation) => setQuotationActionId(quotation.id)}
              onEdit={(quotation) => editQuotationMutation.mutate(quotation.id)}
              onCancel={setCancelQuotation}
            />
          ) : (
            <Card className={tab === 'report' ? 'print-area' : undefined}>
              <SectionTitle
                title={
                  tab === 'outstanding'
                    ? 'Outstanding invoices'
                    : tab === 'report'
                      ? 'Sales report'
                      : category
                }
                description="Search by invoice number. Page totals exclude reversed invoices."
                actions={
                  tab === 'report' ? (
                    <Button variant="secondary" onClick={() => window.print()}>
                      Print this page / save PDF
                    </Button>
                  ) : undefined
                }
              />
              <div className="toolbar no-print">
                <SearchBox
                  value={search}
                  onChange={(value) => {
                    setSearch(value)
                    setPage(1)
                  }}
                  placeholder="Search invoice number"
                />
              </div>
              <SalesTable
                showCategory={tab === 'invoices'}
                onOrder={(sale) => linkedOrder.mutate(sale)}
                canWrite={canWrite}
                query={tab === 'outstanding' ? outstandingQuery : tab === 'report' ? reportQuery : salesQuery}
                page={page}
                setPage={setPage}
                editingSaleId={editSaleMutation.isPending ? editSaleMutation.variables : undefined}
                onInvoice={(sale) => setInvoiceActionId(sale.id)}
                onEdit={(sale) => editSaleMutation.mutate(sale.id)}
                onPayment={setPaymentSale}
                onReverse={setReverseSale}
              />
            </Card>
          )}

          {tab === 'orders' && (
            <div className="row-actions">
              {canWrite && (
                <Button variant="secondary" icon={Plus} onClick={() => setNewInvoice(true)}>
                  New invoice
                </Button>
              )}
              {me.active_company_code === 'CK' && (
                <Button
                  variant="secondary"
                  icon={ExternalLink}
                  onClick={() => window.open('/catalog/', '_blank', 'noopener,noreferrer')}
                >
                  Customer catalogue
                </Button>
              )}
            </div>
          )}
          {newInvoice && canWrite && (
            <NewInvoice
              canVerify={canVerify}
              key={me.active_company_id}
              company={me.active_company_id}
              close={() => setNewInvoice(false)}
              direct={() => {
                setNewInvoice(false)
                setEditingSale(null)
                setSaleOpen(true)
              }}
              invoice={(id) => {
                setNewInvoice(false)
                setInvoiceActionId(id)
              }}
            />
          )}
          <SaleDialog
            key={'sale-' + me.active_company_id + String(saleOpen)}
            open={saleOpen}
            record={editingSale}
            mutation={saleMutation}
            onClose={() => {
              setSaleOpen(false)
              setEditingSale(null)
            }}
          />
          <QuotationDialog
            key={'quotation-' + me.active_company_id + String(quotationOpen)}
            open={quotationOpen}
            record={editingQuotation}
            mutation={quotationMutation}
            onClose={() => {
              setQuotationOpen(false)
              setEditingQuotation(null)
            }}
          />
          <QuotationActionsDialog
            quotationId={quotationActionId}
            onClose={() => setQuotationActionId(null)}
          />
        </>
      )}
      {profileNo && !selectedOrder && (
        <>
          <Button variant="secondary" onClick={closeProfile}>
            ← Back to sales
          </Button>
          {profile.error ? (
            <ErrorState error={profile.error} onRetry={() => void profile.refetch()} />
          ) : (
            <LoadingState label="Loading order…" />
          )}
        </>
      )}
      {selectedOrder && (
        <CustomerOrderPage
          canVerify={canVerify}
          initial={profileSection}
          company={me.active_company_id}
          invoice={setInvoiceActionId}
          payment={setPaymentSale}
          canWrite={canWrite}
          key={selectedOrder.id}
          order={selectedOrder}
          mutation={orderStatusMutation}
          printing={printingOrderId === selectedOrder.id}
          onPrint={(order) => void printOrder(order)}
          onClose={closeProfile}
        />
      )}
      <InvoiceActionsDialog saleId={invoiceActionId} onClose={() => setInvoiceActionId(null)} />
      <SaleActions
        canWrite={canWrite}
        paymentSale={paymentSale}
        reverseSale={reverseSale}
        setPaymentSale={setPaymentSale}
        setReverseSale={setReverseSale}
        invalidate={invalidate}
      />
      <ConfirmDialog
        open={Boolean(cancelQuotation)}
        title="Cancel this quotation?"
        message={`${cancelQuotation?.quotation_no ?? 'This quotation'} will remain visible in quotation history and can no longer be edited. No other quotation, invoice, stock, or accounting record will be changed.`}
        destructive
        confirmLabel="Cancel quotation"
        busy={cancelQuotationMutation.isPending}
        onCancel={() => setCancelQuotation(null)}
        onConfirm={() => {
          if (cancelQuotation) cancelQuotationMutation.mutate(cancelQuotation)
        }}
      />
    </div>
  )
}

type StatusUpdate = { order: CustomerOrder; status: CustomerOrderStatus; reason?: string }
const stages = {
  all: 'All',
  pending: 'Pending',
  partial: 'Partially delivered',
  waiting: 'Waiting / On hold',
  completed: 'Completed',
  rejected: 'Rejected',
}
const customerOrderStatuses: CustomerOrderStatus[] = [
  'pending',
  'confirmed',
  'in_progress',
  'ready',
  'waiting',
  'completed',
  'cancelled',
]

function orderStatusTone(status: CustomerOrderStatus) {
  if (status === 'completed') return 'success' as const
  if (status === 'cancelled') return 'danger' as const
  if (status === 'confirmed' || status === 'ready') return 'info' as const
  if (status === 'in_progress') return 'warning' as const
  return 'neutral' as const
}

type OrderPosition = {
  counts: Record<string, number>
  active: number
  outstanding: number
  advances: number
  pendingCheques: number
  dues: { order_id: string | null; balance_due: number; paid_amount: number }[]
  funds: { order_id: string | null; state: string; remaining: number; amount: number }[]
  coverage: Pick<Coverage, 'order_no' | 'item_id' | 'fulfilled' | 'packed_cover' | 'packing_pending' | 'shortage'>[]
}

async function orderPosition(filters: ApiQuery, ids: string[], signal: AbortSignal): Promise<OrderPosition> {
  try {
    const result = await api.get<OrderPosition>('/order-position', { ...filters, order_id: ids }, signal)
    if (!result.counts || !result.dues || !result.funds || !result.coverage) throw Error('Incomplete order summary')
    return result
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 404 && error.code !== 'supabase_schema_unavailable')) throw error
  }

  // During a staged rollout the previous API can still supply these totals.
  const [matching, orders, dues, funds, coverage] = await Promise.all([
    fetchStaffRows<{ stage: string }>('/order-stages', filters, signal, true),
    fetchStaffRows<{ stage: string }>('/order-stages', {}, signal, true),
    fetchStaffRows<OrderPosition['dues'][number]>('/order-dues', {}, signal, true),
    fetchStaffRows<OrderPosition['funds'][number]>('/order-fund-summary', {}, signal, true),
    fetchStaffRows<Coverage>('/customer-order-shortages', {}, signal, true),
  ])
  const counts: Record<string, number> = { all: matching.length }
  for (const row of matching) counts[row.stage] = (counts[row.stage] ?? 0) + 1
  return {
    counts, dues, funds, coverage,
    active: orders.filter(order => !['completed', 'rejected'].includes(order.stage)).length,
    outstanding: dues.reduce((sum, row) => sum + Number(row.balance_due), 0),
    advances: funds.reduce((sum, row) => sum + Number(row.remaining), 0),
    pendingCheques: funds.reduce((sum, row) => sum + (row.state === 'pending' ? Number(row.amount) : 0), 0),
  }
}

function CustomerOrdersList({
  filters,
  year,
  setAllYears,
  company,
  stage,
  setStage,
  canWrite,
  query,
  page,
  setPage,
  search,
  setSearch,
  onOpen,
  onPrint,
  printingOrderId,
}: {
  filters: ApiQuery
  year: number
  setAllYears: (value: boolean) => void
  company: string
  stage: string
  setStage: (stage: string) => void
  query: ReturnType<typeof useQuery<Page<CustomerOrder>>>
  page: number
  setPage: (page: number) => void
  search: string
  setSearch: (value: string) => void
  canWrite: boolean
  onOpen: (order: CustomerOrder, section?: ProfileSection) => void
  onPrint: (order: CustomerOrder) => void
  printingOrderId: string | null
}) {
  const rows = query.data?.items ?? []
  const orderIds = rows.map(order => order.id)
  const summary = useQuery({
    queryKey: ['customer-orders', company, 'position', filters, orderIds],
    queryFn: ({ signal }) => orderPosition(filters, orderIds, signal),
    enabled: query.isSuccess,
    refetchOnMount: true,
    staleTime: 15000,
    refetchInterval: 30000,
  })
  const data = summary.data
  return (
    <div className="page-stack v2-orders">
      {summary.isError && (
        <Button variant="secondary" onClick={() => void summary.refetch()}>
          Refresh order totals
        </Button>
      )}
      <div className="v2-metrics">
        <section>
          Active orders
          <strong>
            {data?.active ?? '—'}
          </strong>
          <small>All periods · includes orders on hold</small>
        </section>
        <section>
          Outstanding invoices
          <strong>{data ? money(data.outstanding) : '—'}</strong>
          <small>All unpaid invoice balances</small>
        </section>
        <section>
          Customer advances
          <strong>{data ? money(data.advances) : '—'}</strong>
          <small>Cleared and unallocated</small>
        </section>
        <section>
          Pending cheques
          <strong>
            {data ? money(data.pendingCheques) : '—'}
          </strong>
          <small>Excluded from cleared cash</small>
        </section>
      </div>
      <Tabs
        ariaLabel="Order fulfilment"
        value={stage}
        onChange={(value) => {
          setStage(value)
          setPage(1)
        }}
        items={Object.entries(stages).map(([value, label]) => ({
          value,
          label,
          count: data ? data.counts[value] ?? 0 : undefined,
        }))}
      />
      <div className="toolbar">
        <SearchBox
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(1)
          }}
          placeholder="Customer name or order number"
        />
        <select
          aria-label="Order period"
          value={filters.from_date ? 'year' : 'all'}
          onChange={event => {
            setAllYears(event.target.value === 'all')
            setPage(1)
          }}
        >
          <option value="all">All years</option>
          <option value="year">Fiscal year {year}</option>
        </select>
        <small>{query.data?.total ?? '—'} orders</small>
      </div>
      {query.isLoading ? (
        <LoadingState label="Loading customer orders…" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <>
          <div className="order-cards">
            {rows.map((order) => {
              const ordered = Number(order.ordered ?? 0),
                released = Number(order.delivered ?? 0)
              const pct = ordered ? Math.round((100 * released) / ordered) : 0
              const lines = order.customer_order_items ?? []
              const coverage = data?.coverage.filter((r) => r.order_no === order.order_no) ?? []
              const stock = (field: 'packed_cover' | 'packing_pending' | 'shortage') =>
                coverage.reduce((n, r) => n + Number(r[field]), 0)
              const invoices = data?.dues.filter((r) => r.order_id === order.id) ?? []
              const due = invoices.reduce((n, r) => n + Number(r.balance_due), 0)
              const paid = invoices.reduce((n, r) => n + Number(r.paid_amount), 0)
              const funds = data?.funds.filter((r) => r.order_id === order.id) ?? []
              const rejected = order.stage === 'rejected'
              const payment = rejected
                ? 'No delivery'
                : !data
                  ? 'Checking payments'
                  : funds.some((f) => f.state === 'pending')
                    ? 'Cheque pending'
                    : funds.some((f) => Number(f.remaining) > 0)
                      ? 'Advance received'
                      : due > 0 && paid > 0
                        ? 'Partially paid'
                        : invoices.length && due === 0
                          ? order.stage === 'completed'
                            ? 'Fully paid'
                            : 'Invoices settled'
                          : 'Unpaid'
              return (
                <article key={order.id} className="order-card" data-stage={order.stage}>
                  <header>
                    <div>
                      <button className="order-link" onClick={() => onOpen(order)}>
                        #{order.order_no}
                      </button>
                      <h3>{order.customer_name}</h3>
                      <small>{shortDate(order.order_date ?? order.created_at)}</small>
                    </div>
                    <span className="order-stage">
                      {order.stage ? stages[order.stage] : titleCase(order.status)}
                    </span>
                  </header>
                  <div>
                    <div className="order-progress">
                      <b>
                        {quantity(released)} of {quantity(ordered)} units delivered
                      </b>
                      <span>{pct}%</span>
                    </div>
                    <progress aria-label="Delivered units" value={released} max={ordered || 1} />
                    <small>
                      {ordered === released
                        ? 'All units delivered'
                        : quantity(ordered - released) + ' units ' + (rejected ? 'rejected' : 'remaining')}
                    </small>
                  </div>
                  <div className="order-lines">
                    {lines.slice(0, 3).map((line) => {
                      const done =
                        coverage.find((r) => r.item_id === line.item_id)?.fulfilled ??
                        (released === ordered
                          ? line.quantity
                          : !released
                            ? 0
                            : lines.length === 1
                              ? released
                              : null)
                      return (
                        <div key={line.id}>
                          <span>{line.product_name}</span>
                          <b>
                            {done == null ? '—' : quantity(done)} / {quantity(line.quantity)}
                          </b>
                        </div>
                      )
                    })}
                    {lines.length > 3 && <small>+{lines.length - 3} more products</small>}
                  </div>
                  {coverage.length > 0 && !rejected && order.stage !== 'waiting' && (
                    <div className="order-stock">
                      <span>{quantity(stock('packed_cover'))} ready</span>
                      <span>{quantity(stock('packing_pending'))} to pack</span>
                      {stock('shortage') > 0 && <span>{quantity(stock('shortage'))} shortage</span>}
                    </div>
                  )}
                  {order.stage === 'waiting' && <small>On hold · delivery paused</small>}
                  <div className="order-money">
                    <div>
                      <small>{rejected ? 'Original order value' : 'Order value'}</small>
                      <b>{money(order.total_amount)}</b>
                    </div>
                    <div>
                      <small>Invoice outstanding</small>
                      <b style={{ color: due ? '#bc3742' : '#128261' }}>{data ? money(due) : '—'}</b>
                    </div>
                  </div>
                  <footer>
                    <span className="payment-state" data-payment={payment}>
                      {payment}
                    </span>
                    <Button size="small" onClick={() => onOpen(order)}>
                      View order →
                    </Button>
                    <ActionMenu>
                      {canWrite && ['confirmed', 'in_progress', 'ready'].includes(order.status) && (
                        <Button
                          size="small"
                          variant="ghost"
                          icon={ShoppingCart}
                          onClick={() => onOpen(order, 'Deliver & invoice')}
                        >
                          Sell available stock
                        </Button>
                      )}
                      <Button
                        size="small"
                        variant="ghost"
                        icon={ReceiptText}
                        onClick={() => onOpen(order, 'Invoices & payments')}
                      >
                        Invoices & payments
                      </Button>
                      <Button
                        size="small"
                        variant="ghost"
                        icon={Printer}
                        loading={printingOrderId === order.id}
                        disabled={Boolean(printingOrderId)}
                        onClick={() => onPrint(order)}
                      >
                        Print shipping PDF
                      </Button>
                    </ActionMenu>
                  </footer>
                </article>
              )
            })}
          </div>
          <Pagination
            page={query.data?.page ?? page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={setPage}
          />
        </>
      ) : (
        <div className="order-empty">
          <b>No orders found</b>
          <span>
            {search || stage !== 'all'
              ? 'Try a different search or status.'
              : canWrite
                ? 'Create a customer order to see product availability, deliveries and payments here.'
                : 'No customer orders match this period.'}
          </span>
          {canWrite && !search && stage === 'all' && <NewOrder company={company} />}
        </div>
      )}
    </div>
  )
}

function CustomerOrderPage({
  canVerify,
  initial,
  company,
  invoice,
  payment,
  canWrite,
  order,
  mutation,
  printing,
  onPrint,
  onClose,
}: {
  initial: ProfileSection
  company: string
  invoice: (id: string) => void
  payment: (sale: Sale) => void
  canVerify: boolean
  canWrite: boolean
  order: CustomerOrder
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, StatusUpdate>>
  printing: boolean
  onPrint: (order: CustomerOrder) => void
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [change, setChange] = useState<CustomerOrderStatus>()
  const current = order
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [order.id])
  const status = change ?? current.status
  const lines = current.customer_order_items ?? []
  const needsReason = status === 'waiting' || status === 'cancelled'
  const update = (next: CustomerOrderStatus) =>
    mutation.mutate(
      { order: current, status: next, ...(next === 'waiting' || next === 'cancelled' ? { reason } : {}) },
      {
        onSuccess: () => {
          setChange(undefined)
          setReason('')
          setEditing(false)
          setConfirming(false)
        },
      },
    )
  const details = (
    <div className="order-flow">
      <div className="order-review__summary">
        <section>
          <span>Contact</span>
          <strong>{order.customer_phone}</strong>
          <small>{order.customer_email || 'No email provided'}</small>
        </section>
        <section>
          <span>Delivery address</span>
          <strong>{order.customer_address || 'Not provided'}</strong>
          <small>{order.notes || 'No order notes'}</small>
        </section>
        <section>
          <span>Order value</span>
          <strong>{money(order.total_amount)}</strong>
          <small>{order.payment_terms}</small>
        </section>
      </div>
      <TableWrap>
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Category</th>
              <th className="numeric">Quantity</th>
              <th className="numeric">Unit price</th>
              <th className="numeric">Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => (
              <tr key={line.id}>
                <td>
                  <div className="order-product-cell">
                    {line.product_image_url ? <img src={line.product_image_url} alt="" /> : null}
                    <span>
                      <strong>{line.product_name}</strong>
                      <small>{line.product_description || 'No description'}</small>
                    </span>
                  </div>
                </td>
                <td>{line.product_category}</td>
                <td className="numeric">{quantity(line.quantity)}</td>
                <td className="numeric">{money(line.unit_price)}</td>
                <td className="numeric">
                  <strong>{money(line.line_total)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <div className="form-total">
        <span>Order total</span>
        <strong>{money(order.total_amount)}</strong>
      </div>
      <small>
        {[
          order.order_date && shortDate(order.order_date),
          order.customer_po && 'PO ' + order.customer_po,
          order.payment_terms,
        ]
          .filter(Boolean)
          .join(' · ')}
      </small>
    </div>
  )
  return (
    <article className="order-profile page-stack">
      <header className="order-page-head">
        <div>
          <Button variant="ghost" onClick={onClose} disabled={mutation.isPending || printing}>
            ← Back to sales
          </Button>
          <h1 tabIndex={-1} ref={heading}>
            Order Profile · #{order.order_no}
          </h1>
          <p>
            {order.customer_name} · {shortDate(order.order_date ?? order.created_at)} ·{' '}
            {titleCase(order.source)}
          </p>
        </div>
        <div className="row-actions">
          <Badge tone={orderStatusTone(current.status)}>{titleCase(current.status)}</Badge>
          {canWrite && (
            <Button variant="secondary" onClick={() => setEditing(true)}>
              Update status
            </Button>
          )}
        </div>
      </header>
      {editing && (
        <Dialog
          open
          title="Update order status"
          description={order.customer_name}
          closeDisabled={mutation.isPending}
          onClose={() => setEditing(false)}
          summary={
            <Review
              label="New status"
              value={titleCase(status)}
              rows={[
                ['Order', order.order_no],
                ['Current status', titleCase(current.status)],
                ['Order value', money(order.total_amount)],
              ]}
              warning={
                needsReason ? 'Provide a reason. Deliveries will be blocked for this order.' : undefined
              }
            />
          }
          footer={
            <>
              <Button variant="secondary" disabled={mutation.isPending} onClick={() => setEditing(false)}>
                Cancel
              </Button>
              <Button
                loading={mutation.isPending}
                disabled={status === current.status || (needsReason && !reason.trim())}
                onClick={() => update(status)}
              >
                Update status
              </Button>
            </>
          }
        >
          <div className="form-stack">
            <Field label="Order status">
              <Select
                disabled={mutation.isPending}
                value={status}
                onChange={(e) => setChange(e.target.value as CustomerOrderStatus)}
              >
                {customerOrderStatuses.map((v) => (
                  <option key={v} value={v}>
                    {v === 'cancelled' ? 'Reject' : v === 'waiting' ? 'Waiting / On hold' : titleCase(v)}
                  </option>
                ))}
              </Select>
            </Field>
            {needsReason && (
              <Field label="Status reason" required>
                <Input
                  maxLength={500}
                  value={reason}
                  placeholder="Reason for hold or rejection"
                  onChange={(e) => setReason(e.target.value)}
                />
              </Field>
            )}
          </div>
        </Dialog>
      )}
      <ConfirmDialog
        open={confirming}
        title="Confirm order?"
        message={`Confirm #${order.order_no} for ${order.customer_name} · ${money(order.total_amount)}`}
        busy={mutation.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => update('confirmed')}
      />
      <OrderProfile
        canVerify={canVerify}
        company={company}
        order={current}
        initial={initial}
        details={details}
        printing={printing}
        print={() => onPrint(current)}
        confirm={() => setConfirming(true)}
        busy={mutation.isPending}
        invoice={invoice}
        payment={payment}
        canWrite={canWrite}
      />
    </article>
  )
}

function QuotationList({
  canWrite,
  query,
  page,
  setPage,
  search,
  setSearch,
  editingId,
  onAdd,
  onPreview,
  onEdit,
  onCancel,
}: {
  canWrite: boolean
  query: ReturnType<typeof useQuery<Page<Quotation>>>
  page: number
  setPage: (page: number) => void
  search: string
  setSearch: (value: string) => void
  editingId: string | undefined
  onAdd: () => void
  onPreview: (quotation: Quotation) => void
  onEdit: (quotation: Quotation) => void
  onCancel: (quotation: Quotation) => void
}) {
  const rows = query.data?.items ?? []
  return (
    <Card>
      <SectionTitle
        title="Posted quotations"
        description="Build reusable product quotations without reducing stock or posting accounting entries."
      />
      <div className="toolbar">
        <SearchBox
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(1)
          }}
          placeholder="Search quotation number"
        />
      </div>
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
                  <th>Date / quotation</th>
                  <th>Customer</th>
                  <th>Valid until</th>
                  <th className="numeric">Items</th>
                  <th className="numeric">Total</th>
                  <th>Status</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((quotation) => (
                  <tr key={quotation.id}>
                    <td>
                      <strong className="mono">{quotation.quotation_no}</strong>
                      <span className="table-subtext">
                        {shortDate(quotation.quotation_date)} · {quotation.reference_no}
                      </span>
                    </td>
                    <td>
                      <strong>{quotation.customer_name}</strong>
                      <span className="table-subtext">
                        {quotation.customer_phone || quotation.customer_email || 'No contact details'}
                      </span>
                    </td>
                    <td>{shortDate(quotation.valid_until)}</td>
                    <td className="numeric">{quotation.quotation_items?.length ?? 0}</td>
                    <td className="numeric">
                      <strong>{money(quotation.total_amount)}</strong>
                    </td>
                    <td>
                      <Badge
                        tone={
                          quotation.status === 'accepted'
                            ? 'success'
                            : quotation.status === 'rejected' ||
                                quotation.status === 'cancelled' ||
                                quotation.status === 'expired'
                              ? 'danger'
                              : quotation.status === 'sent'
                                ? 'warning'
                                : 'neutral'
                        }
                      >
                        {titleCase(quotation.status)}
                      </Badge>
                    </td>
                    <td>
                      <ActionMenu>
                        <Button
                          size="small"
                          variant="ghost"
                          icon={FileText}
                          onClick={() => onPreview(quotation)}
                        >
                          PDF
                        </Button>
                        {canWrite && (
                          <>
                            <Button
                              size="small"
                              variant="ghost"
                              icon={Pencil}
                              loading={editingId === quotation.id}
                              disabled={
                                quotation.status === 'cancelled' ||
                                Boolean(editingId && editingId !== quotation.id)
                              }
                              onClick={() => onEdit(quotation)}
                            >
                              Edit
                            </Button>
                            <Button
                              size="small"
                              variant="ghost"
                              icon={RotateCcw}
                              disabled={quotation.status === 'cancelled'}
                              onClick={() => onCancel(quotation)}
                            >
                              Cancel
                            </Button>
                          </>
                        )}
                      </ActionMenu>
                    </td>
                  </tr>
                ))}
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
          message="No quotations match the selected period and search."
          action={
            canWrite && (
              <Button icon={Plus} onClick={onAdd}>
                Create first quotation
              </Button>
            )
          }
        />
      )}
    </Card>
  )
}

function QuotationDialog({
  open,
  record,
  mutation,
  onClose,
}: {
  open: boolean
  record: Quotation | null
  mutation: ReturnType<typeof useMutation<MutationReceipt, Error, { id?: string; body: QuotationValues }>>
  onClose: () => void
}) {
  const [selectedItems, setSelectedItems] = useState<Record<string, InventoryPosition>>({})
  const picked = useRef(false)
  useEffect(() => {
    picked.current = false
  }, [open, record?.id])
  const form = useForm<QuotationValues>({
    resolver: zodResolver(quotationSchema),
    values: {
      quotation_no: record?.quotation_no ?? '',
      quotation_date: record?.quotation_date ?? localIsoDate(),
      valid_until: record?.valid_until ?? dateAfter(14),
      customer_name: record?.customer_name ?? '',
      customer_phone: record?.customer_phone ?? '',
      customer_email: record?.customer_email ?? '',
      customer_address: record?.customer_address ?? '',
      payment_method: paymentMethods.includes(record?.payment_method as (typeof paymentMethods)[number])
        ? (record?.payment_method as (typeof paymentMethods)[number])
        : 'accounts_receivable',
      status: record && record.status !== 'cancelled' ? record.status : 'draft',
      terms:
        record?.terms ??
        'Prices are valid until the date shown. Delivery timing and payment terms are subject to confirmation.',
      notes: record?.notes ?? '',
      items: (record?.quotation_items ?? [])
        .map((line) => ({
          manual: !line.item_id,
          item_id: line.item_id ?? '',
          product_name: line.product_name,
          product_type: line.product_type ?? '',
          quantity: numberValue(line.quantity),
          unit_price: numberValue(line.unit_price),
          discount: numberValue(line.discount),
        }))
        .concat(
          record
            ? []
            : [
                {
                  manual: false,
                  item_id: '',
                  product_name: '',
                  product_type: '',
                  quantity: 1,
                  unit_price: 0,
                  discount: 0,
                },
              ],
        ),
    },
  })
  const fields = useFieldArray({ control: form.control, name: 'items' })
  const items = form.watch('items')
  const total = items.reduce(
    (sum, line) =>
      sum + numberValue(line.quantity) * numberValue(line.unit_price) - numberValue(line.discount),
    0,
  )
  const submit = form.handleSubmit((body) =>
    mutation.mutate({
      ...(record ? { id: record.id } : {}),
      body: {
        ...body,
        quotation_no: record?.quotation_no,
        items: body.items.map((line) =>
          line.manual ? { ...line, item_id: undefined } : { ...line, product_name: '', product_type: '' },
        ),
      },
    }),
  )

  useEffect(() => setSelectedItems({}), [open, record?.id])

  return (
    <Dialog
      summary={
        <Review
          label="Quotation total"
          value={money(total)}
          rows={[
            ['Product lines', items.length],
            ['Discounts', money(items.reduce((n, i) => n + numberValue(i.discount), 0))],
            ['Stock impact', 'No stock posted'],
          ]}
          warning={
            items.some((i) => (i.manual ? !i.product_name : !i.item_id))
              ? 'Complete the product selection for each line.'
              : undefined
          }
        />
      }
      open={open}
      title={record ? 'Edit quotation' : 'New quotation'}
      description="Select a produced item or enter a manual item. Prices, discounts, and totals recalculate immediately."
      size="wide"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button icon={FileText} loading={mutation.isPending} onClick={() => void submit()}>
            Save quotation
          </Button>
        </>
      }
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <div className="form-grid form-grid--three">
          <Field label="Quotation No." hint="Generated automatically when saved.">
            <Input
              value={record?.quotation_no ?? 'Assigned when saved'}
              readOnly
              aria-label="Quotation No."
            />
          </Field>
          <Field label="Quotation date" required error={form.formState.errors.quotation_date?.message}>
            <Input type="date" {...form.register('quotation_date')} />
          </Field>
          <Field label="Valid until" required error={form.formState.errors.valid_until?.message}>
            <Input type="date" {...form.register('valid_until')} />
          </Field>
          <Field label="Customer name" required error={form.formState.errors.customer_name?.message}>
            <CustomerInput
              name="customer_name"
              value={form.watch('customer_name')}
              change={(name, customer) => {
                form.setValue('customer_name', name, { shouldValidate: true })
                if (customer || picked.current) {
                  form.setValue('customer_phone', customer?.phone ?? '')
                  form.setValue('customer_email', customer?.email ?? '')
                  form.setValue('customer_address', customer?.address ?? '')
                }
                picked.current = !!customer
              }}
            />
          </Field>
          <Field label="Customer phone">
            <Input type="tel" {...form.register('customer_phone')} />
          </Field>
          <Field label="Customer email" error={form.formState.errors.customer_email?.message}>
            <Input type="email" {...form.register('customer_email')} />
          </Field>
          <Field label="Customer address" className="field--span-2">
            <Textarea rows={2} {...form.register('customer_address')} />
          </Field>
          <Field label="Payment method" required>
            <Select {...form.register('payment_method')}>
              {paymentMethods.map((method) => (
                <option value={method} key={method}>
                  {titleCase(method)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select {...form.register('status')}>
              <option value="draft">Draft</option>
              <option value="sent">Sent</option>
              <option value="accepted">Accepted</option>
              <option value="rejected">Rejected</option>
              <option value="expired">Expired</option>
            </Select>
          </Field>
        </div>
        <SectionTitle
          title="Quotation items"
          description="Choose products received from production or enter details manually. Saved selling prices are auto-filled and remain editable."
          actions={
            <Button
              type="button"
              size="small"
              variant="secondary"
              icon={Plus}
              onClick={() =>
                fields.append({
                  manual: false,
                  item_id: '',
                  product_name: '',
                  product_type: '',
                  quantity: 1,
                  unit_price: 0,
                  discount: 0,
                })
              }
            >
              Add line
            </Button>
          }
        />
        <div className="line-card-list">
          {fields.fields.map((field, index) => {
            const line = items[index]
            const selected = line?.item_id ? selectedItems[field.id] : undefined
            const savedLine = line?.item_id ? record?.quotation_items.find(item => item.item_id === line.item_id) : undefined
            const lineTotal =
              numberValue(line?.quantity) * numberValue(line?.unit_price) - numberValue(line?.discount)
            return (
              <Card className="line-card line-card--quotation" key={field.id}>
                <Field label="Product source" required>
                  <Select
                    value={line?.manual ? 'manual' : 'catalog'}
                    onChange={(event) => {
                      const manual = event.target.value === 'manual'
                      form.setValue(`items.${index}.manual`, manual, { shouldValidate: true })
                      form.setValue(`items.${index}.item_id`, '', { shouldValidate: true })
                      const name = selected?.item_name ?? savedLine?.product_name ?? ''
                      const type = selected?.product_type ?? savedLine?.product_type ?? ''
                      form.setValue(`items.${index}.product_name`, manual ? name : '', { shouldValidate: true })
                      form.setValue(`items.${index}.product_type`, manual ? type : '', { shouldValidate: true })
                      if (!manual) {
                        form.setValue(`items.${index}.unit_price`, 0, { shouldValidate: true })
                        form.setValue(`items.${index}.discount`, 0, { shouldValidate: true })
                      }
                    }}
                  >
                    <option value="catalog">Select produced product</option>
                    <option value="manual">Enter details manually</option>
                  </Select>
                </Field>
                {!line?.manual ? (
                  <RemoteSelect<InventoryPosition>
                    label={`Product ${index + 1}`}
                    searchPlaceholder="Search by name, SKU or type"
                    endpoint="/inventory/finished"
                    queryKey="quotation-product-position"
                    query={{ produced_only: true }}
                    value={line?.item_id ?? ''}
                    onChange={(value) =>
                      form.setValue(`items.${index}.item_id`, value, { shouldValidate: true })
                    }
                    onSelectItem={(item) => {
                      setSelectedItems((current) => {
                        const next = { ...current }
                        if (item) next[field.id] = item
                        else delete next[field.id]
                        return next
                      })
                      if (!numberValue(line?.quantity)) form.setValue(`items.${index}.quantity`, 1, { shouldValidate: true })
                      form.setValue(`items.${index}.unit_price`, item ? suggestedUnitPrice(item) : 0, {
                        shouldValidate: true,
                      })
                      form.setValue(`items.${index}.discount`, 0, { shouldValidate: true })
                    }}
                    optionValue={(item) => item.item_id}
                    optionLabel={(item) =>
                      `${item.item_name} · ${item.sku || 'No SKU'} · ${item.product_type || 'No type'} · ${money(item.selling_price)} · ${quantity(item.quantity_on_hand)} available`
                    }
                    required
                    error={form.formState.errors.items?.[index]?.item_id?.message}
                    selectedLabel={
                      savedLine?.item_id
                        ? `${savedLine.product_name} · ${savedLine.product_type || 'No type'}`
                        : undefined
                    }
                  />
                ) : (
                  <div className="quotation-manual-fields">
                    <Field
                      label="Product name"
                      required
                      error={form.formState.errors.items?.[index]?.product_name?.message}
                    >
                      <Input
                        {...form.register(`items.${index}.product_name`)}
                        placeholder="Enter product details"
                      />
                    </Field>
                    <Field label="Product type">
                      <Input
                        {...form.register(`items.${index}.product_type`)}
                        placeholder="Optional category or type"
                      />
                    </Field>
                  </div>
                )}
                <div className="calculated-field calculated-field--stock">
                  <span>Product details</span>
                  <strong>
                    {line?.manual
                      ? line.product_type || 'Manual item'
                      : selected?.product_type || savedLine?.product_type || 'Select product'}
                  </strong>
                  <small>
                    {line?.manual
                      ? line.product_name || 'Enter the product name and price'
                      : selected
                        ? `${selected.sku || 'No SKU'} · ${quantity(selected.quantity_on_hand)} ${selected.unit} available · saved price ${money(selected.selling_price)}`
                        : savedLine
                          ? savedLine.item?.sku || 'Saved quotation product'
                          : 'Loaded from production stock'}
                  </small>
                </div>
                <Field
                  label="Quantity"
                  required
                  error={form.formState.errors.items?.[index]?.quantity?.message}
                >
                  <Input
                    type="number"
                    min="0.000001"
                    step="0.000001"
                    {...form.register(`items.${index}.quantity`)}
                  />
                </Field>
                <Field
                  label="Unit price"
                  required
                  error={form.formState.errors.items?.[index]?.unit_price?.message}
                >
                  <Input
                    type="number"
                    min="0.01"
                    step="0.01"
                    {...form.register(`items.${index}.unit_price`)}
                  />
                </Field>
                <Field label="Discount" error={form.formState.errors.items?.[index]?.discount?.message}>
                  <Input type="number" min="0" step="0.01" {...form.register(`items.${index}.discount`)} />
                </Field>
                <div className="calculated-field">
                  <span>Line total</span>
                  <strong>{money(lineTotal)}</strong>
                </div>
                <button
                  type="button"
                  className="icon-button icon-button--danger"
                  disabled={fields.fields.length <= 1}
                  onClick={() => fields.remove(index)}
                  aria-label={`Remove quotation line ${index + 1}`}
                >
                  <Trash2 size={17} />
                </button>
              </Card>
            )
          })}
        </div>
        <div className="form-grid form-grid--two">
          <Field label="Terms & conditions">
            <Textarea rows={3} {...form.register('terms')} />
          </Field>
          <Field label="Notes">
            <Textarea rows={3} {...form.register('notes')} />
          </Field>
        </div>
        <div className="form-total">
          <span>Quotation total</span>
          <strong>{money(total)}</strong>
        </div>
      </form>
    </Dialog>
  )
}

function QuotationActionsDialog({
  quotationId,
  onClose,
}: {
  quotationId: string | null
  onClose: () => void
}) {
  const { me } = useAppContext()
  const toast = useToast()
  const [busy, setBusy] = useState<'download' | 'share' | 'print' | null>(null)
  const query = useQuery({
    queryKey: ['quotations', 'pdf', quotationId],
    queryFn: ({ signal }) => api.get<Quotation>(`/quotations/${quotationId}`, undefined, signal),
    enabled: Boolean(quotationId),
  })
  const companyQuery = useQuery({
    queryKey: ['company-profile', me.active_company_id],
    queryFn: ({ signal }) => api.get<CompanyProfile>('/company-profile', undefined, signal),
    enabled: Boolean(quotationId),
    staleTime: 60_000,
  })
  const quotation = query.data
  const phone = normalizeWhatsAppPhone(quotation?.customer_phone)
  const input = quotation && companyQuery.data ? { quotation, company: companyQuery.data } : null
  const download = async () => {
    if (!input) return
    setBusy('download')
    try {
      await downloadQuotationPdf(input)
      toast.success('Quotation PDF downloaded', 'The PDF is ready to print, email, or attach elsewhere.')
    } catch (error) {
      toast.error('PDF could not be generated', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const share = async () => {
    if (!input) return
    setBusy('share')
    try {
      const result = await shareQuotationPdf(input)
      if (result === 'downloaded') {
        if (phone)
          window.open(
            `https://wa.me/${phone}?text=${encodeURIComponent(quotationWhatsAppMessage(input.quotation))}`,
            '_blank',
            'noopener,noreferrer',
          )
        toast.success(
          'Quotation PDF downloaded',
          phone
            ? 'WhatsApp opened. Attach the downloaded PDF to the message.'
            : 'Attach the downloaded PDF in WhatsApp or email.',
        )
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      toast.error('PDF could not be shared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const print = async () => {
    if (!input) return
    setBusy('print')
    try {
      if (!(await printQuotationPdf(input)))
        toast.error('Print preview did not open', 'Allow pop-ups for this site and try again.')
    } catch (error) {
      toast.error('Quotation could not be prepared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  return (
    <Dialog
      summary={
        quotation && (
          <Review
            label="Quotation total"
            value={money(quotation.total_amount)}
            rows={[
              ['Customer', quotation.customer_name],
              ['Valid until', shortDate(quotation.valid_until)],
              ['Discount', money(quotation.discount_total)],
            ]}
          />
        )
      }
      open={Boolean(quotationId)}
      title={quotation ? `Quotation ${quotation.quotation_no}` : 'Saved quotation'}
      description="Review, print, download, or send the saved quotation as a PDF."
      size="large"
      onClose={onClose}
      closeDisabled={Boolean(busy)}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={Boolean(busy)}>
            Close
          </Button>
          <Button
            variant="secondary"
            icon={MessageCircle}
            loading={busy === 'share'}
            disabled={!input || Boolean(busy && busy !== 'share')}
            onClick={() => void share()}
          >
            WhatsApp
          </Button>
          <Button
            variant="secondary"
            icon={Printer}
            loading={busy === 'print'}
            disabled={!input || Boolean(busy && busy !== 'print')}
            onClick={() => void print()}
          >
            Print
          </Button>
          <Button
            icon={Download}
            loading={busy === 'download'}
            disabled={!input || Boolean(busy && busy !== 'download')}
            onClick={() => void download()}
          >
            Save PDF / Download
          </Button>
        </>
      }
    >
      {query.isLoading || companyQuery.isLoading ? (
        <LoadingState label="Preparing quotation…" />
      ) : query.isError || companyQuery.isError ? (
        <ErrorState
          error={query.error ?? companyQuery.error}
          onRetry={() => {
            void query.refetch()
            void companyQuery.refetch()
          }}
        />
      ) : quotation ? (
        <div className="invoice-preview">
          <div className="invoice-preview__header">
            <div>
              <span className="eyebrow">Quotation for</span>
              <h3>{quotation.customer_name}</h3>
              <p>{quotation.customer_phone || quotation.customer_email || 'No customer contact details'}</p>
              <p>{titleCase(quotation.payment_method || 'accounts_receivable')}</p>
            </div>
            <div>
              <strong className="mono">{quotation.quotation_no}</strong>
              <span>
                {shortDate(quotation.quotation_date)} · valid to {shortDate(quotation.valid_until)}
              </span>
              <Badge>{titleCase(quotation.status)}</Badge>
            </div>
          </div>
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Type</th>
                  <th className="numeric">Qty</th>
                  <th className="numeric">Unit price</th>
                  <th className="numeric">Discount</th>
                  <th className="numeric">Amount</th>
                </tr>
              </thead>
              <tbody>
                {quotation.quotation_items.map((line) => (
                  <tr key={line.id}>
                    <td>
                      <strong>{line.product_name}</strong>
                      <span className="table-subtext">{line.item?.sku || 'Manual item'}</span>
                    </td>
                    <td>{line.product_type || line.item?.product_type || 'Manual item'}</td>
                    <td className="numeric">{quantity(line.quantity, 3)}</td>
                    <td className="numeric">{money(line.unit_price)}</td>
                    <td className="numeric">{money(line.discount)}</td>
                    <td className="numeric">
                      <strong>{money(line.line_total)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <div className="invoice-preview__totals">
            <span>
              Discount <strong>{money(quotation.discount_total)}</strong>
            </span>
            <span>
              Total <strong>{money(quotation.total_amount)}</strong>
            </span>
          </div>
          {quotation.terms ? (
            <InlineNotice tone="info" title="Terms">
              {quotation.terms}
            </InlineNotice>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  )
}

function SalesTable({
  showCategory,
  onOrder,
  canWrite,
  query,
  page,
  setPage,
  editingSaleId,
  onInvoice,
  onEdit,
  onPayment,
  onReverse,
}: {
  canWrite: boolean
  query: ReturnType<typeof useQuery<Page<Sale>>>
  page: number
  setPage: (page: number) => void
  editingSaleId?: string | undefined
  showCategory: boolean
  onOrder: (sale: Sale) => void
  onInvoice: (sale: Sale) => void
  onEdit: (sale: Sale) => void
  onPayment: (sale: Sale) => void
  onReverse: (sale: Sale) => void
}) {
  const rows = query.data?.items ?? []
  if (query.isLoading) return <LoadingState />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  if (!rows.length) return <EmptyState message="No invoices match the selected period and search." />
  return (
    <>
      <TableWrap>
        <table>
          <thead>
            <tr>
              <th>Date / invoice</th>
              {showCategory && <th>Category</th>}
              <th>Customer</th>
              <th className="numeric">Lines</th>
              <th className="numeric">Total</th>
              <th className="numeric">Paid</th>
              <th className="numeric">Due</th>
              <th>Status</th>
              <th className="no-print">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((sale) => (
              <tr key={sale.id}>
                <td>
                  <strong className="mono">{sale.invoice_no}</strong>
                  <span className="table-subtext">
                    {shortDate(sale.sale_date)} · {sale.reference_no}
                  </span>
                  {sale.order_no && (
                    <Button variant="ghost" size="small" onClick={() => onOrder(sale)}>
                      Order #{sale.order_no}
                    </Button>
                  )}
                </td>
                {showCategory && (
                  <td>
                    <Badge tone="info">{invoiceCategory(sale)}</Badge>
                    <small className="table-subtext">
                      {saleLines(sale)[0]?.item?.bin?.detail || saleLines(sale)[0]?.item?.name}
                    </small>
                  </td>
                )}
                <td>
                  <strong>{sale.customer_name}</strong>
                  <span className="table-subtext">{sale.customer_phone || 'No phone'}</span>
                </td>
                <td className="numeric">{saleLines(sale).length}</td>
                <td className="numeric">{money(sale.total_amount)}</td>
                <td className="numeric">{money(sale.paid_amount)}</td>
                <td className="numeric">
                  <strong>{money(sale.balance_due)}</strong>
                </td>
                <td>
                  <div className="status-stack">
                    <Badge
                      tone={statusTone(
                        sale.status === 'reversed'
                          ? 'reversed'
                          : sale.document_status === 'completed'
                            ? 'posted'
                            : undefined,
                      )}
                    >
                      {titleCase(
                        sale.status === 'reversed' ? 'reversed' : (sale.document_status ?? 'issued'),
                      )}
                    </Badge>
                    {sale.status !== 'reversed' ? (
                      <Badge tone={statusTone(sale.payment_status)}>
                        {titleCase(sale.payment_status ?? 'unpaid')}
                      </Badge>
                    ) : null}
                  </div>
                </td>
                <td className="no-print">
                  <ActionMenu>
                    <Button size="small" variant="ghost" icon={ReceiptText} onClick={() => onInvoice(sale)}>
                      Invoice
                    </Button>
                    <Button
                      size="small"
                      variant="ghost"
                      icon={Banknote}
                      disabled={sale.status === 'reversed'}
                      onClick={() => onPayment(sale)}
                    >
                      Receipts
                    </Button>
                    {canWrite && (
                      <>
                        <Button
                          size="small"
                          variant="ghost"
                          icon={Pencil}
                          loading={editingSaleId === sale.id}
                          disabled={
                            !!sale.order_id ||
                            !!saleLines(sale)[0]?.item?.bin ||
                            sale.status === 'reversed' ||
                            Boolean(editingSaleId && editingSaleId !== sale.id)
                          }
                          onClick={() => onEdit(sale)}
                        >
                          Correct
                        </Button>
                        <Button
                          size="small"
                          variant="ghost"
                          icon={RotateCcw}
                          disabled={sale.status === 'reversed'}
                          onClick={() => onReverse(sale)}
                        >
                          Reverse
                        </Button>
                      </>
                    )}
                  </ActionMenu>
                </td>
              </tr>
            ))}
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
  )
}

function SaleDialog({
  open,
  record,
  mutation,
  onClose,
}: {
  open: boolean
  record: Sale | null
  mutation: ReturnType<
    typeof useMutation<MutationReceipt, Error, { id?: string | undefined; body: SaleValues }>
  >
  onClose: () => void
}) {
  const { me } = useAppContext()
  const stock = useMaster<{ id: string; ready: number; verified: boolean }>(
    me.active_company_id,
    '/order-products',
    open && !record,
  )
  const ready = new Map(stock.data?.map((p) => [p.id, p.verified ? numberValue(p.ready) : 0]))
  const sellable = (item: InventoryPosition) =>
    record ? numberValue(item.quantity_on_hand) : (ready.get(item.item_id) ?? 0)
  const [selectedItems, setSelectedItems] = useState<Record<string, InventoryPosition>>({})
  const picked = useRef(false)
  useEffect(() => {
    picked.current = false
  }, [open, record?.id])
  const form = useForm<SaleValues>({
    resolver: zodResolver(saleSchema),
    values: {
      invoice_no: record?.invoice_no ?? '',
      sale_date: record?.sale_date ?? localIsoDate(),
      customer_name: record?.customer_name ?? '',
      customer_phone: record?.customer_phone ?? '',
      payment_method: paymentMethods.includes(record?.payment_method as (typeof paymentMethods)[number])
        ? (record?.payment_method as (typeof paymentMethods)[number])
        : 'accounts_receivable',
      document_status: record?.document_status ?? 'issued',
      amount_paid: 0,
      items: (record ? saleLines(record) : [])
        .map((line) => ({
          item_id: line.item_id,
          quantity: numberValue(line.quantity),
          unit_price: numberValue(line.unit_price),
          discount: numberValue(line.discount),
        }))
        .concat(record ? [] : [{ item_id: '', quantity: 1, unit_price: 0, discount: 0 }]),
    },
  })
  const fields = useFieldArray({ control: form.control, name: 'items' })
  const items = form.watch('items')
  const total = items.reduce(
    (sum, line) =>
      sum + numberValue(line.quantity) * numberValue(line.unit_price) - numberValue(line.discount),
    0,
  )
  const requested = new Map<string, number>()
  for (const line of items)
    if (line.item_id)
      requested.set(line.item_id, (requested.get(line.item_id) ?? 0) + numberValue(line.quantity))
  const blocked =
    !record &&
    (stock.isError ||
      stock.isLoading ||
      [...requested].some(([id, n]) => Number(n.toFixed(6)) > (ready.get(id) ?? 0)))
  const credit = ['credit', 'accounts_receivable'].includes(form.watch('payment_method'))
  const submit = form.handleSubmit((body) => {
    if (!blocked) mutation.mutate({ id: record?.id, body: { ...body, invoice_no: record?.invoice_no } })
  })

  useEffect(() => {
    setSelectedItems({})
  }, [open, record?.id])

  return (
    <Dialog
      summary={
        <Review
          label="Invoice total"
          value={money(total)}
          rows={[
            ['Product lines', items.length],
            ['Discounts', money(items.reduce((n, i) => n + numberValue(i.discount), 0))],
            ['Payment', titleCase(form.watch('payment_method'))],
            ['Paid now', money(form.watch('amount_paid'))],
            ['Balance due', money(total - numberValue(form.watch('amount_paid')))],
          ]}
          warning={blocked ? 'Check packed stock before submitting.' : undefined}
        >
          {Array.from(requested, ([id, n]) => {
            const index = items.findIndex((i) => i.item_id === id)
            const available =
              (ready.get(id) ?? 0) +
              (record
                ? saleLines(record)
                    .filter((i) => i.item_id === id)
                    .reduce((sum, i) => sum + numberValue(i.quantity), 0)
                : 0)
            return (
              <section className="review-card" key={id}>
                <strong>
                  {selectedItems[fields.fields[index]?.id ?? '']?.item_name ?? 'Product ' + (index + 1)}
                </strong>
                <div>
                  Requested <b>{quantity(n)}</b>
                </div>
                {!record && stock.isSuccess && (
                  <>
                    <div>
                      Remaining <b>{quantity(available - n)}</b>
                    </div>
                    <SummaryProgress label="Stock used" max={available} value={n} />
                  </>
                )}
              </section>
            )
          })}
        </Review>
      }
      open={open}
      title={record ? 'Correct invoice' : 'Direct sale · No order'}
      description="Availability, weighted COGS, and all journal lines are recalculated by the server."
      size="wide"
      onClose={onClose}
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button
            icon={ShoppingCart}
            disabled={blocked}
            loading={mutation.isPending}
            onClick={() => void submit()}
          >
            Save invoice
          </Button>
        </>
      }
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <div className="form-grid form-grid--three">
          <Field
            label="Invoice number"
            hint="Generated by month when saved; the sequence resets each new month."
          >
            <Input value={record?.invoice_no ?? 'Assigned when saved'} readOnly aria-label="Invoice number" />
          </Field>
          <Field label="Sale date" required error={form.formState.errors.sale_date?.message}>
            <Input type="date" {...form.register('sale_date')} />
          </Field>
          <Field label="Customer name" required error={form.formState.errors.customer_name?.message}>
            <CustomerInput
              name="customer_name"
              value={form.watch('customer_name')}
              change={(name, customer) => {
                form.setValue('customer_name', name, { shouldValidate: true })
                if (customer || picked.current) {
                  form.setValue('customer_phone', customer?.phone ?? '')
                }
                picked.current = !!customer
              }}
            />
          </Field>
          <Field label="Customer phone" error={form.formState.errors.customer_phone?.message}>
            <Input type="tel" {...form.register('customer_phone')} />
          </Field>
          <Field label="Invoice status" required>
            <Select {...form.register('document_status')}>
              <option value="issued">Issued</option>
              <option value="delivered">Delivered</option>
              <option value="completed">Completed</option>
            </Select>
          </Field>
          <Field label="Initial payment method" required>
            <Select
              {...form.register('payment_method', {
                onChange: (e: React.ChangeEvent<HTMLSelectElement>) => {
                  if (['credit', 'accounts_receivable'].includes(e.target.value))
                    form.setValue('amount_paid', 0, { shouldValidate: true })
                },
              })}
            >
              {paymentMethods
                .filter((m) => m !== 'cheque')
                .map((method) => (
                  <option value={method} key={method}>
                    {titleCase(method)}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Initial amount paid" error={form.formState.errors.amount_paid?.message}>
            <Input type="number" min="0" step="0.01" readOnly={credit} {...form.register('amount_paid')} />
          </Field>
        </div>
        <SectionTitle
          title="Invoice items"
          description="Selecting a produced finished item loads its Add Product selling price. Unit price stays editable; quantity and discount update the line total instantly."
          actions={
            <Button
              type="button"
              size="small"
              variant="secondary"
              icon={Plus}
              onClick={() => fields.append({ item_id: '', quantity: 1, unit_price: 0, discount: 0 })}
            >
              Add line
            </Button>
          }
        />
        <div className="line-card-list">
          {fields.fields.map((field, index) => {
            const line = items[index]
            const selectedItem = selectedItems[field.id]
            const originalLine = record
              ? saleLines(record).find((item) => item.item_id === line?.item_id)
              : undefined
            const available = selectedItem
              ? sellable(selectedItem) + numberValue(originalLine?.quantity)
              : null
            const lineTotal =
              numberValue(line?.quantity) * numberValue(line?.unit_price) - numberValue(line?.discount)
            return (
              <Card className="line-card line-card--sale" key={field.id}>
                <RemoteSelect<InventoryPosition>
                  label={`Item ${index + 1}`}
                  searchPlaceholder="Search by name, SKU or type"
                  endpoint="/inventory/finished"
                  queryKey="sale-finished-item-position"
                  query={{ produced_only: true, available_only: true }}
                  value={line?.item_id ?? ''}
                  onChange={(value) =>
                    form.setValue(`items.${index}.item_id`, value, { shouldValidate: true })
                  }
                  onSelectItem={(item) => {
                    setSelectedItems((current) => {
                      if (!item) {
                        const next = { ...current }
                        delete next[field.id]
                        return next
                      }
                      return { ...current, [field.id]: item }
                    })
                    if (!numberValue(line?.quantity)) form.setValue(`items.${index}.quantity`, 1, { shouldValidate: true })
                    form.setValue(`items.${index}.unit_price`, item ? suggestedUnitPrice(item) : 0, {
                      shouldValidate: true,
                    })
                    form.setValue(`items.${index}.discount`, 0, { shouldValidate: true })
                  }}
                  optionValue={(item) => item.item_id}
                  optionLabel={(item) =>
                    `${item.item_name} · ${item.sku || 'No SKU'} · ${money(item.selling_price)} · ${quantity(sellable(item), 6)} ${item.unit} available`
                  }
                  required
                  error={form.formState.errors.items?.[index]?.item_id?.message}
                  selectedLabel={
                    originalLine
                      ? `${saleLineName(originalLine)} · current invoice item`
                      : undefined
                  }
                />
                <div className="calculated-field calculated-field--stock" aria-live="polite">
                  <span>Available stock</span>
                  <strong>
                    {available === null
                      ? 'Select item'
                      : `${quantity(available, 6)} ${selectedItem?.unit ?? ''}`}
                  </strong>
                  <small>
                    {selectedItem
                      ? `Saved price ${money(selectedItem.selling_price)} · weighted cost ${money(selectedItem.average_unit_cost)}`
                      : 'Loaded from live finished-goods stock'}
                  </small>
                </div>
                <Field
                  label="Quantity"
                  required
                  error={form.formState.errors.items?.[index]?.quantity?.message}
                >
                  <Input
                    type="number"
                    min="0.000001"
                    step="0.000001"
                    {...form.register(`items.${index}.quantity`)}
                  />
                </Field>
                <Field
                  label="Unit price"
                  required
                  hint="Auto-filled; you can change it."
                  error={form.formState.errors.items?.[index]?.unit_price?.message}
                >
                  <Input
                    type="number"
                    min="0.01"
                    step="0.01"
                    {...form.register(`items.${index}.unit_price`)}
                  />
                </Field>
                <Field label="Discount" error={form.formState.errors.items?.[index]?.discount?.message}>
                  <Input type="number" min="0" step="0.01" {...form.register(`items.${index}.discount`)} />
                </Field>
                <div className="calculated-field">
                  <span>Line total</span>
                  <strong>{money(lineTotal)}</strong>
                </div>
                <button
                  type="button"
                  className="icon-button icon-button--danger"
                  disabled={fields.fields.length <= 1}
                  onClick={() => fields.remove(index)}
                  aria-label={`Remove invoice line ${index + 1}`}
                >
                  <Trash2 size={17} />
                </button>
              </Card>
            )
          })}
        </div>
        {blocked && (
          <p role="alert">
            {stock.isLoading
              ? 'Checking packing…'
              : stock.isError
                ? 'Cannot check packing. Reopen to retry.'
                : 'Quantity exceeds verified packed stock after reservations. Check Packing or reduce quantity.'}
          </p>
        )}
        {!credit && total > 0 && (
          <Button
            variant="secondary"
            type="button"
            onClick={() => form.setValue('amount_paid', Number(total.toFixed(2)), { shouldValidate: true })}
          >
            Pay in full
          </Button>
        )}
        <div className="form-total">
          <span>Balance due</span>
          <strong>{money(total - numberValue(form.watch('amount_paid')))}</strong>
        </div>
        <div className="form-total">
          <span>Invoice total</span>
          <strong>{money(total)}</strong>
        </div>
      </form>
    </Dialog>
  )
}

type PaymentRow = {
  id: string
  reference_no: string
  sale_id: string | null
  order_id: string | null
  payment_date: string
  received_on: string
  amount: number
  method: string
  status: string
  state: string
  remaining: number
  sales?: { invoice_no: string; customer_name: string }
}
function PaymentRecords({
  company,
  year,
  receipts,
  invoice,
  order,
}: {
  company: string
  year: number
  receipts: boolean
  invoice: (id: string) => void
  order: (o: CustomerOrder) => void
}) {
  const [search, setSearch] = useState('')
  const searchTerm = useDebouncedSearch(search)
  const [page, setPage] = useState(1)
  const records = useQuery({
    queryKey: ['fulfilment', company, 'payment-history', year, receipts, page, searchTerm],
    queryFn: ({ signal }) =>
      api.list<PaymentRow>(
        receipts ? '/sales-receipts' : '/order-fund-summary',
        { page, page_size: 30, q: searchTerm, from_date: year + '-01-01', to_date: year + '-12-31' },
        signal,
      ),
  })
  const linked = useMutation({
    mutationFn: async (id: string) => {
      const result = await api.list<CustomerOrder>('/customer-orders', {
        stage: 'all',
        order_id: id,
        page: 1,
        page_size: 1,
      })
      const row = result.items.find((r) => r.id === id)
      if (!row) throw Error('Order unavailable for this company')
      return row
    },
    onSuccess: order,
  })
  return (
    <Card>
      <SectionTitle
        title={receipts ? 'Invoice receipts' : 'Customer advances & cheques'}
        description={
          receipts
            ? 'Includes reversed receipts and allocations.'
            : 'Pending cheques do not settle invoice balances.'
        }
      />
      <SearchBox
        placeholder="Search reference"
        value={search}
        onChange={(v) => {
          setSearch(v)
          setPage(1)
        }}
      />
      {linked.error && <ErrorState error={linked.error} />}
      {records.isError ? (
        <ErrorState error={records.error} />
      ) : !records.data ? (
        <LoadingState />
      ) : !records.data.items.length ? (
        <EmptyState message="No matching payment records." />
      ) : (
        <>
          <TableWrap layout="records">
            <table>
              <thead>
                <tr>
                  {[
                    'Reference',
                    'Date',
                    'Method',
                    'Status',
                    'Amount',
                    receipts ? 'Customer' : 'Advance left',
                    'Document',
                  ].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {records.data.items.map((r) => (
                  <tr key={r.id}>
                    <td>{r.reference_no}</td>
                    <td>{shortDate(r.payment_date ?? r.received_on)}</td>
                    <td>{titleCase(r.method)}</td>
                    <td>{titleCase(r.status ?? r.state)}</td>
                    <td>{money(r.amount)}</td>
                    <td>{receipts ? r.sales?.customer_name : money(r.remaining)}</td>
                    <td>
                      {r.sale_id ? (
                        <Button size="small" variant="secondary" onClick={() => invoice(r.sale_id!)}>
                          {r.sales?.invoice_no ?? 'Invoice'}
                        </Button>
                      ) : (
                        r.order_id && (
                          <Button size="small" onClick={() => linked.mutate(r.order_id!)}>
                            Order
                          </Button>
                        )
                      )}
                      {receipts && r.status === 'posted' && r.sales && (
                        <ReceiptDownload
                          receipt={r}
                          date={r.payment_date}
                          customer={r.sales.customer_name}
                          documentNo={r.sales.invoice_no}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <Pagination page={page} pages={records.data.pages} total={records.data.total} onChange={setPage} />
        </>
      )}
    </Card>
  )
}
