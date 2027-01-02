import { forwardRef, type InputHTMLAttributes } from 'react'
import { useSavedFieldOptions, type SavedField } from '../lib/fieldSuggestions'
import { SuggestionInput } from './SuggestionInput'

interface SavedSuggestionInputProps extends InputHTMLAttributes<HTMLInputElement> {
  fieldKey: SavedField
  enabled?: boolean
  contextKey?: string
  presets?: readonly string[]
}

const labels: Record<SavedField, string> = {
  job_role: 'Job role',
  department: 'Department',
  bank_name: 'Bank',
  bank_branch: 'Branch',
  cheque_bank: 'Bank',
  mold_location: 'Location',
  catalog_material: 'Material',
  catalog_colours: 'Available colours',
  catalog_dimensions: 'Dimensions',
  catalog_packaging: 'Packaging',
  product_category: 'Product category',
  machine: 'Machine',
  conversion_work_type: 'Work type',
  bulk_rm_type: 'Bulk RM type',
}

/** Offer inline suggestions and the full custom-value picker on the same form input. */
export const SavedSuggestionInput = forwardRef<HTMLInputElement, SavedSuggestionInputProps>(
  function SavedSuggestionInput({ fieldKey, enabled = true, contextKey = '', presets = [], ...props }, ref) {
    const { options, removeOption } = useSavedFieldOptions(fieldKey, {
      enabled,
      context: contextKey,
      presets,
    })
    return (
      <SuggestionInput
        {...props}
        ref={ref}
        options={options}
        customLabel={labels[fieldKey]}
        removeOption={removeOption}
      />
    )
  },
)
