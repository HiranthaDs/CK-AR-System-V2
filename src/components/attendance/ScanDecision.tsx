import { Check, CircleMinus } from 'lucide-react'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import { localPunchTime } from '../../lib/attendance'
import { formatDuration, money, shortDate } from '../../lib/format'
import type { AttendanceHistoryEntry, DepartureChoice, ScanPreview } from '../../types/api'
import { Dialog } from '../Dialog'
import { useToast } from '../Toast'
import { Button, Card, ErrorState, Field, Input } from '../UI'

export function ScanDecision({ row, preview, onClose }: {
  row: AttendanceHistoryEntry
  preview: ScanPreview
  onClose: () => void
}) {
  const [choice, setChoice] = useState<DepartureChoice>(preview.suggested)
  const [reason, setReason] = useState('')
  const client = useQueryClient()
  const toast = useToast()
  const quote = preview.options[choice]
  const last = row.scan_sequence?.at(-1)
  const save = useMutation({
    mutationFn: (waive: boolean) => api.post('/attendance/confirm-scan', {
      employee_id: row.employee_id, work_date: row.work_date, in_id: row.id, out_id: last?.id,
      departure: choice, reason: reason.trim(), waive,
      expected_deduction: Number(quote.amount), expected_remaining: quote.remaining,
    }),
    onSuccess: () => {
      toast.success('Attendance saved', 'Confirm daily target performance in Approvals.')
      onClose()
    },
    onSettled: async () => {
      await Promise.all(['attendance-history','attendance-days','attendance-punch-pairs','attendance-overview',
        'employee-daily-log','daily-work','open-earnings','attendance-review-events'].map(key => client.invalidateQueries({ queryKey: [key] })))
    },
  })
  const disabled = !reason.trim() || quote.amount == null || save.isPending
  return <Dialog open closeDisabled={save.isPending} title="Review fingerprint attendance" description={row.employee_name + ' · ' + shortDate(row.work_date)} onClose={onClose}>
    <div className="form-stack">
      <strong>IN {row.in_time?.slice(0,5)} · OUT {last && localPunchTime(last.at).time} {last && localPunchTime(last.at).date !== row.work_date && '(next day)'}</strong>
      <div>Scans · {row.scan_sequence?.map(scan => localPunchTime(scan.at).time).join(' / ')}</div>
      <Field label="Attendance status">
        <select className="input" value={choice} disabled={save.isPending} onChange={event => setChoice(event.target.value as DepartureChoice)}>
          <option value="full_day">Full Day</option>
          {preview.suggested !== 'full_day' && <option value="half_day">Half Day</option>}
          {preview.suggested !== 'full_day' && <option value="early_out">Early Out</option>}
        </select>
      </Field>
      <div className="daily-target-summary">
        <Card><span>Deduction preview</span><strong>{quote.amount == null ? 'Check salary details' : money(quote.amount)}</strong></Card>
        <Card><span>Monthly late allowance</span><strong>{formatDuration(preview.balance)} available · {formatDuration(quote.remaining)} after approval</strong></Card>
      </div>
      <small>{formatDuration(quote.covered)} covered · {formatDuration(quote.minutes)} deductible · Departure deduction {quote.departure == null ? 'pending' : money(quote.departure)}</small>
      <Field label="Decision reason"><Input value={reason} disabled={save.isPending} required maxLength={500} onChange={event => setReason(event.target.value)} /></Field>
      <small>Both actions save the last scan as OUT. Waiving keeps all {formatDuration(preview.balance)} available. Daily target performance stays pending.</small>
      {save.isError && <ErrorState error={save.error} />}
      <div className="row-actions">
        <Button icon={Check} variant="success" disabled={disabled} onClick={() => save.mutate(false)}>Approve</Button>
        <Button icon={CircleMinus} disabled={disabled} variant="secondary" onClick={() => save.mutate(true)}>Waive deduction</Button>
      </div>
    </div>
  </Dialog>
}
