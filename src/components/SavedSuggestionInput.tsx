import { forwardRef, useId, useState, type InputHTMLAttributes } from 'react'
import { useSavedFieldOptions, type SavedField } from '../lib/fieldSuggestions'
import { Input } from './UI'

interface SavedSuggestionInputProps extends InputHTMLAttributes<HTMLInputElement> {
  fieldKey: SavedField
  enabled?: boolean
  contextKey?: string
  presets?: readonly string[]
}

/** A free-text input with previously saved values available as browser suggestions. */
export const SavedSuggestionInput = forwardRef<HTMLInputElement, SavedSuggestionInputProps>(
  function SavedSuggestionInput({ fieldKey, enabled = true, contextKey = '', presets = [], ...props }, ref) {
    const listId = useId()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const { options, removeOption } = useSavedFieldOptions(fieldKey, { enabled, context: contextKey, presets })
    const custom = options.filter(value => removeOption(value))
    async function removeSaved(value: string) {
      if (!window.confirm('Remove “' + value + '” from saved options? Existing records will keep their values.')) return
      setBusy(true)
      setError('')
      try { await removeOption(value)?.() }
      catch (e) { setError(e instanceof Error ? e.message : 'Could not remove option.') }
      finally { setBusy(false) }
    }
    return <>
      <Input placeholder="Type or choose saved value" {...props} ref={ref} list={listId} autoComplete="off" />
      <datalist id={listId}>
        {options.map(value => <option key={value} value={value} />)}
      </datalist>
      {custom.length > 0 && !props.disabled && !props.readOnly && <details>
        <summary>Manage saved options</summary>
        {custom.map(value => <div key={value} className="popup-select__row">
          <button type="button" disabled={busy} className="button button--ghost button--small"
            onClick={() => void removeSaved(value)}>Remove {value}</button>
        </div>)}
        {error && <small role="alert">{error}</small>}
      </details>}
    </>
  },
)
