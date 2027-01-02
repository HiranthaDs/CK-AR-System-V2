import { useState } from 'react'
import { getActiveCompanyId } from '../lib/api'
import { useMaster } from '../lib/productionMaster'
import { SuggestionInput } from './SuggestionInput'
import { mergeFieldOptions } from '../lib/fieldSuggestions'
import './orderFlow.css'

type Contact = {
  id: string
  name: string
  phone: string | null
  address: string | null
  email: string | null
}
type Props = {
  company?: string
  name: string
  value: string
  change: (name: string, contact: Contact | null) => void
}
export function CustomerInput({ company = getActiveCompanyId() ?? '', name, value, change }: Props) {
  const [open, setOpen] = useState(false)
  const query = useMaster<Contact>(company, '/sales-customers', open && !!company)
  const contacts = query.data ?? []
  return (
    <SuggestionInput
      required
      maxLength={160}
      name={name}
      value={value}
      placeholder="Find a customer or type a new name"
      onFocus={() => setOpen(true)}
      onChange={(event) => change(event.target.value, null)}
      options={contacts.map((c) => ({
        id: c.id,
        value: c.name,
        phone: c.phone,
        detail: [c.phone, c.address || c.email].filter(Boolean).join(' · ') || 'Name only',
      }))}
      onPick={(option) => change(option.value, contacts.find((c) => c.id === option.id) ?? null)}
      message={
        query.isError
          ? 'Customer history unavailable. Enter details manually.'
          : query.isFetching
            ? 'Finding customers…'
            : value.trim()
              ? 'Choose a saved customer or keep typing a new name.'
              : 'Search by name or phone.'
      }
    />
  )
}

export function DocumentChoice({
  company,
  kind,
  name,
}: {
  company: string
  kind: 'terms' | 'packing'
  name: string
}) {
  const choices = useMaster<{ label: string; kind: string }>(company, '/operation-choices')
  return (
    <SuggestionInput
      name={name}
      customLabel={kind === 'packing' ? 'Packing method' : 'Payment terms'}
      required={kind === 'packing'}
      maxLength={kind === 'packing' ? 100 : 500}
      options={mergeFieldOptions([], choices.data?.filter((r) => r.kind === kind).map((r) => r.label) ?? [])}
    />
  )
}
