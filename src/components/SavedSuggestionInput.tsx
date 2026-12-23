import { forwardRef, useId, type InputHTMLAttributes } from 'react'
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
    const options = useSavedFieldOptions(fieldKey, { enabled, context: contextKey, presets })
    return <>
      <Input placeholder="Type or choose saved value" {...props} ref={ref} list={listId} autoComplete="off" />
      <datalist id={listId}>
        {options.map(value => <option key={value} value={value} />)}
      </datalist>
    </>
  },
)
