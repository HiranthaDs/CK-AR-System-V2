import { attendancePolling, useAttendanceRefresh } from '../../lib/attendanceRefresh'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getActiveCompanyId } from '../../lib/api'
import { localPunchTime } from '../../lib/attendance'
import { readAttendanceRows } from '../../lib/attendanceRecords'
import { shortDate } from '../../lib/format'
import { Dialog } from '../Dialog'
import { useToast } from '../Toast'
import { Button, EmptyState, ErrorState, Input, LoadingState, TableWrap } from '../UI'

interface ClockRow {
  employee_id: string
  employee_no: string
  name: string
  work_date: string
  shift: string
  in_at: string | null
  out_at: string | null
  in_source: string | null
  out_source: string | null
  action: string
}

function punch(at: string | null, source: string | null) {
  return at ? <>{localPunchTime(at).time}<small className="table-subtext">{source}</small></> : '—'
}

export function AttendanceClock({ company, onClose, onManual }: {
  company: string
  onClose: () => void
  onManual: () => void
}) {
  const client = useQueryClient()
  const toast = useToast()
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<ClockRow[]>([])
  const clock = useQuery({
    queryKey: ['attendance-clock', company],
    queryFn: ({ signal }) => readAttendanceRows<ClockRow>('/attendance/clock', {}, signal),
    ...attendancePolling(useAttendanceRefresh(company)),
  })
  const save = useMutation({
    mutationFn: async (rows: ClockRow[]) => {
      if (getActiveCompanyId() !== company) throw new Error('Company changed. Reopen attendance.')
      return api.post('/attendance/clock', {
        employee_ids: rows.map(row => row.employee_id),
        work_date: rows[0]!.work_date,
        direction: rows[0]!.action,
      })
    },
    onSuccess: (_, rows) => {
      toast.success((rows[0]!.action === 'in' ? 'Checked in' : 'Checked out') + ' · ' + rows.length)
      setSelected([])
    },
    onError: error => toast.error('Attendance was not marked', String(error)),
    onSettled: async () => {
      await Promise.all(['attendance-clock', 'attendance-punches', 'attendance-history', 'attendance-punch-pairs',
        'attendance-overview', 'attendance-days', 'employee-daily-log'].map(key => client.invalidateQueries({ queryKey: [key] })))
    },
  })
  const rows = clock.data ?? []
  const first = selected[0]
  const changed = selected.some(old => !rows.some(row => row.employee_id === old.employee_id &&
    row.action === old.action && row.work_date === old.work_date))
  const visible = rows.filter(row => (row.name + ' ' + row.employee_no).toLowerCase().includes(search.trim().toLowerCase()))
  const label = (row: ClockRow) => row.action === 'in' ? 'Check in' : 'Check out'
  return <Dialog open title="Mark attendance" size="large" onClose={onClose} closeDisabled={save.isPending}
    description="Uses the current Sri Lanka time. Select employees with the same action and work date to mark them together."
    footer={<>
      <Button variant="secondary" disabled={save.isPending} onClick={onManual}>Manual entry</Button>
      {first && <>
        <Button variant="ghost" disabled={save.isPending} onClick={() => setSelected([])}>Clear selection</Button>
        <Button loading={save.isPending} disabled={changed || clock.isError} onClick={() => save.mutate(selected)}>
          {label(first)} selected ({selected.length})
        </Button>
      </>}
    </>}>
    <div className="form-stack">
      <Input aria-label="Find employee" placeholder="Employee name or number" value={search} onChange={e => setSearch(e.target.value)} />
      {changed && <p role="alert">Attendance changed. Clear your selection and check the updated times.</p>}
      {clock.isLoading ? <LoadingState /> : clock.isError ? <ErrorState error={clock.error} onRetry={() => void clock.refetch()} />
        : !visible.length ? <EmptyState title="No matching employees" message="Check the search, active employees and shift settings." />
        : <TableWrap layout="records"><table aria-label="Mark attendance">
          <thead><tr><th>Select</th><th>Employee</th><th>Shift</th><th>IN</th><th>OUT</th><th>Action</th></tr></thead>
          <tbody>{visible.map(row => {
            const checked = selected.some(item => item.employee_id === row.employee_id)
            const available = row.action === 'in' || row.action === 'out'
            const incompatible = first && (first.action !== row.action || first.work_date !== row.work_date)
            return <tr key={row.employee_id}>
              <td data-label="Select"><input type="checkbox" aria-label={'Select ' + row.name} checked={checked}
                disabled={save.isPending || (!checked && (!available || incompatible || selected.length >= 100))}
                onChange={() => setSelected(checked ? selected.filter(item => item.employee_id !== row.employee_id) : [...selected, row])} /></td>
              <td data-label="Employee">{row.name}<small className="table-subtext">{row.employee_no}</small></td>
              <td data-label="Shift">{row.shift}<small className="table-subtext">{shortDate(row.work_date)}</small></td>
              <td data-label="IN">{punch(row.in_at, row.in_source)}</td>
              <td data-label="OUT">{punch(row.out_at, row.out_source)}</td>
              <td data-label="Action">{available ? <Button size="small" variant={row.action === 'in' ? 'primary' : 'secondary'}
                disabled={save.isPending || !!first} onClick={() => save.mutate([row])}>{label(row)}</Button> : row.action}</td>
            </tr>
          })}</tbody>
        </table></TableWrap>}
    </div>
  </Dialog>
}
