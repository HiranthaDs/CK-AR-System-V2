import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button, Card, SectionTitle } from './UI'

type Props = {
  dates: (string | undefined)[]
  today: string
  from: string
  to: string
  select: (date: string) => void
}

// Calendar keys are Colombo civil dates. UTC arithmetic keeps browsers in other zones on the same day.
export function MachineCalendar({ dates, today, from, to, select }: Props) {
  const first = (date: string) => Date.parse(date.slice(0, 7) + '-01T00:00:00Z')
  const [month, setMonth] = useState(() => first(from || today))
  const start = new Date(month)
  const move = (step: number) => Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + step, 1)
  const count = new Map<string, number>()
  for (const date of dates) if (date) count.set(date, (count.get(date) ?? 0) + 1)
  const title = start.toLocaleDateString('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' })
  return (
    <Card className="mo-calendar">
      <SectionTitle
        title={title}
        description="Select a day to filter the schedule below."
        actions={
          <div className="row-actions">
            <Button
              size="small"
              variant="secondary"
              aria-label="Previous month"
              icon={ChevronLeft}
              onClick={() => setMonth(move(-1))}
            />
            <Button
              size="small"
              variant="secondary"
              onClick={() => {
                setMonth(first(today))
                select(today)
              }}
            >
              Today
            </Button>
            <Button
              size="small"
              variant="secondary"
              aria-label="Next month"
              icon={ChevronRight}
              onClick={() => setMonth(move(1))}
            />
          </div>
        }
      />
      <div className="mo-days">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <strong key={d}>{d}</strong>
        ))}
        {Array.from({ length: (move(1) - month) / 86400000 }, (_, i) => {
          const date = new Date(month + i * 86400000).toISOString().slice(0, 10)
          const n = count.get(date) ?? 0
          return (
            <button
              key={date}
              style={i ? undefined : { gridColumnStart: ((start.getUTCDay() + 6) % 7) + 1 }}
              aria-label={date + ' · ' + n + ' scheduled'}
              aria-current={date === today ? 'date' : undefined}
              aria-pressed={!!(from || to) && date >= from && (!to || date <= to)}
              onClick={() => select(from === date && to === date ? '' : date)}
            >
              {i + 1}
              {n > 0 && <b>{n}</b>}
            </button>
          )
        })}
      </div>
    </Card>
  )
}
