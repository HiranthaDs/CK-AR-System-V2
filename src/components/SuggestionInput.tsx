import { forwardRef, useImperativeHandle, useRef, useState, type InputHTMLAttributes } from 'react'
import { normalizeSuggestion } from '../lib/fieldSuggestions'
import { useOptionKeys } from '../lib/useOptionKeys'
import { EntryMenu } from './EntryMenu'
import { Input } from './UI'
import { PopupSelect, type RemoveOption } from './PopupSelect'
import { Search } from 'lucide-react'

export type Suggestion = {
  id: string
  value: string
  detail?: string
  keywords?: string
  phone?: string | null
}
type Props = InputHTMLAttributes<HTMLInputElement> & {
  options: readonly (string | Suggestion)[]
  onPick?: (option: Suggestion) => void
  message?: string
  customLabel?: string
  removeOption?: RemoveOption
}

export const SuggestionInput = forwardRef<HTMLInputElement, Props>(function SuggestionInput(
  { options, onPick, message, customLabel, removeOption, ...props },
  ref,
) {
  const input = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => input.current!, [])
  const [term, setTerm] = useState<string | null>(null)
  const query = normalizeSuggestion(term ?? '')
  const digits = /^[+\d()\s-]+$/.test(query) ? query.replace(/\D/g, '') : ''
  const matches =
    term === null
      ? []
      : options
          .map((o): Suggestion => (typeof o === 'string' ? { id: o, value: o } : o))
          .filter(
            (o) =>
              (!props.maxLength || o.value.length <= props.maxLength) &&
              (normalizeSuggestion(o.value + ' ' + (o.keywords ?? '')).includes(query) ||
                (digits && o.phone?.replace(/\D/g, '').includes(digits))),
          )
          .sort(
            (a, b) =>
              Number(normalizeSuggestion(b.value).startsWith(query)) -
              Number(normalizeSuggestion(a.value).startsWith(query)),
          )
          .slice(0, 20)
  const open = term !== null && !props.disabled && !props.readOnly && (!!matches.length || !!message)
  function close() {
    setTerm(null)
  }
  function choose(option: Suggestion) {
    if (onPick) onPick(option)
    else if (input.current) {
      // Use the same native input event as typing for React Hook Form and controlled inputs.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input.current,
        option.value,
      )
      input.current.dispatchEvent(new Event('input', { bubbles: true }))
    }
    close()
  }
  const keys = useOptionKeys(matches, choose, close)
  function filter(value: string) {
    keys.reset()
    setTerm(value)
  }
  return (
    <span className={customLabel ? 'entry-input entry-input--custom' : 'entry-input'}>
      {!customLabel && <Search size={16} aria-hidden />}
      <Input
        placeholder="Type or choose saved value"
        {...props}
        ref={input}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={!!open}
        aria-controls={open ? keys.id : undefined}
        aria-activedescendant={open ? keys.activeId : undefined}
        onFocus={(e) => {
          props.onFocus?.(e)
          filter(e.currentTarget.value)
        }}
        onClick={(e) => {
          props.onClick?.(e)
          if (!open) filter(e.currentTarget.value)
        }}
        onChange={(e) => {
          props.onChange?.(e)
          filter(e.currentTarget.value)
        }}
        onBlur={(e) => {
          props.onBlur?.(e)
          close()
        }}
        onKeyDown={(e) => {
          props.onKeyDown?.(e)
          if (e.defaultPrevented || e.nativeEvent.isComposing) return
          if (!open && e.key === 'ArrowDown') filter('')
          if (!open) return
          if (!keys.keyDown(e, !!query && matches.length === 1) && e.key === 'Enter') close()
        }}
      />
      {customLabel && !props.readOnly && (
        <PopupSelect
          compact
          allowCustom
          label={customLabel}
          value=""
          readValue={() => input.current?.value ?? ''}
          searchPlaceholder={'Search or type ' + customLabel.toLowerCase()}
          customPlaceholder={'Type ' + customLabel.toLowerCase()}
          contextLabel="Choose a value below. New values are remembered when you save the form."
          disabled={!!props.disabled}
          maxLength={props.maxLength ?? 160}
          removeOption={removeOption}
          options={options.map((o) => {
            const value = typeof o === 'string' ? o : o.value
            return { value, label: value }
          })}
          onChange={(text) => choose({ id: text, value: text })}
        />
      )}
      {open && (
        <EntryMenu anchor={input} onDismiss={close}>
          <div className="remote-select__options" role="listbox" id={keys.id}>
            {matches.map((o, i) => (
              <button
                className="remote-select__option"
                type="button"
                role="option"
                tabIndex={-1}
                key={o.id}
                id={keys.optionId(i)}
                aria-selected={keys.active === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o)}
              >
                <span>
                  {o.value}
                  {o.detail && <small>{o.detail}</small>}
                </span>
              </button>
            ))}
          </div>
          {message && (
            <div className="remote-select__meta" role="status">
              {message}
            </div>
          )}
        </EntryMenu>
      )}
    </span>
  )
})
