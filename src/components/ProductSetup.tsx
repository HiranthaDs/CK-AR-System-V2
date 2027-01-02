import { SavedSuggestionInput } from './SavedSuggestionInput'
import { SearchSelect as Select } from './SearchSelect'
import { ActionMenu } from './ActionMenu'
import { zodResolver } from '@hookform/resolvers/zod'
import type { UseMutationResult } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Boxes, Component, Eye, Factory, ImagePlus, PackageOpen, Pencil, Trash2 } from 'lucide-react'
import { z } from 'zod/v3'
import { companyPortals } from '../lib/companyPortal'
import { supabase } from '../lib/supabase'
import { money, numberValue } from '../lib/format'
import { keyOf, MasterChoice } from './ProductionOptions'
import type { InventoryItem, MutationReceipt } from '../types/api'
import { Review, TransactionDialog as Dialog } from './TransactionDialog'
import { Badge, Button, Field, Input, Textarea } from './UI'

export const productSchema = z.object({
  sku: z.string().max(80).optional(),
  name: z.string().min(2, 'Product name is required.').max(160),
  product_category: z.string().trim().min(1).max(100),
  size_inches: z.string().optional(),
  product_type: z.string().trim().min(1, 'Product type is required.').max(100),
  selling_price: z.coerce.number().positive('Selling price must be greater than zero.'),
  image_url: z.string().url('Product image URL is invalid.').max(1000).or(z.literal('')),
  description: z.string().max(500, 'Use no more than 500 characters.'),
  show_in_catalog: z.boolean(),
  catalog_colours: z.string().max(300),
  catalog_material: z.string().max(150),
  catalog_dimensions: z.string().max(150),
  catalog_packaging: z.string().max(300),
  catalog_specs: z.string().max(1000),
  catalog_images: z.array(z.string()).max(5),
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
  const isCK = company.toLowerCase() === 'ck' || company === companyPortals.ck.companyId
  const [photos, setPhotos] = useState<File[]>([])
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
      show_in_catalog: isCK && !!record?.show_in_catalog,
      catalog_colours: record?.catalog_colours ?? '',
      catalog_dimensions: record?.catalog_dimensions ?? '',
      catalog_material: record?.catalog_material ?? '',
      catalog_packaging: record?.catalog_packaging ?? '',
      catalog_specs: record?.catalog_specs ?? '',
      catalog_images: record?.catalog_images ?? [],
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
    const gallery: { path: string; url: string }[] = []
    let productSaved = false
    try {
      uploaded = imageFile ? await uploadProductImage(imageFile) : null
      for (const file of photos) gallery.push(await uploadProductImage(file))
      const body = {
        ...values,
        catalog_images: [...values.catalog_images, ...gallery.map(photo => photo.url)],
        size_inches: frame ? Number(values.size_inches) : undefined,
        sku: values.sku || undefined,
        image_url: uploaded?.url ?? values.image_url,
        description: values.description.trim(),
      }
      const saved = await mutation.mutateAsync({ ...(record ? { id: record.id } : {}), body })
      productSaved = true
      if (addMold && saved.id && values.is_active) onMold?.(saved.id)
      const removed = [record?.image_url, ...(record?.catalog_images ?? [])]
        .filter(url => url && url !== body.image_url && !body.catalog_images.includes(url))
        .map(storagePath).filter((path): path is string => !!path)
      if (removed.length) await supabase.storage.from('product-images').remove(removed)
    } catch (error) {
      if (!productSaved && gallery.length) await supabase.storage.from('product-images').remove(gallery.map(photo => photo.path))
      if (uploaded && !productSaved) await supabase.storage.from('product-images').remove([uploaded.path])
      setImageError(error instanceof Error ? error.message : 'The product image could not be saved.')
    }
  })

  return (
    <Dialog
      summary={<Review label={form.watch('name') || 'Product'} value={money(form.watch('selling_price'))} rows={[['Category',form.watch('product_category') || '—'],['Type',form.watch('product_type') || '—'],['Status',form.watch('is_active')?'Active':'Inactive'],['Catalogue',form.watch('show_in_catalog')?'Visible':'Hidden']]}/>}
      open={open}
      onClose={onClose}
      title={record ? 'Edit product' : 'Add product'}
      description="Create a customer-ready product once, then reuse it in production, quotations and invoices."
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
          <small>Cover image · Square (1:1) recommended · JPG, PNG, or WebP · maximum 5 MB</small>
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
            hint="Used for quotations and invoices."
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
          {isCK && <>
            <label className="field--span-2">
              <input type="checkbox" {...form.register('show_in_catalog')} /> Show in Public Catalogue
              <small> Only active products appear. Check all public text and images for confidential details.</small>
            </label>
            <Field label="Available colours"><SavedSuggestionInput enabled={open} fieldKey="catalog_colours" maxLength={300} placeholder="Blue, green, white" {...form.register('catalog_colours')} /></Field>
            <Field label="Material"><SavedSuggestionInput enabled={open} fieldKey="catalog_material" maxLength={150} {...form.register('catalog_material')} /></Field>
            <Field label="Dimensions"><SavedSuggestionInput enabled={open} fieldKey="catalog_dimensions" maxLength={150} placeholder={frame && Number(size) > 0 ? Number(size) + ' in (automatic)' : 'Include units'} {...form.register('catalog_dimensions')} /></Field>
            <Field label="Packaging"><SavedSuggestionInput enabled={open} fieldKey="catalog_packaging" maxLength={300} {...form.register('catalog_packaging')} /></Field>
            <Field label="Public specifications" className="field--span-2">
              <Textarea rows={2} maxLength={1000} {...form.register('catalog_specs')} />
            </Field>
            <Field label="Gallery photos" className="field--span-2" hint="Up to five additional images, 5 MB each.">
              <input type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={event => {
                const files = Array.from(event.target.files ?? [])
                if (files.length + form.getValues('catalog_images').length > 5) {
                  event.target.value = ''
                  setPhotos([])
                  setImageError('Choose up to five gallery photos in total.')
                } else {
                  setPhotos(files)
                  setImageError(null)
                }
              }} />
            </Field>
            {form.watch('catalog_images').map((url,index) => <button key={url} type="button"
              onClick={() => form.setValue('catalog_images',form.getValues('catalog_images').filter(photo => photo !== url))}>
              <img width="48" src={url} alt="" /> Remove photo {index + 1}
            </button>)}
          </>}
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
                {product.show_in_catalog && product.is_active && <Badge tone="success">Public catalogue</Badge>}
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
        <Dialog summary={<Review label={detail.sku||'Product'} value={money(detail.selling_price)} rows={[['Category',detail.product_category],['Type',detail.product_type],['Size',detail.size_inches || '—'],['Status',detail.is_active?'Active':'Inactive']]}/>} open title={detail.name} onClose={() => setDetail(undefined)}>
          {detail.image_url && <img style={{width:'100%',maxHeight:300,objectFit:'contain'}} src={detail.image_url} alt={detail.name}/>}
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
      summary={<Review label={product.name} value="Deactivate" rows={[[ 'History','Retained'],['Stock','Unchanged']]} warning={confirmation!=='reverse'?'Enter reverse to confirm.':undefined}/>} title="Reverse product?"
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
