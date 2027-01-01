import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Search,
  X,
  LoaderCircle,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react'
import {
  forwardRef,
  useLayoutEffect,
  useState,
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { clsx } from 'clsx'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'success' | undefined
  size?: 'small' | 'medium' | undefined
  loading?: boolean | undefined
  icon?: LucideIcon | undefined
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'medium', loading = false, icon: Icon, className, children, disabled, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      className={clsx('button', `button--${variant}`, `button--${size}`, className)}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <LoaderCircle className="spin" size={17} aria-hidden="true" /> : Icon ? <Icon size={17} aria-hidden="true" /> : null}
      {children}
    </button>
  )
})

export const Card = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function Card({ className, ...props }, ref) {
  return <div ref={ref} className={clsx('card', className)} {...props} />
})

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: string | undefined
  title: string
  description: string
  actions?: ReactNode | undefined
}) {
  const header = useRef<HTMLElement>(null)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (header.current?.closest('#main-content') && !header.current.closest('.dialog')) {
      setSlot(document.getElementById('workspace-heading'))
    }
  }, [])

  const heading = (
    <div title={description}>
      {eyebrow && <span className="eyebrow">{eyebrow}</span>}
      <h1>{title}</h1>
      <p>{description}</p>
    </div>
  )
  return (
    <header ref={header} className="page-header" hidden={!!slot && !actions}>
      {slot ? createPortal(heading, slot) : heading}
      {actions && <div className="page-header__actions">{actions}</div>}
    </header>
  )
}

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'blue',
  onClick,
  ariaLabel,
  pressed,
}: {
  label: string
  value: ReactNode
  hint?: ReactNode | undefined
  icon: LucideIcon
  tone?: 'blue' | 'green' | 'amber' | 'red' | 'purple' | 'slate' | undefined
  onClick?: (() => void) | undefined
  ariaLabel?: string | undefined
  pressed?: boolean | undefined
}) {
  const content = (
    <>
      <div className={`stat-card__icon stat-card__icon--${tone}`}><Icon size={21} /></div>
      <div className="stat-card__content">
        <span>{label}</span>
        <strong>{value}</strong>
        {hint ? <small>{hint}</small> : null}
      </div>
    </>
  )
  if (onClick) return (
    <button type="button" className="card stat-card stat-card--interactive" onClick={onClick} aria-pressed={pressed} aria-label={ariaLabel ?? `View ${label} details`}>
      {content}
    </button>
  )
  return <Card className="stat-card">{content}</Card>
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode
  tone?: 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'purple' | undefined
}) {
  return <span className={`badge badge--${tone}`}>{children}</span>
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
}: {
  value: T
  onChange: (value: T) => void
  items: Array<{ value: T; label: string; icon?: LucideIcon | undefined; count?: number | undefined }>
  ariaLabel: string
}) {
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bar = strip.current
    const active = bar?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!bar || !active || bar.scrollWidth <= bar.clientWidth) return
    const rect = active.getBoundingClientRect()
    const bounds = bar.getBoundingClientRect()
    if (rect.left < bounds.left || rect.right > bounds.right)
      bar.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2
  }, [value])
  return (
    <div ref={strip} className="tabs" role="tablist" aria-label={ariaLabel}
      onKeyDown={event => {
        const keys = ['ArrowLeft','ArrowRight','Home','End']
        if (!keys.includes(event.key) || !items.length) return
        event.preventDefault()
        const current = items.findIndex(item => item.value === value)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length-1
          : (current + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
        const item = items[next]
        if (item) {
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
          onChange(item.value)
        }
      }}>
      {items.map((item) => {
        const Icon = item.icon
        return (
          <button
            key={item.value}
            type="button"
            role="tab"
            tabIndex={value === item.value ? 0 : -1}
            aria-selected={item.value === value}
            className={clsx('tabs__item', item.value === value && 'tabs__item--active')}
            onClick={() => onChange(item.value)}
          >
            {Icon ? <Icon size={16} /> : null}
            {item.label}
            {item.count !== undefined ? <span className="tabs__count">{item.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

export function Field({
  label,
  error,
  hint,
  required,
  children,
  className,
}: {
  label: string
  error?: string | undefined
  hint?: string | undefined
  required?: boolean | undefined
  children: ReactNode
  className?: string | undefined
}) {
  return (
    <label className={clsx('field', className)}>
      <span className="field__label">{label}{required ? <b aria-hidden="true"> *</b> : null}</span>
      {children}
      {error ? <span className="field__error" role="alert">{error}</span> : hint ? <span className="field__hint">{hint}</span> : null}
    </label>
  )
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} className={clsx('input', className)} {...props} />
})

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...props }, ref) {
  return <select ref={ref} className={clsx('input', 'select', className)} {...props} />
})

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={clsx('input', 'textarea', className)} {...props} />
})

export function SearchBox({ value, onChange, placeholder = 'Search…', label = 'Search' }: {
  value: string
  onChange: (value: string) => void
  placeholder?: string | undefined
  label?: string | undefined
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="search-box">
      <Search size={16} aria-hidden="true" />
      <input ref={input} aria-label={label} value={value} placeholder={placeholder}
        onKeyDown={event => {
          if (event.key === 'Escape' && value) {
            event.preventDefault()
            event.stopPropagation()
            onChange('')
          }
        }}
        onChange={(event) => onChange(event.target.value)} />
      {value && <button type="button" aria-label={'Clear ' + placeholder} onClick={() => { onChange(''); input.current?.focus() }}>
        <X size={16} aria-hidden="true" />
      </button>}
    </div>
  )
}

export function LoadingState({ label = 'Loading data…' }: { label?: string | undefined }) {
  return (
    <div className="state-panel" role="status">
      <LoaderCircle className="spin" size={28} />
      <strong>{label}</strong>
      <span>Please wait while the latest records are retrieved.</span>
    </div>
  )
}

export function EmptyState({ title = 'No records yet', message, action }: { title?: string | undefined; message: string; action?: ReactNode | undefined }) {
  return (
    <div className="state-panel">
      <Inbox size={31} />
      <strong>{title}</strong>
      <span>{message}</span>
      {action}
    </div>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: (() => void) | undefined }) {
  const message = error instanceof Error ? error.message : 'An unexpected error occurred.'
  return (
    <div className="state-panel state-panel--error" role="alert">
      <AlertTriangle size={31} />
      <strong>Unable to load this view</strong>
      <span>{message}</span>
      {onRetry ? <Button variant="secondary" icon={RefreshCw} onClick={onRetry}>Try again</Button> : null}
    </div>
  )
}

export function TableWrap({ children, layout = 'standard' }: { children: ReactNode; layout?: 'standard' | 'records' | 'details' }) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    for (const table of wrapperRef.current?.querySelectorAll('table') ?? []) {
      const labels = Array.from(table.querySelectorAll('thead th')).map((cell) => cell.textContent?.trim() || 'Value')
      if (!labels.length) continue
      for (const row of table.querySelectorAll('tbody tr')) {
        Array.from(row.children).forEach((cell, index) => {
          if (cell instanceof HTMLTableCellElement && !cell.dataset.label) cell.dataset.label = labels[index] || 'Value'
        })
      }
    }
  }, [children])
  return <div className={layout === 'standard' ? 'table-wrap' : layout === 'details' ? 'record-details' : 'attendance-records'} ref={wrapperRef}>{children}</div>
}

export function Pagination({ page, pages, total, onChange }: { page: number; pages: number; total: number; onChange: (page: number) => void }) {
  if (pages <= 1) return total ? <div className="pagination pagination--single">{total} record{total === 1 ? '' : 's'}</div> : null
  return (
    <nav className="pagination" aria-label="Pagination">
      <span>{total} records · Page {page} of {pages}</span>
      <div>
        {pages > 3 && <input title="Enter a page number and press Enter" className="page-jump" key={page} aria-label="Go to page" type="number" min={1} max={pages} defaultValue={page}
          onKeyDown={event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            const next = event.currentTarget.valueAsNumber
            if (Number.isInteger(next) && next >= 1 && next <= pages) onChange(next)
          }} />}
        <Button variant="secondary" size="small" onClick={() => onChange(page - 1)} disabled={page <= 1} aria-label="Previous page"><ChevronLeft size={16} /></Button>
        <Button variant="secondary" size="small" onClick={() => onChange(page + 1)} disabled={page >= pages} aria-label="Next page"><ChevronRight size={16} /></Button>
      </div>
    </nav>
  )
}

export function FormActions({ children }: { children: ReactNode }) {
  return <div className="form-actions">{children}</div>
}

export function SectionTitle({ title, description, actions }: { title: string; description?: string | undefined; actions?: ReactNode | undefined }) {
  return (
    <div className="section-title">
      <div><h2>{title}</h2>{description ? <p>{description}</p> : null}</div>
      {actions ? <div>{actions}</div> : null}
    </div>
  )
}

export function InlineNotice({ tone = 'info', title, children }: { tone?: 'info' | 'warning' | 'danger' | 'success' | undefined; title: string; children: ReactNode }) {
  return <div className={`notice notice--${tone}`}><AlertTriangle size={18} /><div><strong>{title}</strong><span>{children}</span></div></div>
}
