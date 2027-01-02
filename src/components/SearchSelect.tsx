import { forwardRef, useLayoutEffect, useRef, useState, type SelectHTMLAttributes } from 'react'
import { Search, X } from 'lucide-react'
import { useOptionKeys } from '../lib/useOptionKeys'
import { EntryMenu } from './EntryMenu'
import { Select } from './UI'

// Keep the native field as the source of truth for FormData, validation and form refs.
export const SearchSelect = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function SearchSelect(props, ref) {
    const container = useRef<HTMLSpanElement>(null)
    const [term, setTerm] = useState<string | null>(null)
    const [choices, setChoices] = useState<{ value: string; label: string }[]>([])
    const open = term !== null && !props.disabled
    useLayoutEffect(() => {
      const field = container.current?.querySelector('select')
      if (!open || !field) return
      function update() {
        setChoices(
          Array.from(field!.options)
            .filter(
              (o) =>
                (o.value || field!.value) &&
                !o.matches(':disabled') &&
                !o.hidden &&
                !o.closest('optgroup[hidden]'),
            )
            .map(({ value, label }) => ({
              value,
              label: !value && field!.required ? 'Clear selection' : label,
            }))
            .sort((a, b) => Number(!a.value) - Number(!b.value)),
        )
      }
      update()
      const observer = new MutationObserver(update)
      observer.observe(field, { childList: true, subtree: true, attributes: true, characterData: true })
      return () => observer.disconnect()
    }, [open])
    const words = term?.trim().toLowerCase().split(/\s+/) ?? []
    const matches = choices.filter((o) => words.every((w) => o.label.toLowerCase().includes(w)))
    function close() {
      setTerm(null)
      container.current?.querySelector('select')?.focus()
    }
    function choose({ value }: { value: string }) {
      const field = container.current?.querySelector('select')
      if (
        !field ||
        field.disabled ||
        !Array.from(field.options).some(
          (o) => o.value === value && !o.matches(':disabled') && !o.hidden && !o.closest('optgroup[hidden]'),
        )
      )
        return
      if (field.value !== value) {
        field.value = value
        field.dispatchEvent(new Event('change', { bubbles: true }))
      }
      close()
    }
    const keys = useOptionKeys(matches, choose, close)
    function filter(text: string) {
      keys.reset()
      setTerm(text)
    }
    return (
      <span className="search-select" ref={container}>
        <Select
          {...props}
          ref={ref}
          aria-expanded={open}
          aria-controls={open ? keys.id : undefined}
          onMouseDown={(event) => {
            props.onMouseDown?.(event)
            if (event.defaultPrevented || event.button !== 0 || props.disabled || props.multiple) return
            event.preventDefault()
            if (open) close()
            else filter('')
          }}
          onKeyDown={(event) => {
            props.onKeyDown?.(event)
            if (!event.defaultPrevented && [' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
              event.preventDefault()
              filter('')
              return
            }
            if (
              event.defaultPrevented ||
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              event.key.length !== 1 ||
              !event.key.trim() ||
              event.nativeEvent.isComposing
            )
              return
            event.preventDefault()
            filter(event.key)
          }}
          onChange={(event) => {
            props.onChange?.(event)
            setTerm(null)
          }}
        />
        <button
          type="button"
          tabIndex={-1}
          disabled={props.disabled}
          title="Search options or type on the field"
          aria-label={open ? 'Close search' : 'Search options'}
          aria-expanded={open}
          onClick={() => (open ? close() : filter(''))}
        >
          {open ? <X size={16} /> : <Search size={16} />}
        </button>
        {open && (
          <EntryMenu anchor={container} onDismiss={() => setTerm(null)}>
            <div className="remote-select__search">
              <Search size={17} />
              <input
                type="search"
                autoFocus
                className="input"
                placeholder="Filter options…"
                aria-label="Filter options"
                role="combobox"
                aria-expanded
                aria-controls={keys.id}
                aria-activedescendant={keys.activeId}
                autoComplete="off"
                value={term}
                onChange={(event) => filter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Tab') close()
                  else keys.keyDown(event, true)
                }}
              />
            </div>
            <div className="remote-select__options" role="listbox" id={keys.id}>
              {matches.map((item, i) => (
                <button
                  type="button"
                  key={item.value}
                  className="remote-select__option"
                  tabIndex={-1}
                  role="option"
                  id={keys.optionId(i)}
                  aria-selected={keys.active === i}
                  onClick={() => choose(item)}
                >
                  <span>{item.label}</span>
                </button>
              ))}
              {!matches.length && (
                <small role="status" className="remote-select__state">
                  No matching options
                </small>
              )}
            </div>
          </EntryMenu>
        )}
      </span>
    )
  },
)
