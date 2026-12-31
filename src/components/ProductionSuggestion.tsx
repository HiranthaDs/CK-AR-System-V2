import { PopupSelect, type RemoveOption } from './PopupSelect'
import { Field } from './UI'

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
  return (
    <Field label={label} required={required} error={error} hint={hint}>
      <PopupSelect
        contextLabel={hint}
        label={label}
        value={value}
        onChange={change}
        options={choices.map((option) => ({ value: option, label: option }))}
        disabled={disabled}
        maxLength={maxLength}
        removeOption={removeOption}
        allowCustom
        placeholder={'Select ' + label.toLowerCase()}
        searchPlaceholder={'Search or type ' + label.toLowerCase()}
        customPlaceholder={'Type ' + label.toLowerCase()}
        createLabel={create ? 'Save & use' : 'Use value'}
        customInputMode={numeric ? 'decimal' : 'text'}
        createValue={async (raw) => {
          const clean = raw.trim().replace(/\s+/g, ' ')
          if (!clean || clean === '_' || clean.length > maxLength) throw new Error('Enter a valid value.')
          if (
            numeric &&
            (!/^\d+(\.\d+)?$/.test(clean) || Number(clean) <= 0 || !Number.isFinite(Number(clean)))
          )
            throw new Error('Enter a positive size in inches.')
          const next = numeric ? String(Number(clean)) : clean
          const existing = choices.find((option) => keyOf(option) === keyOf(next))
          if (existing) return existing
          if (create) return create(next)
          if (clean.length < minLength) throw new Error('Enter at least two characters.')
          return clean
        }}
      />
    </Field>
  )
}
