import { useState } from 'react'
import { ArrowRight, Workflow } from 'lucide-react'
import { Card, SectionTitle } from './UI'
import { quantity } from '../lib/format'
import { SearchSelect } from './SearchSelect'
import './factory.css'

type Stock = { rm_id: string; rm_type: string; store: string; qty: number }
export function MaterialFlow({
  stock,
  active,
  onSelect,
  onMaterial,
  initialMaterial = '',
}: {
  initialMaterial?: string
  stock: Stock[]
  active: boolean
  onSelect?: (store: string) => void
  onMaterial?: (material: string) => void
}) {
  const [rm, setRm] = useState(initialMaterial)
  const options = [
    ...new Map(stock.filter((r) => r.store !== 'Legacy chips').map((r) => [r.rm_id, r.rm_type])),
  ]
  const rows = stock.filter((r) => !rm || r.rm_id === rm)
  const node = (name: string, caption: string, tone = '') => {
    const qty = rows.filter((s) => s.store === name).reduce((n, s) => n + Number(s.qty), 0)
    const label = (
      <>
        <small>{caption}</small>
        <b>{name}</b>
        <strong>{quantity(qty, 6)} kg</strong>
      </>
    )
    return onSelect ? (
      <button type="button" className={'flow-node ' + tone} onClick={() => onSelect(name)}>
        {label}
      </button>
    ) : (
      <div className={'flow-node ' + tone}>{label}</div>
    )
  }
  return (
    <Card className="flow-map">
      <SectionTitle
        title="Material flow"
        description={
          active
            ? 'Current stock at each stage. Crushed or hopper-dried chips can feed the pelletizer. Final production uses hopper-dried chips or loose pellets.'
            : 'Original workflow · Reconcile bulk and legacy chips before switching to staged production.'
        }
        actions={
          <SearchSelect
            aria-label="Material flow RM type"
            value={rm}
            onChange={(e) => {
              setRm(e.target.value)
              onMaterial?.(e.target.value)
            }}
          >
            <option value="">All materials</option>
            {options.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </SearchSelect>
        }
      />
      <div className="flow-route">
        {node('Bulk RM', 'Purchase')}
        <ArrowRight />
        {node('Pure', 'Sort')}
        <ArrowRight />
        {node('Shredded', 'Shredder')}
        <ArrowRight />
        {node('Crushed', 'Crusher', 'flow-ready')}
      </div>
      <div className="flow-caption">
        <Workflow size={15} />
        Crushed → Hopper dryer directly or via washing and drying
      </div>
      <div className="flow-route">
        {node('Washed', 'Washing')}
        <ArrowRight />
        {node('Dried', 'Dryer → Hopper only')}
        <ArrowRight />
        {node('Hopper dried', 'Hopper dryer', 'flow-ready')}
      </div>
      <div className="flow-caption">
        <Workflow size={15} />
        Sales and recovery
      </div>
      <div className="flow-route">
        {node('Waste', 'Sorted for sale', 'flow-other')}
        {node('Damaged', 'Recycle via crusher or shredder', 'flow-other')}
        {node('Pellet', 'Final production or packing', 'flow-ready')}
        {node('Packed pellet', 'Ready for sale', 'flow-ready')}
        {rows.some((s) => s.store === 'Legacy chips') &&
          node('Legacy chips', 'Classify before use', 'flow-other')}
      </div>
    </Card>
  )
}
