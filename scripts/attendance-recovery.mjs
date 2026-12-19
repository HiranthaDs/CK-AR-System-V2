import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'

export function classifyAttendanceReceipt(receipt) {
  if (!receipt?.status) return { transient: true, status: 'failed' }
  if (['saved', 'duplicate'].includes(receipt.status)) return { transient: false, status: receipt.status }
  if (['skipped', 'rejected', 'needs_review', 'identity_conflict', 'invalid_timestamp', 'unmapped'].includes(receipt.status))
    return { transient: false, status: receipt.status, reason: receipt.reason || receipt.status }
  return { transient: true, status: 'failed' }
}

export function revalidateAttendanceEvent(event, { assignments = [], finalizedRanges = [], now = Date.now() } = {}) {
  const punchAt = Date.parse(event?.punch_at)
  if (!Number.isFinite(punchAt) || punchAt > now + 10 * 60 * 1000)
    return { eligible: false, status: 'invalid_timestamp', companyId: null, employeeId: null }
  const uid = Number(event?.device_user_id)
  if (!Number.isInteger(uid) || uid < 1 || uid > 1000)
    return { eligible: false, status: 'identity_conflict', companyId: null, employeeId: null }

  const active = assignments
    .filter(row => Number(row.device_user_id) === uid)
    .filter(row => event.device_id == null || row.device_id == null || row.device_id === event.device_id)
    .filter(row => Date.parse(row.starts_at) <= punchAt)
    .filter(row => row.ends_at == null || Date.parse(row.ends_at) > punchAt)
    .sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at))
  if (!active.length)
    return { eligible: false, status: 'unmapped', companyId: uid <= 500 ? 'CK' : 'AR', employeeId: null }

  const mapping = active[0]
  const expectedCompanyCode = uid <= 500 ? 'CK' : 'AR'
  if (mapping.company_code !== expectedCompanyCode)
    return { eligible: false, status: 'identity_conflict', companyId: mapping.company_id || null, employeeId: mapping.employee_id || null }

  const localDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Colombo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(punchAt))
  const finalized = finalizedRanges.some(range =>
    range.company_id === mapping.company_id && localDate >= range.from_date && localDate <= range.to_date)
  if (finalized)
    return { eligible: false, status: 'finalized_payroll', companyId: mapping.company_id, employeeId: mapping.employee_id }
  return { eligible: true, status: 'eligible', companyId: mapping.company_id, employeeId: mapping.employee_id }
}

export function reconcileAttendanceEvents({ deviceId, from, to, records = [], existingEventIds = [], assignments = [], finalizedRanges = [], now = Date.now() }) {
  const summary = {
    deviceId, from, to, total: records.length, existing: 0, missing: 0, eligible: 0,
    invalid: 0, unmapped: 0, conflicting: 0, finalized: 0, companies: { CK: 0, AR: 0 },
  }
  const existing = new Set(existingEventIds)
  const missing = []
  for (const event of records) {
    if (existing.has(event.event_id)) {
      summary.existing++
      continue
    }
    summary.missing++
    missing.push(event)
  }
  for (const event of missing) {
    const result = revalidateAttendanceEvent({ ...event, device_id: deviceId }, { assignments, finalizedRanges, now })
    if (result.status === 'invalid_timestamp') summary.invalid++
    else if (result.status === 'unmapped') summary.unmapped++
    else if (result.status === 'identity_conflict') summary.conflicting++
    else if (result.status === 'finalized_payroll') summary.finalized++
    else if (result.eligible) {
      summary.eligible++
      const companyCode = assignments.find(a => a.company_id === result.companyId)?.company_code
      if (companyCode === 'CK' || companyCode === 'AR') summary.companies[companyCode]++
    }
  }
  return { ...summary, missingRecords: missing.map(event => event.event_id) }
}

export function createAttendanceRecovery({ file, assignments = [], finalizedRanges = [] }) {
  const queue = new DatabaseSync(file)
  queue.exec(`pragma busy_timeout=3000; pragma journal_mode=wal;
    create table if not exists pending (id text primary key,json text not null,queued integer not null);
    create table if not exists delivery (id text primary key,status text not null,reason text,at integer not null);
    create table if not exists recovery_audit (id text primary key,event_id text not null,action text not null,actor text not null,result text not null,at integer not null);`)
  const audit = queue.prepare('insert into recovery_audit(id,event_id,action,actor,result,at) values (?,?,?,?,?,?)')
  const held = queue.prepare(`select p.id,p.json,p.queued,d.status,d.reason,d.at
    from pending p join delivery d on d.id=p.id
    where d.status in ('skipped','rejected','needs_review','unmapped','identity_conflict','invalid_timestamp')
    order by p.queued,p.id`)
  function preview({ from, to, existingEventIds = [], records = [] } = {}) {
    const rawRecords = records.length
      ? records
      : held.all().map(row => ({ ...JSON.parse(row.json), queue_status: row.status, queue_reason: row.reason }))
    const prepared = rawRecords.map(event => {
      const result = revalidateAttendanceEvent(event, { assignments, finalizedRanges })
      return { event_id: event.event_id, status: result.status, eligible: result.eligible,
        companyId: result.companyId, employeeId: result.employeeId }
    })
    const summary = reconcileAttendanceEvents({
      deviceId: records.length ? 'historical-preview' : 'sqlite-queue',
      from: from || null, to: to || null, records: prepared.length ? records : rawRecords,
      existingEventIds, assignments, finalizedRanges,
    })
    return { summary, records: prepared }
  }
  function replay({ actor, eventIds = [], authorized = false, now = Date.now() }) {
    if (!authorized) {
      throw new Error('Authorized replay approval is required')
    }
    if (!actor || typeof actor !== 'string')
      throw new Error('Replay actor is required')
    const allowed = new Set(eventIds)
    const results = []
    queue.exec('begin immediate')
    try {
      for (const row of held.all()) {
        if (!allowed.has(row.id)) continue
        const event = JSON.parse(row.json)
        const result = revalidateAttendanceEvent(event, { assignments, finalizedRanges, now })
        if (!result.eligible) {
          audit.run(randomUUID(), row.id, 'replay_preview', actor, result.status, now)
          results.push({ event_id: row.id, replayed: false, status: result.status })
          continue
        }
        queue.prepare("insert or replace into delivery(id,status,reason,at) values (?,?,null,?)").run(row.id, 'pending', now)
        audit.run(randomUUID(), row.id, 'replay_authorized', actor, 'pending', now)
        results.push({ event_id: row.id, replayed: true, status: 'pending' })
      }
      queue.exec('commit')
    } catch (error) {
      if (queue.isTransaction) queue.exec('rollback')
      throw error
    }
    return results
  }
  function close() { queue.close() }
  return { preview, replay, close }
}
