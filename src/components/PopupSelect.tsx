import { Trash2, Check, ChevronDown, Search, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Input } from './UI'

export type RemoveOption = (value: string) => (() => Promise<void>) | undefined

export interface PopupSelectOption {
  value: string
  label: string
  description?: string
}

export function PopupSelect({
  label,
  value,
  onChange,
  options,
  removeOption,
  placeholder = 'Select an option',
  searchPlaceholder = 'Search options…',
  disabled = false,
  allowCustom = false,
  customPlaceholder = 'Type a custom value',
  maxLength = 160,
  createValue,
  contextLabel,
  createLabel = 'Use value',
  customInputMode = 'text',
}: {
  label: string
  value: string
  onChange: (value: string) => void
  removeOption?: RemoveOption | undefined
  options: readonly PopupSelectOption[]
  placeholder?: string
  searchPlaceholder?: string
  disabled?: boolean
  allowCustom?: boolean
  customPlaceholder?: string
  maxLength?: number
  createValue?: (raw: string) => Promise<string>
  contextLabel?: string | undefined
  createLabel?: string
  customInputMode?: 'text' | 'decimal'
}) {
  const titleId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const explicit = Boolean(createValue)
  const panelRef = useRef<HTMLElement>(null)
  const selected = options.find((option) => option.value === value)
  // Keep typing possible when a longer name starts with an existing option.
  const [typingCustom, setTypingCustom] = useState(false)
  const custom = Boolean(value) && (typingCustom || !selected)
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase()
    if (!term) return options
    return options.filter((option) =>
      `${option.label} ${option.description ?? ''}`.toLocaleLowerCase().includes(term),
    )
  }, [options, search])

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    document.body.classList.add('popup-select-open')
    const frame = window.requestAnimationFrame(() => {
      if (!document.activeElement?.closest('.popup-select__panel')) searchRef.current?.focus()
    })
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    if (!explicit) document.addEventListener('keydown', close)
    return () => {
      window.cancelAnimationFrame(frame)
      document.body.classList.remove('popup-select-open')
      document.removeEventListener('keydown', close)
      previous?.focus()
    }
  }, [open, explicit])

  useEffect(() => {
    if (!open || !explicit) return
    // The parent dialog also listens on document, even before the first paint.
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (!saving) setOpen(false)
      }
      if (event.key !== 'Tab' || !panelRef.current) return
      event.stopPropagation()
      const items = panelRef.current.querySelectorAll<HTMLElement>('button:enabled,input:enabled')
      const first = items[0]
      const last = items[items.length - 1]
      if (saving || !first || !last) event.preventDefault()
      else if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault()
        if (event.shiftKey) last.focus()
        else first.focus()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [open, explicit, saving])

  const choose = (next: string) => {
    onChange(next)
    setOpen(false)
    setSearch('')
  }

  // Explicit creation keeps a draft local until the server accepts it.
  async function commit() {
    if (!createValue || saving || !draft.trim()) return
    setSaving(true)
    try {
      choose(await createValue(draft))
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not save this option.')
    } finally {
      setSaving(false)
    }
  }
  async function removeChoice(option: PopupSelectOption, remove: () => Promise<void>) {
    if (!window.confirm('Remove “' + option.label + '” from ' + label + ' options? Existing records will keep their values.')) return
    setSaving(true)
    setFailure('')
    try {
      await remove()
      if (option.value === value) onChange('')
      setSearch('')
      setDraft('')
      searchRef.current?.focus()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not remove option.')
    } finally {
      setSaving(false)
    }
  }

  function start(next: string) {
    setFailure('')
    setTypingCustom(false)
    if (createValue) {
      setDraft(next)
      setSearch(next)
      setFailure('')
    }
    setOpen(true)
  }
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="popup-select__trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        aria-label={createValue ? label : undefined}
        onClick={() => start('')}
        onKeyDown={(event) => {
          if (
            createValue &&
            event.key.length === 1 &&
            event.key.trim() &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey
          ) {
            event.preventDefault()
            start(event.key)
          }
        }}
      >
        <span className={value ? '' : 'popup-select__placeholder'}>
          {selected?.label ?? (value || placeholder)}
        </span>
        <ChevronDown size={17} aria-hidden="true" />
      </button>
      {open
        ? createPortal(
            <div
              className="popup-select__backdrop"
              onKeyDown={(event) => {
                if (!createValue) return
                if (
                  event.key === 'Enter' &&
                  event.target instanceof HTMLInputElement &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  void commit()
                }
              }}
              onMouseDown={(event) => {
                if (!saving && event.target === event.currentTarget) setOpen(false)
              }}
            >
              <section
                ref={panelRef}
                className="popup-select__panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
              >
                <header className="popup-select__header">
                  <div>
                    <strong id={titleId}>{label}</strong>
                    <small>{contextLabel || 'Search, review, then choose once.'}</small>
                  </div>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={saving}
                    onClick={() => setOpen(false)}
                    aria-label={`Close ${label}`}
                  >
                    <X size={18} />
                  </button>
                </header>
                <label className="popup-select__search">
                  <Search size={17} aria-hidden="true" />
                  <Input
                    ref={searchRef}
                    value={search}
                    disabled={saving}
                    maxLength={createValue ? maxLength : undefined}
                    onChange={(event) => {
                      setSearch(event.target.value)
                      if (createValue) {
                        setDraft(event.target.value)
                        setFailure('')
                      }
                    }}
                    placeholder={searchPlaceholder}
                    aria-label={`Search ${label}`}
                  />
                  {search ? (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setSearch('')
                        setDraft('')
                        setFailure('')
                      }}
                      aria-label={`Clear ${label} search`}
                    >
                      <X size={15} />
                    </button>
                  ) : null}
                </label>
                <div className="popup-select__results" role="listbox" aria-label={`${label} options`}>
                  {!filtered.length ? (
                    <div className="popup-select__empty">
                      No matching options.{' '}
                      {allowCustom ? 'Enter a custom value below.' : 'Try another search.'}
                    </div>
                  ) : null}
                  {failure && !createValue && <small role="alert" className="field__error">{failure}</small>}
                  {filtered.map((option) => {
                    const active = option.value === value
                    const remove = removeOption?.(option.value)
                    return (
                      <div key={option.value} className="popup-select__row">
                        <button
                          type="button"
                          role="option"
                          aria-selected={active}
                          className={
                            active
                              ? 'popup-select__option popup-select__option--active'
                              : 'popup-select__option'
                          }
                          disabled={saving}
                          onClick={() => choose(option.value)}
                        >
                          <span>
                            <strong>{option.label}</strong>
                            {option.description ? <small>{option.description}</small> : null}
                          </span>
                          {active ? <Check size={18} aria-hidden="true" /> : null}
                        </button>
                        {remove && <button type="button" className="popup-select__remove"
                          disabled={saving} aria-label={'Remove ' + option.label} title="Remove custom option"
                          onClick={() => void removeChoice(option, remove)}>
                          <Trash2 size={17} aria-hidden="true" />
                        </button>}
                      </div>
                    )
                  })}
                </div>
                {createValue ? (
                  <div className="popup-select__custom">
                    <span>Custom value</span>
                    <div>
                      <Input
                        aria-label={'New ' + label}
                        value={draft}
                        maxLength={maxLength}
                        inputMode={customInputMode}
                        placeholder={customPlaceholder}
                        disabled={saving}
                        onChange={(event) => {
                          setDraft(event.target.value)
                          setFailure('')
                        }}
                      />
                      <button
                        type="button"
                        className="button button--primary button--small"
                        disabled={saving || !draft.trim()}
                        onClick={() => void commit()}
                      >
                        {saving ? 'Saving…' : createLabel}
                      </button>
                    </div>
                    {failure && (
                      <small role="alert" className="field__error">
                        {failure}
                      </small>
                    )}
                  </div>
                ) : allowCustom ? (
                  <div className="popup-select__custom">
                    <span>Custom value</span>
                    <div>
                      <Input
                        value={custom ? value : ''}
                        maxLength={maxLength}
                        placeholder={customPlaceholder}
                        onChange={(event) => {
                          setTypingCustom(true)
                          onChange(event.target.value.slice(0, maxLength))
                        }}
                      />
                      <button
                        type="button"
                        className="button button--primary button--small"
                        disabled={!custom || !value.trim()}
                        onClick={() => choose(value.trim())}
                      >
                        Use value
                      </button>
                    </div>
                  </div>
                ) : null}
                {value ? (
                  <footer className="popup-select__footer">
                    <button
                      type="button"
                      className="button button--ghost button--small"
                      disabled={saving}
                      onClick={() => choose('')}
                    >
                      Clear selection
                    </button>
                  </footer>
                ) : null}
              </section>
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
