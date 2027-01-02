import { SearchSelect as Select } from './SearchSelect'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { Download, MessageCircle, PackagePlus, Plus, Printer, Save, Trash2, Wrench } from 'lucide-react'
import { ProductionSuggestion } from './ProductionSuggestion'
import { BrandLogo } from './BrandLogo'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'
import { z } from 'zod/v3'
import { useMaster } from '../lib/productionMaster'
import { api } from '../lib/api'
import { SuggestionInput, type Suggestion } from './SuggestionInput'
import {
  BULK_RM_TYPES,
  mergeFieldOptions,
  normalizeSuggestion,
  useSavedFieldOptions,
} from '../lib/fieldSuggestions'
import { localIsoDate, money, numberValue, quantity, shortDate, titleCase } from '../lib/format'
import {
  downloadRawMaterialPurchaseInvoicePdf,
  printRawMaterialPurchaseInvoice,
  rawMaterialPurchaseWhatsAppMessage,
  shareRawMaterialPurchaseInvoice,
} from '../lib/rawMaterialPurchaseInvoice'
import { normalizeWhatsAppPhone } from '../lib/salesInvoice'
import type { BulkRmRate, CompanyProfile, MutationReceipt, RawMaterialPurchase } from '../types/api'
import { Review, TransactionDialog as Dialog } from './TransactionDialog'
import { useToast } from './Toast'
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  InlineNotice,
  Input,
  LoadingState,
  TableWrap,
  Textarea,
} from './UI'

const rateSchema = z
  .object({
    id: z.string().optional(),
    material_type: z.string().trim().min(1, 'Bulk RM type is required.').max(160),
    rate_per_kg: z.coerce.number().positive('Rate per kg must be greater than zero.'),
    effective_from: z.string().min(1, 'Effective-from date is required.'),
    effective_to: z.string().optional(),
    status: z.enum(['active', 'inactive']),
    notes: z.string().trim().max(2000).optional(),
  })
  .refine((value) => !value.effective_to || value.effective_to >= value.effective_from, {
    message: 'Effective-to date cannot be before effective-from date.',
    path: ['effective_to'],
  })

const purchaseLineSchema = z.object({
  material_type: z.string().trim().min(1, 'Select a Bulk RM type.').max(160),
  priceSource: z.string(),
  fixedPrice: z.boolean(),
  quantity_kg: z.coerce
    .number()
    .positive('Quantity must be greater than zero.')
    .multipleOf(0.000001, 'Use at most six decimals.'),
  rate_per_kg: z.coerce
    .number()
    .positive('Rate must be greater than zero.')
    .multipleOf(0.000001, 'Use at most six decimals.'),
  total_cost: z.coerce
    .number()
    .positive('Total cost must be greater than zero.')
    .multipleOf(0.01, 'Use at most two decimals.'),
  notes: z.string().max(2000).optional(),
})

const purchaseSchema = z
  .object({
    id: z.string().optional(),
    reference_no: z.string().optional(),
    purchase_date: z.string().min(1, 'Purchase date is required.'),
    payment_method: z.enum(['cash', 'bank_transfer', 'cheque', 'credit']),
    supplier_name: z.string().max(160).optional(),
    supplier_phone: z.string().max(40).optional(),
    lorry_no: z.string().max(80).optional(),
    notes: z.string().max(2000).optional(),
    items: z.array(purchaseLineSchema).min(1, 'Add at least one raw material.').max(100),
  })
  .superRefine((value, context) => {
    const ids = value.items.map((item) => normalizeSuggestion(item.material_type))
    if (new Set(ids).size !== ids.length) {
      context.addIssue({
        code: 'custom',
        message: 'Each Bulk RM type may appear only once per consignment.',
        path: ['items'],
      })
    }
  })

type BulkRmRateValues = z.infer<typeof rateSchema>
export type BulkRmPurchaseValues = z.infer<typeof purchaseSchema>
export type BulkRmPurchaseMutationInput = { id?: string; body: Record<string, unknown> }

function rateIsEffective(rate: BulkRmRate, date: string) {
  return (
    rate.status === 'active' &&
    rate.effective_from <= date &&
    (!rate.effective_to || rate.effective_to >= date)
  )
}

// Match PostgreSQL numeric rounding at six decimals per kg and two per bill.
function scaled(value: number, places: number) {
  return Number.isFinite(value) && value > 0 && value < 1e16
    ? BigInt(value.toFixed(places).replace('.', ''))
    : 0n
}

function lineCost(kg: number, rate: number) {
  return Number((scaled(kg, 6) * scaled(rate, 6) + 5_000_000_000n) / 10_000_000_000n) / 100
}

function billRate(kg: number, total: number) {
  const weight = scaled(kg, 6)
  return weight ? Number((scaled(total, 2) * 10_000_000_000n + weight / 2n) / weight) / 1_000_000 : 0
}

function purchaseDefaults(record: RawMaterialPurchase | null): BulkRmPurchaseValues {
  const purchaseItems = record?.purchase_items
    ? [...record.purchase_items].sort(
        (left, right) =>
          (left.line_no ?? Number.MAX_SAFE_INTEGER) - (right.line_no ?? Number.MAX_SAFE_INTEGER),
      )
    : []
  const items = purchaseItems.length
    ? purchaseItems.map((line) => ({
        material_type: line.inventory_items?.name || line.material_name || line.item_name || '',
        priceSource: 'Saved on this invoice',
        fixedPrice: true,
        quantity_kg: numberValue(line.quantity_kg),
        rate_per_kg:
          numberValue(line.rate_per_kg) ||
          billRate(numberValue(line.quantity_kg), numberValue(line.total_cost)),
        total_cost: numberValue(line.total_cost),
        notes: line.notes ?? '',
      }))
    : [
        {
          material_type: '',
          priceSource: '',
          fixedPrice: false,
          quantity_kg: 0,
          rate_per_kg: 0,
          total_cost: 0,
          notes: '',
        },
      ]
  return {
    id: record?.id,
    reference_no: record?.reference_no ?? '',
    purchase_date: record?.purchase_date ?? localIsoDate(),
    payment_method: (record?.payment_method as BulkRmPurchaseValues['payment_method']) ?? 'credit',
    supplier_name: record?.supplier_name ?? '',
    supplier_phone: record?.supplier_phone ?? '',
    lorry_no: record?.lorry_no ?? '',
    notes: record?.notes ?? '',
    items,
  }
}

export function BulkRmRateDialog({
  open,
  record,
  onClose,
}: {
  open: boolean
  record: BulkRmRate | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const materialTypes = useSavedFieldOptions('bulk_rm_type', { enabled: open, presets: BULK_RM_TYPES })
  const form = useForm<BulkRmRateValues>({
    resolver: zodResolver(rateSchema),
    defaultValues: {
      id: record?.id,
      material_type: record?.material_type ?? '',
      ...(record ? { rate_per_kg: numberValue(record.rate_per_kg) } : {}),
      effective_from: record?.effective_from ?? localIsoDate(),
      effective_to: record?.effective_to ?? '',
      status: record?.status ?? 'active',
      notes: record?.notes ?? '',
    },
  })
  const mutation = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: Record<string, unknown> }) =>
      id
        ? api.patch<MutationReceipt, Record<string, unknown>>(`/bulk-rm-rates/${id}`, body)
        : api.post<MutationReceipt, Record<string, unknown>>('/bulk-rm-rates', body),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['master'] }),
        queryClient.invalidateQueries({ queryKey: ['bulk-rm-rates'] }),
        queryClient.invalidateQueries({ queryKey: ['field-suggestions'] }),
      ])
      toast.success('Bulk RM rate saved', 'The effective rate is ready for lorry and consignment purchases.')
      onClose()
    },
    onError: (error) =>
      toast.error(
        'Bulk RM rate not saved',
        error.message.includes('already covers')
          ? 'Another rate covers these dates. End it before the new start date, or enter the actual price directly on the purchase.'
          : error.message,
      ),
  })
  const submit = form.handleSubmit(({ id, ...values }) =>
    mutation.mutate({
      ...(id ? { id } : {}),
      body: { ...values, effective_to: values.effective_to || null, notes: values.notes || null },
    }),
  )
  return (
    <Dialog
      summary={
        <Review
          label={form.watch('material_type') || 'Material rate'}
          value={money(form.watch('rate_per_kg')) + '/kg'}
          rows={[
            ['From', form.watch('effective_from')],
            ['Until', form.watch('effective_to') || 'Open ended'],
            ['Status', form.watch('status')],
          ]}
        />
      }
      open={open}
      onClose={onClose}
      title={record ? 'Edit Bulk RM rate' : 'Add Bulk RM rate'}
      description="Optional fallback price for purchases without history. For a one-off lorry price, enter it on the purchase."
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button icon={Save} loading={mutation.isPending} onClick={() => void submit()}>
            Save rate
          </Button>
        </>
      }
    >
      <form className="form-grid form-grid--two" onSubmit={(event) => void submit(event)}>
        <ProductionSuggestion
          label="Bulk RM type"
          choices={materialTypes.options}
          removeOption={materialTypes.removeOption}
          value={form.watch('material_type')}
          maxLength={160}
          error={form.formState.errors.material_type?.message}
          change={(value) => form.setValue('material_type', value, { shouldValidate: true })}
        />
        <Field label="Rate per kg" required error={form.formState.errors.rate_per_kg?.message}>
          <Input type="number" min="0.000001" step="0.000001" {...form.register('rate_per_kg')} />
        </Field>
        <Field label="Effective from" required error={form.formState.errors.effective_from?.message}>
          <Input type="date" {...form.register('effective_from')} />
        </Field>
        <Field
          label="Effective to"
          error={form.formState.errors.effective_to?.message}
          hint="Leave blank for an open-ended rate."
        >
          <Input type="date" {...form.register('effective_to')} />
        </Field>
        <Field label="Status">
          <Select {...form.register('status')}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
        </Field>
        <Field label="Notes" error={form.formState.errors.notes?.message}>
          <Textarea rows={3} {...form.register('notes')} />
        </Field>
      </form>
    </Dialog>
  )
}

export function BulkRmPurchaseDialog({
  company,
  open,
  record,
  mutation,
  onClose,
}: {
  company: string
  open: boolean
  record: RawMaterialPurchase | null
  mutation: UseMutationResult<MutationReceipt, Error, BulkRmPurchaseMutationInput>
  onClose: () => void
}) {
  const form = useForm<BulkRmPurchaseValues>({
    resolver: zodResolver(purchaseSchema),
    defaultValues: purchaseDefaults(record),
  })
  const fields = useFieldArray({ control: form.control, name: 'items' })
  const values = form.watch()
  const ratesQuery = useMaster<BulkRmRate>(company, '/bulk-rm-rates', open)
  const allRates = useMemo(() => ratesQuery.data?.filter(rate => rate.material_type?.trim()) ?? [], [ratesQuery.data])
  const purchases = useMaster<RawMaterialPurchase>(company, '/rm-purchases', open)
  const pickedPhone = useRef<string | undefined>(undefined)
  const suppliers = useMemo(() => {
    const contacts = new Map<string, Suggestion>()
    for (const row of purchases.data ?? []) {
      const name = row.supplier_name?.trim().replace(/\s+/g, ' ')
      if (!name || row.status === 'reversed') continue
      const phone = row.supplier_phone?.trim() ?? ''
      const key = JSON.stringify([normalizeSuggestion(name), phone.replace(/[\s()-]/g, '')])
      if (!contacts.has(key))
        contacts.set(key, { id: row.id, value: name, phone, detail: phone || 'Name only' })
    }
    return [...contacts.values()]
  }, [purchases.data])
  const saved = useSavedFieldOptions('bulk_rm_type', { enabled: open, presets: BULK_RM_TYPES })
  const history = useMemo(() => {
    const entries = new Map<string, { name: string; price: number; date: string; created: string }>()
    for (const bill of purchases.data ?? []) {
      if (bill.status !== 'posted' || bill.purchase_date > values.purchase_date || bill.id === record?.id)
        continue
      for (const line of bill.purchase_items ?? []) {
        const name = line.inventory_items?.name || line.material_name || line.item_name
        if (!name || line.status === 'reversed') continue
        const price =
          numberValue(line.rate_per_kg) || numberValue(line.total_cost) / numberValue(line.quantity_kg)
        if (!Number.isFinite(price) || price <= 0) continue
        const key = normalizeSuggestion(name)
        const previous = entries.get(key)
        const created = bill.created_at ?? ''
        if (
          !previous ||
          bill.purchase_date > previous.date ||
          (bill.purchase_date === previous.date && created > previous.created)
        )
          entries.set(key, { name, price: Number(price.toFixed(6)), date: bill.purchase_date, created })
      }
    }
    return entries
  }, [purchases.data, values.purchase_date, record?.id])
  const materials = mergeFieldOptions(
    [...history.values()].map((row) => row.name),
    [...saved.options, ...allRates.map((rate) => rate.material_type)],
  )
  const grandTotal =
    values.items.reduce((sum, item) => sum + Math.round(numberValue(item.total_cost) * 100), 0) / 100
  const weight = values.items.reduce((sum, item) => sum + numberValue(item.quantity_kg), 0)
  const complete = values.items.filter(
    (item) =>
      item.material_type.trim() && item.quantity_kg > 0 && item.rate_per_kg > 0 && item.total_cost > 0,
  )
  const chosen = values.items.map((item) => normalizeSuggestion(item.material_type)).filter(Boolean)
  const duplicate = new Set(chosen).size !== chosen.length

  useEffect(() => {
    pickedPhone.current = undefined
    if (open) form.reset(purchaseDefaults(record))
  }, [form, open, record])

  const recalculateTotal = useCallback(
    (index: number, quantityValue?: number, rateValue?: number) => {
      const row = form.getValues(`items.${index}`)
      const nextQuantity = quantityValue ?? numberValue(row.quantity_kg)
      const nextRate = rateValue ?? numberValue(row.rate_per_kg)
      form.setValue(`items.${index}.total_cost`, lineCost(nextQuantity, nextRate), {
        shouldValidate: true,
        shouldDirty: true,
      })
    },
    [form],
  )
  const suggestPrice = useCallback(
    (index: number, name: string) => {
      const key = normalizeSuggestion(name)
      const previous = history.get(key)
      const fallback = allRates.find(
        (rate) =>
          normalizeSuggestion(rate.material_type) === key && rateIsEffective(rate, values.purchase_date),
      )
      const price = previous?.price ?? numberValue(fallback?.rate_per_kg)
      form.setValue(
        `items.${index}.priceSource`,
        previous ? 'Last purchase · ' + shortDate(previous.date) : fallback ? 'Rate master' : '',
      )
      form.setValue(`items.${index}.rate_per_kg`, price, { shouldValidate: true })
      recalculateTotal(index, undefined, price)
    },
    [allRates, form, history, recalculateTotal, values.purchase_date],
  )
  useEffect(() => {
    // Wait for history and refresh only suggestions, never edited or posted prices.
    form.getValues('items').forEach((line, index) => {
      if (line.material_type && !line.fixedPrice) suggestPrice(index, line.material_type)
    })
  }, [form, suggestPrice])
  const submit = form.handleSubmit((input) =>
    mutation.mutate({
      ...(input.id ? { id: input.id } : {}),
      body: {
        ...(input.reference_no ? { reference_no: input.reference_no } : {}),
        purchase_date: input.purchase_date,
        payment_method: input.payment_method,
        supplier_name: input.supplier_name || null,
        supplier_phone: input.supplier_phone || null,
        lorry_no: input.lorry_no || null,
        notes: input.notes || null,
        items: input.items.map((line) => {
          const master = allRates.find(
            (rate) =>
              rate.material_type === line.material_type &&
              rateIsEffective(rate, input.purchase_date) &&
              lineCost(line.quantity_kg, line.rate_per_kg) === line.total_cost,
          )
          return {
            ...(master ? { bulk_rm_rate_id: master.id } : { material_type: line.material_type }),
            quantity_kg: line.quantity_kg,
            rate_per_kg: line.rate_per_kg,
            total_cost: line.total_cost,
            notes: line.notes || null,
          }
        }),
      },
    }),
  )

  return (
    <Dialog
      summary={
        <Review
          label="Consignment grand total"
          value={money(grandTotal)}
          rows={[
            ['Supplier', values.supplier_name || '—'],
            ['Payment', titleCase(values.payment_method)],
            ['Incoming bulk', quantity(weight, 6) + ' kg'],
            ['Ready lines', complete.length + ' / ' + values.items.length],
            ['Average / kg', weight ? money(grandTotal / weight) : '—'],
          ]}
          warning={
            duplicate
              ? 'Use each material once.'
              : complete.length < values.items.length
                ? 'Choose a material and enter its weight and price.'
                : undefined
          }
          progressLabel="Lines ready"
          progress={complete.length / values.items.length}
        >
          <section className="review-card">
            {values.items.map((item, i) => (
              <div key={i}>
                <span>{item.material_type || 'Line ' + (i + 1)}</span>
                <b>{quantity(item.quantity_kg, 6)} kg</b>
              </div>
            ))}
          </section>
          {record && <p>Posting reverses the previous consignment before applying these quantities.</p>}
        </Review>
      }
      open={open}
      onClose={onClose}
      title={record ? 'Correct raw-material consignment' : 'Post raw-material purchase'}
      description="Enter one bill or lorry, then add every raw material carried in that consignment."
      size="wide"
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          <Button icon={PackagePlus} loading={mutation.isPending} onClick={() => void submit()}>
            Save purchase & create invoice
          </Button>
        </>
      }
    >
      <form className="form-stack" onSubmit={(event) => void submit(event)}>
        <div className="form-grid form-grid--two">
          <Field label="Purchase date" required error={form.formState.errors.purchase_date?.message}>
            <Input
              type="date"
              value={values.purchase_date}
              onChange={(event) =>
                form.setValue('purchase_date', event.target.value, { shouldValidate: true })
              }
            />
          </Field>
          <Field label="Payment method" required>
            <Select {...form.register('payment_method')}>
              <option value="credit">Accounts payable</option>
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank transfer</option>
              <option value="cheque">Cheque</option>
            </Select>
          </Field>
          <Field label="Lorry / bill no.">
            <Input {...form.register('lorry_no')} placeholder="Example: WP AB-1234" />
          </Field>
          <Field label="Supplier name">
            <SuggestionInput
              options={suppliers}
              maxLength={160}
              placeholder="Search by name or phone"
              {...form.register('supplier_name', {
                onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                  const fromSelection =
                    pickedPhone.current !== undefined &&
                    pickedPhone.current === form.getValues('supplier_phone')
                  if (!fromSelection && (form.getFieldState('supplier_phone').isDirty || record)) return
                  const name = normalizeSuggestion(e.target.value)
                  const matches = suppliers.filter((s) => normalizeSuggestion(s.value) === name && s.phone)
                  pickedPhone.current = matches.length === 1 ? (matches[0]!.phone ?? '') : ''
                  form.setValue('supplier_phone', pickedPhone.current)
                },
              })}
              onPick={(supplier) => {
                pickedPhone.current = supplier.phone ?? ''
                form.setValue('supplier_name', supplier.value, { shouldDirty: true, shouldValidate: true })
                form.setValue('supplier_phone', supplier.phone ?? '', {
                  shouldDirty: false,
                  shouldValidate: true,
                })
              }}
            />
          </Field>
          <Field label="Supplier phone">
            <Input type="tel" {...form.register('supplier_phone')} />
          </Field>
          <Field label="Consignment notes">
            <Textarea rows={2} {...form.register('notes')} />
          </Field>
        </div>
        {(ratesQuery.isError || purchases.isError) && (
          <InlineNotice tone="warning" title="Some price suggestions are unavailable">
            Enter the actual purchase price or total manually.
          </InlineNotice>
        )}
        <div className="section-title purchase-lines-heading">
          <div>
            <h2>Raw materials in this consignment</h2>
            <p>
              Choose a material, then enter kg and either the rate or the bill total. Check the suggested
              price before saving.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="small"
            icon={Plus}
            disabled={fields.fields.length >= 100}
            onClick={() =>
              fields.append({
                material_type: '',
                priceSource: '',
                fixedPrice: false,
                quantity_kg: 0,
                rate_per_kg: 0,
                total_cost: 0,
                notes: '',
              })
            }
          >
            Add another RM
          </Button>
        </div>
        {fields.fields.map((field, index) => {
          const row = values.items[index]
          return (
            <section className="prod-line" key={field.id}>
              <header>
                <b>Raw material {index + 1}</b>
                <button
                  type="button"
                  className="icon-button icon-button--danger"
                  disabled={fields.fields.length <= 1}
                  onClick={() => fields.remove(index)}
                  aria-label={`Remove raw material ${index + 1}`}
                >
                  <Trash2 size={16} />
                </button>
              </header>
              <div className="prod-full">
                <ProductionSuggestion
                  label={`Material ${index + 1}`}
                  value={row?.material_type ?? ''}
                  choices={materials}
                  maxLength={160}
                  error={form.formState.errors.items?.[index]?.material_type?.message}
                  change={(name) => {
                    form.setValue(`items.${index}.material_type`, name, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                    form.setValue(`items.${index}.fixedPrice`, false)
                    suggestPrice(index, name)
                  }}
                />
              </div>
              <Field label="Quantity (kg)" error={form.formState.errors.items?.[index]?.quantity_kg?.message}>
                <Input
                  aria-label={`Quantity ${index + 1}`}
                  type="number"
                  min="0.000001"
                  step="0.000001"
                  value={row?.quantity_kg || ''}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    form.setValue(`items.${index}.quantity_kg`, value, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                    if (row?.priceSource === 'From bill total') {
                      form.setValue(`items.${index}.rate_per_kg`, billRate(value, row.total_cost), {
                        shouldValidate: true,
                      })
                    } else recalculateTotal(index, value)
                  }}
                />
              </Field>
              <Field
                label="Rate / kg"
                error={form.formState.errors.items?.[index]?.rate_per_kg?.message}
                hint={row?.priceSource || 'Enter the actual rate or total.'}
              >
                <Input
                  aria-label={`Rate ${index + 1}`}
                  type="number"
                  min="0.000001"
                  step="0.000001"
                  value={row?.rate_per_kg || ''}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    form.setValue(`items.${index}.fixedPrice`, true)
                    form.setValue(`items.${index}.priceSource`, 'Manual')
                    form.setValue(`items.${index}.rate_per_kg`, value, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                    recalculateTotal(index, undefined, value)
                  }}
                />
              </Field>
              <Field label="Total cost" error={form.formState.errors.items?.[index]?.total_cost?.message}>
                <Input
                  aria-label={`Total cost ${index + 1}`}
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={row?.total_cost || ''}
                  onChange={(event) => {
                    form.setValue(`items.${index}.fixedPrice`, true)
                    form.setValue(`items.${index}.priceSource`, 'From bill total')
                    const total = Number(event.target.value)
                    form.setValue(`items.${index}.total_cost`, total, {
                      shouldValidate: true,
                      shouldDirty: true,
                    })
                    const qty = numberValue(row?.quantity_kg)
                    if (qty > 0)
                      form.setValue(`items.${index}.rate_per_kg`, billRate(qty, total), {
                        shouldValidate: true,
                        shouldDirty: true,
                      })
                  }}
                />
              </Field>
              <Field label="Line notes" className="prod-full">
                <Input aria-label={`Line notes ${index + 1}`} {...form.register(`items.${index}.notes`)} />
              </Field>
            </section>
          )
        })}
        {form.formState.errors.items?.message ? (
          <span className="field__error" role="alert">
            {form.formState.errors.items.message}
          </span>
        ) : null}
      </form>
    </Dialog>
  )
}

export function BulkRmInvoiceDialog({
  purchaseId,
  onClose,
}: {
  purchaseId: string | null
  onClose: () => void
}) {
  const toast = useToast()
  const [busy, setBusy] = useState<'share' | 'print' | 'download' | null>(null)
  const purchaseQuery = useQuery({
    queryKey: ['rm-purchases', 'invoice', purchaseId],
    queryFn: ({ signal }) => api.get<RawMaterialPurchase>(`/rm-purchases/${purchaseId}`, undefined, signal),
    enabled: Boolean(purchaseId),
  })
  const companyQuery = useQuery({
    queryKey: ['company-profile'],
    queryFn: ({ signal }) => api.get<CompanyProfile>('/company-profile', undefined, signal),
    enabled: Boolean(purchaseId),
    staleTime: 60_000,
  })
  const purchase = purchaseQuery.data
  const company = companyQuery.data
  const purchaseItems = useMemo(
    () =>
      purchase
        ? [...purchase.purchase_items].sort(
            (left, right) =>
              (left.line_no ?? Number.MAX_SAFE_INTEGER) - (right.line_no ?? Number.MAX_SAFE_INTEGER),
          )
        : [],
    [purchase],
  )
  const phone = normalizeWhatsAppPhone(purchase?.supplier_phone || company?.phone)
  const input = purchase && company ? { purchase, company } : null
  const share = async () => {
    if (!input) return
    setBusy('share')
    try {
      const result = await shareRawMaterialPurchaseInvoice(input)
      if (result === 'shared')
        toast.success(
          'Invoice shared',
          'The PDF was passed to your device share sheet. Choose WhatsApp and the intended contact.',
        )
      else {
        if (phone)
          window.open(
            `https://wa.me/${phone}?text=${encodeURIComponent(rawMaterialPurchaseWhatsAppMessage(input.purchase))}`,
            '_blank',
            'noopener,noreferrer',
          )
        toast.success(
          'Invoice PDF downloaded',
          phone
            ? 'WhatsApp opened to the supplier/owner. Attach the downloaded PDF.'
            : 'Attach the downloaded PDF in WhatsApp.',
        )
      }
    } catch (error) {
      if ((error as DOMException)?.name !== 'AbortError')
        toast.error('Invoice not shared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const download = async () => {
    if (!input) return
    setBusy('download')
    try {
      await downloadRawMaterialPurchaseInvoicePdf(input)
      toast.success('Invoice downloaded', `${input.purchase.invoice_no} was saved as a PDF.`)
    } catch (error) {
      toast.error('Invoice not downloaded', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const print = async () => {
    if (!input) return
    setBusy('print')
    try {
      if (!(await printRawMaterialPurchaseInvoice(input)))
        toast.error('Print window blocked', 'Allow pop-ups for this site and try again.')
    } catch (error) {
      toast.error('Invoice not prepared', error instanceof Error ? error.message : 'Try again.')
    } finally {
      setBusy(null)
    }
  }
  const loading = purchaseQuery.isLoading || companyQuery.isLoading
  const error = purchaseQuery.error || companyQuery.error
  return (
    <Dialog
      summary={
        purchase && (
          <Review
            label={purchase.status}
            value={money(purchase.grand_total)}
            rows={[
              ['Supplier', purchase.supplier_name || '—'],
              ['Payment', titleCase(purchase.payment_method)],
              ['Materials', purchaseItems.length],
              [
                'Bulk weight',
                quantity(
                  purchaseItems.reduce((n, x) => n + numberValue(x.quantity_kg), 0),
                  6,
                ) + ' kg',
              ],
            ]}
          />
        )
      }
      open={Boolean(purchaseId)}
      onClose={onClose}
      title={purchase ? `Invoice ${purchase.invoice_no}` : 'Raw-material purchase invoice'}
      description="Review, print, download, or share the saved supplier invoice."
      size="large"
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
      {loading ? (
        <LoadingState label="Preparing raw-material invoice…" />
      ) : error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void purchaseQuery.refetch()
            void companyQuery.refetch()
          }}
        />
      ) : purchase && company ? (
        <div className="rm-invoice-preview">
          <header className="rm-invoice-preview__head">
            <div className="rm-invoice-preview__brand">
              <BrandLogo />
              <div>
                <h3>{company.name}</h3>
                <p>{company.address || 'Address not configured'}</p>
                <p>
                  {[company.phone, company.email].filter(Boolean).join(' · ') ||
                    'Contact details not configured'}
                </p>
              </div>
            </div>
            <div>
              <span>RAW MATERIAL PURCHASE INVOICE</span>
              <strong className="mono">{purchase.invoice_no}</strong>
              <p>{shortDate(purchase.purchase_date)}</p>
            </div>
          </header>
          <div className="rm-invoice-preview__meta">
            <div>
              <span>Supplier</span>
              <strong>{purchase.supplier_name || 'Not provided'}</strong>
              <p>{purchase.supplier_phone || 'No supplier phone'}</p>
            </div>
            <div>
              <span>Bill / Lorry No.</span>
              <strong>{purchase.lorry_no || 'Not provided'}</strong>
              <p className="mono">{purchase.reference_no}</p>
            </div>
          </div>
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>No.</th>
                  <th>Bulk RM type</th>
                  <th className="numeric">Qty (kg)</th>
                  <th className="numeric">Rate/kg</th>
                  <th className="numeric">Total</th>
                </tr>
              </thead>
              <tbody>
                {purchaseItems.map((line, index) => (
                  <tr key={line.id}>
                    <td>{index + 1}</td>
                    <td>
                      <strong>{line.inventory_items?.name || line.material_name || 'Raw material'}</strong>
                      {line.notes ? <span className="table-subtext">{line.notes}</span> : null}
                    </td>
                    <td className="numeric">{quantity(line.quantity_kg, 3)}</td>
                    <td className="numeric">
                      {money(
                        line.rate_per_kg ||
                          billRate(numberValue(line.quantity_kg), numberValue(line.total_cost)),
                      )}
                    </td>
                    <td className="numeric">
                      <strong>{money(line.total_cost)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          <div className="rm-invoice-preview__total">
            <span>Grand total</span>
            <strong>{money(purchase.grand_total)}</strong>
          </div>
          <footer className="rm-invoice-preview__footer">
            <div>
              <span>Payment method</span>
              <strong>{titleCase(purchase.payment_method)}</strong>
              <p>{purchase.notes || 'No consignment notes'}</p>
              <p>
                <strong>Thank you for your business.</strong>
              </p>
            </div>
            <div className="rm-invoice-preview__signature">Signature / Stamp</div>
          </footer>
          {purchase.status === 'reversed' ? (
            <InlineNotice tone="warning" title="Reversed invoice">
              This invoice is retained for audit history and should not be used as an active payment document.
            </InlineNotice>
          ) : null}
          {!phone ? (
            <InlineNotice tone="warning" title="No WhatsApp number configured">
              Add the supplier phone on the purchase or the owner phone in the company profile. The share
              sheet can still send the PDF on supported devices.
            </InlineNotice>
          ) : null}
        </div>
      ) : (
        <EmptyState message="The invoice record is unavailable." />
      )}
    </Dialog>
  )
}

export function BulkRmRateListEmpty({ onAdd }: { onAdd: () => void }) {
  return (
    <EmptyState
      message="Optional fallback prices for materials without purchase history. You can post purchases without a saved rate."
      action={
        <Button icon={Wrench} onClick={onAdd}>
          Add first rate
        </Button>
      }
    />
  )
}
