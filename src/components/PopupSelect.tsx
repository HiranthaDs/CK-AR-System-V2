import { Trash2, Check, ChevronDown, Search, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { normalizeSuggestion } from '../lib/fieldSuggestions'
import { useOptionKeys } from '../lib/useOptionKeys'
import { Dialog, ConfirmDialog } from './Dialog'
import { createPortal } from 'react-dom'
import { Button, Input } from './UI'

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
  minLength = 1,
  maxLength = 160,
  createValue,
  contextLabel,
  createLabel = 'Use value',
  customInputMode = 'text',
  compact = false,
  readValue,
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
  minLength?: number
  maxLength?: number
  createValue?: ((raw: string) => Promise<string>) | undefined
  contextLabel?: string | undefined
  createLabel?: string
  customInputMode?: 'text' | 'decimal'
  compact?: boolean
  readValue?: () => string
}) {
  const [draft, setDraft] = useState('')
  const customRef = useRef<HTMLInputElement>(null)
  const [initialValue, setInitialValue] = useState('')
  const current = readValue ? initialValue : value
  const searchRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState('')
  const [removing, setRemoving] = useState<PopupSelectOption>()
  const selected = options.find((o) => o.value === value)
  const term = normalizeSuggestion(search)
  const filtered = options.filter((o) =>
    normalizeSuggestion(o.label + ' ' + (o.description ?? '')).includes(term),
  )
  if (term)
    filtered.sort(
      (a, b) => Number(normalizeSuggestion(b.label) === term) - Number(normalizeSuggestion(a.label) === term),
    )
  const custom = allowCustom || !!createValue
  const close = () => setOpen(false)
  function choose(next: string) {
    if (compact || next !== value) onChange(next)
    close()
  }
  const keys = useOptionKeys(filtered, (o) => choose(o.value), close)
  function filter(text: string) {
    keys.reset()
    setFailure('')
    setSearch(text)
    setDraft(text)
  }
  function start(text: string) {
    if (readValue) setInitialValue(readValue())
    filter(text)
    setOpen(true)
  }
  async function commit() {
    if (!custom || saving || !draft.trim()) return
    const clean = draft.trim().replace(/\s+/g, ' ')
    const numeric = customInputMode === 'decimal'
    if (numeric && (!/^\d+(\.\d+)?$/.test(clean) || Number(clean) <= 0 || !Number.isFinite(Number(clean))))
      return setFailure('Enter a positive size in inches.')
    const next = numeric ? String(Number(clean)) : clean
    const existing = options.find((o) => normalizeSuggestion(o.label) === normalizeSuggestion(next))
    if (existing) return choose(existing.value)
    if (clean === '_' || clean.length < minLength || clean.length > maxLength)
      return setFailure(`Enter a valid value of ${minLength} to ${maxLength} characters.`)
    setSaving(true)
    try {
      choose(createValue ? await createValue(next) : next)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not save this option.')
    } finally {
      setSaving(false)
    }
  }
  async function removeChoice() {
    if (!removing || saving) return
    setSaving(true)
    try {
      await removeOption?.(removing.value)?.()
      if (!compact && removing.value === value) onChange('')
      filter('')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not remove option.')
    } finally {
      setSaving(false)
      setRemoving(undefined)
    }
  }
  return (
    <>
      <button
        type="button"
        className={compact ? 'entry-expand' : 'popup-select__trigger'}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        aria-label={compact ? 'Choose or add ' + label : custom ? label : undefined}
        onClick={() => start('')}
        onKeyDown={(e) => {
          if (
            e.key.length === 1 &&
            e.key.trim() &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault()
            start(e.key)
          }
        }}
      >
        {!compact && (
          <span className={value ? '' : 'popup-select__placeholder'}>
            {selected?.label ?? (value || placeholder)}
          </span>
        )}
        <ChevronDown size={17} aria-hidden />
      </button>
      {open &&
        createPortal(
          <Dialog
            open
            title={label}
            size="small"
            panelClassName="entry-choice"
            onClose={close}
            closeDisabled={saving}
            description={contextLabel || 'Search, review, then choose once.'}
            footer={
              custom && (
                <div className="entry-choice__actions">
                  <div>
                    <span>Custom value</span>
                    {current && (
                      <button
                        className="entry-choice__clear"
                        type="button"
                        disabled={saving}
                        onClick={() => choose('')}
                      >
                        Clear selection
                      </button>
                    )}
                  </div>
                  <div>
                    <Input
                      ref={customRef}
                      aria-label={'New ' + label}
                      placeholder={customPlaceholder}
                      value={draft}
                      maxLength={maxLength}
                      autoComplete="off"
                      inputMode={customInputMode}
                      disabled={saving}
                      onChange={(e) => {
                        setDraft(e.target.value)
                        setFailure('')
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault()
                          void commit()
                        }
                      }}
                    />
                    <Button
                      type="button"
                      size="small"
                      loading={saving}
                      disabled={!draft.trim()}
                      onClick={() => void commit()}
                    >
                      {createLabel}
                    </Button>
                  </div>
                  {failure && (
                    <small role="alert" className="field__error">
                      {failure}
                    </small>
                  )}
                </div>
              )
            }
          >
            <div className="popup-select__search">
              <Search size={17} aria-hidden />
              <Input
                ref={searchRef}
                data-initial-focus
                disabled={saving}
                value={search}
                autoComplete="off"
                maxLength={custom ? maxLength : undefined}
                inputMode={customInputMode}
                placeholder={searchPlaceholder}
                aria-label={'Search ' + label}
                aria-controls={keys.id}
                aria-activedescendant={keys.activeId}
                onChange={(e) => filter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return
                  if (!keys.keyDown(e, !custom || !!term) && e.key === 'Enter' && custom) {
                    if (createValue) customRef.current?.focus()
                    else void commit()
                  }
                }}
              />
              {search && (
                <button
                  type="button"
                  disabled={saving}
                  aria-label={'Clear ' + label + ' search'}
                  onClick={() => {
                    filter('')
                    searchRef.current?.focus()
                  }}
                >
                  <X size={15} />
                </button>
              )}
            </div>
            <div
              className="popup-select__results"
              id={keys.id}
              role="listbox"
              aria-label={label + ' options'}
            >
              {!filtered.length && (
                <div className="popup-select__empty">
                  {custom
                    ? 'No saved match. Confirm below to use this value.'
                    : 'No matching options. Try another search.'}
                </div>
              )}
              {filtered.map((option, index) => {
                const active = option.value === current
                return (
                  <div key={option.value} className="popup-select__row">
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      id={keys.optionId(index)}
                      data-highlight={index === keys.active}
                      className={
                        active ? 'popup-select__option popup-select__option--active' : 'popup-select__option'
                      }
                      disabled={saving}
                      onClick={() => choose(option.value)}
                    >
                      <span>
                        <strong>{option.label}</strong>
                        {option.description && <small>{option.description}</small>}
                      </span>
                      {active && <Check size={18} aria-hidden />}
                    </button>
                    {removeOption?.(option.value) && (
                      <button
                        type="button"
                        className="popup-select__remove"
                        disabled={saving}
                        aria-label={'Remove ' + option.label}
                        title="Remove custom option"
                        onClick={() => setRemoving(option)}
                      >
                        <Trash2 size={17} aria-hidden />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </Dialog>,
          document.body,
        )}
      {removing &&
        createPortal(
          <ConfirmDialog
            open
            destructive
            title="Remove option?"
            message={`Remove “${removing.label}” from ${label} options? Existing records keep their values.`}
            confirmLabel="Remove"
            busy={saving}
            onCancel={() => setRemoving(undefined)}
            onConfirm={() => void removeChoice()}
          />,
          document.body,
        )}
    </>
  )
}
