import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { attendanceLabel } from '../../lib/attendance'
import { money, shortDate } from '../../lib/format'
import type { AttendanceDay, AttendanceReviewEvent } from '../../types/api'
import { useToast } from '../Toast'
import { Dialog } from '../Dialog'
import { Button, Card, ErrorState, Field, Input, LoadingState, TableWrap } from '../UI'

export function AttendanceReview({ row, onClose }: { row: AttendanceDay; onClose: () => void }) {
  const toast = useToast()
  const client = useQueryClient()
  const [reason, setReason] = useState('')
  const [cover, setCover] = useState('')
  const [ot, setOt] = useState('')
  const [override, setOverride] = useState('')
  const [showHistory,setShowHistory] = useState(false)
  const revisions = useQuery({
    queryKey:['attendance-revisions',row.employee_id,row.work_date],
    queryFn:({signal})=>api.list<AttendanceDay>('/attendance/days',{
      employee_id:row.employee_id,from_date:row.work_date,to_date:row.work_date,include_revisions:true,page_size:100,
    },signal),
    enabled:showHistory,
  })
  const events = useQuery({
    queryKey: ['attendance-review-events',row.employee_id,row.work_date],
    queryFn: ({signal}) => api.list<AttendanceReviewEvent>('/attendance/reviews',{
      employee_id:row.employee_id,from_date:row.work_date,to_date:row.work_date,page_size:100,
    },signal),
    enabled:showHistory,
  })
  const canCover = row.choice === 'absent' && row.notice && row.permanent === false
  const review = useMutation({
    mutationFn: () => api.post('/attendance/days/' + row.id + '/review', {
      reason, expected_updated_at: row.updated_at,
      covered: cover ? cover === 'yes' : undefined,
      ot_approved: ot ? ot === 'yes' : undefined,
      override_deduction: override === 'reset' ? null : override ? Number(override) : undefined,
    }),
    onSuccess: async () => {
      await Promise.all(['attendance-days', 'attendance-history', 'employee-daily-log', 'attendance-overview', 'attendance-review-events', 'attendance-revisions'].map((key) => client.invalidateQueries({ queryKey: [key] })))
      onClose()
      toast.success('Attendance decision saved')
    },
  })
  return <Dialog open title="Review attendance" description={row.employee_name + ' · ' + shortDate(row.work_date)} onClose={onClose}>
    <form className="form-stack" onSubmit={(event) => { event.preventDefault(); review.mutate() }}>
      <div className="daily-target-summary">
        {row.choice === 'present' && <Card><span>Final OT</span><strong>{row.ot_minutes} min</strong>
          {row.ot_minutes > 0 && row.ot_calculated_amount != null && <small>{money(row.ot_calculated_amount)}</small>}
          {!!row.manual_ot_minutes && <small>Auto {row.ot_minutes - row.manual_ot_minutes} min · Manual {row.manual_ot_minutes > 0 ? '+' : ''}{row.manual_ot_minutes} min</small>}
        </Card>}
        <Card><span>Calculated deduction</span><strong>{money(row.calculated_deduction)}</strong></Card>
        {row.departure_status && <Card><span>Departure</span><strong>{row.departure_status.replaceAll('_',' ')}</strong></Card>}
        {row.late_allowance_used != null && <Card><span>Monthly late allowance</span><strong>{row.late_allowance_used} min used · {row.late_allowance_remaining} min left</strong></Card>}
        <Card><span>Current deduction</span><strong>{money(row.deduction)}</strong></Card>
      </div>
      {canCover && <Field label="Covering"><select className="input" value={cover} onChange={(event) => setCover(event.target.value)}>
        <option value="">Keep current</option><option value="yes">Covered</option><option value="no">No covering · No Pay</option>
      </select></Field>}
      {row.ot_minutes > 0 && <Field label="Overtime"><select className="input" value={ot} onChange={(event) => setOt(event.target.value)}>
        <option value="">Keep current</option><option value="yes">Approve OT</option><option value="no">Reject OT</option>
      </select></Field>}
      {['present', 'no_pay'].includes(row.outcome) && <Field label="Deduction override" hint="Enter zero to waive the deduction.">
        <Input type="number" min="0" step="0.01" value={override === 'reset' ? '' : override}
          onChange={(event) => setOverride(event.target.value)} />
        <label><input type="checkbox" checked={override === 'reset'} onChange={(event) => setOverride(event.target.checked ? 'reset' : '')} /> Restore automatic calculation</label>
      </Field>}
      <Button type="button" variant="secondary" onClick={()=>setShowHistory(value=>!value)}>{showHistory ? 'Hide revisions' : 'Show attendance revisions'}</Button>
      {showHistory && (revisions.isLoading ? <LoadingState /> : revisions.isError ? <ErrorState error={revisions.error} onRetry={()=>void revisions.refetch()} /> :
        <TableWrap layout="records"><table><thead><tr><th>Changed at</th><th>Outcome</th><th>OT (min)</th><th>Manual OT (min)</th><th>Deduction</th><th>Reason</th></tr></thead><tbody>
          {revisions.data?.items.map(item=><tr key={item.id}><td>{new Date(item.updated_at).toLocaleString()}</td><td>{attendanceLabel(item)}</td><td>{item.ot_minutes}</td><td>{item.manual_ot_minutes ?? 0}</td><td>{money(item.deduction)}</td><td>{item.reason || 'Original entry'}</td></tr>)}
        </tbody></table></TableWrap>)}
      {showHistory && (events.isLoading ? <LoadingState /> : events.isError ? <ErrorState error={events.error} onRetry={()=>void events.refetch()} /> :
        <TableWrap layout="records"><table><thead><tr><th>Reviewer / time</th><th>Deduction before / after</th><th>Decision / reason</th></tr></thead><tbody>
          {events.data?.items.map(event=><tr key={event.id}><td>{event.actor_name}<small className="table-subtext">{new Date(event.reviewed_at).toLocaleString()}</small></td>
            <td>{money(event.before_deduction)} → {money(event.after_deduction)}</td><td>{event.overtime_decision ?? event.after_outcome}<small className="table-subtext">{event.reason}</small></td></tr>)}
        </tbody></table></TableWrap>)}
      <Field label="Reason" required><Input value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={500} /></Field>
      {review.error && <ErrorState error={review.error} />}
      <Button type="submit" loading={review.isPending} disabled={!reason.trim() || (!cover && !ot && !override)}>Save decision</Button>
    </form>
  </Dialog>
}

