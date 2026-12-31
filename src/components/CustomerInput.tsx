import { useId, useState } from 'react'
import { getActiveCompanyId } from '../lib/api'
import { useMaster } from '../lib/productionMaster'
import { Input } from './UI'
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
const key = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()

export function CustomerInput({ company = getActiveCompanyId() ?? '', name, value, change }: Props) {
  const list = useId()
  const [open, setOpen] = useState(false)
  const [active, select] = useState(-1)
  const query = useMaster<Contact>(company, '/sales-customers', open && !!company)
  const digits = value.replace(/[^0-9]/g, '')
  const options = (query.data ?? [])
    .filter(
      (c) =>
        key(c.name).includes(key(value)) || (!!digits && c.phone?.replace(/[^0-9]/g, '').includes(digits)),
    )
    .slice(0, 10)
  function choose(c: Contact) {
    change(c.name, c)
    setOpen(false)
    select(-1)
  }
  return (
    <div className="customer-picker">
      <Input
        role="combobox"
        required
        maxLength={160}
        name={name}
        autoComplete="off"
        placeholder="Find a customer or type a new name"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={list}
        aria-activedescendant={open && options[active] ? list + '-' + active : undefined}
        value={value}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false)
          select(-1)
        }}
        onChange={(e) => {
          change(e.target.value, null)
          setOpen(true)
          select(-1)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            const i =
              e.key === 'ArrowDown' ? Math.min(active + 1, options.length - 1) : Math.max(0, active - 1)
            select(i)
            document.getElementById(list + '-' + i)?.scrollIntoView?.({ block: 'nearest' })
          }
          if (e.key === 'Enter' && open) {
            e.preventDefault()
            const c = options[active]
            if (c) choose(c)
            else setOpen(false)
          }
        }}
      />
      {open && (
        <div className="customer-picker__list" role="listbox" id={list}>
          {options.map((c, i) => (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              key={c.id}
              id={list + '-' + i}
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(c)}
            >
              <b>{c.name}</b>
              <small>{[c.phone, c.address || c.email].filter(Boolean).join(' · ') || 'Name only'}</small>
            </button>
          ))}
          <small>
            {query.isError
              ? 'Customer history unavailable. Enter details manually.'
              : query.isFetching
                ? 'Finding customers…'
                : value.trim()
                  ? 'Keep typing to use a new name, or choose a saved customer.'
                  : 'Search by name or phone.'}
          </small>
        </div>
      )}
    </div>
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
  const id = useId()
  const choices = useMaster<{ label: string; kind: string }>(company, '/operation-choices')
  return (
    <>
      <Input
        name={name}
        required={kind === 'packing'}
        maxLength={kind === 'packing' ? 100 : 500}
        autoComplete="off"
        list={id}
        placeholder="Type or choose saved value"
      />
      <datalist id={id}>
        {choices.data
          ?.filter((r) => r.kind === kind)
          .map((r) => (
            <option value={r.label} key={r.label} />
          ))}
      </datalist>
    </>
  )
}
