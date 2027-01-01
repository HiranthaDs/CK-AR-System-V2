import { SearchSelect as Select } from './SearchSelect'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../lib/api'
import { ticketSteps, transitions, type Activity, type Row } from '../lib/machineOperations'
import type { Employee } from '../types/api'
import { Review, TransactionDialog as Dialog } from './TransactionDialog'
import { RemoteSelect } from './RemoteSelect'
import { Button, Field, Input } from './UI'

export type Command = {
  row: Row
  mode: 'Change status' | 'New ticket' | 'Update ticket' | 'Decommission'
  ticket?: Activity
}
export function MachineCommand({
  command,
  company,
  admin,
  close,
}: {
  command: Command
  company: string
  admin: boolean
  close: (saved: boolean) => void
}) {
  const { row, mode, ticket } = command
  const choices =
    mode === 'Decommission'
      ? ['Decommissioned']
      : mode === 'New ticket'
        ? ['Open']
        : ticket
          ? ticketSteps[ticket.ticket_status!]!
          : transitions[row.state]!.filter((s) => admin || s !== 'Operational' || row.state !== 'Testing')
  const [target, setTarget] = useState(choices[0]!)
  const [worker, setWorker] = useState('')
  const cache = useQueryClient()
  const mutation = useMutation({
    mutationFn: async (data: FormData) => {
      const body: Record<string, unknown> = Object.fromEntries(
        [...data.entries()].filter(([, v]) => v !== ''),
      )
      if (typeof body.expected === 'string') body.expected = body.expected + ':00+05:30'
      for (const k of ['cost', 'repeat']) if (body[k]) body[k] = Number(body[k])
      if (target === 'Assigned') body.technician_id = worker
      if (ticket) body.ticket_id = ticket.ticket_id
      if (target === 'Testing') body.ticket_id = row.active?.ticket_id
      const path =
        mode === 'Change status'
          ? '/machine-transitions'
          : mode === 'Decommission'
            ? '/machine-decommission'
            : '/machine-tickets'
      await api.post(path, { ...body, machine_id: row.id, revision: row.log[0]?.revision ?? 0, target })
    },
    onSettled: async () => {
      await cache.invalidateQueries({ queryKey: ['master', company] })
    },
    onSuccess: () => close(true),
  })
  const working = row.tickets.filter((a) => a.ticket_status === 'In Progress')
  const label =
    target === 'Testing'
      ? 'Repair summary'
      : target === 'Breakdown'
        ? 'Description'
        : target === 'Open'
          ? 'Work required'
          : target === 'Resolved'
            ? 'Completion details'
            : target === 'Decommissioned'
              ? 'Reason for retirement'
              : target === 'Maintenance' && row.state === 'Testing'
                ? 'Failed inspection findings'
                : 'Notes'
  return (
    <Dialog
      open
      summary={
        <Review
          label={row.name}
          value={target}
          rows={[
            ['Current state', row.state],
            ['Registry', row.status],
            ['Open tasks', row.tasks.length],
            ['Work in progress', working.length],
          ]}
          warning={
            target === 'Decommissioned'
              ? 'This permanently retires the machine.'
              : target === 'Maintenance' && !working.length
                ? 'Start a maintenance ticket first.'
                : undefined
          }
        />
      }
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => close(false)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="machine-command"
            disabled={
              mutation.isPending ||
              (target === 'Assigned' && !worker) ||
              (target === 'Maintenance' && !working.length)
            }
          >
            {mutation.isPending
              ? 'Saving…'
              : mode === 'Decommission'
                ? 'Permanently decommission'
                : 'Save change'}
          </Button>
        </>
      }
      title={mode + ' · ' + row.name}
      description={ticket?.details.title ?? 'Manually reported · Times in Asia/Colombo'}
      closeDisabled={mutation.isPending}
      onClose={() => close(false)}
    >
      <form
        id="machine-command"
        className="form-grid form-grid--two"
        onSubmit={(e) => {
          e.preventDefault()
          mutation.mutate(new FormData(e.currentTarget))
        }}
      >
        <Field label="Next status">
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            {choices.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        {target === 'Open' && (
          <>
            <Field label="Work type">
              <Select name="kind">
                <option>Corrective</option>
                <option>Preventive</option>
                <option>Inspection</option>
              </Select>
            </Field>
            <Field label="Scheduled date">
              <Input name="due" type="date" />
            </Field>
            <Field label="Repeat every (days)" hint="Closing creates the next occurrence.">
              <Input name="repeat" type="number" min={1} max={3650} />
            </Field>
          </>
        )}
        {target === 'Assigned' && (
          <RemoteSelect<Employee>
            label="Technician"
            endpoint="/employees"
            queryKey={'machine-technician-' + company}
            query={{ status: 'active' }}
            value={worker}
            onChange={setWorker}
            optionValue={(e) => e.id}
            optionLabel={(e) => e.name + ' · ' + e.employee_no}
            required
          />
        )}
        {target === 'Breakdown' && (
          <>
            <Field label="Breakdown reason" required>
              <Input required name="reason" maxLength={100} />
            </Field>
            <Field label="Production impact">
              <Input name="impact" maxLength={500} />
            </Field>
          </>
        )}
        {['Open', 'Breakdown'].includes(target) && (
          <Field label={target === 'Open' ? 'Priority' : 'Severity'}>
            <Select name="priority" defaultValue="Normal">
              {['Low', 'Normal', 'High', 'Critical'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          </Field>
        )}
        {target === 'Maintenance' && (
          <>
            <Field
              label="In-progress ticket"
              required
              hint="Assign and start a ticket in Maintenance Tickets first."
            >
              <Select required name="ticket_id">
                <option value="">Select work</option>
                {working.map((a) => (
                  <option key={a.id} value={a.ticket_id!}>
                    {a.details.title} · {a.details.kind} · {a.details.technician}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Expected completion" required>
              <Input type="datetime-local" required name="expected" />
            </Field>
          </>
        )}
        {target === 'Testing' && (
          <>
            <p>
              Resolve the linked ticket before testing · {row.linked?.details.title} (
              {row.linked?.ticket_status})
            </p>
            <Field label="Parts used">
              <Input name="parts" maxLength={1000} />
            </Field>
            <Field label="Cost (LKR)">
              <Input name="cost" type="number" min={0} step=".01" />
            </Field>
            <Field label="Testing requirements" required>
              <Input name="requirements" required maxLength={1000} />
            </Field>
          </>
        )}
        {target === 'Operational' && row.state === 'Testing' && (
          <Field label="Inspection approval" hint={row.active?.details.requirements}>
            <Select name="inspection" required>
              <option value="">Confirm result</option>
              <option value="Passed">Passed · Approve return</option>
            </Select>
          </Field>
        )}
        {target === 'Decommissioned' && (
          <p>Retirement permanently disables this machine. Complete or cancel outstanding tickets first.</p>
        )}
        <Field label={label} required>
          <Input required name="note" maxLength={2000} />
        </Field>
        <Field label="Document or attachment link">
          <Input type="url" name="document" placeholder="https://" />
        </Field>
        {mutation.error && <p role="alert">{mutation.error.message}</p>}
      </form>
    </Dialog>
  )
}
