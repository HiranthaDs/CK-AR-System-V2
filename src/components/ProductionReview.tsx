import './productionReview.css'

export function Ratio({ label, value, max }: { label: string; value: number; max: number }) {
  const percent = max > 0 ? Math.max(0, (value / max) * 100) : 0
  return (
    <div className="prod-ratio">
      <span>{label}</span>
      <b>{max > 0 ? percent.toFixed(1) + '%' : '—'}</b>
      <progress aria-label={label} value={Math.min(100, percent)} max={100} />
    </div>
  )
}
