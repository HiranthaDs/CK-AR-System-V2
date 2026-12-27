import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, getActiveCompanyId } from '../../lib/api'
import { formatDuration, shortDate } from '../../lib/format'
import type { AttendanceDay, Employee } from '../../types/api'
import { Dialog } from '../Dialog'
import { useToast } from '../Toast'
import { Button, Field, Input } from '../UI'

function useBulkSave(onClose: () => void) {
  const client = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: async (tasks: { name: string; save: () => Promise<unknown> }[]) => {
      const company = getActiveCompanyId()
      const failed: string[] = []
      for (let i = 0; i < tasks.length; i += 4) {
        if (getActiveCompanyId() !== company) {
          failed.push('Company changed. Remaining changes were cancelled.')
          break
        }
        const batch = tasks.slice(i, i + 4)
        const results = await Promise.allSettled(batch.map((task) => task.save()))
        results.forEach((result, index) => {
          if (result.status === 'rejected') failed.push(batch[index]!.name + ' · ' + String(result.reason))
        })
      }
      return failed
    },
    onSuccess: async (failed) => {
      await Promise.all(
        [
          'attendance-roster',
          'attendance-punch-pairs',
          'attendance-days',
          'attendance-history',
          'attendance-overview',
          'attendance-review-events',
          'employee-daily-log',
          'daily-work',
          'open-earnings',
        ].map((key) => client.invalidateQueries({ queryKey: [key] })),
      )
      if (failed.length) toast.error('Some changes failed', failed.slice(0, 3).join(' / '))
      else toast.success('Attendance changes saved')
      onClose()
    },
  })
}

export function BulkOvertime({ days, onClose, onSaved }: { days: AttendanceDay[]; onClose: () => void; onSaved: () => void }) {
  const [reason, setReason] = useState('')
  const save = useBulkSave(() => {
    onSaved()
    onClose()
  })
  function decide(approved: boolean) {
    save.mutate(
      days.map((day) => ({
        name: day.employee_name,
        save: () =>
          api.post('/attendance/days/' + day.id + '/review', {
            ot_approved: approved,
            expected_updated_at: day.updated_at,
            reason: reason.trim(),
          }),
      })),
    )
  }
  return (
    <Dialog
      open
      title="Confirm overtime"
      description={days.length + ' records · ' + formatDuration(days.reduce((sum, d) => sum + d.ot_minutes, 0))}
      onClose={onClose}
      closeDisabled={save.isPending}
    >
      <div className="form-stack">
        <div className="attendance-bulk-list">
          {days.map((d) => (
            <div key={d.id}>
              {d.employee_name} · {shortDate(d.work_date)} · {formatDuration(d.ot_minutes)}
            </div>
          ))}
        </div>
        <Field label="Decision reason">
          <Input maxLength={500} value={reason} disabled={save.isPending} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="row-actions">
          <Button variant="success" disabled={!reason.trim() || save.isPending} onClick={() => decide(true)}>
            Approve selected
          </Button>
          <Button variant="danger" disabled={!reason.trim() || save.isPending} onClick={() => decide(false)}>
            Reject selected
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

export function BulkAttendance({
  date,
  employees,
  onClose,
  mode = 'absence',
  initialEmployee,
  initialSelection,
}: {
  date: string
  employees: Employee[]
  onClose: () => void
  mode?: 'absence' | 'shift'
  initialEmployee?: string | undefined
  initialSelection?: string[] | undefined
}) {
  const [selected, setSelected] = useState<string[]>(initialSelection ?? (initialEmployee ? [initialEmployee] : []))
  const [choice, setChoice] = useState('absent')
  const [shift, setShift] = useState('day')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [confirm, setConfirm] = useState(false)
  const save = useBulkSave(onClose)
  const scheduling = mode === 'shift'
  const selectedStaff = employees.filter((e) => selected.includes(e.id))
  const changed = selectedStaff.length !== selected.length
  const visible = employees.filter((e) =>
    [e.name, e.employee_no].some((value) => value?.toLowerCase().includes(search.trim().toLowerCase())),
  )
  function submit(reported = notice === 'yes') {
    if (scheduling)
      save.mutate(
        selectedStaff.map((e) => ({
          name: e.name,
          save: () =>
            api.post('/attendance/roster', {
              employee_id: e.id,
              work_date: date,
              scheduled_shift: shift,
              template_key: null,
              scheduled_half: false,
            }),
        })),
      )
    else
      save.mutate([
        {
          name: 'Attendance',
          save: () =>
            api.post('/attendance/bulk-absence', {
              employee_ids: selected,
              work_date: date,
              attendance_choice: choice,
              absence_notice: choice === 'absent' ? reported : null,
            }),
        },
      ])
  }
  if (initialSelection)
    return (
      <Dialog open title="Review detected absence" description={shortDate(date)} onClose={onClose} closeDisabled={save.isPending}>
        <div className="form-stack">
          <strong>{selected.length} selected · No attendance recorded</strong>
          <div className="attendance-bulk-list">
            {selectedStaff.map((e) => (
              <div key={e.id}>
                {e.name} · {e.employee_no}
              </div>
            ))}
          </div>
          <p>Check leave, holidays and delayed scans. Confirming absence can change leave balances and payroll deductions.</p>
          {changed ? (
            <p role="alert">Attendance or sync status changed. Close and review the refreshed records.</p>
          ) : (
            <div className="row-actions">
              <Button disabled={save.isPending} onClick={() => submit(true)}>
                Confirm reported absence
              </Button>
              <Button disabled={save.isPending} variant="secondary" onClick={() => submit(false)}>
                Confirm unreported absence
              </Button>
            </div>
          )}
        </div>
      </Dialog>
    )
  return (
    <Dialog
      open
      title={scheduling ? 'Assign shifts' : 'Record bulk absence'}
      description={shortDate(date)}
      onClose={onClose}
      closeDisabled={save.isPending}
    >
      <div className="form-stack">
        {confirm ? (
          <>
            <strong>
              {selected.length} employees ·{' '}
              {scheduling
                ? shift + ' shift'
                : choice === 'no_pay'
                  ? 'No Pay'
                  : notice === 'yes'
                    ? 'Reported absence'
                    : 'Unreported absence'}
            </strong>
            <div className="attendance-bulk-list">
              {selectedStaff.map((e) => (
                <div key={e.id}>
                  {e.name} · {e.employee_no}
                </div>
              ))}
            </div>
            <p>
              {scheduling
                ? 'This replaces roster assignments, including templates and half days, for this date.'
                : 'This can affect leave balances and payroll deductions.'}
            </p>
            {changed && <p role="alert">Eligibility changed. Go back and select employees again.</p>}
            <div className="row-actions">
              <Button
                variant="secondary"
                disabled={save.isPending}
                onClick={() => {
                  setConfirm(false)
                  if (changed) setSelected([])
                }}
              >
                Back
              </Button>
              <Button loading={save.isPending} disabled={changed} onClick={() => submit()}>
                Confirm changes
              </Button>
            </div>
          </>
        ) : (
          <>
            {scheduling ? (
              <Field label="Scheduled shift">
                <select className="input" value={shift} onChange={(e) => setShift(e.target.value)}>
                  <option value="day">Day</option>
                  <option value="night">Night</option>
                  <option value="off">Off</option>
                </select>
              </Field>
            ) : (
              <>
                <Field label="Attendance">
                  <select className="input" value={choice} onChange={(e) => setChoice(e.target.value)}>
                    <option value="absent">Absent</option>
                    <option value="no_pay">No Pay</option>
                  </select>
                </Field>
                {choice === 'absent' && (
                  <Field label="Was the absence reported?">
                    <select className="input" value={notice} onChange={(e) => setNotice(e.target.value)}>
                      <option value="">Select Yes or No</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </select>
                  </Field>
                )}
              </>
            )}
            <Input
              aria-label="Filter employees"
              placeholder="Search by name or ID"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="attendance-bulk-list">
              {visible.map((e) => (
                <label className="row-actions" key={e.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(e.id)}
                    onChange={(event) =>
                      setSelected((current) => (event.target.checked ? [...current, e.id] : current.filter((id) => id !== e.id)))
                    }
                  />
                  {e.name} · {e.employee_no}
                </label>
              ))}
              {!visible.length && 'No eligible employees found.'}
            </div>
            <Button
              disabled={!selected.length || selected.length > 100 || (!scheduling && choice === 'absent' && !notice)}
              onClick={() => setConfirm(true)}
            >
              Review {selected.length} employees (max 100)
            </Button>
          </>
        )}
      </div>
    </Dialog>
  )
}
