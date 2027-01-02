import { SummaryProgress } from './SummaryProgress'
import { createPortal } from 'react-dom'
import type { ComponentProps, ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Dialog, type ConfirmDialogProps } from './Dialog'
import { Button } from './UI'
import './transaction.css'

type Props = ComponentProps<typeof Dialog> & { summary?: ReactNode }

export function TransactionDialog({ summary, children, ...props }: Props) {
  return createPortal(
    <Dialog {...props} size="wide" panelClassName="transaction">
      <div className="transaction-fields">{children}</div>
      <aside className="transaction-review" aria-label="Transaction summary">
        <header>
          <h3>Live summary</h3>
          <span>Live preview</span>
        </header>
        <div aria-live="polite">{summary ?? <strong>{props.title}</strong>}</div>
      </aside>
    </Dialog>,
    document.body,
  )
}

export function Review({
  label,
  value,
  subtitle,
  rows,
  progress,
  progressLabel,
  warning,
  children,
}: {
  label: string
  value: ReactNode
  subtitle?: ReactNode
  rows: [string, ReactNode][]
  progressLabel?: string
  progress?: number | undefined
  warning?: ReactNode
  children?: ReactNode
}) {
  return (
    <>
      <section className="review-primary">
        <small>{label}</small>
        <strong>{value}</strong>
        {subtitle && <span>{subtitle}</span>}
      </section>
      {rows.length > 0 && <section className="review-card">
        {rows.map(([name, content]) => (
          <div key={name}>
            <span>{name}</span>
            <b>{content}</b>
          </div>
        ))}
        {progress !== undefined && (
          <SummaryProgress label={progressLabel ?? label} value={progress} />
        )}
      </section>}
      {warning && <p className="review-warning">{warning}</p>}
      {children}
    </>
  )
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
    <TransactionDialog
      open={open}
      title={title}
      onClose={onCancel}
      closeDisabled={busy}
      summary={
        <section className="review-primary">
          <small>Pending confirmation</small>
          <strong>{confirmLabel}</strong>
        </section>
      }
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant={destructive ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="transaction-confirm">
        <AlertTriangle size={24} />
        <p>{message}</p>
      </div>
    </TransactionDialog>
  )
}
