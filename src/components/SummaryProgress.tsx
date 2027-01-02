const percentage = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 })

export function SummaryProgress({ label, value, max = 1, yieldBar = false }: {
  label: string
  value: number
  max?: number
  yieldBar?: boolean
}) {
  const ratio = value / max
  const valid = max > 0 && Number.isFinite(ratio)
  const fraction = valid ? Math.max(0, ratio) : 0
  const tone = !valid ? 'empty' : fraction > 1 ? 'over' : fraction === 1 ? 'full' : 'partial'
  const text = valid ? percentage.format(fraction) : '—'
  return (
    <section className="summary-progress" data-tone={tone} data-yield={yieldBar}>
      <h4>{label}<span>{text}</span></h4>
      <progress aria-label={label} aria-valuetext={valid ? text : 'Unavailable'}
        max={valid ? max : 1} value={valid ? Math.max(0, Math.min(value, max)) : 0} />
    </section>
  )
}
