import type { UseQueryResult } from '@tanstack/react-query'
import { Plus, Pencil, RotateCcw } from 'lucide-react'
import type { Page, DailyWork } from '../../types/api'
import { money, quantity, shortDate, titleCase } from '../../lib/format'
import { ActionMenu } from '../ActionMenu'
import { Badge, Button, Card, EmptyState, ErrorState, LoadingState, Pagination, SectionTitle, TableWrap } from '../UI'

export function DailyWorkList({
  query,
  page,
  setPage,
  canWrite,
  supervisor,
  onAdd,
  onEdit,
  onReverse,
}: {
  query: UseQueryResult<Page<DailyWork>, Error>
  page: number
  setPage: (page: number) => void
  canWrite: boolean
  supervisor: boolean
  onAdd: () => void
  onEdit: (work: DailyWork) => void
  onReverse: (work: DailyWork) => void
}) {
  const rows = query.data?.items ?? []
  return (
    <Card>
      <SectionTitle
        title="Daily Work · adjustable target hours"
        description="Hourly Target is Monthly Incentive ÷ 200. Daily Target is Target Hours × Hourly Target, with a maximum of 8 hours."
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
          <TableWrap>
            <table>
              <thead>
                <tr>
                  <th>Date / reference</th>
                  <th>Employee</th>
                  <th>Attendance</th>
                  <th>In / Out</th>
                  <th className="numeric">Working hours</th>
                  <th>Daily activity</th>
                  <th className="numeric">Target hours</th>
                  <th className="numeric">Hourly Target</th>
                  <th className="numeric">Daily Target</th>
                  <th className="numeric">Target %</th>
                  <th className="numeric">Target amount</th>
                  <th>Payroll / status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const claimed = Boolean(row.claimed_payroll_id || row.claimed_payroll_reference || row.attendance_claimed_payroll_id)
                  return (
                    <tr key={row.id}>
                      <td data-label="Date / reference">
                        <strong className="mono">{row.reference_no}</strong>
                        <span className="table-subtext">{shortDate(row.work_date)}</span>
                      </td>
                      <td data-label="Employee">
                        <strong>{row.employee_name || row.employee_id.slice(0, 8)}</strong>
                        <span className="table-subtext">{row.employee_no || 'Employee'}</span>
                      </td>
                      <td data-label="Attendance">
                        <Badge tone={row.is_absent ? 'danger' : row.is_late ? 'warning' : 'success'}>
                          {row.attendance_outcome === 'no_pay' ? 'No Pay' : row.attendance_outcome === 'paid_leave' ? 'Paid leave' : row.attendance_outcome === 'covered' ? 'Covered' : row.attendance_outcome === 'pending' ? 'Pending review' : row.is_absent ? 'Absent' : row.is_late ? 'Late' : 'Present'}
                        </Badge>
                      </td>
                      <td data-label="In / Out">
                        {row.is_absent ? '—' : `${row.in_time?.slice(0, 5) ?? ''} / ${row.out_time?.slice(0, 5) ?? ''}`}
                      </td>
                      <td className="numeric" data-label="Working hours">
                        {quantity(row.total_hours, 2)}h
                        <span className="table-subtext">
                          Day {quantity(row.day_hours, 2)}h · OT {quantity(row.night_ot_hours, 2)}h
                        </span>
                      </td>
                      <td data-label="Activity">{row.activity || '—'}</td>
                      <td className="numeric" data-label="Target hours">{quantity(row.target_hours, 2)}</td>
                      <td className="numeric" data-label="Hourly target">{money(row.hourly_target)}</td>
                      <td className="numeric" data-label="Daily target">{money(row.daily_target)}</td>
                      <td className="numeric" data-label="Target percent">{quantity(row.target_percent, 2)}%{row.target_pending && <small className="table-subtext">Review required</small>}</td>
                      <td className="numeric" data-label="Target amount">
                        <strong>{money(row.target_amount)}</strong>
                      </td>
                      <td data-label="Payroll / status">
                        {row.claimed_payroll_reference || (claimed ? 'Claimed' : 'Not claimed')}
                        <span className="table-subtext">
                          <Badge tone={claimed ? 'warning' : row.status === 'reversed' ? 'neutral' : 'success'}>
                            {titleCase(claimed ? 'claimed' : row.status)}
                          </Badge>
                        </span>
                      </td>
                      <td data-label="Actions">
                        <ActionMenu>
                          <Button
                            size="small"
                            variant="ghost"
                            icon={Pencil}
                            disabled={!canWrite || (!!row.attendance_day_id && !supervisor) || claimed || row.status === 'reversed'}
                            onClick={() => onEdit(row)}
                          >
                            Correct
                          </Button>
                          <Button
                            size="small"
                            variant="ghost"
                            icon={RotateCcw}
                            disabled={!canWrite || (!!row.attendance_day_id && !supervisor) || claimed || row.status === 'reversed'}
                            onClick={() => onReverse(row)}
                          >
                            Reverse
                          </Button>
                        </ActionMenu>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableWrap>
          <Pagination
            page={page}
            pages={query.data?.pages ?? 0}
            total={query.data?.total ?? 0}
            onChange={setPage}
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

