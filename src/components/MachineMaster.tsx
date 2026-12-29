import { supabase } from '../lib/supabase'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getActiveCompanyId } from '../lib/api'
import { ActionMenu } from './ActionMenu'
import { Button, Card, Field, Input, Select } from './UI'
import { Dialog } from './Dialog'
import type { InventoryItem } from '../types/api'

type Machine = {
  id: string
  name: string
  category: string
  kind: string
  status: string
  location: string
  model: string
  capacity: string
  notes: string
  image_url: string
}
type Service = {
  id: string
  machine_id: string
  kind: string
  started: string
  completed: string
  provider: string
  description: string
  cost: number
  status: string
}
type Posting = {
  machine_id: string
  machine: string
  reference_no: string
  activity_date: string
  activity: string
  status: string
  quantity: number
}
function MachinePhoto({ machine }: { machine: Machine }) {
  const photo = useQuery({
    queryKey: ['machine-photo', machine.image_url],
    enabled: !!machine.image_url,
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from('machine-images').createSignedUrl(machine.image_url, 600)
      if (error) throw error
      return data.signedUrl
    },
  })
  return photo.data ? <img width="120" src={photo.data} alt={machine.name} /> : null
}
async function all<T>(path: string, signal?: AbortSignal) {
  const rows: T[] = []
  for (let page = 1; ; page++) {
    const [endpoint, machineId] = path.split('?machine_id=')
    const response = await api.list<T>(
      endpoint!,
      { page, page_size: 100, ...(machineId ? { machine_id: machineId } : {}) },
      signal,
    )
    rows.push(...response.items)
    if (page >= response.pages || !response.items.length) return rows
  }
}
export function useMaster<T>(company: string, path: string, enabled = true) {
  return useQuery({ queryKey: ['master', company, path], queryFn: ({ signal }) => all<T>(path, signal), enabled })
}
function choices(values: string[]) {
  return [...new Set(values.filter(Boolean))].sort().map((value) => <option key={value}>{value}</option>)
}
export function MachineSelect({
  company,
  conversion = false,
  value,
  change,
}: {
  company: string
  conversion?: boolean
  value: string
  change: (id: string) => void
}) {
  const machines = useMaster<Machine>(company, '/machines')
  return (
    <Field label="Machine" required error={machines.error?.message}>
      <Select required value={value} onChange={(e) => change(e.target.value)}>
        <option value="">Select machine</option>
        {machines.data
          ?.filter(
            (m) =>
              m.status === 'Active' &&
              (conversion
                ? m.category === 'Conversions'
                : m.category === 'Production' && m.kind === 'Injection Molding Machine'),
          )
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} — {m.location}
            </option>
          ))}
      </Select>
    </Field>
  )
}
export function ProductPicker({
  company,
  id,
  select,
}: {
  company: string
  id: string
  select: (item?: InventoryItem) => void
}) {
  const products =
    useMaster<InventoryItem>(company, '/products').data?.filter((p) => p.is_active && p.product_category) ?? []
  const current = products.find((p) => p.id === id)
  const [category, setCategory] = useState('')
  const [kind, setKind] = useState('')
  const group = products.filter((p) => p.product_category === (current?.product_category || category))
  const matches = group.filter((p) => p.product_type === (current?.product_type || kind))
  return (
    <>
      <Field label="Product category" required>
        <Select
          required
          value={current?.product_category || category}
          onChange={(e) => {
            setCategory(e.target.value)
            setKind('')
            select()
          }}
        >
          <option value="">Select category</option>
          {choices(products.map((p) => p.product_category || ''))}
        </Select>
      </Field>
      <Field label="Product type" required>
        <Select
          required
          value={current?.product_type || kind}
          onChange={(e) => {
            setCategory(current?.product_category || category)
            setKind(e.target.value)
            select()
          }}
        >
          <option value="">Select type</option>
          {choices(group.map((p) => p.product_type || ''))}
        </Select>
      </Field>
      <Field label="Final product name" required>
        <Select
          required
          value={current?.id || ''}
          onChange={(e) => select(matches.find((p) => p.id === e.target.value))}
        >
          <option value="">Select product</option>
          {matches.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} • LKR {Number(p.selling_price).toFixed(2)}
            </option>
          ))}
        </Select>
      </Field>
    </>
  )
}
const machineTypes: Record<string, string[]> = {
  Production: ['Injection Molding Machine', 'Packing Machine', 'Assembly Machine'],
  Conversions: [
    'Crusher Machine',
    'Grinder Machine',
    'Shredder Machine',
    'Mixer Machine',
    'Dryer / Hopper Dryer Machine',
    'Pelletizer Machine',
  ],
}
const blocks = ['Block A', 'Block B', 'Block C', 'Block D', 'Block E']
type Mode = 'Machine' | 'Maintenance' | 'Breakdown' | 'Details'
export function Machines({ company, write }: { company: string; write: boolean }) {
  const cache = useQueryClient()
  const machines = useMaster<Machine>(company, '/machines')
  const services = useMaster<Service>(company, '/machine-events')
  const [section, setSection] = useState('Machine List')
  const [category, setCategory] = useState('')
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<{ mode: Mode; m?: Machine | undefined; e?: Service | undefined }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const rows = machines.data ?? []
  const events = services.data ?? []
  const m = dialog?.m
  const e = dialog?.e
  const mode = dialog?.mode
  const [group, setGroup] = useState('')
  const [kind, setKind] = useState('')
  const [location, setLocation] = useState('')
  const [status, setStatus] = useState('')
  const [customName, setCustomName] = useState(false)
  const [typedName, setTypedName] = useState('')
  const nextServices = new Map<string, Service>()
  for (const event of events) {
    if (event.kind === 'Maintenance' && event.started > (nextServices.get(event.machine_id)?.started || ''))
      nextServices.set(event.machine_id, event)
  }
  let sequence = 1
  while (
    rows.some((row) => row.name.toLowerCase() === kind.toLowerCase() + ' ' + String(sequence).padStart(2, '0'))
  )
    sequence++
  const suggestedName = kind && kind !== '_' ? kind + ' ' + String(sequence).padStart(2, '0') : ''
  function show(mode: Mode, m?: Machine, e?: Service) {
    setError('')
    setCustomName(!!m)
    setTypedName(m?.name || '')
    setGroup(m?.category || '')
    setKind(m?.kind || '')
    setLocation(m?.location || '')
    setStatus(e?.status || 'Open')
    setDialog({ mode, m, e })
  }
  function input(label: string, name: string, value?: string | number, type = 'text', required = false) {
    return (
      <Field label={label} required={required}>
        <Input
          name={name}
          type={type}
          required={required}
          defaultValue={value ?? ''}
          min={type === 'number' ? 0 : undefined}
          step={type === 'number' ? '0.01' : undefined}
        />
      </Field>
    )
  }
  function custom(label: string, options: string[], value: string, change: (v: string) => void) {
    return (
      <Field label={label} required>
        <Select
          required
          value={options.includes(value) ? value : value ? '_' : ''}
          onChange={(ev) => change(ev.target.value)}
        >
          <option value="">Choose</option>
          {choices(options)}
          {!(label === 'Machine type' && group === 'Production') && <option value="_">Manual entry</option>}
        </Select>
        {value && !options.includes(value) && (
          <Input
            required
            placeholder={label}
            value={value === '_' ? '' : value}
            onChange={(ev) => change(ev.target.value || '_')}
          />
        )}
      </Field>
    )
  }
  async function save(data: FormData) {
    setBusy(true)
    try {
      const body = Object.fromEntries(data)
      if (mode !== 'Machine' && typeof body.completed==='string' && body.completed && typeof body.started==='string' && body.completed<body.started)
        throw new Error('Completion must be on or after the start.')
      if (mode === 'Machine') {
        if (group === 'Production' && !machineTypes.Production!.includes(kind))
          throw new Error('Select a listed production machine type.')
        if ([group, kind, location].some((v) => !v.trim() || v === '_'))
          throw new Error('Complete the category, type and location fields.')
        const file = data.get('photo')
        delete body.photo
        let image_url = m?.image_url || ''
        if (file instanceof File && file.size) {
          const scope = getActiveCompanyId()
          const ext = new Map([
            ['image/jpeg', 'jpg'],
            ['image/png', 'png'],
            ['image/webp', 'webp'],
          ]).get(file.type)
          if (!scope || !ext || file.size > 5242880)
            throw new Error('Select a company and a JPG, PNG or WebP up to 5 MB.')
          image_url = scope + '/' + crypto.randomUUID() + '.' + ext
          const upload = await supabase.storage.from('machine-images').upload(image_url, file)
          if (upload.error) throw upload.error
        }
        await api.post('/machines', {
          ...body,
          image_url,
          name: customName || m ? body.name : '',
          machine_id: m?.id,
          category: group,
          kind,
          location,
        })
      } else {
        await api.post('/machine-events', {
          ...body,
          event_id: e?.id,
          kind: mode,
          cost: Number(body.cost),
          completed: body.completed || null,
          status: mode === 'Maintenance' ? 'Serviced' : status,
        })
      }
      await cache.invalidateQueries({ queryKey: ['master', company] })
      setDialog(undefined)
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Colombo' }).format(new Date())
  const fields = ['kind', 'location', 'status'] as const
  const fieldLabels = { kind: 'types', location: 'locations', status: 'statuses' }
  return (
    <Card>
      <div className="toolbar">
        {['Machine List', 'Maintenance', 'Breakdowns'].map((tab) => (
          <Button
            key={tab}
            variant={tab === section ? 'primary' : 'secondary'}
            onClick={() => {
              setSection(tab)
              setFilters({})
            }}
          >
            {tab}
          </Button>
        ))}
        {write && (
          <Button
            style={{ marginLeft: 'auto' }}
            onClick={() =>
              show(section === 'Machine List' ? 'Machine' : section === 'Maintenance' ? 'Maintenance' : 'Breakdown')
            }
          >
            Add{' '}
            {section === 'Machine List' ? 'New Machine' : section === 'Maintenance' ? 'Maintenance' : 'Breakdown'}
          </Button>
        )}
      </div>
      {(machines.error || services.error)?.message}
      {section === 'Machine List' ? (
        <>
          <div className="toolbar">
            {['', 'Production', 'Conversions'].map((c) => (
              <Button key={c} variant={c === category ? 'primary' : 'ghost'} onClick={() => setCategory(c)}>
                {c === 'Conversions' ? 'Conversion' : c || 'All'} Machines
              </Button>
            ))}
          </div>
          <div
            style={{
              display: 'grid',
              gap: 10,
              gridTemplateColumns: 'repeat(auto-fit,minmax(min(210px,100%),1fr))',
              marginBlock: '1rem',
            }}
          >
            <Input placeholder="Search machines" value={search} onChange={(ev) => setSearch(ev.target.value)} />
            {fields.map((key) => (
              <Select
                aria-label={key}
                key={key}
                value={filters[key] || ''}
                onChange={(ev) => setFilters({ ...filters, [key]: ev.target.value })}
              >
                <option value="">All {fieldLabels[key]}</option>
                {choices(rows.map((row) => row[key]))}
              </Select>
            ))}
          </div>
          {machines.isLoading && <p>Loading machines…</p>}
          {!machines.isLoading && !rows.length && <p>No machines registered for this company.</p>}
          <div className="product-admin-grid">
            {rows
              .filter(
                (row) =>
                  (!category || row.category === category) &&
                  fields.every((key) => !filters[key] || filters[key] === row[key]) &&
                  row.name.toLowerCase().includes(search.toLowerCase()),
              )
              .map((row) => {
                const history = events
                  .filter((event) => event.machine_id === row.id)
                  .sort((a, b) => b.started.localeCompare(a.started))
                return (
                  <Card key={row.id}>
                    <MachinePhoto machine={row} />
                    <Button variant="ghost" onClick={() => show('Details', row)}>
                      {row.name}
                    </Button>
                    <p>
                      {row.category} · {row.kind} · {row.location}
                    </p>
                    <strong>{row.status}</strong>
                    <p>
                      {row.model} {row.capacity}
                    </p>
                    Next service {nextServices.get(row.id)?.completed?.slice(0, 10) || '—'}
                    {history.some((event) => ['Open', 'In Progress'].includes(event.status)) && (
                      <p>Open breakdown</p>
                    )}
                    <ActionMenu accessibleLabel={row.name}>
                      <Button onClick={() => show('Details', row)}>View Details</Button>
                      {write && (
                        <>
                          <Button onClick={() => show('Machine', row)}>Edit</Button>
                          <Button onClick={() => show('Maintenance', row)}>Maintenance</Button>
                          <Button onClick={() => show('Breakdown', row)}>Breakdown</Button>
                        </>
                      )}
                    </ActionMenu>
                  </Card>
                )
              })}
          </div>
        </>
      ) : (
        <>
          <Select value={filters.status || ''} onChange={(ev) => setFilters({ status: ev.target.value })}>
            <option value="">All statuses</option>
            {choices(
              section === 'Maintenance' ? ['Upcoming', 'Overdue', 'Completed'] : ['Open', 'In Progress', 'Fixed'],
            )}
          </Select>
          {events
            .filter((event) => event.kind + 's' === section || event.kind === section)
            .map((event) => {
              const machine = rows.find((row) => row.id === event.machine_id)
              const state =
                event.kind === 'Maintenance'
                  ? event.completed.slice(0, 10) < today
                    ? 'Overdue'
                    : 'Upcoming'
                  : event.status
              if (filters.status && filters.status !== state && filters.status !== 'Completed') return null
              if (
                event.kind === 'Maintenance' &&
                filters.status &&
                filters.status !== 'Completed' &&
                nextServices.get(event.machine_id)?.id !== event.id
              )
                return null
              return (
                <Card key={event.id}>
                  <strong>
                    {machine?.name} · {state}
                  </strong>
                  <p>
                    {event.started} → {event.completed} · {event.provider} · {event.description} · LKR {event.cost}
                  </p>
                  {write && (
                    <Button
                      onClick={() =>
                        show(event.kind === 'Maintenance' ? 'Maintenance' : 'Breakdown', machine, event)
                      }
                    >
                      Edit
                    </Button>
                  )}
                </Card>
              )
            })}
        </>
      )}
      {dialog && (
        <Dialog
          open
          title={mode === 'Details' ? m!.name : ((m && mode === 'Machine') || e ? 'Edit ' : 'Add ') + mode}
          onClose={() => setDialog(undefined)}
        >
          {mode === 'Details' ? (
            <History company={company} machine={m!} events={events.filter((row) => row.machine_id === m!.id)} />
          ) : (
            <form
              className="form-grid form-grid--two"
              onSubmit={(ev) => {
                ev.preventDefault()
                void save(new FormData(ev.currentTarget))
              }}
            >
              {mode === 'Machine' ? (
                <>
                  {custom('Category', Object.keys(machineTypes), group, (v) => {
                    setGroup(v)
                    setKind('')
                  })}
                  {custom('Machine type', machineTypes[group] || [], kind, setKind)}
                  <Field label="Machine name" required hint="Automatic numbering is confirmed on save.">
                    <Input
                      required
                      maxLength={100}
                      name="name"
                      value={customName ? typedName : suggestedName}
                      onChange={(ev) => {
                        setCustomName(true)
                        setTypedName(ev.target.value)
                      }}
                    />
                  </Field>
                  <Button type="button" onClick={() => setCustomName(false)}>
                    Use suggested name
                  </Button>
                  {custom('Location', blocks, location, setLocation)}
                  <Field label="Status">
                    <Select name="status" defaultValue={m?.status || 'Active'}>
                      {choices(['Active', 'Inactive', 'Under Repair'])}
                    </Select>
                  </Field>
                  {input('Brand / Model', 'model', m?.model)}
                  {input('Capacity and unit', 'capacity', m?.capacity)}
                  <Field label="Photo (up to 5 MB)">
                    <Input type="file" name="photo" accept="image/png,image/jpeg,image/webp" />
                  </Field>
                  {input('Notes', 'notes', m?.notes)}
                </>
              ) : (
                <>
                  <Field label="Machine">
                    <Select required name="machine_id" defaultValue={m?.id}>
                      <option value="">Select machine</option>
                      {rows
                        .filter((row) => !m || m.id === row.id)
                        .map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.name}
                          </option>
                        ))}
                    </Select>
                  </Field>
                  {mode === 'Breakdown' && (
                    <Field label="Status">
                      <Select value={status} onChange={(ev) => setStatus(ev.target.value)}>
                        {choices(['Open', 'In Progress', 'Fixed'])}
                      </Select>
                    </Field>
                  )}
                  {input(
                    mode === 'Maintenance' ? 'Last service' : 'Breakdown time (Colombo)',
                    'started',
                    e?.started?.slice(0, mode === 'Maintenance' ? 10 : 16),
                    mode === 'Maintenance' ? 'date' : 'datetime-local',
                    true,
                  )}
                  {(mode === 'Maintenance' || status === 'Fixed') &&
                    input(
                      mode === 'Maintenance' ? 'Next service' : 'Completion time (Colombo)',
                      'completed',
                      e?.completed?.slice(0, mode === 'Maintenance' ? 10 : 16),
                      mode === 'Maintenance' ? 'date' : 'datetime-local',
                      true,
                    )}
                  {input('Service provider', 'provider', e?.provider, 'text', mode === 'Maintenance')}
                  {input(
                    mode === 'Maintenance' ? 'Work performed' : 'Reason',
                    'description',
                    e?.description,
                    'text',
                    true,
                  )}
                  {input('Cost (LKR)', 'cost', e?.cost || 0, 'number', true)}
                </>
              )}
              {error && <p role="alert">{error}</p>}
              <Button type="button" variant="secondary" onClick={() => setDialog(undefined)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                Save {mode}
              </Button>
            </form>
          )}
        </Dialog>
      )}
    </Card>
  )
}
function History({ company, machine, events }: { company: string; machine: Machine; events: Service[] }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const postings = useMaster<Posting>(company, '/machine-postings?machine_id=' + machine.id)
  const [activity, setActivity] = useState('')
  const expenses = events.filter(
    (event) =>
      (!activity || event.kind === activity) && event.started >= from && (!to || event.started.slice(0, 10) <= to),
  )
  const total = expenses.reduce((sum, event) => sum + Number(event.cost), 0)
  const rows = [
    ...expenses.map((event) => [
      event.started,
      event.kind,
      event.description,
      event.provider,
      event.completed,
      event.status,
      'LKR ' + event.cost,
    ]),
    ...(postings.data ?? [])
      .filter((row) => row.machine_id === machine.id)
      .map((row) => [
        row.activity_date,
        row.activity,
        row.reference_no,
        row.machine,
        '',
        row.status,
        String(row.quantity ?? ''),
      ]),
  ]
    .filter((row) => !activity || row[1] === activity)
    .filter((row) => (row[0] ?? '') >= from && (!to || (row[0] ?? '').slice(0, 10) <= to))
  const title = [
    company.toUpperCase(),
    machine.name,
    machine.id,
    new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Colombo' }),
    from,
    to,
    activity,
    'Service and repair LKR ' + total.toFixed(2),
  ].join(' ')
  async function report(print: boolean) {
    const preview = print ? window.open('about:blank', '_blank') : null
    if (print && !preview) {
      window.alert('Allow pop-ups to print this report.')
      return
    }
    const { jsPDF } = await import('jspdf')
    const { autoTable } = await import('jspdf-autotable')
    const doc = new jsPDF({ orientation: 'landscape' })
    doc.setFontSize(10)
    const heading:unknown=doc.splitTextToSize(title,270)
    const lines=Array.isArray(heading)?heading.map((line:unknown)=>typeof line==='string'?line:''):[title]
    doc.text(lines, 12, 12)
    autoTable(doc, {
      startY: 14 + lines.length * 5,
      head: [['Date', 'Activity', 'Details', 'Provider / machine', 'Next / fixed', 'Status', 'Cost / output']],
      body: rows,
    })
    if (print) {
      doc.autoPrint()
      preview?.location.replace(doc.output('bloburl'))
    } else doc.save('machine-history.pdf')
  }
  return (
    <>
      <p>
        <MachinePhoto machine={machine} />
        {machine.status} · {machine.kind} · {machine.location} · {machine.model} · {machine.capacity} ·{' '}
        {machine.notes}
      </p>
      <Field label="History">
        <Select value={activity} onChange={(ev) => setActivity(ev.target.value)}>
          <option value="">All history</option>
          {choices(['Maintenance', 'Breakdown', 'Production', 'Conversion'])}
        </Select>
      </Field>
      <Field label="From">
        <Input type="date" onChange={(ev) => setFrom(ev.target.value)} />
      </Field>
      <Field label="To">
        <Input type="date" onChange={(ev) => setTo(ev.target.value)} />
      </Field>
      <p>Service and repair · LKR {total.toFixed(2)}</p>
      {postings.error?.message}
      {postings.data && (
        <>
          <Button onClick={() => void report(false)}>Download PDF</Button>
          <Button onClick={() => void report(true)}>Print</Button>
        </>
      )}
      {rows.map((row, i) => (
        <p key={i}>{row.filter(Boolean).join(' · ')}</p>
      ))}
    </>
  )
}
