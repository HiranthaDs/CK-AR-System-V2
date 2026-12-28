import { useState } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import { ChevronRight, Plus, Pencil, RotateCcw } from 'lucide-react'
import type { Page, DailyWork } from '../../types/api'
import { payForHours } from '../../lib/attendance'
import { formatDuration, numberValue, money, quantity, shortDate, titleCase } from '../../lib/format'
import { Badge, Button, Card, EmptyState, ErrorState, LoadingState, Pagination, SectionTitle } from '../UI'
import { RecordPanel } from './RecordPanel'
import { useRecordDetails } from './useRecordDetails'

function employeeName(row: DailyWork) {
  return row.employee_name || row.employee_no || row.employee_id.slice(0, 8)
}

function isClaimed(row: DailyWork) {
  return Boolean(row.claimed_payroll_id || row.claimed_payroll_reference || row.attendance_claimed_payroll_id)
}

function attendance(row: DailyWork) {
  switch (row.attendance_outcome) {
    case 'no_pay': return 'No pay'
    case 'paid_leave': return 'Paid leave'
    case 'covered': return 'Covered'
    case 'pending': return 'Pending review'
    default: return row.is_absent ? 'Absent' : row.is_late ? 'Late' : 'Present'
  }
}

function dailyFullAmount(row: DailyWork) {
  // Older API responses lack the projection. Use only the saved hourly snapshot for open work.
  const legacyTarget = isClaimed(row) || row.status !== 'posted' ? 0
    : payForHours(numberValue(row.night_ot_hours), numberValue(row.ot_target_rate ?? row.hourly_target))
  const total = row.total_target_amount ?? (numberValue(row.target_amount) + numberValue(row.ot_target_amount ?? legacyTarget))
  return numberValue(total) + numberValue(row.production_total)
    + numberValue(row.display_ot_pay ?? row.ot_pay_amount) + numberValue(row.extra_allowance)
}

function hours(value: DailyWork['total_hours']) {
  return value == null ? '—' : quantity(value) + 'h'
}

export function DailyWorkList({
  query,
  page,
  setPage,
  canWrite,
  supervisor,
  canViewOtPay,
  onAdd,
  onEdit,
  onReverse,
}: {
  query: UseQueryResult<Page<DailyWork>, Error>
  page: number
  setPage: (page: number) => void
  canWrite: boolean
  supervisor: boolean
  canViewOtPay: boolean
  onAdd: () => void
  onEdit: (work: DailyWork) => void
  onReverse: (work: DailyWork) => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const rows = query.data?.items ?? []
  const selected = rows.find(row => row.id === selectedId)
  const locked = !canWrite || !selected || (!!selected.attendance_day_id && !supervisor) ||
    isClaimed(selected) || selected.status === 'reversed'

  const { panelId, rowProps, closeDetails } = useRecordDetails(selected?.id, () => setSelectedId(null))

  return (
    <Card className="daily-work-card">
      <SectionTitle
        title="Daily Work · adjustable target hours"
        description="Select a row to view attendance, target calculations and payroll details."
        actions={canWrite ?
          <Button icon={Plus} onClick={onAdd}>
            Record Daily Target
          </Button> : undefined
        }
      />
      {query.isLoading ? (
        <LoadingState />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : rows.length ? (
        <>
          <div className="record-split" onKeyDown={event => {
            if (selected && event.key === 'Escape') closeDetails()
          }}>
            <div className="record-list daily-work-list">
              <table aria-label="Daily work">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th className="work-date">Date</th>
                    <th className="work-attendance">Attendance</th>
                    <th className="numeric">Hours</th>
                    <th className="numeric">Target amount</th>
                    <th className="work-status">Status</th>
                    <th className="work-arrow" aria-label="Details" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.id}>
                      <td>
                        <button type="button" className="staff-person" {...rowProps(row.id)}
                          aria-label={`View daily work for ${employeeName(row)} on ${shortDate(row.work_date)}`}
                          onClick={() => setSelectedId(row.id)}>
                          <strong>{employeeName(row)}</strong>
                        </button>
                        {row.employee_no && <small className="table-subtext work-number">{row.employee_no}</small>}
                        <small className="table-subtext work-date-inline">{shortDate(row.work_date)}</small>
                        {row.status === 'reversed' && <small className="table-subtext work-status-inline">Reversed</small>}
                        {row.target_pending && <small className="table-subtext staff-balance-due">Review required</small>}
                      </td>
                      <td className="work-date">{shortDate(row.work_date)}</td>
                      <td className="work-attendance">
                        <Badge tone={row.is_absent ? 'danger' : row.is_late || row.attendance_outcome === 'pending' ? 'warning' : 'success'}>
                          {attendance(row)}
                        </Badge>
                      </td>
                      <td className="numeric">
                        {hours(row.total_hours)}
                        <small className="table-subtext work-attendance-inline">{attendance(row)}</small>
                      </td>
                      <td className="numeric">
                        <strong>{row.target_amount == null ? '—' : money(canViewOtPay ? row.total_target_amount ?? row.target_amount : row.target_amount)}</strong>
                        {row.target_percent != null && <small className="table-subtext">{quantity(row.target_percent)}%{canViewOtPay && row.ot_target_status && numberValue(row.night_ot_hours)>0 ? ' · OT '+row.ot_target_status : ''}</small>}
                      </td>
                      <td className="work-status">
                        <Badge tone={isClaimed(row) ? 'warning' : row.status === 'reversed' ? 'neutral' : 'success'}>
                          {titleCase(isClaimed(row) ? 'claimed' : row.status)}
                        </Badge>
                      </td>
                      <td className="work-arrow"><ChevronRight aria-hidden="true" size={16} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {selected && (
              <RecordPanel key={selected.id} id={panelId} label="Daily work details"
                name={employeeName(selected)} onClose={closeDetails}
                description={[selected.employee_no, shortDate(selected.work_date), selected.reference_no].filter(Boolean).join(' · ')}>
                <div className="attendance-detail form-stack">
                  <div className="row-actions">
                    <Badge>{attendance(selected)}</Badge>
                    {selected.day_type && <Badge>{selected.day_type==='ot' ? 'OT Day' : titleCase(selected.day_type)+' Day'}</Badge>}
                    <Badge>{titleCase(selected.status)}</Badge>
                    {selected.target_pending && <Badge tone="warning">Review required</Badge>}
                  </div>
                  <dl>
                    <dt>In / Out</dt>
                    <dd>{selected.is_absent ? '—' : [selected.in_time, selected.out_time].map(time => time?.slice(0, 5) || '—').join(' / ')}</dd>
                    <dt>Working hours</dt><dd>{hours(selected.total_hours)}</dd>
                    <dt>Day hours</dt><dd>{hours(selected.day_hours)}</dd>
                    <dt>Overtime</dt><dd>{hours(selected.night_ot_hours)}</dd>
                    {selected.leave_date && <><dt>{titleCase(selected.covering_type ?? '')} covering</dt><dd>{shortDate(selected.leave_date)}</dd></>}
                    {!!selected.manual_ot_minutes && <><dt>Manual OT</dt><dd>{formatDuration(selected.manual_ot_minutes)}</dd></>}
                    {selected.allowance_items?.map((item,index)=><div key={index}><dt>{item.description}</dt><dd>{money(item.amount)}</dd></div>)}
                    <dt>Daily activity</dt><dd>{selected.activity || '—'}</dd>
                    {canViewOtPay && !selected.is_absent && <>
                      <dt>Daily Full Amount · {selected.ot_target_status}</dt><dd>{money(dailyFullAmount(selected))}</dd>
                    </>}
                    <dt>Notes</dt><dd>{selected.notes || '—'}</dd>
                  </dl>
                  {selected.target_amount != null && <dl>
                    <dt>Target hours</dt><dd>{hours(selected.target_hours)}</dd>
                    <dt>Hourly target</dt><dd>{money(selected.hourly_target)}</dd>
                    <dt>Daily target</dt><dd>{money(selected.daily_target)}</dd>
                    <dt>Target percent</dt><dd>{quantity(selected.target_percent)}%</dd>
                    {numberValue(selected.production_total) > 0 && <>
                      <dt>Production earnings</dt><dd>{money(selected.production_total)}</dd>
                      <dt>Covered by production</dt><dd>{money(selected.production_cover)}</dd>
                    </>}
                    <dt>Regular target</dt><dd>{money(selected.target_amount)}</dd>
                    {canViewOtPay && <><dt>OT target · {selected.ot_target_status}</dt><dd>{money(selected.ot_target_amount)}</dd>
                      <dt>Target amount</dt><dd>{money(selected.total_target_amount ?? selected.target_amount)}</dd></>}
                    <dt>Payroll</dt><dd>{selected.claimed_payroll_reference || (isClaimed(selected) ? 'Claimed' : 'Not claimed')}</dd>
                  </dl>}
                  <small>Hourly target is monthly incentive ÷ 200. Daily target is target hours × hourly target, up to 8 hours.</small>
                </div>
                {canWrite && (
                  <div className="row-actions">
                    <Button variant="secondary" icon={RotateCcw} disabled={locked}
                      onClick={() => { setSelectedId(null); onReverse(selected) }}>Reverse</Button>
                    <Button icon={Pencil} disabled={locked}
                      onClick={() => { setSelectedId(null); onEdit(selected) }}>Correct</Button>
                  </div>
                )}
              </RecordPanel>
            )}
          </div>
          <Pagination
            page={page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={next => { setSelectedId(null); setPage(next) }}
          />
        </>
      ) : (
        <EmptyState
          message="No Daily Target records exist for this year."
          action={canWrite ?
            <Button icon={Plus} onClick={onAdd}>
              Record first Daily Target
            </Button> : undefined
          }
        />
      )}
    </Card>
  )
}

