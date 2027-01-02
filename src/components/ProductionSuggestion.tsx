import { PopupSelect, type RemoveOption } from './PopupSelect'
import { Field } from './UI'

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
  return (
    <Field label={label} required={required} error={error} hint={hint}>
      <PopupSelect
        label={label}
        value={value}
        onChange={change}
        allowCustom
        options={choices.map((text) => ({ value: text, label: text }))}
        placeholder={'Select ' + label.toLowerCase()}
        disabled={disabled}
        searchPlaceholder={'Search or type ' + label.toLowerCase()}
        customPlaceholder={'Type ' + label.toLowerCase()}
        maxLength={maxLength}
        minLength={minLength}
        customInputMode={numeric ? 'decimal' : 'text'}
        createValue={create}
        createLabel={create ? 'Save & use' : 'Use value'}
        contextLabel={hint}
        removeOption={removeOption}
      />
    </Field>
  )
}
