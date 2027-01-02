import { SummaryProgress } from './SummaryProgress'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import './transaction.css'
import { X } from 'lucide-react'

interface DialogProps {
  panelClassName?: string
  open: boolean
  title: string
  description?: string | undefined
  onClose: () => void
  children: ReactNode
  footer?: ReactNode | undefined
  size?: 'small' | 'medium' | 'large' | 'wide' | 'workspace' | undefined
  closeDisabled?: boolean | undefined
}

const focusableSelector = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

const dialogs = new Set<HTMLElement>()

export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  panelClassName,
  size = 'medium',
  closeDisabled = false,
}: DialogProps) {
  const titleId = useId()
  const descriptionId = useId()
  const [fields, setFields] = useState({ filled: 0, total: 0 })
  const panelRef = useRef<HTMLDivElement>(null)

  const inspectForm = open && !panelClassName && size !== 'workspace'
  useEffect(() => {
    const body = panelRef.current?.querySelector('.dialog__body')
    if (!inspectForm || !body) return
    function refresh() {
      const inputs = body!.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        'form :is(input, select, textarea):enabled:not([type="hidden"], [type="submit"], [type="button"], [readonly])',
      )
      const total = inputs.length
      const filled = Array.from(inputs).filter(input =>
        input instanceof HTMLInputElement && ['checkbox', 'radio'].includes(input.type)
          ? input.checked : Boolean(input.value.trim()),
      ).length
      setFields(previous => previous.total === total && previous.filled === filled ? previous : { filled, total })
    }
    refresh()
    const observer = new MutationObserver(refresh)
    observer.observe(body, { subtree: true, childList: true, attributes: true, attributeFilter: ['value', 'disabled'] })
    body.addEventListener('input', refresh)
    body.addEventListener('change', refresh)
    return () => {
      observer.disconnect()
      body.removeEventListener('input', refresh)
      body.removeEventListener('change', refresh)
    }
  }, [inspectForm])

  const showReview = inspectForm && fields.total > 0
  useEffect(() => {
    if (!open) return
    const previouslyFocused = document.activeElement as HTMLElement | null
    const panel = panelRef.current
    const focusables = panel ? Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector)) : []
    ;(panel?.querySelector<HTMLElement>('[data-initial-focus]') ?? focusables[0] ?? panel)?.focus()

    if (panel) dialogs.add(panel)
    document.body.classList.add('dialog-open')
    return () => {
      const top = Array.from(dialogs).at(-1) === panel
      if (panel) dialogs.delete(panel)
      if (!dialogs.size) document.body.classList.remove('dialog-open')
      if (top) previouslyFocused?.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current

    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || Array.from(dialogs).at(-1) !== panel) return
      if (event.key === 'Escape' && !closeDisabled) onClose()
      if (event.key !== 'Tab' || !panel) return
      const available = Array.from(panel.querySelectorAll<HTMLElement>(focusableSelector))
      if (!available.length) {
        event.preventDefault()
        panel.focus()
        return
      }
      const first = available[0]
      const last = available.at(-1)
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }

    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('keydown', handleKey)
    }
  }, [closeDisabled, onClose, open])

  if (!open) return null

  return (
    <div className="dialog-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget && !closeDisabled) onClose()
    }}>
      <div
        className={`dialog dialog--${showReview ? 'wide transaction' : size} ${panelClassName ?? ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        ref={panelRef}
        tabIndex={-1}
      >
        <header className="dialog__header">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description ? <p id={descriptionId}>{description}</p> : null}
          </div>
          <button className="icon-button" onClick={onClose} disabled={closeDisabled} aria-label="Close dialog">
            <X size={20} />
          </button>
        </header>
        <div className="dialog__body">
          {inspectForm ? <div className={showReview ? 'transaction-fields' : undefined} style={showReview ? undefined : { display: 'contents' }}>{children}</div> : children}
          {showReview && (
            <aside className="transaction-review" aria-label="Transaction summary">
              <header><h3>Live summary</h3><span>Live preview</span></header>
              <div aria-live="polite">
                <section className="review-primary">
                  <small>Fields filled</small>
                  <strong>{fields.filled} / {fields.total}</strong>
                  <span>{title}</span>
                </section>
                <section className="review-card">
                  <SummaryProgress label="Form progress" max={fields.total} value={fields.filled} />
                  <div><span>Empty fields</span><b>{fields.total - fields.filled}</b></div>
                </section>
              </div>
            </aside>
          )}
        </div>
        {footer ? <footer className="dialog__footer">{footer}</footer> : null}
      </div>
    </div>
  )
}

export interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  confirmLabel?: string | undefined
  busy?: boolean | undefined
  destructive?: boolean | undefined
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  busy = false,
  destructive = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      title={title}
      onClose={onCancel}
      closeDisabled={busy}
      size="small"
      footer={(
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button variant={destructive ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>{confirmLabel}</Button>
        </>
      )}
    >
      <p className="dialog-message">{message}</p>
    </Dialog>
  )
}

import { Button } from './UI'
