import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export function RecordPanel({ id, label, name, description, onClose, children }: {
  id: string
  label: string
  name: string
  description: string
  onClose: () => void
  children: ReactNode
}) {
  return (
    <aside id={id} className="record-panel" aria-label={label}>
      <header>
        <div aria-live="polite">
          <h3>{name}</h3>
          <small>{description}</small>
        </div>
        <button type="button" className="icon-button" aria-label="Close details" onClick={onClose}>
          <X size={18} />
        </button>
      </header>
      {children}
    </aside>
  )
}
