import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronRight, MessageCircle, Minus, PackageOpen, Plus, ShoppingBag, Sparkles, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router-dom'
import { z } from 'zod/v3'
import { Button, EmptyState, ErrorState, Field, Input, LoadingState, Textarea } from '../components/UI'
import { Dialog } from '../components/Dialog'
import { makeRequestId, publicApi } from '../lib/api'
import { money, numberValue } from '../lib/format'
import { catalogOrderWhatsAppUrl, openCatalogOrderWhatsApp } from '../lib/catalogOrderWhatsApp'
import type { PublicCatalogItem, PublicOrderReceipt } from '../types/api'
import { BrandLogo } from '../components/BrandLogo'

const orderSchema = z.object({
  customer_name: z.string().min(2, 'Enter your name.').max(160),
  customer_phone: z.string().min(7, 'Enter a valid phone number.').max(40),
  customer_email: z.string().email('Enter a valid email address.').or(z.literal('')),
  customer_address: z.string().max(500),
  notes: z.string().max(2000),
  website: z.string().max(200),
})
type OrderValues = z.infer<typeof orderSchema>

interface CatalogResponse { items: PublicCatalogItem[] }
type Cart = Record<string, number>

function CatalogQuantityInput({ product, quantity, onChange }: {
  product: PublicCatalogItem
  quantity: number
  onChange: (quantity: number) => void
}) {
  const [draft, setDraft] = useState(String(quantity))
  const [lastQuantity, setLastQuantity] = useState(quantity)
  if (quantity !== lastQuantity) {
    setLastQuantity(quantity)
    setDraft(String(quantity))
  }

  return <input
    type="number"
    min="1"
    max="10000"
    step="1"
    inputMode="numeric"
    value={draft}
    aria-label={`${product.name} quantity`}
    onFocus={(event) => event.currentTarget.select()}
    onChange={(event) => {
      const value = event.currentTarget.value
      setDraft(value)
      const parsed = Number(value)
      if (value && Number.isFinite(parsed)) onChange(parsed)
    }}
    onBlur={() => {
      const parsed = Number(draft)
      if (!draft || !Number.isFinite(parsed) || parsed < 1) setDraft(String(quantity))
      else onChange(parsed)
    }}
  />
}

export function PublicCatalogPage() {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('All')
  const [cart, setCart] = useState<Cart>({})
  const [receipt, setReceipt] = useState<PublicOrderReceipt | null>(null)
  const [whatsappUrl, setWhatsappUrl] = useState<string | null>(null)
  const [selectedProduct, setSelectedProduct] = useState<PublicCatalogItem | null>(null)
  const [quantityProduct, setQuantityProduct] = useState<PublicCatalogItem | null>(null)
  const [quantityDraft, setQuantityDraft] = useState('1')
  const [requestKey, setRequestKey] = useState(() => makeRequestId())
  const form = useForm<OrderValues>({
    resolver: zodResolver(orderSchema),
    defaultValues: { customer_name: '', customer_phone: '', customer_email: '', customer_address: '', notes: '', website: '' },
  })
  const catalogQuery = useQuery({
    queryKey: ['public-catalog'],
    queryFn: ({ signal }) => publicApi.get<CatalogResponse>('/public/catalog', undefined, signal),
    staleTime: 60_000,
  })
  const products = useMemo(() => catalogQuery.data?.items ?? [], [catalogQuery.data?.items])
  const categories = useMemo(() => ['All', ...new Set(products.map((product) => product.category))], [products])
  const visible = products.filter((product) => {
    const term = search.trim().toLowerCase()
    return (category === 'All' || product.category === category)
      && (!term || `${product.name} ${product.category} ${product.description ?? ''}`.toLowerCase().includes(term))
  })
  const cartLines = products
    .filter((product) => (cart[product.id] ?? 0) > 0)
    .map((product) => ({ product, quantity: cart[product.id] ?? 0 }))
  const itemCount = cartLines.reduce((sum, line) => sum + line.quantity, 0)
  const total = cartLines.reduce((sum, line) => sum + line.quantity * numberValue(line.product.selling_price), 0)

  const updateQuantity = (productId: string, quantity: number) => {
    setReceipt(null)
    setWhatsappUrl(null)
    setCart((current) => {
      const next = { ...current }
      const normalized = Number.isFinite(quantity) ? Math.min(10000, Math.max(0, Math.trunc(quantity))) : 0
      if (normalized <= 0) delete next[productId]
      else next[productId] = normalized
      return next
    })
  }
  const openQuantityDialog = (product: PublicCatalogItem) => {
    setQuantityDraft(String(cart[product.id] ?? 1))
    setQuantityProduct(product)
  }
  const saveQuantity = () => {
    if (!quantityProduct) return
    const parsed = Number(quantityDraft)
    if (!Number.isFinite(parsed) || parsed < 1) return
    updateQuantity(quantityProduct.id, parsed)
    setQuantityProduct(null)
  }

  const orderMutation = useMutation({
    mutationFn: (values: OrderValues) => publicApi.post<PublicOrderReceipt, Record<string, unknown>>('/public/orders', {
      ...values,
      customer_email: values.customer_email || undefined,
      customer_address: values.customer_address || undefined,
      notes: values.notes || undefined,
      items: cartLines.map((line) => ({ item_id: line.product.id, quantity: line.quantity })),
    }, requestKey),
    onSuccess: (result, values) => {
      const nextWhatsappUrl = catalogOrderWhatsAppUrl({
        receipt: result,
        customer: {
          name: values.customer_name,
          phone: values.customer_phone,
          ...(values.customer_email ? { email: values.customer_email } : {}),
          ...(values.customer_address ? { address: values.customer_address } : {}),
          ...(values.notes ? { notes: values.notes } : {}),
        },
        lines: cartLines,
      })
      setWhatsappUrl(nextWhatsappUrl)
      setReceipt(result)
      setCart({})
      setRequestKey(makeRequestId())
      form.reset()
      openCatalogOrderWhatsApp(nextWhatsappUrl)
    },
  })
  const submit = form.handleSubmit((values) => {
    if (cartLines.length) orderMutation.mutate(values)
  })

  return <div className="catalog-page">
    <header className="catalog-header">
      <Link to="/catalog" className="catalog-brand"><BrandLogo /><div><strong>CK Plastics</strong><small>Product catalogue</small></div></Link>
      <div className="catalog-header__actions"><span><ShoppingBag size={17} /> {itemCount} item{itemCount === 1 ? '' : 's'}</span><Link to="/login">Staff login <ChevronRight size={15} /></Link></div>
    </header>

    <main>
      <section className="catalog-hero">
        <div><span className="catalog-kicker"><Sparkles size={15} /> Browse · Choose · Order</span><h1>Find the right CK Plastics product for your order.</h1><p>View our current product catalogue and send your order request directly to our team. Stock quantities are confirmed after we receive your order.</p></div>
        <div className="catalog-hero__note"><strong>One simple ordering link</strong><span>No account needed. Choose your items, add quantities, and send your contact details.</span></div>
      </section>

      <section className="catalog-layout">
        <div className="catalog-products">
          <div className="catalog-controls">
            <label className="catalog-search"><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search products" aria-label="Search products" /></label>
            <div className="catalog-categories" aria-label="Product categories">{categories.map((item) => <button type="button" aria-pressed={category === item} className={category === item ? 'active' : ''} key={item} onClick={() => setCategory(item)}>{item}</button>)}</div>
          </div>
          {(search || category !== 'All') && <div className="toolbar"><span role="status">{visible.length} matching products</span>
            <button type="button" className="button button--secondary button--small" onClick={()=>{setSearch('');setCategory('All')}}>Reset filters</button></div>}
          {catalogQuery.isLoading ? <LoadingState label="Loading products…" /> : catalogQuery.isError ? <ErrorState error={catalogQuery.error} onRetry={() => void catalogQuery.refetch()} /> : visible.length ? <div className="catalog-product-grid">{visible.map((product) => {
            const quantity = cart[product.id] ?? 0
            return <article className="catalog-product-card" key={product.id}>
              <button type="button" className="catalog-product-card__preview" onClick={() => setSelectedProduct(product)} aria-label={`View ${product.name} details`}>
                <span className="catalog-product-card__image">{product.image_url ? <img src={product.image_url} alt={product.name} loading="lazy" /> : <PackageOpen size={40} aria-hidden="true" />}</span>
                <span className="catalog-product-card__link">View details <ChevronRight size={15} aria-hidden="true" /></span>
              </button>
              <div className="catalog-product-card__body"><span>{product.category}</span><h2>{product.name}</h2><p>{product.description || 'Contact us for product specifications and available options.'}</p><div className="catalog-product-card__footer"><strong>{money(product.selling_price)}</strong>{quantity ? <div className="quantity-stepper"><button type="button" onClick={() => updateQuantity(product.id, quantity - 1)} aria-label={`Remove one ${product.name}`}><Minus size={15} /></button><CatalogQuantityInput product={product} quantity={quantity} onChange={(value) => updateQuantity(product.id, value)} /><button type="button" onClick={() => updateQuantity(product.id, quantity + 1)} aria-label={`Add one ${product.name}`}><Plus size={15} /></button></div> : <Button size="small" icon={Plus} onClick={() => openQuantityDialog(product)}>Add</Button>}</div></div>
            </article>
          })}</div> : <EmptyState message="No products match this search." />}
        </div>

        <aside className="catalog-cart">
          <div className="catalog-cart__heading"><div><ShoppingBag size={22} /><span><strong>Your order</strong><small>{itemCount ? `${itemCount} item${itemCount === 1 ? '' : 's'} selected` : 'Choose products to begin'}</small></span></div><strong>{money(total)}</strong></div>
          {receipt ? <div className="catalog-order-success"><CheckCircle2 size={42} /><h2>Order saved</h2><p>Your full order is now in our admin portal. Send the saved order details to our WhatsApp so the team can respond quickly.</p><div><span>Order reference</span><strong>{receipt.order_no}</strong></div>{whatsappUrl ? <a className="button button--primary button--medium" href={whatsappUrl} target="_blank" rel="noopener noreferrer"><MessageCircle size={17} aria-hidden="true" /> Send order to WhatsApp</a> : null}<Button variant="secondary" onClick={() => { setReceipt(null); setWhatsappUrl(null) }}>Place another order</Button></div> : <>
            {cartLines.length ? <div className="catalog-cart__lines">{cartLines.map(({ product, quantity }) => <div className="catalog-cart-line" key={product.id}><div>{product.image_url ? <img src={product.image_url} alt="" /> : <PackageOpen size={18} />}<span><strong>{product.name}</strong><small>{quantity} × {money(product.selling_price)}</small></span></div><button type="button" onClick={() => updateQuantity(product.id, 0)} aria-label={`Remove ${product.name}`}><Trash2 size={16} /></button></div>)}</div> : <div className="catalog-cart__empty"><ShoppingBag size={30} /><span>Your selected products will appear here.</span></div>}
            <form className="catalog-checkout" onSubmit={(event) => void submit(event)}>
              <h2>Contact details</h2>
              <Field label="Name" required error={form.formState.errors.customer_name?.message}><Input {...form.register('customer_name')} autoComplete="name" /></Field>
              <Field label="Phone / WhatsApp" required error={form.formState.errors.customer_phone?.message}><Input {...form.register('customer_phone')} type="tel" autoComplete="tel" /></Field>
              <Field label="Email" error={form.formState.errors.customer_email?.message}><Input {...form.register('customer_email')} type="email" autoComplete="email" /></Field>
              <Field label="Delivery address"><Textarea {...form.register('customer_address')} rows={2} autoComplete="street-address" /></Field>
              <Field label="Order notes"><Textarea {...form.register('notes')} rows={2} placeholder="Colour, size, deadline, or another request" /></Field>
              <label className="catalog-honeypot" aria-hidden="true">Website<Input {...form.register('website')} tabIndex={-1} autoComplete="off" /></label>
              {orderMutation.isError ? <div className="catalog-order-error" role="alert">{orderMutation.error instanceof Error ? orderMutation.error.message : 'Your order could not be sent. Please try again.'}</div> : null}
              <Button type="submit" icon={ShoppingBag} loading={orderMutation.isPending} disabled={!cartLines.length}>Send order · {money(total)}</Button>
              <small>Submitting an order request does not reserve stock. Our team will confirm availability and delivery details.</small>
            </form>
          </>}
        </aside>
      </section>
    </main>
    <Dialog
      open={Boolean(selectedProduct)}
      onClose={() => setSelectedProduct(null)}
      title={selectedProduct?.name ?? 'Product details'}
      description={selectedProduct?.category}
      size="medium"
      footer={selectedProduct ? <><strong className="catalog-product-detail__price">{money(selectedProduct.selling_price)}</strong><Button icon={Plus} onClick={() => { openQuantityDialog(selectedProduct); setSelectedProduct(null) }}>Choose quantity</Button></> : undefined}
    >
      {selectedProduct ? <div className="catalog-product-detail">
        <div className="catalog-product-detail__image">{selectedProduct.image_url ? <img src={selectedProduct.image_url} alt={selectedProduct.name} /> : <PackageOpen size={58} aria-hidden="true" />}</div>
        <div><span className="catalog-kicker">{selectedProduct.category}</span><p>{selectedProduct.description || 'Contact us for product specifications and available options.'}</p>{selectedProduct.sku ? <small>Product code: <strong>{selectedProduct.sku}</strong></small> : null}</div>
      </div> : null}
    </Dialog>
    <Dialog
      open={Boolean(quantityProduct)}
      onClose={() => setQuantityProduct(null)}
      title={quantityProduct ? `Add ${quantityProduct.name}` : 'Choose quantity'}
      description="Enter the exact quantity to add to your order."
      footer={<><Button variant="secondary" onClick={() => setQuantityProduct(null)}>Cancel</Button><Button icon={Plus} disabled={!quantityDraft || Number(quantityDraft) < 1} onClick={saveQuantity}>Save quantity</Button></>}
    >
      <form className="catalog-quantity-dialog" onSubmit={(event) => { event.preventDefault(); saveQuantity() }}>
        <Field label="Quantity" required hint="Use a whole number from 1 to 10,000."><Input type="number" min="1" max="10000" step="1" inputMode="numeric" autoFocus value={quantityDraft} onFocus={(event) => event.currentTarget.select()} onChange={(event) => setQuantityDraft(event.currentTarget.value)} /></Field>
        {quantityProduct ? <div className="catalog-quantity-dialog__total"><span>Estimated amount</span><strong>{money(numberValue(quantityProduct.selling_price) * Math.max(0, Math.min(10000, Math.trunc(Number(quantityDraft) || 0))))}</strong></div> : null}
      </form>
    </Dialog>
    <footer className="catalog-footer"><strong>CK Plastics</strong><span>Product catalogue and customer ordering</span></footer>
  </div>
}
