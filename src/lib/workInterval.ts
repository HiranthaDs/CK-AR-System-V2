export type WorkInterval = { start_time?: string | null; end_time?: string | null }
export type EmployeeActivity = WorkInterval & {
  id: string
  reference_no: string
  work_date: string
  activity: string
  quantity: number
  unit: string
  status: string
  machine?: string | null
  input_kg?: number | null
  batch_output?: number | null
}

export function clockRange(row: WorkInterval) {
  const start = row.start_time?.slice(0, 5)
  const end = row.end_time?.slice(0, 5)
  return start && end ? start + '–' + end + (end < start ? ' (+1 day)' : '') : 'Time unrecorded'
}

// A half-open interval keeps adjacent runs distinct, including midnight handovers.
export function runningAt(row: WorkInterval & { activity_date: string }, local: string) {
  if (!local) return true
  if (!row.start_time || !row.end_time) return false
  const t = (day: string, time: string) => Date.parse(day + 'T' + time.slice(0, 5) + ':00+05:30')
  const start = t(row.activity_date, row.start_time)
  const end = t(row.activity_date, row.end_time) + (row.end_time < row.start_time ? 86400000 : 0)
  const point = t(local.slice(0, 10), local.slice(11))
  return point >= start && point < end
}

export function activityLabel(row: EmployeeActivity) {
  const flow =
    row.input_kg == null || row.batch_output == null
      ? ''
      : ' · Batch ' + row.input_kg + ' kg → ' + row.batch_output + (row.unit === 'kg' ? ' kg' : ' units')
  return (
    [row.machine || 'Machine unrecorded', clockRange(row), row.reference_no].join(' · ') +
    flow +
    (row.unit === 'kg' ? ' · Assigned ' + row.quantity + ' kg' : '')
  )
}
