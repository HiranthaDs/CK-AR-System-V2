import { ActionMenu } from './ActionMenu'
import { zodResolver } from '@hookform/resolvers/zod'
import type { UseMutationResult } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Boxes, Component, Eye, Factory, ImagePlus, PackageOpen, Pencil, Trash2 } from 'lucide-react'
import { z } from 'zod/v3'
import { supabase } from '../lib/supabase'
import { money, numberValue } from '../lib/format'
import { keyOf, MasterChoice } from './ProductionOptions'
import type { InventoryItem, MutationReceipt } from '../types/api'
import { Dialog } from './Dialog'
import { Badge, Button, Field, Input, Select, Textarea } from './UI'


export const productSchema = z.object({
  sku: z.string().max(80).optional(),
  name: z.string().min(2, 'Product name is required.').max(160),
  product_category: z.string().trim().min(1).max(100),
  size_inches: z.string().optional(),
  product_type: z.string().trim().min(1, 'Product type is required.').max(100),
  selling_price: z.coerce.number().positive('Selling price must be greater than zero.'),
  image_url: z.string().url('Product image URL is invalid.').max(1000).or(z.literal('')),
  description: z.string().max(500, 'Use no more than 500 characters.'),
  is_active: z.boolean(),
}).refine(v => keyOf(v.product_category) !== 'frame stand' || Number(v.size_inches) > 0, {
  path: ['size_inches'], message: 'Enter a positive size in inches.',
})

type ProductForm = z.infer<typeof productSchema>
export type ProductValues = Omit<ProductForm, 'size_inches'> & { size_inches: number | undefined }
export type ProductMutationInput = { id?: string; body: ProductValues }

const acceptedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const maxImageSize = 5 * 1024 * 1024

function storagePath(url: string | null | undefined) {
  if (!url) return null
  const marker = '/storage/v1/object/public/product-images/'
  const index = url.indexOf(marker)
  if (index < 0) return null
  return decodeURIComponent(url.slice(index + marker.length))
}

async function uploadProductImage(file: File) {
  if (!acceptedImageTypes.has(file.type)) throw new Error('Use a JPG, PNG, or WebP product image.')
  if (file.size > maxImageSize) throw new Error('Product images must be 5 MB or smaller.')
  const extension = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
  const fileName = `products/${crypto.randomUUID()}.${extension}`
  const { error } = await supabase.storage.from('product-images').upload(fileName, file, {
    cacheControl: '3600',
    contentType: file.type,
    upsert: false,
  })
  if (error) throw new Error(error.message)
  return {
    path: fileName,
    url: supabase.storage.from('product-images').getPublicUrl(fileName).data.publicUrl,
  }
}

export function ProductDialog({
  company,
  open,
  record,
  mutation,
  onMold,
  onClose,
}: {
  company: string
  open: boolean
  record: InventoryItem | null
  onMold?: (productId: string) => void
  mutation: UseMutationResult<MutationReceipt, Error, ProductMutationInput>
  onClose: () => void
}) {
  const [imageFile, setImageFile] = useState<File | null>(null)
  const [imageError, setImageError] = useState<string | null>(null)
  const imagePreview = useMemo(() => (imageFile ? URL.createObjectURL(imageFile) : ''), [imageFile])
  const form = useForm<ProductForm>({
    resolver: zodResolver(productSchema),
    values: {
      sku: record?.sku ?? '',
      name: record?.name ?? '',
      size_inches: String(record?.size_inches ?? ''),
      product_category: record?.product_category ?? '',
      product_type: record?.product_type ?? '',
      selling_price: numberValue(record?.selling_price),
      image_url: record?.image_url ?? '',
      description: record?.description ?? '',
      is_active: record?.is_active ?? true,
    },
  })
  const category = form.watch('product_category')
  const kind = form.watch('product_type')
  const size = form.watch('size_inches')
  const frame = keyOf(category) === 'frame stand'
  const suggestion = frame ? (Number(size) > 0 ? Number(size) + '" ' + kind : '') : kind
  const [customName, setCustomName] = useState(!!record && record.name !== suggestion)
  useEffect(() => {
    if (!customName) form.setValue('name', suggestion)
  }, [form, customName, suggestion])
  const description = useWatch({ control: form.control, name: 'description' })
  const savedImageUrl = useWatch({ control: form.control, name: 'image_url' })

  useEffect(
    () => () => {
      if (imagePreview) URL.revokeObjectURL(imagePreview)
    },
    [imagePreview],
  )

  const currentImage = imagePreview || savedImageUrl
  const submit = (addMold = false) => form.handleSubmit(async (values) => {
    setImageError(null)
    let uploaded: { path: string; url: string } | null = null
    let productSaved = false
    try {
      uploaded = imageFile ? await uploadProductImage(imageFile) : null
      const body = {
        ...values,
        size_inches: frame ? Number(values.size_inches) : undefined,
        sku: values.sku || undefined,
        image_url: uploaded?.url ?? values.image_url,
        description: values.description.trim(),
      }
      const saved = await mutation.mutateAsync({ ...(record ? { id: record.id } : {}), body })
      productSaved = true
      if (addMold && saved.id && values.is_active) onMold?.(saved.id)
      const oldPath = storagePath(record?.image_url)
      if (oldPath && record?.image_url !== body.image_url) {
        await supabase.storage.from('product-images').remove([oldPath])
      }
    } catch (error) {
      if (uploaded && !productSaved) await supabase.storage.from('product-images').remove([uploaded.path])
      setImageError(error instanceof Error ? error.message : 'The product image could not be saved.')
    }
  })

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={record ? 'Edit product' : 'Add product'}
      description="Create a customer-ready product once, then reuse it in production, quotations, invoices, and the order portal."
      size="wide"
      closeDisabled={mutation.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={mutation.isPending}>
            Cancel
          </Button>
          {onMold && form.watch('is_active') && (
            <Button variant="secondary" icon={Component} disabled={mutation.isPending || form.formState.isSubmitting}
              onClick={() => void submit(true)()}>Save & add mold</Button>
          )}
          <Button icon={Boxes} loading={mutation.isPending} disabled={form.formState.isSubmitting} onClick={() => void submit()()}>
            Save product
          </Button>
        </>
      }
    >
      <form className="product-editor" onSubmit={(event) => void submit()(event)}>
        <div className="product-editor__image">
          <div className="product-image-preview">
            {currentImage ? (
              <img src={currentImage} alt="Product preview" />
            ) : (
              <div>
                <ImagePlus size={34} />
                <span>Add a clear product photo</span>
              </div>
            )}
          </div>
          <label className="button button--secondary product-image-button">
            <ImagePlus size={17} /> {currentImage ? 'Replace image' : 'Choose image'}
            <input
              className="sr-only"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple={false}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null
                setImageError(null)
                if (file && !acceptedImageTypes.has(file.type)) {
                  setImageError('Use a JPG, PNG, or WebP product image.')
                  event.currentTarget.value = ''
                  return
                }
                if (file && file.size > maxImageSize) {
                  setImageError('Product images must be 5 MB or smaller.')
                  event.currentTarget.value = ''
                  return
                }
                setImageFile(file)
                event.currentTarget.value = ''
              }}
            />
          </label>
          {currentImage ? (
            <Button
              type="button"
              size="small"
              variant="ghost"
              icon={Trash2}
              onClick={() => {
                setImageFile(null)
                form.setValue('image_url', '')
              }}
            >
              Remove image
            </Button>
          ) : null}
          {imageFile ? (
            <small className="product-image-filename" title={imageFile.name}>
              Selected: {imageFile.name}
            </small>
          ) : null}
          <small>One image only · Square (1:1) recommended · JPG, PNG, or WebP · maximum 5 MB</small>
          {imageError ? (
            <span className="field__error" role="alert">
              {imageError}
            </span>
          ) : null}
        </div>

        <div className="form-grid form-grid--two product-editor__fields">
          <MasterChoice company={company} field="product_category" value={category}
            error={form.formState.errors.product_category?.message} change={value => {
              form.setValue('product_category', value)
              if (keyOf(value) === keyOf(category)) return
              form.setValue('product_type', '')
              form.setValue('size_inches', '')
            }} />
          <MasterChoice key={category} company={company} field="product_type" parent={category} value={kind}
            error={form.formState.errors.product_type?.message} change={value => form.setValue('product_type',value)} />
          {frame && <MasterChoice company={company} field="size" error={form.formState.errors.size_inches?.message} value={size ?? ''} change={value => form.setValue('size_inches',value)} />}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setCustomName(false)
              form.setValue('name', suggestion)
            }}
          >
            Use Suggested Name
          </Button>
          <Field label="Product name" required error={form.formState.errors.name?.message}>
            <Input
              {...form.register('name', { onChange: () => setCustomName(true) })}
              placeholder="Example: Large black frame stand"
            />
          </Field>
          <Field
            label="Selling price"
            required
            hint="Shown in quotations and the customer portal."
            error={form.formState.errors.selling_price?.message}
          >
            <Input type="number" min="0.01" step="0.01" {...form.register('selling_price')} />
          </Field>
          <Field label="SKU" hint="Leave blank to create one automatically.">
            <Input {...form.register('sku')} placeholder="Automatic" />
          </Field>
          <Field
            label="Short description"
            className="field--span-2"
            hint={`Help customers understand size, finish, colour, or other useful details. ${description.length}/500`}
            error={form.formState.errors.description?.message}
          >
            <Textarea rows={4} maxLength={500} {...form.register('description')} placeholder="Describe this product…" />
          </Field>
          <Field label="Status" required>
            <Select required value={String(form.watch('is_active'))}
              onChange={event => form.setValue('is_active', event.target.value === 'true')}>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
            </Select>
          </Field>
        </div>
      </form>
    </Dialog>
  )
}

export function ProductCards({
  canWrite = true,
  products,
  onEdit,
  onDelete,
  onMold,
  onProduce,
}: {
  canWrite?: boolean
  products: InventoryItem[]
  onEdit: (product: InventoryItem) => void
  onDelete: (product: InventoryItem) => void
  onMold?: (productId: string) => void
  onProduce?: (product: InventoryItem) => void
}) {
  const [detail, setDetail] = useState<InventoryItem>()
  return (
    <>
      <div className="product-admin-grid">
        {products.map((product) => (
          <article
            className={`product-admin-card${product.is_active ? '' : ' product-admin-card--inactive'}`}
            key={product.id}
          >
            <button type="button" aria-label={`Open ${product.name}`} className="product-admin-card__image" onClick={() => setDetail(product)}>
              {product.image_url ? (
                <img src={product.image_url} alt={product.name} loading="lazy" />
              ) : (
                <PackageOpen size={32} aria-hidden="true" />
              )}
            </button>
            <div className="product-admin-card__body">
              <div>
                <span className="eyebrow">
                  {product.product_category || 'Unclassified'} · {product.product_type}{' '}
                  {product.size_inches ? product.size_inches + '″' : ''}
                </span>
                <h3>{product.name}</h3>
                <span className="mono product-admin-card__sku">{product.sku || 'Auto SKU'}</span>
              </div>
              <p>{product.description || 'No description has been added yet.'}</p>
              <div className="product-admin-card__summary">
                <strong className="product-admin-card__price">{money(product.selling_price)}</strong>
                <Badge tone={product.is_active ? 'success' : 'neutral'}>
                  {product.is_active ? 'Active' : 'Inactive'}
                </Badge>
              </div>
            </div>
            {
              <div className="product-admin-card__actions">
                <ActionMenu accessibleLabel={`Actions for ${product.name}`}>
                  <Button variant="ghost" size="small" icon={Eye} onClick={() => setDetail(product)}>
                    View Details
                  </Button>
                  {canWrite && (
                    <>
                      {onMold && product.is_active && (
                        <Button variant="ghost" size="small" icon={Component} onClick={() => onMold(product.id)}>Add mold</Button>
                      )}
                      {onProduce ? (
                        <Button
                          variant="ghost"
                          size="small"
                          icon={Factory}
                          disabled={!product.is_active}
                          onClick={() => onProduce(product)}
                        >
                          Produce
                        </Button>
                      ) : null}
                      <Button variant="ghost" size="small" icon={Pencil} onClick={() => onEdit(product)}>
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="small"
                        icon={Trash2}
                        onClick={() => onDelete(product)}
                        disabled={!product.is_active}
                      >
                        Reverse
                      </Button>
                    </>
                  )}
                </ActionMenu>
              </div>
            }
          </article>
        ))}
      </div>
      {detail && (
        <Dialog open title={detail.name} onClose={() => setDetail(undefined)}>
          <p>
            {detail.product_category} · {detail.product_type} {detail.size_inches} · {money(detail.selling_price)}
          </p>
          <p>{detail.description}</p>
        </Dialog>
      )}
    </>
  )
}

export function DeleteProductDialog({
  product,
  busy,
  onCancel,
  onConfirm,
}: {
  product: InventoryItem
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const [confirmation, setConfirmation] = useState('')
  return (
    <Dialog
      open
      title="Reverse product?"
      onClose={onCancel}
      closeDisabled={busy}
      description={`Deactivate ${product.name}? Stock and history are retained.`}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" loading={busy} disabled={busy || confirmation !== 'reverse'} onClick={onConfirm}>
            Reverse product
          </Button>
        </>
      }
    >
      <Field label="Type reverse to confirm">
        <Input
          autoFocus
          autoComplete="off"
          disabled={busy}
          value={confirmation}
          onChange={(event) => setConfirmation(event.target.value)}
        />
      </Field>
    </Dialog>
  )
}
