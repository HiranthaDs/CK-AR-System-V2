import { SavedSuggestionInput } from './SavedSuggestionInput'
import { SearchSelect as Select } from './SearchSelect'
import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Archive, CalendarDays, CircleCheck, Component, Pencil, Plus, TriangleAlert, Wrench } from 'lucide-react'
import { api } from '../lib/api'
import { localIsoDate, quantity, shortDate } from '../lib/format'
import { useMaster, useProductionShift } from '../lib/productionMaster'
import type { Machine } from '../lib/machineOperations'
import { ProductPicker } from './MachineMaster'
import { eligible, keyOf, useOptions } from './ProductionOptions'
import { ConfirmDialog, Review, TransactionDialog as Dialog } from './TransactionDialog'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  SearchBox,
  StatCard,
  Textarea,
} from './UI'
import { useToast } from './Toast'
import './molds.css'

const statuses = ['Active', 'Maintenance', 'Damaged', 'Retired'] as const
type Status = (typeof statuses)[number]
type Access = { company: string; write: boolean }
type Label = {
  id: string
  product_name: string
  is_active: boolean
  mold_name: string
  prefix: string
  next_no: number
}
type Version = { id: string; revision: number }
type Mold = Version & {
  product_id: string
  code: string
  location: string
  notes: string
  status: Status
  acquired_on: string
}
type Plan = Version & {
  machine_id: string
  product_id: string
  mold_id: string | null
  starts_at: string
  ends_at: string
  units: number
  cancelled: boolean
  notes: string
}
type Changed = { first_code?: string; code?: string }
const tones = {
  Active: 'success',
  Maintenance: 'warning',
  Damaged: 'danger',
  Retired: 'neutral',
} as const
const icons = [CircleCheck, Wrench, TriangleAlert, Archive]
const colors = ['green', 'amber', 'red', 'slate'] as const
function useRecords(company: string) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60000)
    return () => window.clearInterval(timer)
  }, [])
  const catalog = useMaster<Label>(company, '/mold-catalog')
  const tools = useMaster<Mold>(company, '/molds')
  const plans = useMaster<Plan>(company, '/production-plans')
  return {
    now,
    labels: new Map(catalog.data?.map((x) => [x.id, x])),
    tools: tools.data ?? [],
    plans: plans.data ?? [],
    error: catalog.error ?? tools.error ?? plans.error,
    loading: catalog.isLoading || tools.isLoading || plans.isLoading,
  }
}
type Records = ReturnType<typeof useRecords>
function useSave(company: string, close: () => void) {
  const cache = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: ({ path, body }: { path: string; body: object; title: string }) => api.post<Changed>(path, body),
    onSuccess: async (result, { title }) => {
      close()
      toast.success(
        title,
        result.first_code && result.first_code !== result.code
          ? result.first_code + ' – ' + result.code
          : result.code,
      )
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['master', company] }),
        cache.invalidateQueries({ queryKey: ['field-suggestions', company, 'mold_location'] }),
      ])
    },
    onError: (error) => {
      toast.error('Changes not saved', error.message)
      void cache.invalidateQueries({ queryKey: ['master', company] })
    },
  })
}
function codeRange(label: Label, count: number) {
  const code = (offset: number) => label.prefix + '-M' + String(Number(label.next_no) + offset).padStart(2, '0')
  return count > 1 ? code(0) + ' – ' + code(count - 1) : code(0)
}
function MoldDialog({
  company,
  initial,
  record,
  data,
  close,
}: {
  company: string
  initial: string
  record: Mold | null
  data: Records
  close: () => void
}) {
  const [product, setProduct] = useState(record?.product_id ?? initial)
  const [count, setCount] = useState('1')
  const [status, setStatus] = useState<Status>(record?.status ?? 'Active')
  const [date, setDate] = useState(record?.acquired_on ?? localIsoDate())
  const save = useSave(company, close)
  const label = data.labels.get(product)
  const affected = record
    ? data.plans.filter(
        (p) =>
          !p.cancelled &&
          p.mold_id === record.id &&
          Date.parse(p.ends_at) > data.now &&
          (status !== 'Active' || localTime(p.starts_at).slice(0, 10) < date),
      )
    : []
  return (
    <Dialog
      open
      size="large"
      summary={<Review label="Mold registry" value={label?.mold_name || 'Select product'} rows={[['Molds',count],['Status',status],['Acquired',date],['Affected plans',affected.length]]} warning={affected.length?'Review existing bookings before saving.':undefined}/>}
      title={record ? 'Edit mold' : 'Add mold'}
      onClose={close}
      closeDisabled={save.isPending}
      footer={
        <>
          <Button variant="secondary" disabled={save.isPending} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form="mold-editor" loading={save.isPending} disabled={!record && !label?.is_active}>
            {record ? 'Save changes' : Number(count) > 1 ? 'Add molds' : 'Add mold'}
          </Button>
        </>
      }
    >
      <form
        id="mold-editor"
        className="form-grid form-grid--two"
        onSubmit={(event) => {
          event.preventDefault()
          const fields = new FormData(event.currentTarget)
          const location = fields.get('location')
          if (typeof location !== 'string' || !location.trim()) return
          const values = {
            location: location.trim(),
            notes: fields.get('notes'),
            status,
            acquired_on: date,
          }
          save.mutate(
            record
              ? {
                  path: '/molds/update',
                  title: 'Mold updated',
                  body: { ...values, id: record.id, revision: record.revision },
                }
              : {
                  path: '/molds',
                  title: Number(count) > 1 ? 'Molds added' : 'Mold added',
                  body: {
                    ...values,
                    product_id: product,
                    quantity: Number(count),
                  },
                },
          )
        }}
      >
        {record ? (
          <Field label="Product" className="mold-wide">
            <Input readOnly value={label?.product_name ?? record.code} />
          </Field>
        ) : (
          <>
            <ProductPicker company={company} id={product} select={(p) => setProduct(p?.id ?? '')} />
            <Field label="Quantity" required hint="One code per physical mold.">
              <Input
                type="number"
                min="1"
                max="1000"
                required
                value={count}
                onChange={(e) => setCount(e.target.value)}
              />
            </Field>
          </>
        )}
        <div className="mold-preview mold-wide" aria-live="polite">
          <div>
            <small>Mold name</small>
            <strong>{label?.mold_name ?? 'Select a product'}</strong>
          </div>
          <div>
            <small>{record ? 'Mold code' : 'Next mold code'}</small>
            <strong className="mono">{record?.code ?? (label ? codeRange(label, Number(count)) : '—')}</strong>
          </div>
        </div>
        <Field label="Acquired on" required>
          <Input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Status" required>
          <Select value={status} onChange={(e) => setStatus(e.target.value as Status)}>
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </Field>
        <Field label="Location" required>
          <SavedSuggestionInput fieldKey="mold_location"
            presets={['Block A', 'Block B', 'Block C', 'Block D', 'Block E']}
            name="location"
            required
            pattern=".*\S.*"
            maxLength={120}
            defaultValue={record?.location ?? ''}
          />
        </Field>
        <Field label="Notes">
          <Textarea name="notes" maxLength={2000} rows={2} defaultValue={record?.notes ?? ''} />
        </Field>
        {affected.length > 0 && (
          <p className="mold-wide" role="alert">
            {affected.length} scheduled plan(s) will need another mold. Review them in Production plan.
          </p>
        )}
      </form>
    </Dialog>
  )
}

export function MoldMaster({
  company,
  write,
  initialProduct,
  onDismiss,
}: Access & { initialProduct: string; onDismiss: () => void }) {
  const data = useRecords(company)
  const [editor, setEditor] = useState<{
    product: string
    record: Mold | null
  } | null>(initialProduct ? { product: initialProduct, record: null } : null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('')
  const groups = new Map<string, Mold[]>()
  for (const m of data.tools) {
    if (!groups.has(m.product_id)) groups.set(m.product_id, [])
    groups.get(m.product_id)!.push(m)
  }
  const matches = Array.from(groups, ([id, all]) => {
    const label = data.labels.get(id)
    const rows = all.filter(
      (m) =>
        (!filter || m.status === filter) &&
        keyOf([label?.product_name, label?.mold_name, m.code, m.location].join(' ')).includes(keyOf(search)),
    )
    return { id, all, rows, label }
  }).filter((g) => g.rows.length)
  const add = (product = '') => setEditor({ product, record: null })
  if (data.error) return <ErrorState error={data.error} />
  if (data.loading) return <LoadingState label="Loading molds…" />
  return (
    <>
      <div className="staff-summary attendance-summary mold-counts">
        <StatCard
          label="All molds"
          icon={Component}
          value={data.tools.length}
          pressed={!filter}
          onClick={() => setFilter('')}
        />
        {statuses.map((s, i) => (
          <StatCard
            key={s}
            icon={icons[i]!}
            tone={colors[i]}
            label={s}
            value={data.tools.filter((x) => x.status === s).length}
            pressed={filter === s}
            onClick={() => setFilter(filter === s ? '' : s)}
          />
        ))}
      </div>
      <div className="toolbar mold-tools">
        <SearchBox value={search} onChange={setSearch} placeholder="Find product, mold code or location" />
        <small>{matches.length} products</small>
        {write && (
          <Button icon={Plus} onClick={() => add()}>
            Add mold
          </Button>
        )}
      </div>
      {!matches.length && (
        <EmptyState
          title={data.tools.length ? 'No matching molds' : 'No molds yet'}
          message={
            data.tools.length
              ? 'Try another search or status.'
              : 'Add a mold for an active product. Each copy gets a separate code.'
          }
        />
      )}
      {matches.map(({ id, all, rows, label }) => (
        <Card className="mold-group" key={id}>
          <div className="mold-row">
            <div>
              <h3>{label?.product_name ?? 'Unavailable product'}</h3>
              <small>{label?.mold_name}</small>
            </div>
            <div className="row-actions">
              <b>{all.length} total</b>
              <Badge tone="success">{all.filter((m) => m.status === 'Active').length} active</Badge>
              <Badge tone="warning">{all.filter((m) => m.status === 'Maintenance').length} maintenance</Badge>
              {write && label?.is_active && (
                <Button size="small" variant="secondary" icon={Plus} onClick={() => add(id)}>
                  Add mold
                </Button>
              )}
            </div>
          </div>
          {rows.map((m) => (
            <div className="mold-row mold-item" key={m.id}>
              <strong className="mono">{m.code}</strong>
              <Badge tone={tones[m.status]}>{m.status}</Badge>
              <div>
                {m.location}
                <small>{m.notes}</small>
              </div>
              <small>Since {shortDate(m.acquired_on)}</small>
              {write && (
                <Button
                  variant="secondary"
                  size="small"
                  icon={Pencil}
                  aria-label={'Edit ' + m.code}
                  onClick={() => setEditor({ product: id, record: m })}
                >
                  Edit
                </Button>
              )}
            </div>
          ))}
        </Card>
      ))}
      {write && editor && (
        <MoldDialog
          company={company}
          initial={editor.product}
          record={editor.record}
          data={data}
          close={() => {
            setEditor(null)
            onDismiss()
          }}
        />
      )}
    </>
  )
}

// The entire factory uses Sri Lanka time, including when opened abroad.
function localTime(instant: string) {
  return new Date(Date.parse(instant) + 330 * 60000).toISOString().slice(0, 16)
}
const instant = (local: string) => local + ':00+05:30'
const displayTime = (time: string) => shortDate(localTime(time).slice(0, 10)) + ' · ' + localTime(time).slice(11)
const injection = (machine?: Machine) => !!machine && keyOf(machine.kind) === 'injection molding machine'
const version = (row: Version) => ({ id: row.id, revision: row.revision })
type Schedule = Records & { machines: Machine[]; available: Machine[] }
function PlanDialog({
  company,
  data,
  record,
  year,
  close,
}: {
  company: string
  data: Schedule
  record: Plan | null
  year: number
  close: () => void
}) {
  const [units,setUnits] = useState(String(record?.units??''))
  const [machine, setMachine] = useState(record?.machine_id ?? '')
  const [product, setProduct] = useState(record?.product_id ?? '')
  const [mold, setMold] = useState(record?.mold_id ?? '')
  const day = localIsoDate().startsWith(year + '-') ? localIsoDate() : year + '-01-01'
  const shift = useProductionShift(company, !record)
  const endDay = shift.end > shift.start ? day : new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
  const [chosenStart, setStart] = useState(record ? localTime(record.starts_at) : undefined)
  const [chosenEnd, setEnd] = useState(record ? localTime(record.ends_at) : undefined)
  const start = chosenStart ?? day + 'T' + shift.start
  const end = chosenEnd ?? endDay + 'T' + shift.end
  const save = useSave(company, close)
  const current = data.available.find((m) => m.id === machine)
  const needsMold = injection(current)
  const invalid = !!start && !!end && end <= start
  const overlaps = data.plans.filter(
    (p) =>
      !p.cancelled &&
      p.id !== record?.id &&
      Date.parse(p.starts_at) < Date.parse(instant(end)) &&
      Date.parse(p.ends_at) > Date.parse(instant(start)),
  )
  const busy = overlaps.some((p) => p.machine_id === machine)
  const reserved = new Set(overlaps.map((p) => p.mold_id))
  const activeTools = data.tools.filter(
    (m) =>
      m.status === 'Active' &&
      data.labels.get(m.product_id)?.is_active &&
      (!start || m.acquired_on <= start.slice(0, 10)),
  )
  const choices = activeTools.filter(m => !product || m.product_id === product)
  function availableMold(machineId: string, productId: string) {
    if (!productId || !injection(data.available.find(m => m.id === machineId)) || invalid || !start || !end) return ''
    const available = activeTools.filter(m => m.product_id === productId && !reserved.has(m.id))
    return available.length === 1 ? available[0]!.id : ''
  }
  const selected = choices.find((m) => m.id === mold)
  const valid =
    !invalid &&
    current &&
    product &&
    data.labels.get(product)?.is_active &&
    !busy &&
    (!needsMold || (selected && !reserved.has(mold)))
  return (
    <Dialog
      open
      summary={<Review label={data.labels.get(product)?.mold_name || 'Planned output'} value={quantity(units)+' units'} rows={[['Machine',current?.name || '—'],['Mold',selected?.code || '—'],['Start',start.replace('T',' ')],['End',end.replace('T',' ')]]} warning={invalid?'End must follow start.':busy?'Machine already booked.':reserved.has(mold)?'Mold already booked.':undefined}/>}
      title={record ? 'Edit production plan' : 'New production plan'}
      size="large"
      onClose={close}
      closeDisabled={save.isPending}
      description="Reserve machine time in Sri Lanka time. Stock and wages are recorded separately during production."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" form="plan-editor" disabled={!valid} loading={save.isPending}>
            Save plan
          </Button>
        </>
      }
    >
      <form
        id="plan-editor"
        className="form-grid form-grid--two"
        onSubmit={(event) => {
          event.preventDefault()
          if (!valid) return
          const fields = new FormData(event.currentTarget)
          save.mutate({
            path: '/production-plans',
            title: 'Production plan saved',
            body: {
              ...(record ? version(record) : {}),
              machine_id: machine,
              product_id: product,
              ...(needsMold ? { mold_id: mold } : {}),
              starts_at: instant(start),
              ends_at: instant(end),
              units: Number(fields.get('units')),
              notes: fields.get('notes'),
            },
          })
        }}
      >
        <Field required label="Start">
          <Input
            type="datetime-local"
            required
            min={year + '-01-01T00:00'}
            max={year + '-12-31T23:59'}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </Field>
        <Field required label="End" error={invalid ? 'End time must follow start time.' : undefined}>
          <Input type="datetime-local" required value={end} onChange={(e) => setEnd(e.target.value)} />
        </Field>
        <Field
          label="Machine"
          required
          error={
            busy ? 'Already booked for this time.' : machine && !current ? 'Select an available machine.' : undefined
          }
          hint={!data.available.length ? 'No active production machines available.' : undefined}
        >
          <Select
            required
            value={current?.id ?? ''}
            onChange={(e) => {
              setMachine(e.target.value)
              setMold(availableMold(e.target.value, product))
            }}
          >
            <option value="">Select machine</option>
            {data.available.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} - {m.location}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Planned units" required>
          <Input required type="number" min="1" max="2147483647" name="units" value={units} onChange={event=>setUnits(event.target.value)} />
        </Field>
        {needsMold && (
          <Field
            className="mold-wide"
            label="Mold"
            required
            error={
              mold && !selected
                ? 'Select an active mold available on the start date.'
                : reserved.has(mold)
                  ? 'Already booked for this time. Choose another code.'
                  : undefined
            }
            hint={
              !choices.length
                ? 'No active molds for this selection. Check the start date or add one in Master → Molds.'
                : product
                  ? 'Choose another product below to see its molds.'
                  : 'Pick a mold to fill in its product, or choose the product below first.'
            }
          >
            <Select
              required
              value={selected?.id ?? ''}
              onChange={(e) => {
                const tool = choices.find((m) => m.id === e.target.value)
                setMold(tool?.id ?? '')
                if (tool) setProduct(tool.product_id)
              }}
            >
              <option value="">Select mold</option>
              {choices.map((m) => (
                <option key={m.id} value={m.id} disabled={reserved.has(m.id)}>
                  {m.code} · {m.location}{!product && ' · ' + data.labels.get(m.product_id)?.mold_name}
                  {reserved.has(m.id) ? ' (Booked)' : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <ProductPicker
          company={company}
          id={product}
          select={(p) => {
            setProduct(p?.id ?? '')
            setMold(availableMold(machine, p?.id ?? ''))
          }}
        />
        <Field label="Notes">
          <Textarea name="notes" rows={2} maxLength={2000} defaultValue={record?.notes ?? ''} />
        </Field>
      </form>
    </Dialog>
  )
}

export function ProductionPlans({ company, write, year }: Access & { year: number }) {
  const records = useRecords(company)
  const fleet = useMaster<Machine>(company, '/machines')
  const options = useOptions(company)
  const [editor, setEditor] = useState<Plan | null | undefined>()
  const [cancel, setCancel] = useState<Plan | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('Scheduled')
  const remove = useSave(company, () => setCancel(null))
  const error = records.error ?? fleet.error ?? options.error
  if (error) return <ErrorState error={error} />
  if (records.loading || fleet.isLoading || options.isLoading)
    return <LoadingState label="Loading production plans…" />
  const machines = fleet.data ?? []
  const available = machines.filter(
    (m) =>
      keyOf(m.category) === 'production' &&
      m.status === 'Active' &&
      (!m.operational_state || m.operational_state === 'Operational') &&
      (!injection(m) || eligible(options.data ?? [], m.category, m.kind, false)),
  )
  const data = { ...records, machines, available }
  const tools = new Map(data.tools.map((x) => [x.id, x]))
  const rows = data.plans
    .filter(
      (p) => localTime(p.starts_at).slice(0, 4) <= String(year) && localTime(p.ends_at).slice(0, 4) >= String(year),
    )
    .map((p) => {
      const machine = machines.find((m) => m.id === p.machine_id)
      const tool = tools.get(p.mold_id ?? '')
      const product = data.labels.get(p.product_id)
      const unavailable =
        !product?.is_active ||
        !machine ||
        !available.includes(machine) ||
        injection(machine) !== !!tool ||
        (!!tool && (tool.status !== 'Active' || tool.acquired_on > localTime(p.starts_at).slice(0, 10)))
      const phase = p.cancelled
        ? 'Cancelled'
        : Date.parse(p.ends_at) <= data.now
          ? 'Past'
          : unavailable
            ? 'Needs review'
            : 'Scheduled'
      return { p, phase, product, machine, tool }
    })
    .sort((a, b) => Date.parse(a.p.starts_at) - Date.parse(b.p.starts_at))
  const shown = rows.filter(
    ({ phase, product, machine, tool }) =>
      (filter === 'All' || phase === filter || (filter === 'Scheduled' && phase === 'Needs review')) &&
      keyOf([product?.product_name, machine?.name, tool?.code].join(' ')).includes(keyOf(search)),
  )
  const count = rows.filter((x) => x.phase === 'Needs review').length
  return (
    <Card className="mold-group">
      <div className="mold-row">
        <div>
          <h3>Production plan · {year}</h3>
          <small>Machine and mold bookings · Sri Lanka time</small>
        </div>
        {write && (
          <Button icon={CalendarDays} onClick={() => setEditor(null)}>
            New plan
          </Button>
        )}
      </div>
      <div className="toolbar mold-tools">
        <SearchBox value={search} onChange={setSearch} placeholder="Find product, machine or code" />
        <Select value={filter} aria-label="Plan status" onChange={(e) => setFilter(e.target.value)}>
          {['Scheduled', 'Needs review', 'Past', 'Cancelled', 'All'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </Select>
        {count > 0 && (
          <Button size="small" variant="secondary" onClick={() => setFilter('Needs review')}>
            {count} need review
          </Button>
        )}
      </div>
      {!shown.length && (
        <EmptyState title="No matching plans" message="Change the filter or schedule a production slot." />
      )}
      {shown.map(({ p, phase, product, machine, tool }) => (
        <div key={p.id} className="mold-row plan-item">
          <div>
            <b>{product?.product_name}</b>
            <small>
              {quantity(p.units)} units · {machine?.name}
            </small>
            {p.notes && <small>{p.notes}</small>}
          </div>
          <div>
            {displayTime(p.starts_at)}
            <small>Until {displayTime(p.ends_at)}</small>
          </div>
          <div>
            <strong className="mono">{tool?.code ?? 'No mold'}</strong>
            {tool && (
              <small>
                {tool.location} · {tool.status}
              </small>
            )}
          </div>
          <Badge tone={phase === 'Needs review' ? 'warning' : phase === 'Scheduled' ? 'info' : 'neutral'}>
            {phase}
          </Badge>
          {write && !p.cancelled && (
            <div className="row-actions">
              <Button size="small" variant="secondary" onClick={() => setEditor(p)}>
                Edit
              </Button>
              <Button size="small" variant="ghost" onClick={() => setCancel(p)}>
                Cancel plan
              </Button>
            </div>
          )}
        </div>
      ))}
      {write && editor !== undefined && (
        <PlanDialog
          company={company}
          data={data}
          record={editor}
          year={year}
          close={() => {
            setEditor(undefined)
            setFilter('All')
            setSearch('')
          }}
        />
      )}
      {write && cancel && (
        <ConfirmDialog
          open
          title="Cancel production plan?"
          message={
            'Release the booking for ' + displayTime(cancel.starts_at) + '? The cancelled plan stays in history.'
          }
          confirmLabel="Cancel plan"
          destructive
          busy={remove.isPending}
          onCancel={() => setCancel(null)}
          onConfirm={() =>
            remove.mutate({
              path: '/production-plans/cancel',
              body: version(cancel),
              title: 'Plan cancelled',
            })
          }
        />
      )}
    </Card>
  )
}
