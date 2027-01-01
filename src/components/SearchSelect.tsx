import { forwardRef, useRef, useState, type SelectHTMLAttributes } from 'react'
import { Search, X } from 'lucide-react'
import { Select } from './UI'

// Keep the native field as the source of truth for FormData, validation and form refs.
export const SearchSelect = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function SearchSelect(props, ref) {
    const container = useRef<HTMLSpanElement>(null)
    const [term, setTerm] = useState<string | null>(null)
    const [matches, setMatches] = useState<{ value: string; label: string }[]>([])
    const select = () => container.current?.querySelector('select')
    function filter(value: string) {
      setTerm(value)
      const query = value.trim().toLocaleLowerCase()
      setMatches(
        Array.from(select()?.options ?? [])
          .filter(
            (option) =>
              option.value &&
              !option.matches(':disabled') &&
              !option.hidden &&
              option.label.toLocaleLowerCase().includes(query),
          )
          .slice(0, 20)
          .map(({ value, label }) => ({ value, label })),
      )
    }
    function choose(value?: string) {
      const field = select()
      if (!field) return
      if (value !== undefined) {
        const option = Array.from(field.options).find(
          (option) => option.value === value && !option.matches(':disabled'),
        )
        if (!option || field.disabled) return
        field.value = value
        field.dispatchEvent(new Event('change', { bubbles: true }))
      }
      setTerm(null)
      field.focus()
    }
    return (
      <span className="search-select" ref={container}>
        <Select
          {...props}
          ref={ref}
          onChange={(event) => {
            props.onChange?.(event)
            setTerm(null)
          }}
        />
        <button
          type="button"
          disabled={props.disabled}
          aria-label={term === null ? 'Search options' : 'Close search'}
          aria-expanded={term !== null}
          onClick={() => (term === null ? filter('') : choose())}
        >
          {term === null ? <Search size={15} /> : <X size={15} />}
        </button>
        {term !== null && !props.disabled && (
          <span
            className="search-results"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                choose()
              }
            }}
          >
            <input
              type="search"
              autoFocus
              className="input"
              placeholder="Filter options…"
              aria-label="Filter options"
              value={term}
              onChange={(event) => filter(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                if (matches[0]) choose(matches[0].value)
              }}
            />
            {matches.map((item) => (
              <button type="button" key={item.value} onClick={() => choose(item.value)}>
                {item.label}
              </button>
            ))}
            {!matches.length && <small role="status">No matching options</small>}
          </span>
        )}
      </span>
    )
  },
)
