import type { RemoveOption } from './PopupSelect'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Trash2 } from 'lucide-react'
import { TransactionDialog, Review, ConfirmDialog } from './TransactionDialog'
import { Button, Input, Field } from './UI'

const keyOf = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()

type Props = {
  label: string
  value: string
  removeOption?: RemoveOption | undefined
  choices: readonly string[]
  change: (value: string) => void
  required?: boolean
  disabled?: boolean | undefined
  error?: string | undefined
  hint?: string | undefined
  create?: (value: string) => Promise<string>
  numeric?: boolean
  minLength?: number
  maxLength?: number
}

export function ProductionSuggestion({
  label,
  value,
  choices,
  removeOption,
  change,
  required = true,
  disabled = false,
  error,
  hint,
  create,
  numeric,
  minLength = 1,
  maxLength = 100,
}: Props) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState('')
  const [remove, setRemove] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const filtered = choices.filter((x) => keyOf(x).includes(keyOf(search)))
  function start(text: string) {
    setDraft(text)
    setSearch(text)
    setFailure('')
    setOpen(true)
  }
  function choose(text: string) {
    change(text)
    setOpen(false)
  }
  async function save() {
    if (busy) return
    setBusy(true)
    setFailure('')
    try {
      if (remove) {
        await removeOption?.(remove)?.()
        if (value === remove) change('')
        setSearch('')
        setDraft('')
        return
      }
      const clean = draft.trim().replace(/\s+/g, ' ')
      if (!clean || clean === '_' || clean.length > maxLength) throw new Error('Enter a valid value.')
      if (numeric && (!/^\d+(\.\d+)?$/.test(clean) || Number(clean) <= 0 || !Number.isFinite(Number(clean))))
        throw new Error('Enter a positive size in inches.')
      const next = numeric ? String(Number(clean)) : clean
      const existing = choices.find((x) => keyOf(x) === keyOf(next))
      if (existing) choose(existing)
      else if (create) choose(await create(next))
      else if (clean.length < minLength) throw new Error('Enter at least ' + minLength + ' characters.')
      else choose(clean)
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : 'Unable to update options.')
    } finally {
      setBusy(false)
      setRemove('')
    }
  }
  const onEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void save()
    }
  }
  return (
    <>
      <Field label={label} required={required} error={error} hint={hint}>
        <button
          type="button"
          aria-label={label}
          className="popup-select__trigger"
          disabled={disabled}
          onClick={() => start('')}
          aria-haspopup="dialog"
          aria-expanded={open}
          onKeyDown={(event) => {
            if (
              event.key.length === 1 &&
              event.key.trim() &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey
            ) {
              event.preventDefault()
              start(event.key)
            }
          }}
        >
          <span>{value || 'Select ' + label.toLowerCase()}</span>
          <ChevronDown size={17} />
        </button>
      </Field>
      {open &&
        createPortal(
          <TransactionDialog
            open
            title={label}
            description={hint}
            closeDisabled={busy}
            onClose={() => setOpen(false)}
            summary={
              <Review
                label="Selected value"
                value={value || 'None'}
                rows={[
                  ['Matches', filtered.length],
                  ['New value', draft.trim() || '—'],
                ]}
              />
            }
            footer={
              <>
                <Button type="button" variant="secondary" disabled={busy} onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button type="button" loading={busy} disabled={!draft.trim()} onClick={() => void save()}>
                  {create ? 'Save & use' : 'Use value'}
                </Button>
              </>
            }
          >
            <div className="form-stack">
              <Input
                aria-label={'Search ' + label}
                placeholder={'Search or type ' + label.toLowerCase()}
                maxLength={maxLength}
                disabled={busy}
                value={search}
                onKeyDown={onEnter}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setDraft(event.target.value)
                }}
              />
              <div role="listbox" aria-label={label + ' options'} className="prod-options">
                {filtered.map((choice) => (
                  <div key={choice}>
                    <button
                      type="button"
                      disabled={busy}
                      role="option"
                      aria-selected={choice === value}
                      onClick={() => choose(choice)}
                    >
                      {choice}
                    </button>
                    {removeOption?.(choice) && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={'Remove ' + choice}
                        disabled={busy}
                        onClick={() => setRemove(choice)}
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                ))}
                {!filtered.length && <p>No matching options. Add a new value below.</p>}
              </div>
              <Field label={'New ' + label}>
                <Input
                  disabled={busy}
                  value={draft}
                  aria-label={'New ' + label}
                  maxLength={maxLength}
                  inputMode={numeric ? 'decimal' : 'text'}
                  onKeyDown={onEnter}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Field>
              {failure && <p role="alert">{failure}</p>}
            </div>
            {remove &&
              createPortal(
                <ConfirmDialog
                  open
                  destructive
                  title="Remove option?"
                  message={
                    'Remove ' + remove + ' from ' + label + ' options? Existing records keep their values.'
                  }
                  confirmLabel="Remove"
                  busy={busy}
                  onCancel={() => setRemove('')}
                  onConfirm={() => void save()}
                />,
                document.body,
              )}
          </TransactionDialog>,
          document.body,
        )}
    </>
  )
}
