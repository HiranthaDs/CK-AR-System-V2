import { SearchSelect as Select } from './SearchSelect'
import {
  Plus,
  Eye,
  Pencil,
  Clock3,
  Wrench,
  CalendarDays,
  Wallet,
  AlertTriangle,
  Download,
  Printer,
} from 'lucide-react'
import { clockRange, runningAt, type WorkInterval } from '../lib/workInterval'
import { money } from '../lib/format'
import { useMaster } from '../lib/productionMaster'
import { flowLabel } from './MachineOutput'
import { MasterChoice, processingGroups, useOptions, eligible, keyOf } from './ProductionOptions'
import { supabase } from '../lib/supabase'
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getActiveCompanyId } from '../lib/api'
import { ActionMenu } from './ActionMenu'
import {
  Button,
  Badge,
  Card,
  Field,
  Input,
  SectionTitle,
  TableWrap,
  Pagination,
  StatCard,
  SearchBox,
  Tabs,
  EmptyState,
} from './UI'
import { Review, TransactionDialog as Dialog } from './TransactionDialog'
import type { InventoryItem } from '../types/api'

import { MachineCommand, type Command } from './MachineCommand'
import { MachineOperations, type MachineRecordSection } from './MachineOperations'
import {
  machineRef,
  colors,
  summarize,
  stamp,
  duration,
  type Activity,
  type Machine,
  type Service,
} from '../lib/machineOperations'
import { ErrorState, LoadingState } from './UI'
type Posting = WorkInterval & {
  crew?: string
  product?: string
  machine_id: string
  machine: string
  reference_no: string
  activity_date: string
  activity: string
  status: string
  quantity: number
  input_kg?: number
}
function MachinePhoto({ machine }: { machine: Machine }) {
  const photo = useQuery({
    queryKey: ['machine-photo', machine.image_url],
    enabled: !!machine.image_url,
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.storage
        .from('machine-images')
        .createSignedUrl(machine.image_url, 600)
      if (error) throw error
      return data.signedUrl
    },
  })
  return photo.data ? <img width="120" src={photo.data} alt={machine.name} /> : null
}
function choices(values: string[]) {
  return [...new Set(values.filter(Boolean))].sort().map((value) => <option key={value}>{value}</option>)
}
// These operations use the Conversions registry and its existing posting permissions.
function machineGroup(category: string, kind: string) {
  if (keyOf(category) !== 'conversions') return category
  if (/hopper/i.test(kind)) return 'Hopper Dryer'
  if (/dryer/i.test(kind)) return 'Dryer'
  if (/wash/i.test(kind)) return 'Washing'
  return category
}

export function MachineSelect({
  company,
  conversion = false,
  process,
  error,
  value,
  change,
}: {
  company: string
  conversion?: boolean
  process?: string
  error?: string | undefined
  value: string
  change: (id: string) => void
}) {
  const options = useOptions(company)
  const machines = useMaster<Machine>(company, '/machines')
  const available =
    machines.data?.filter(
      (m) =>
        m.status === 'Active' &&
        (!m.operational_state || m.operational_state === 'Operational') &&
        eligible(options.data ?? [], m.category, m.kind, conversion) &&
        (process !== 'Dryer' || !/hopper/i.test(m.kind)) &&
        (!process ||
          m.kind
            .toLowerCase()
            .includes(
              ({ Washing: 'wash', Pellet: 'pellet', 'Hopper Dryer': 'hopper' } as Record<string, string>)[
                process
              ] ?? process.toLowerCase(),
            )),
    ) ?? []
  const unavailable =
    !!value &&
    machines.isSuccess &&
    options.isSuccess &&
    !machines.isFetching &&
    !options.isFetching &&
    !available.some((machine) => machine.id === value)
  useEffect(() => {
    if (unavailable) change('')
  }, [unavailable, change])
  const empty = machines.data && options.data && !available.length
  return (
    <Field
      label="Machine"
      required
      error={machines.error?.message ?? options.error?.message ?? (empty ? undefined : error)}
      hint={
        empty
          ? 'No eligible machines. Start idle machines or check Master → Machines for ' +
            (process && processingGroups.includes(process) ? 'an active ' + process + ' machine.' : conversion ? 'active Conversions machines.' : 'active Production injection molding machines.')
          : undefined
      }
    >
      <Select required value={value} onChange={(e) => change(e.target.value)}>
        <option value="">Select machine</option>
        {available.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name} - {m.location}
          </option>
        ))}
      </Select>
    </Field>
  )
}
export function ProductPicker({
  company,
  id,
  error,
  select,
}: {
  company: string
  id: string
  error?: string | undefined
  select: (item?: InventoryItem) => void
}) {
  const catalogue = useMaster<InventoryItem>(company, '/products')
  const products = catalogue.data?.filter((p) => p.is_active && p.product_category) ?? []
  const current = products.find((p) => p.id === id)
  const unavailable = !!id && catalogue.isSuccess && !catalogue.isFetching && !current
  useEffect(() => {
    if (unavailable) select()
  }, [unavailable, select])
  const [category, setCategory] = useState('')
  const [kind, setKind] = useState('')
  // A direct product pick fills both fields. Only explicit filters narrow the list.
  const group = !current && category ? products.filter(p => p.product_category === category) : products
  const matches = !current && kind ? group.filter(p => p.product_type === kind) : group
  function choose(product?: InventoryItem) {
    setCategory('')
    setKind('')
    select(product)
  }
  return (
    <>
      <Field label="Final product name" required className="product-direct" error={error}>
        <Select
          required
          disabled={!matches.length}
          value={current?.id || ''}
          onChange={(e) => choose(matches.find(p => p.id === e.target.value))}
        >
          <option value="">Find by name or SKU</option>
          {matches.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}{p.sku ? ' · ' + p.sku : ''} • LKR {Number(p.selling_price).toFixed(2)}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label="Product category"
        required
        error={catalogue.error?.message}
        hint={
          catalogue.data && !products.length ? 'Add an active product in Master → Products first.' : undefined
        }
      >
        <Select
          required
          value={current?.product_category || category}
          onChange={(e) => {
            const next = e.target.value
            const filtered = products.filter(p => p.product_category === next)
            if (next && filtered.length === 1) return choose(filtered[0])
            const types = new Set(filtered.map(p => p.product_type))
            setCategory(next)
            setKind(types.size === 1 ? filtered[0]?.product_type ?? '' : '')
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
          disabled={!group.length}
          value={current?.product_type || kind}
          onChange={(e) => {
            const types = group.filter(p => p.product_type === e.target.value)
            if (e.target.value && types.length === 1) return choose(types[0])
            const categories = new Set(types.map(p => p.product_category))
            setCategory((!current && category) || (categories.size === 1 ? types[0]?.product_category ?? '' : ''))
            setKind(e.target.value)
            select()
          }}
        >
          <option value="">Select type</option>
          {choices(group.map((p) => p.product_type || ''))}
        </Select>
      </Field>
    </>
  )
}
type Mode = 'Machine' | 'Maintenance' | 'Breakdown' | 'Details'
type MachineAccess = { company: string; write: boolean; admin: boolean }
export function Machines({ company, write, admin }: MachineAccess) {
  const cache = useQueryClient()
  const options = useOptions(company)
  const machines = useMaster<Machine>(company, '/machines')
  const services = useMaster<Service>(company, '/machine-events')
  const [section, setSection] = useState<MachineRecordSection>('Machine List')
  const [category, setCategory] = useState('')
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<{ mode: Mode; m?: Machine | undefined; e?: Service | undefined }>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const activity = useMaster<Activity>(company, '/machine-activity')
  const [asOf] = useState(Date.now)
  const rows = machines.data ?? []
  const events = services.data ?? []
  const [command, setCommand] = useState<Command>()
  const [registryStatus, setRegistryStatus] = useState('Active')
  const m = dialog?.mode === 'Details' ? (rows.find((row) => row.id === dialog.m?.id) ?? dialog.m) : dialog?.m
  const selected =
    m && dialog?.mode === 'Details' && write && activity.isSuccess
      ? summarize(m, activity.data, events, asOf)
      : undefined
  const e = dialog?.e
  const mode = dialog?.mode
  const [group, setGroup] = useState('')
  const dedicated = processingGroups.includes(group)
  const registryGroup = dedicated ? 'Conversions' : group
  const [kind, setKind] = useState('')
  const [model, setModel] = useState('')
  const [location, setLocation] = useState('')
  const [service, setService] = useState<Record<string, string>>({})
  const targetMachine = rows.find((row) => row.id === service.machine_id)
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
    rows.some(
      (row) => row.name.toLowerCase() === kind.toLowerCase() + ' ' + String(sequence).padStart(2, '0'),
    )
  )
    sequence++
  const suggestedName = kind && kind !== '_' ? kind + ' ' + String(sequence).padStart(2, '0') : ''
  function show(mode: Mode, m?: Machine, e?: Service) {
    setError('')
    setService({
      machine_id: m?.id ?? '',
      started: e?.started?.slice(0, mode === 'Maintenance' ? 10 : 16) ?? '',
      completed: e?.completed?.slice(0, mode === 'Maintenance' ? 10 : 16) ?? '',
      cost: String(e?.cost ?? 0),
      provider: e?.provider ?? '',
    })
    setCustomName(!!m)
    setTypedName(m?.name || '')
    const initial = m ? machineGroup(m.category, m.kind) : category
    setGroup(initial)
    setKind(m?.kind ?? (processingGroups.includes(initial) ? initial + ' Machine' : ''))
    setModel(m?.model || '')
    setLocation(m?.location || '')
    setStatus(e?.status || 'Open')
    setRegistryStatus(m?.status ?? 'Active')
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
          onChange={(ev) => setService({ ...service, [name]: ev.target.value })}
          min={type === 'number' ? 0 : undefined}
          step={type === 'number' ? '0.01' : undefined}
        />
      </Field>
    )
  }
  async function save(data: FormData) {
    setBusy(true)
    try {
      const body = Object.fromEntries(data)
      if (
        mode !== 'Machine' &&
        typeof body.completed === 'string' &&
        body.completed &&
        typeof body.started === 'string' &&
        body.completed < body.started
      )
        throw new Error('Completion must be on or after the start.')
      if (mode === 'Machine') {
        if ([group, kind, location].some((v) => !v.trim() || v === '_'))
          throw new Error('Complete the category, type and location fields.')
        if (typeof body.name !== 'string' || !body.name.trim()) throw new Error('Enter a machine name.')
        if (m?.kind !== kind || m?.category !== registryGroup) {
          if (!options.data) throw new Error('Machine options unavailable. Please retry.')
          const type = options.data.find(o => o.field === 'machine_type' &&
            keyOf(o.parent) === keyOf(registryGroup) && keyOf(o.label) === keyOf(kind))
          if (!type && dedicated && kind === group + ' Machine') {
            // Companies without staged production may not yet have the standard type.
            await api.post('/production-options', {
              field: 'machine_type', parent: registryGroup, label: kind, active: true,
              production: false, conversion: true,
            })
            await cache.invalidateQueries({ queryKey: ['master', company, '/production-options'] })
          } else if (!type?.active || (dedicated && !type.conversion)) {
            throw new Error('Choose an active machine type or check its permissions in Master Settings.')
          }
        }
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
          category: registryGroup.trim().replace(/\s+/g, ' '),
          kind: kind.trim().replace(/\s+/g, ' '),
          location: location.trim().replace(/\s+/g, ' '),
          model,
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
  const [registryPage, setRegistryPage] = useState(1)
  const machineById = new Map(rows.map((row) => [row.id, row]))
  const filtered = rows.filter(
    (row) =>
      (!category || keyOf(row.category) === keyOf(category) || machineGroup(row.category, row.kind) === category) &&
      fields.every((key) => !filters[key] || filters[key] === row[key]) &&
      [row.name, row.id, machineRef(row.id), row.model, row.kind]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  const maintenance = section === 'Maintenance'
  const serviceRows = events
    .filter((e) => e.kind === (maintenance ? 'Maintenance' : 'Breakdown'))
    .map((event) => {
      const machine = machineById.get(event.machine_id)
      const state = maintenance
        ? nextServices.get(event.machine_id)?.id !== event.id
          ? 'Completed'
          : event.completed.slice(0, 10) < today
            ? 'Overdue'
            : 'Upcoming'
        : event.status
      return { event, machine, state }
    })
    .filter(({ state }) => !filters.status || filters.status === state)
    .sort((a, b) => b.event.started.localeCompare(a.event.started))
  const total = section === 'Machine List' ? filtered.length : serviceRows.length
  const currentPage = Math.min(registryPage, Math.ceil(total / 20) || 1)
  if (machines.isLoading || services.isLoading)
    return (
      <>
        <LoadingState />
      </>
    )
  if (machines.error || services.error)
    return (
      <>
        <ErrorState
          error={machines.error || services.error}
          onRetry={() => void cache.invalidateQueries({ queryKey: ['master', company] })}
        />
      </>
    )
  return (
    <>
      <MachineOperations
        company={company}
        write={write}
        admin={admin}
        machines={rows}
        services={events}
        profile={(row) => show('Details', row)}
        add={() => show('Machine')}
        onRecords={(next) => {
          setSection(next)
          setFilters({})
          setRegistryPage(1)
        }}
      >
        <Card className="mo-registry">
          {section === 'Machine List' ? (
            <>
              <Tabs
                ariaLabel="Machine categories"
                value={category}
                onChange={(value) => {
                  setCategory(value)
                  setFilters({})
                  setRegistryPage(1)
                }}
                items={[
                  { value: '', label: 'All Machines' },
                  { value: 'Production', label: 'Production Machine' },
                  { value: 'Conversions', label: 'Conversions Machine' },
                  ...processingGroups.map(value => ({ value, label: value })),
                ]}
              />
              <div className="toolbar">
                <SearchBox
                  placeholder="Machine name or ID"
                  value={search}
                  onChange={(v) => {
                    setSearch(v)
                    setRegistryPage(1)
                  }}
                />
                {fields.map((key) => (
                  <Select
                    aria-label={key}
                    key={key}
                    value={filters[key] || ''}
                    onChange={(e) => {
                      setFilters({ ...filters, [key]: e.target.value })
                      setRegistryPage(1)
                    }}
                  >
                    <option value="">All {fieldLabels[key]}</option>
                    {choices(rows.map((r) => r[key]))}
                  </Select>
                ))}
              </div>
              {filtered.length ? (
                <>
                  <TableWrap layout="records">
                    <table>
                      <thead>
                        <tr>
                          {[
                            'Machine',
                            'Category / location',
                            'Registry',
                            'Operational status',
                            'Next service',
                            'Actions',
                          ].map((label) => (
                            <th key={label}>{label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.slice((currentPage - 1) * 20, currentPage * 20).map((row) => {
                          const summary = summarize(row, activity.data ?? [], events, asOf)
                          return (
                            <tr key={row.id}>
                              <td data-label="Machine">
                                <div className="mo-identity">
                                  <MachinePhoto machine={row} />
                                  <div>
                                    <button className="mo-link" onClick={() => show('Details', row)}>
                                      {row.name}
                                    </button>
                                    <span className="table-subtext">
                                      {machineRef(row.id)} · {row.model || row.kind}
                                    </span>
                                  </div>
                                </div>
                              </td>
                              <td data-label="Category / location">
                                {machineGroup(row.category, row.kind)}
                                <span className="table-subtext">{row.location}</span>
                              </td>
                              <td data-label="Registry">{row.status}</td>
                              <td data-label="Operational status">
                                <span className="mo-status">
                                  <i style={{ background: colors[summary.state] }} />
                                  {summary.state}
                                </span>
                                {summary.openBreakdown && (
                                  <span className="table-subtext">Open breakdown</span>
                                )}
                              </td>
                              <td data-label="Next service">{summary.next || '—'}</td>
                              <td data-label="Actions">
                                <ActionMenu accessibleLabel={'Actions for ' + row.name}>
                                  <Button
                                    size="small"
                                    variant="ghost"
                                    icon={Eye}
                                    onClick={() => show('Details', row)}
                                  >
                                    View profile
                                  </Button>
                                  {write && (
                                    <>
                                      <Button
                                        size="small"
                                        variant="ghost"
                                        icon={Pencil}
                                        onClick={() => show('Machine', row)}
                                      >
                                        Edit
                                      </Button>
                                      <Button
                                        size="small"
                                        variant="ghost"
                                        icon={Wrench}
                                        onClick={() => show('Maintenance', row)}
                                      >
                                        Maintenance
                                      </Button>
                                      <Button
                                        size="small"
                                        variant="ghost"
                                        icon={AlertTriangle}
                                        onClick={() => show('Breakdown', row)}
                                      >
                                        Breakdown
                                      </Button>
                                    </>
                                  )}
                                </ActionMenu>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pagination
                    page={currentPage}
                    pages={Math.ceil(filtered.length / 20)}
                    total={filtered.length}
                    onChange={setRegistryPage}
                  />
                </>
              ) : (
                <EmptyState message="No machines match this selection." />
              )}
            </>
          ) : (
            <>
              <SectionTitle
                title={section + ' (' + total + ')'}
                actions={
                  write && (
                    <Button icon={Plus} onClick={() => show(maintenance ? 'Maintenance' : 'Breakdown')}>
                      {maintenance ? 'Add Maintenance' : 'Add Breakdown'}
                    </Button>
                  )
                }
              />
              <div className="toolbar">
                <Select
                  aria-label="Record status"
                  value={filters.status || ''}
                  onChange={(ev) => {
                    setFilters({ status: ev.target.value })
                    setRegistryPage(1)
                  }}
                >
                  <option value="">All statuses</option>
                  {choices(
                    maintenance ? ['Upcoming', 'Overdue', 'Completed'] : ['Open', 'In Progress', 'Fixed'],
                  )}
                </Select>
              </div>
              {serviceRows.length ? (
                <>
                  <TableWrap layout="records">
                    <table>
                      <thead>
                        <tr>
                          {[
                            'Machine',
                            maintenance ? 'Last service' : 'Breakdown time',
                            maintenance ? 'Next service' : 'Fixed at',
                            maintenance ? 'Serviced by' : 'Repaired by',
                            maintenance ? 'Work performed' : 'Reason',
                            'Cost',
                            'Status',
                            ...(write ? ['Actions'] : []),
                          ].map((label) => (
                            <th key={label}>{label}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {serviceRows
                          .slice((currentPage - 1) * 20, currentPage * 20)
                          .map(({ event, machine, state }) => (
                            <tr key={event.id}>
                              <td data-label="Machine">
                                {machine && (
                                  <button className="mo-link" onClick={() => show('Details', machine)}>
                                    {machine.name} - {machine.location}
                                  </button>
                                )}
                              </td>
                              <td data-label={maintenance ? 'Last service' : 'Breakdown time'}>
                                {event.started.replace('T', ' ').slice(0, maintenance ? 10 : 16)}
                              </td>
                              <td data-label={maintenance ? 'Next service' : 'Fixed at'}>
                                {event.completed?.replace('T', ' ').slice(0, maintenance ? 10 : 16) || '—'}
                              </td>
                              <td data-label={maintenance ? 'Serviced by' : 'Repaired by'}>
                                {event.provider || '—'}
                              </td>
                              <td data-label={maintenance ? 'Work performed' : 'Reason'}>
                                {event.description}
                              </td>
                              <td data-label="Cost">{money(event.cost)}</td>
                              <td data-label="Status">
                                <Badge
                                  tone={
                                    state === 'Open' || state === 'Overdue'
                                      ? 'danger'
                                      : state === 'In Progress'
                                        ? 'warning'
                                        : state === 'Upcoming'
                                          ? 'info'
                                          : 'success'
                                  }
                                >
                                  {state}
                                </Badge>
                              </td>
                              {write && (
                                <td data-label="Actions">
                                  <Button
                                    size="small"
                                    variant="ghost"
                                    icon={Pencil}
                                    onClick={() =>
                                      show(maintenance ? 'Maintenance' : 'Breakdown', machine, event)
                                    }
                                  >
                                    Edit
                                  </Button>
                                </td>
                              )}
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </TableWrap>
                  <Pagination
                    page={currentPage}
                    pages={Math.ceil(total / 20)}
                    total={total}
                    onChange={setRegistryPage}
                  />
                </>
              ) : (
                <EmptyState
                  message={
                    'No ' + (maintenance ? 'maintenance records' : 'breakdowns') + ' in this selection.'
                  }
                />
              )}
            </>
          )}
        </Card>
      </MachineOperations>
      {command ? (
        <MachineCommand
          command={command}
          company={company}
          admin={admin}
          close={() => setCommand(undefined)}
        />
      ) : (
        dialog && (
          <Dialog
            open
            description={
              mode === 'Machine'
                ? 'Register equipment and verify eligibility for production.'
                : mode === 'Details'
                  ? 'Machine profile and operating history.'
                  : 'Record work, service dates and costs in LKR.'
            }
            summary={
              mode === 'Machine' ? (
                <div aria-label="Machine preview">
                  <Review
                    label={group || 'Machine registry'}
                    value={(customName ? typedName : suggestedName) || 'Machine name'}
                    rows={[
                      ['Type', kind || '—'],
                      ['Model', model || '—'],
                      ['Location', location || '—'],
                      ['Registry', registryStatus],
                      [
                        'Work eligibility',
                        !kind || !options.data
                          ? 'Select a type to check run eligibility.'
                          : registryStatus !== 'Active' ||
                              (m?.operational_state && m.operational_state !== 'Operational')
                            ? 'Unavailable for new work'
                            : eligible(options.data, registryGroup, kind, false)
                              ? 'Eligible for production runs'
                              : eligible(options.data, registryGroup, kind, true)
                                ? dedicated ? 'Eligible for ' + group : 'Eligible for conversions'
                                : dedicated && !options.data.some(o => o.field === 'machine_type' && keyOf(o.parent) === 'conversions' && keyOf(o.label) === keyOf(kind))
                                  ? 'Machine type added on save'
                                  : 'Maintenance only',
                      ],
                    ]}
                    progressLabel="Setup progress"
                    progress={
                      [group, kind, location, customName ? typedName : suggestedName].filter(Boolean).length /
                      4
                    }
                  />
                </div>
              ) : mode === 'Details' ? (
                <Review
                  label={m!.kind}
                  value={m!.name}
                  rows={[
                    ['Location', m!.location],
                    ['Registry', m!.status],
                    ['Operating state', selected?.state ?? m!.operational_state ?? '—'],
                    ['Service records', events.filter((x) => x.machine_id === m!.id).length],
                    ['Next service', nextServices.get(m!.id)?.completed?.slice(0, 10) || '—'],
                  ]}
                />
              ) : (
                <Review
                  label={targetMachine?.name || 'Select machine'}
                  value={money(service.cost)}
                  rows={[
                    ['Event', mode],
                    ['Status', mode === 'Maintenance' ? 'Serviced' : status],
                    ['Start', service.started?.replace('T', ' ') || '—'],
                    [
                      mode === 'Maintenance' ? 'Next service' : 'Completion',
                      mode === 'Breakdown' && status !== 'Fixed'
                        ? 'Pending'
                        : service.completed?.replace('T', ' ') || '—',
                    ],
                    ['Provider', service.provider || '—'],
                  ]}
                  warning={
                    (mode === 'Maintenance' || status === 'Fixed') &&
                    service.completed &&
                    service.started &&
                    service.completed < service.started
                      ? 'Completion must be on or after the start.'
                      : mode === 'Breakdown' && status !== 'Fixed'
                        ? 'Open breakdowns prevent new production work.'
                        : undefined
                  }
                />
              )
            }
            footer={
              mode === 'Details' ? (
                <Button variant="secondary" onClick={() => setDialog(undefined)}>
                  Close
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => setDialog(undefined)}
                  >
                    Cancel
                  </Button>
                  <Button form="machine-record" type="submit" loading={busy}>
                    Save {mode}
                  </Button>
                </>
              )
            }
            title={
              mode === 'Details'
                ? m!.name
                : mode === 'Machine' && !m
                  ? 'Add New Machine'
                  : ((m && mode === 'Machine') || e ? 'Edit ' : 'Add ') + mode
            }
            closeDisabled={busy}
            onClose={() => setDialog(undefined)}
          >
            {mode === 'Details' ? (
              <>
                {selected && selected.state !== 'Decommissioned' && (
                  <div className="row-actions mo-profile-actions">
                    {selected.openBreakdown ? (
                      <Button onClick={() => show('Breakdown', m, selected.openBreakdown)}>
                        Update breakdown
                      </Button>
                    ) : (
                      selected.state === selected.reported && (
                        <Button onClick={() => setCommand({ row: selected, mode: 'Change status' })}>
                          Change status
                        </Button>
                      )
                    )}
                    <Button
                      variant="secondary"
                      onClick={() => setCommand({ row: selected, mode: 'New ticket' })}
                    >
                      New ticket
                    </Button>
                    <Button variant="secondary" onClick={() => show('Maintenance', m)}>
                      Record service
                    </Button>
                    <Button variant="secondary" onClick={() => show('Machine', m)}>
                      Edit machine
                    </Button>
                  </div>
                )}
                <History
                  company={company}
                  machine={m!}
                  events={events.filter((row) => row.machine_id === m!.id)}
                />
              </>
            ) : (
              <form
                id="machine-record"
                className="form-grid form-grid--two"
                onSubmit={(ev) => {
                  ev.preventDefault()
                  void save(new FormData(ev.currentTarget))
                }}
              >
                {mode === 'Machine' ? (
                  <>
                    <MasterChoice
                      company={company}
                      field="machine_category"
                      value={group}
                      change={next => {
                        setGroup(next)
                        setKind(processingGroups.includes(next) ? next + ' Machine' : '')
                        if (!m) setCustomName(false)
                      }}
                    />
                    {dedicated ? (
                      <Field label="Machine type" required hint="Registered under Conversions">
                        <Input readOnly value={kind} />
                      </Field>
                    ) : (
                      <MasterChoice
                        key={group}
                        company={company}
                        field="machine_type"
                        parent={group}
                        value={kind}
                        change={(v) => {
                          setKind(v)
                          if (!m) setCustomName(false)
                        }}
                      />
                    )}
                    <div className="mo-choice">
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
                      {!m && customName && suggestedName && (
                        <Button
                          type="button"
                          size="small"
                          variant="ghost"
                          onClick={() => setCustomName(false)}
                        >
                          Use suggested name
                        </Button>
                      )}
                    </div>
                    <MasterChoice company={company} field="location" value={location} change={setLocation} />
                    <Field
                      label="Status"
                      required
                      hint={
                        m?.operational_state &&
                        ['Breakdown', 'Maintenance', 'Testing'].includes(m.operational_state)
                          ? 'Complete the board repair and inspection before activation.'
                          : undefined
                      }
                    >
                      <Select
                        required
                        name="status"
                        value={registryStatus}
                        onChange={(event) => setRegistryStatus(event.target.value)}
                      >
                        {['Active', 'Inactive', 'Under Repair'].map((value) => (
                          <option
                            key={value}
                            disabled={
                              m?.operational_state === 'Decommissioned'
                                ? value !== 'Inactive'
                                : value === 'Active' &&
                                  !!m &&
                                  (['Breakdown', 'Maintenance', 'Testing'].includes(
                                    m.operational_state || '',
                                  ) ||
                                    events.some(
                                      (e) =>
                                        e.machine_id === m.id &&
                                        e.kind === 'Breakdown' &&
                                        e.status !== 'Fixed',
                                    ))
                            }
                          >
                            {value}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <MasterChoice company={company} field="model" value={model} change={setModel} />
                    {input('Capacity and unit', 'capacity', m?.capacity)}
                    <Field label="Photo (up to 5 MB)">
                      <Input type="file" name="photo" accept="image/png,image/jpeg,image/webp" />
                    </Field>
                    {input('Notes', 'notes', m?.notes)}
                  </>
                ) : (
                  <>
                    <Field label="Machine" required>
                      <Select
                        required
                        name="machine_id"
                        value={service.machine_id}
                        onChange={(ev) => setService({ ...service, machine_id: ev.target.value })}
                      >
                        <option value="">Select machine</option>
                        {rows
                          .filter((row) => !m || m.id === row.id)
                          .map((row) => (
                            <option key={row.id} value={row.id}>
                              {row.name} - {row.location}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    {mode === 'Breakdown' && (
                      <Field
                        label="Status"
                        required
                        hint="Open repairs hold an active machine out of production until the last breakdown is fixed."
                      >
                        <Select required value={status} onChange={(ev) => setStatus(ev.target.value)}>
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
                    {input(
                      mode === 'Maintenance' ? 'Serviced by' : 'Repaired by',
                      'provider',
                      e?.provider,
                      'text',
                      mode === 'Maintenance' || status === 'Fixed',
                    )}
                    {input(
                      mode === 'Maintenance' ? 'Work performed' : 'Breakdown reason',
                      'description',
                      e?.description,
                      'text',
                      true,
                    )}
                    {input('Cost (LKR)', 'cost', e?.cost || 0, 'number', true)}
                  </>
                )}
                {error && <p role="alert">{error}</p>}
              </form>
            )}
          </Dialog>
        )
      )}
    </>
  )
}
function History({ company, machine, events }: { company: string; machine: Machine; events: Service[] }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [point, setPoint] = useState('')
  const invalidRange = Boolean(from && to && from > to)
  const postings = useMaster<Posting>(company, '/machine-postings?machine_id=' + machine.id)
  const [activity, setActivity] = useState('')
  const journal = useMaster<Activity>(company, '/machine-activity')
  const [now] = useState(Date.now)
  const summary = summarize(machine, journal.data ?? [], events, now)
  const timeline = summary.log.filter((a) => {
    if (point) return false
    const date = stamp(a.recorded_at).slice(0, 10)
    if (date < from || (to && date > to)) return false
    if (activity === 'Inspection') return a.details.inspection
    if (activity === 'Expenses') return a.details.cost
    if (activity === 'Parts') return a.details.parts
    if (activity === 'Documents') return a.details.document
    return !activity || activity === (a.ticket_status ? 'Ticket' : a.state)
  })
  const expenses = events.filter(
    (event) =>
      !point &&
      (!activity || event.kind === activity || (activity === 'Expenses' && Number(event.cost) > 0)) &&
      event.started >= from &&
      (!to || event.started.slice(0, 10) <= to),
  )
  const total = expenses.reduce(
    (sum, event) => sum + Number(event.cost),
    timeline.reduce((n, a) => n + Number(a.details.cost || 0), 0),
  )
  const operations = (postings.data ?? []).filter(
    (row) =>
      row.machine_id === machine.id &&
      (!point || row.status === 'posted') &&
      runningAt(row, point) &&
      (!activity || activity === row.activity) &&
      row.activity_date >= from &&
      (!to || row.activity_date <= to),
  )
  const totals = ['Production', 'Conversion'].flatMap((kind) => {
    const posted = operations.filter((row) => row.activity === kind && row.status === 'posted')
    if (!posted.length) return []
    const input = posted.every((row) => row.input_kg != null)
      ? posted.reduce((sum, row) => sum + Number(row.input_kg), 0)
      : undefined
    const output = posted.reduce((sum, row) => sum + Number(row.quantity), 0)
    return [kind + ' (' + posted.length + ' posted) · ' + flowLabel(input, output, kind === 'Conversion')]
  })
  const rows = [
    ...timeline.map((a) => [
      stamp(a.recorded_at),
      a.ticket_status ? 'Ticket' : a.state!,
      Object.entries(a.details)
        .filter(([key, v]) => v != null && !['series', 'technician_id', 'approved_by', 'cost'].includes(key))
        .map(([key, v]) => key + ' · ' + (key === 'expected' ? stamp(String(v)) : String(v)))
        .join(' / '),
      a.machine_name + ' · ' + a.actor,
      a.ticket_id || '',
      a.ticket_status || a.state!,
      a.details.cost ? 'LKR ' + a.details.cost : '',
    ]),
    ...expenses.map((event) => [
      event.started,
      event.kind,
      event.description,
      event.provider,
      event.completed,
      event.status,
      'LKR ' + event.cost,
    ]),
    ...operations.map((row) => [
      row.activity_date,
      row.activity,
      [row.reference_no, row.product, clockRange(row)].filter(Boolean).join(' · '),
      [row.machine, row.crew || 'Crew unavailable'].join(' · '),
      '',
      row.status,
      flowLabel(row.input_kg, row.quantity, row.activity === 'Conversion'),
    ]),
  ]
    .sort((a, b) => (b[0] || '').localeCompare(a[0] || ''))
    .filter((row) => (row[0] ?? '') >= from && (!to || (row[0] ?? '').slice(0, 10) <= to))
  const title = [
    company.toUpperCase(),
    machine.name,
    machine.id,
    new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Colombo' }),
    from,
    to,
    activity,
    point && 'Run at ' + point + ' Colombo',
    'Service and repair LKR ' + total.toFixed(2),
    ...totals,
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
    const heading: unknown = doc.splitTextToSize(title, 270)
    const lines = Array.isArray(heading)
      ? heading.map((line: unknown) => (typeof line === 'string' ? line : ''))
      : [title]
    doc.text(lines, 12, 12)
    autoTable(doc, {
      startY: 14 + lines.length * 5,
      head: [
        [
          'Date',
          'Activity',
          'Details',
          'Provider / machine',
          'Next / fixed',
          'Status',
          'Cost / input and output',
        ],
      ],
      body: rows,
    })
    if (print) {
      doc.autoPrint()
      preview?.location.replace(doc.output('bloburl'))
    } else doc.save('machine-history.pdf')
  }
  return (
    <>
      <div className="mo-profile">
        <div className="mo-identity">
          <MachinePhoto machine={machine} />
          <div>
            <span className="mo-status">
              <i style={{ background: colors[summary.state] }} />
              {summary.state}
            </span>
            <p>
              {machineRef(machine.id)} · {machine.kind} · {machine.location}
            </p>
            <small>
              {[machine.status, machineGroup(machine.category, machine.kind), machine.model, machine.capacity, machine.notes]
                .filter(Boolean)
                .join(' · ')}
            </small>
            <details>
              <summary>Machine ID</summary>
              {machine.id}
            </details>
          </div>
        </div>
        {journal.isLoading && <LoadingState />}
        {journal.error && <ErrorState error={journal.error} />}
        <div className="mo-profile-summary">
          <StatCard
            icon={Clock3}
            label="Current downtime"
            value={duration(summary.down.current)}
            tone="amber"
          />
          <StatCard icon={Clock3} label="Total downtime" value={duration(summary.down.total)} />
          <StatCard icon={AlertTriangle} label="Breakdowns" value={summary.breakdowns} tone="red" />
          <StatCard icon={Wrench} label="Last service" value={summary.last || '—'} />
          <StatCard icon={CalendarDays} label="Next service" value={summary.next || '—'} />
          <StatCard icon={Wallet} label="Lifetime expenses" value={money(summary.cost)} tone="green" />
        </div>
        <Tabs
          ariaLabel="Profile history"
          value={activity}
          onChange={setActivity}
          items={[
            '',
            'Maintenance',
            'Breakdown',
            'Production',
            'Conversion',
            'Inspection',
            'Expenses',
            'Ticket',
            'Parts',
            'Documents',
            'Testing',
            'Operational',
            'Idle',
            'Decommissioned',
          ].map((value) => ({
            value,
            label:
              value === 'Production'
                ? 'Production Runs'
                : value === 'Conversion'
                  ? 'Conversions'
                  : value || 'Activity',
          }))}
        />
        <div className="toolbar">
          <Field label="From">
            <Input
              type="date"
              max={to || undefined}
              value={from}
              onChange={(ev) => setFrom(ev.target.value)}
            />
          </Field>
          <Field label="To">
            <Input type="date" min={from || undefined} value={to} onChange={(ev) => setTo(ev.target.value)} />
          </Field>
          <Field
            className="mo-local-time"
            label="Run at (Colombo)"
            hint="Filters timed runs only. Quantities cover the full batch."
          >
            <Input type="datetime-local" value={point} onChange={(ev) => setPoint(ev.target.value)} />
          </Field>
          {(from || to || point) && (
            <Button
              size="small"
              variant="ghost"
              onClick={() => {
                setFrom('')
                setTo('')
                setPoint('')
              }}
            >
              Reset dates
            </Button>
          )}
        </div>
        {invalidRange ? (
          <p role="alert">Choose an end date on or after the start date.</p>
        ) : (
          <>
            {!point && <p>Filtered expenses · {money(total)}</p>}
            {totals.map((text) => (
              <p key={text}>
                <strong>{text}</strong>
              </p>
            ))}
            {postings.error?.message}
            {timeline
              .filter((a) => a.details.document)
              .map((a) => (
                <p key={a.id}>
                  <a href={a.details.document} target="_blank" rel="noreferrer">
                    Document · {stamp(a.recorded_at)} · {a.details.note}
                  </a>
                </p>
              ))}
            {postings.data && journal.data && (
              <div className="row-actions">
                <Button icon={Download} onClick={() => void report(false)}>
                  Download PDF
                </Button>
                <Button variant="secondary" icon={Printer} onClick={() => void report(true)}>
                  Print
                </Button>
              </div>
            )}
            <h3>Activity timeline</h3>
            {!rows.length && <EmptyState message="No activity matches these dates and filters." />}
            {rows.map(([date, kind, details, provider, next, state, value], i) => (
              <article key={i} className="machine-history-item">
                <strong>
                  {kind} · {date?.replace('T', ' ').slice(0, 16)}
                </strong>
                <p>{details}</p>
                <small>{[provider, next, state, value].filter(Boolean).join(' · ')}</small>
              </article>
            ))}
          </>
        )}
      </div>
    </>
  )
}
