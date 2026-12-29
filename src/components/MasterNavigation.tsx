import { Button, Select } from './UI'

// Use the existing Attendance section and sub-section patterns without modifying Attendance.
export function MasterNavigation<T extends string>({
  label,
  items,
  value,
  onChange,
  secondary = false,
}: {
  label: string
  items: readonly T[]
  value: T
  onChange: (next: T) => void
  secondary?: boolean
}) {
  return (
    <nav aria-label={label} className={secondary ? 'attendance-subnav master-subnav' : 'attendance-nav'}>
      <Select
        className="attendance-mobile"
        aria-label={label}
        value={value}
        onChange={(event) => {
          const next = items.find((item) => item === event.target.value)
          if (next) onChange(next)
        }}
      >
        {items.map((item) => (
          <option key={item}>{item}</option>
        ))}
      </Select>
      {items.map((item) => (
        <Button
          key={item}
          size="small"
          aria-pressed={value === item}
          variant={value === item ? 'primary' : secondary ? 'secondary' : 'ghost'}
          onClick={() => onChange(item)}
        >
          {item}
        </Button>
      ))}
    </nav>
  )
}
