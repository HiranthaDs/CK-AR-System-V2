import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, LoaderCircle, Search, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { EntryMenu } from './EntryMenu'
import { useOptionKeys } from '../lib/useOptionKeys'
import { api, getActiveCompanyId, type ApiQuery } from '../lib/api'
import { useDebouncedSearch } from '../lib/useDebouncedSearch'
import { Field, Input } from './UI'

interface RemoteSelectProps<T> {
  label: string
  endpoint: string
  queryKey: string
  value: string
  onChange: (value: string) => void
  onSelectItem?: (item: T | undefined) => void
  optionValue: (item: T) => string
  optionLabel: (item: T) => string
  query?: ApiQuery | undefined
  required?: boolean | undefined
  disabled?: boolean | undefined
  error?: string | undefined
  selectedLabel?: string | undefined
  placeholder?: string | undefined
  searchPlaceholder?: string | undefined
  compact?: boolean | undefined
}

/** Searchable, server-filtered popup picker for large master tables. */
export function RemoteSelect<T>({
  label,
  endpoint,
  queryKey,
  value,
  onChange,
  onSelectItem,
  optionValue,
  optionLabel,
  query,
  required,
  disabled,
  error,
  selectedLabel,
  placeholder = 'Search ' + label.toLowerCase() + '…',
  searchPlaceholder = endpoint === '/employees'
    ? 'Search by name or employee number'
    : endpoint.startsWith('/inventory/')
      ? 'Search by name, SKU or type'
      : 'Type to filter…',
  compact = false,
}: RemoteSelectProps<T>) {
  const company = getActiveCompanyId()
  const [picked, setPicked] = useState<{ company: string | null; item: T }>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebouncedSearch(search)
  const pending = search.trim() !== debouncedSearch

  const result = useQuery({
    queryKey: ['lookup', queryKey, company, endpoint, query ?? {}, debouncedSearch],
    queryFn: ({ signal }) =>
      api.list<T>(
        endpoint,
        {
          ...query,
          q: debouncedSearch,
          page: 1,
          page_size: 50,
          descending: false,
        },
        signal,
      ),
    enabled: !disabled && (open || !!value),
    staleTime: 30_000,
  })
  const options = pending ? [] : (result.data?.items ?? [])
  const selectedItem =
    options.find((item) => optionValue(item) === value) ??
    (picked?.company === company && optionValue(picked.item) === value ? picked.item : undefined)
  const displayValue = selectedItem
    ? optionLabel(selectedItem)
    : value
      ? selectedLabel || `Selected · ${value.slice(0, 8)}`
      : placeholder

  function dismiss() {
    setOpen(false)
    setSearch('')
  }
  function close() {
    dismiss()
    triggerRef.current?.focus()
  }
  function choose(item: T | undefined) {
    const nextValue = item ? optionValue(item) : ''
    setPicked(item ? { company, item } : undefined)
    if (nextValue !== value) {
      onChange(nextValue)
      onSelectItem?.(item)
    }
    close()
  }
  const keys = useOptionKeys(options, choose, close)
  function filter(next: string) {
    keys.reset()
    setSearch(next)
  }
  function start(text: string) {
    filter(text)
    setOpen(true)
    if (result.isError) void result.refetch()
  }

  const control = (
    <div className={`remote-select${compact ? ' remote-select--compact' : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        className="remote-select__trigger"
        role="combobox"
        aria-label={label}
        aria-controls={keys.id}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-invalid={Boolean(error)}
        disabled={disabled}
        onClick={() => (open ? dismiss() : start(''))}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            start('')
          } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
            event.preventDefault()
            start(event.key)
          }
        }}
      >
        <Search size={16} aria-hidden />
        <span className={value ? undefined : 'remote-select__placeholder'}>{displayValue}</span>
        {result.isFetching ? (
          <LoaderCircle className="spin" size={16} aria-label="Loading options" />
        ) : (
          <ChevronDown
            className={
              open ? 'remote-select__chevron remote-select__chevron--open' : 'remote-select__chevron'
            }
            size={17}
            aria-hidden="true"
          />
        )}
      </button>
      {result.isError && !open ? (
        <span className="field__error">Could not load options. Open the picker to retry.</span>
      ) : null}
      {open && !disabled && (
        <EntryMenu anchor={triggerRef} onDismiss={dismiss}>
          <div className="remote-select__search">
            <Search size={17} aria-hidden="true" />
            <Input
              ref={searchRef}
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls={keys.id}
              aria-activedescendant={keys.activeId}
              onKeyDown={(event) => {
                if (event.key === 'Tab') close()
                else keys.keyDown(event, true)
              }}
              value={search}
              onChange={(event) => filter(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={`Search ${label}`}
              autoComplete="off"
            />
            {search ? (
              <button
                type="button"
                className="remote-select__clear"
                onClick={() => {
                  filter('')
                  searchRef.current?.focus()
                }}
                aria-label={`Clear ${label} search`}
              >
                <X size={15} />
              </button>
            ) : null}
          </div>
          <div className="remote-select__meta">
            <span>
              {pending
                ? 'Searching…'
                : debouncedSearch
                  ? `Results for “${debouncedSearch}”`
                  : `Choose ${label.toLowerCase()}`}
            </span>
            <small role="status">
              {pending
                ? ''
                : (result.data?.total ?? 0) > options.length
                  ? `First ${options.length} of ${result.data?.total}`
                  : `${options.length} found`}
            </small>
          </div>
          <div className="remote-select__options" id={keys.id} role="listbox" aria-label={`${label} options`}>
            {!required && value ? (
              <button
                type="button"
                className="remote-select__option remote-select__option--clear"
                role="option"
                aria-selected="false"
                onClick={() => choose(undefined)}
              >
                Clear selection
              </button>
            ) : null}
            {(pending || result.isLoading) && !options.length ? (
              <div className="remote-select__state">
                <LoaderCircle className="spin" size={19} />
                Loading options…
              </div>
            ) : null}
            {!pending && result.isError ? (
              <div className="remote-select__state remote-select__state--error">
                Options could not be loaded. Change the search to retry.
              </div>
            ) : null}
            {!pending && !result.isLoading && !result.isError && !options.length ? (
              <div className="remote-select__state">No matching records found.</div>
            ) : null}
            {options.map((item, index) => {
              const option = optionValue(item)
              const selected = option === value
              return (
                <button
                  type="button"
                  className={`remote-select__option${selected ? ' remote-select__option--selected' : ''}`}
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  id={keys.optionId(index)}
                  data-highlight={index === keys.active}
                  key={option}
                  onClick={() => choose(item)}
                >
                  <span>{optionLabel(item)}</span>
                  {selected ? <Check size={17} aria-hidden="true" /> : null}
                </button>
              )
            })}
          </div>
        </EntryMenu>
      )}
    </div>
  )

  if (compact) return control

  return (
    <Field label={label} required={required} error={error}>
      {control}
    </Field>
  )
}
