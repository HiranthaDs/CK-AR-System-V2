import { SearchSelect as Select } from './SearchSelect'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Tags, Wrench } from 'lucide-react'
import { ProductionSuggestion } from './ProductionSuggestion'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod/v3'
import { api } from '../lib/api'
import { useSavedFieldOptions } from '../lib/fieldSuggestions'
import { autoChipStockNameForConversion, CONVERSION_TYPE_OPTIONS, WORK_TYPE_OPTIONS } from '../lib/conversionSetup'
import { localIsoDate, money } from '../lib/format'
import type { ConversionType, MutationReceipt, PieceworkRate } from '../types/api'
import { Review, TransactionDialog as Dialog } from './TransactionDialog'
import { useToast } from './Toast'
import { Button, Field, Input, Textarea } from './UI'

const conversionTypeSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2, 'Conversion type is required.').max(160),
  default_chip_name: z.string().trim().max(160).optional(),
  status: z.enum(['active', 'inactive']),
  notes: z.string().trim().max(1000).optional(),
})

const rateSchema = z.object({
  id: z.string().optional(),
  conversion_type_id: z.string().min(1, 'Conversion type is required.'),
  work_type: z.string().trim().min(2, 'Work type is required.').max(160),
  rate_per_kg: z.coerce.number().positive('Rate must be greater than zero.'),
  effective_from: z.string().min(1, 'Effective date is required.'),
  effective_to: z.string().optional(),
  status: z.enum(['active', 'inactive']),
  notes: z.string().trim().max(1000).optional(),
}).refine((value) => !value.effective_to || value.effective_to >= value.effective_from, {
  message: 'End date cannot be before start date.',
  path: ['effective_to'],
})

type ConversionTypeValues = z.infer<typeof conversionTypeSchema>
type RateValues = z.infer<typeof rateSchema>

async function invalidateConversionSetup(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['master'] }),
    queryClient.invalidateQueries({ queryKey: ['conversion-types'] }),
    queryClient.invalidateQueries({ queryKey: ['piecework-rates'] }),
    queryClient.invalidateQueries({ queryKey: ['field-suggestions'] }),
    queryClient.invalidateQueries({ queryKey: ['lookup'] }),
  ])
}

export function ConversionTypeDialog({
  open,
  record,
  processName,
  onCreated,
  onClose,
}: {
  open: boolean
  processName?: string
  onCreated?: (item: ConversionType) => void
  record?: ConversionType | null | undefined
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const form = useForm<ConversionTypeValues>({
    resolver: zodResolver(conversionTypeSchema),
    values: {
      id: record?.id,
      name: record?.name ?? processName ?? '',
      default_chip_name: record?.default_chip_name ?? autoChipStockNameForConversion(record?.name ?? processName ?? ''),
      status: record?.status === 'inactive' ? 'inactive' : 'active',
      notes: record?.notes ?? '',
    },
  })
  const mutation = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: Record<string, unknown> }) => id
      ? api.patch<MutationReceipt, Record<string, unknown>>(`/conversion-types/${id}`, body)
      : api.post<MutationReceipt, Record<string, unknown>>('/conversion-types', body),
    onSuccess: async (receipt, {body}) => {
      await invalidateConversionSetup(queryClient)
      if (!record && receipt.id && body.status === 'active') {
        onCreated?.({id: receipt.id, name: String(body.name), status: 'active',
          default_chip_name: typeof body.default_chip_name === 'string' ? body.default_chip_name : null})
      }
      toast.success('Conversion type saved', processName ? 'You can now add the worker rate.' : 'The type is ready to use in bulk-to-chip entries.')
      onClose()
    },
    onError: (error) => toast.error('Conversion type not saved', error.message),
  })
  const submit = form.handleSubmit(({ id, ...values }) => mutation.mutate({
    ...(id ? { id } : {}),
    body: {
      ...values,
      default_chip_name: values.default_chip_name || null,
      notes: values.notes || null,
    },
  }))
  return (
    <Dialog summary={<Review label="Conversion type" value={form.watch('name') || '—'} rows={[['Chip name',form.watch('default_chip_name') || 'Automatic'],['Status',form.watch('status')]]}/>}
      open={open}
      onClose={onClose}
      title={record ? 'Edit conversion type' : 'Add conversion type'}
      description={processName ? `Save ${processName} as a conversion type before adding its first worker rate.` : 'Saved types appear in the bulk-to-chip conversion dropdown.'}
      closeDisabled={mutation.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>Cancel</Button><Button icon={Tags} loading={mutation.isPending} onClick={() => void submit()}>{processName ? 'Save type & continue' : 'Save type'}</Button></>}
    >
      <form className="form-grid form-grid--two" onSubmit={(event) => void submit(event)}>
        <ProductionSuggestion label="Conversion type" disabled={!!processName} value={form.watch('name')} choices={CONVERSION_TYPE_OPTIONS}
          minLength={2} maxLength={160} error={form.formState.errors.name?.message} change={value=>{
            form.setValue('name', value, { shouldValidate: true })
            form.setValue('default_chip_name', autoChipStockNameForConversion(value), { shouldValidate: true })
          }}/>
        <Field label="Default chip stock name" error={form.formState.errors.default_chip_name?.message} hint="Automatically derived from the selected or entered conversion type.">
          <Input {...form.register('default_chip_name')} placeholder="Select or enter a conversion type" readOnly />
        </Field>
        <Field label="Status">
          <Select {...form.register('status')} disabled={!!processName}><option value="active">Active</option><option value="inactive">Inactive</option></Select>
        </Field>
        <Field label="Notes" error={form.formState.errors.notes?.message}>
          <Textarea rows={2} {...form.register('notes')} />
        </Field>
      </form>
    </Dialog>
  )
}

export function PieceworkRateDialog({
  open,
  record,
  process,
  onCreated,
  onClose,
}: {
  open: boolean
  record?: PieceworkRate | null | undefined
  process?: { type: ConversionType; date: string; method?: string | undefined }
  onCreated?: (id: string) => void
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const workTypes = useSavedFieldOptions('conversion_work_type', { enabled: open, presets: WORK_TYPE_OPTIONS })
  const typesQuery = useQuery({
    queryKey: ['conversion-types', 'rate-dialog'],
    queryFn: ({ signal }) => api.list<ConversionType>('/conversion-types', { page: 1, page_size: 100, status: 'active', descending: false }, signal),
    enabled: open && !process,
    staleTime: 30_000,
  })
  const defaults: RateValues = {
    id: record?.id,
    conversion_type_id: record?.conversion_type_id ?? record?.conversion_type?.id ?? process?.type.id ?? '',
    work_type: record?.work_type ?? record?.type ?? process?.type.name ?? '',
    rate_per_kg: Number(record?.rate_per_kg ?? 0),
    effective_from: record?.effective_from ?? process?.date ?? localIsoDate(),
    effective_to: record?.effective_to ?? '',
    status: record?.status === 'inactive' ? 'inactive' : 'active',
    notes: record?.notes ?? '',
  }
  const form = useForm<RateValues>({ resolver: zodResolver(rateSchema), values: defaults })
  useEffect(() => {
    if (!open) form.reset()
  }, [form, open])
  const selectedTypeId = form.watch('conversion_type_id') ?? ''
  const queriedTypes = typesQuery.data?.items ?? []
  const currentType = process?.type ?? (record?.conversion_type?.id ? record.conversion_type : null)
  const types = currentType && !queriedTypes.some((type) => type.id === currentType.id)
    ? [currentType as ConversionType, ...queriedTypes]
    : queriedTypes
  const mutation = useMutation({
    mutationFn: ({ id, body }: { id?: string; body: Record<string, unknown> }) => id
      ? api.patch<MutationReceipt, Record<string, unknown>>(`/piecework-rates/${id}`, body)
      : api.post<MutationReceipt, Record<string, unknown>>('/piecework-rates', body),
    onSuccess: async (receipt) => {
      await invalidateConversionSetup(queryClient)
      if (!record && receipt.id && !process?.method) onCreated?.(receipt.id)
      toast.success('Conversion rate saved', process?.method
        ? `An admin must enable ${process.method} in Rate master before use.`
        : 'The effective-dated rate is ready for worker allocation.')
      onClose()
    },
    onError: (error) => toast.error('Conversion rate not saved', error.message),
  })
  const submit = form.handleSubmit(({ id, ...values }) => {
    if (process && values.effective_from > process.date)
      return form.setError('effective_from', { message: 'Start on or before the work date.' })
    if (process && values.effective_to && values.effective_to < process.date)
      return form.setError('effective_to', { message: 'End on or after the work date.' })
    mutation.mutate({
      ...(id ? { id } : {}),
      body: {
        ...values,
        conversion_type_id: values.conversion_type_id || null,
        effective_to: values.effective_to || null,
        notes: values.notes || null,
      },
    })
  })
  return (
    <Dialog summary={<Review label={form.watch('work_type')||'Piecework rate'} value={money(form.watch('rate_per_kg'))+'/kg'} rows={[['From',form.watch('effective_from')],['Until',form.watch('effective_to') || 'Open ended'],['Status',form.watch('status')]]}/>}
      open={open}
      onClose={onClose}
      title={record ? 'Edit conversion rate' : 'Add conversion rate'}
      description={process
        ? `Save a worker rate in the shared Rate master for ${process.type.name} on ${process.date}.${process.method ? ' Admin approval is required for ' + process.method + '.' : ''}`
        : 'Link a work rate to a saved conversion type.'}
      closeDisabled={mutation.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>Cancel</Button><Button icon={Wrench} loading={mutation.isPending} onClick={() => void submit()}>Save rate</Button></>}
    >
      <form className="form-grid form-grid--two" onSubmit={(event) => void submit(event)}>
        <Field label="Conversion type" required error={form.formState.errors.conversion_type_id?.message} hint={typesQuery.isError ? 'Saved conversion types could not be loaded. Try again.' : undefined}>
          <Select
            aria-label="Rate conversion type"
            disabled={!!process}
            value={selectedTypeId}
            onChange={(event) => {
              const value = event.target.value
              form.setValue('conversion_type_id', value, { shouldValidate: true })
              if (value) {
                form.setValue('work_type', 'Grinding', { shouldValidate: true })
              }
            }}
          >
            <option value="">Select saved conversion type</option>
            {typesQuery.isLoading ? <option value="" disabled>Loading saved types…</option> : null}
            {types.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        </Field>
        <ProductionSuggestion label="Work type" value={form.watch('work_type')} choices={workTypes.options} removeOption={workTypes.removeOption}
          minLength={2} maxLength={160} error={form.formState.errors.work_type?.message}
          change={value=>form.setValue('work_type', value, { shouldValidate: true })}/>
        <Field label="Rate per kg" required error={form.formState.errors.rate_per_kg?.message}>
          <Input type="number" min="0.01" step="0.01" {...form.register('rate_per_kg')} />
        </Field>
        <Field label="Effective from" required error={form.formState.errors.effective_from?.message}>
          <Input type="date" max={process?.date} {...form.register('effective_from')} />
        </Field>
        <Field label="Effective to" error={form.formState.errors.effective_to?.message}>
          <Input type="date" min={process?.date} {...form.register('effective_to')} />
        </Field>
        <Field label="Status">
          <Select {...form.register('status')} disabled={!!process}><option value="active">Active</option><option value="inactive">Inactive</option></Select>
        </Field>
        <Field label="Notes" className="field--span-2" error={form.formState.errors.notes?.message}>
          <Textarea rows={2} {...form.register('notes')} />
        </Field>
      </form>
    </Dialog>
  )
}
