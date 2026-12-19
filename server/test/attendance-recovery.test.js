// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  classifyAttendanceReceipt,
  createAttendanceRecovery,
  reconcileAttendanceEvents,
  revalidateAttendanceEvent,
} from '../../scripts/attendance-recovery.mjs'

const assignments = [
  { device_id: 'RS9N-TEST', company_id: 'ck-company', company_code: 'CK', employee_id: 'ck-employee',
    device_user_id: 89, starts_at: '2026-01-01T00:00:00+05:30', ends_at: null },
  { device_id: 'RS9N-TEST', company_id: 'ar-company', company_code: 'AR', employee_id: 'ar-employee',
    device_user_id: 502, starts_at: '2026-01-01T00:00:00+05:30', ends_at: null },
]

describe('Attendance recovery reconciliation', () => {
  it('classifies transient failures separately from permanent receipt statuses', () => {
    expect(classifyAttendanceReceipt({ status: 'saved' }).transient).toBe(false)
    expect(classifyAttendanceReceipt({ status: 'needs_review', reason: 'invalid_timestamp' })).toEqual({
      transient: false, status: 'needs_review', reason: 'invalid_timestamp',
    })
    expect(classifyAttendanceReceipt(null)).toEqual({ transient: true, status: 'failed' })
  })

  it('requires assignment routing and protects finalized payroll periods', () => {
    const eligible = revalidateAttendanceEvent({
      device_id: 'RS9N-TEST', device_user_id: 89, punch_at: '2026-12-13T03:05:00.000Z',
    }, { assignments, finalizedRanges: [] })
    expect(eligible).toEqual({ eligible: true, status: 'eligible', companyId: 'ck-company', employeeId: 'ck-employee' })

    const finalized = revalidateAttendanceEvent({
      device_id: 'RS9N-TEST', device_user_id: 502, punch_at: '2026-12-13T03:05:00.000Z',
    }, { assignments, finalizedRanges: [{ company_id: 'ar-company', from_date: '2026-12-01', to_date: '2026-12-31' }] })
    expect(finalized.status).toBe('finalized_payroll')

    expect(revalidateAttendanceEvent({
      device_id: 'RS9N-TEST', device_user_id: 777, punch_at: '2026-12-13T03:05:00.000Z',
    }, { assignments }).status).toBe('unmapped')
  })

  it('builds separate CK/AR reconciliation totals and detects existing records', () => {
    const preview = reconcileAttendanceEvents({
      deviceId: 'RS9N-TEST', from: '2026-12-13', to: '2026-12-13',
      records: [
        { event_id: 'ck-new', device_id: 'RS9N-TEST', device_user_id: 89, punch_at: '2026-12-13T03:05:00.000Z' },
        { event_id: 'ar-existing', device_id: 'RS9N-TEST', device_user_id: 502, punch_at: '2026-12-13T03:10:00.000Z' },
      ],
      existingEventIds: ['ar-existing'], assignments,
    })
    expect(preview).toMatchObject({ total: 2, existing: 1, missing: 1, eligible: 1 })
    expect(preview.companies).toEqual({ CK: 1, AR: 0 })
  })

  it('preserves raw payloads and requires authorization before replay', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'attendance-recovery-'))
    const file = join(dir, 'queue.sqlite')
    const recovery = createAttendanceRecovery({ file, assignments })
    const event = { event_id: 'held-1', device_user_id: 89, punch_at: '2026-12-13T03:05:00.000Z' }
    const queue = new (await import('node:sqlite')).DatabaseSync(file)
    queue.prepare('insert into pending(id,json,queued) values (?,?,?)').run(event.event_id, JSON.stringify(event), Date.now())
    queue.prepare("insert into delivery(id,status,reason,at) values (?,?,?,?)").run(event.event_id, 'needs_review', 'invalid_timestamp', Date.now())
    queue.close()

    const preview = recovery.preview({ existingEventIds: [] })
    expect(preview.records[0]).toMatchObject({ event_id: 'held-1', status: 'eligible', eligible: true })
    expect(() => recovery.replay({ actor: 'operator', eventIds: ['held-1'], authorized: false })).toThrow('Authorized replay approval')
    expect(recovery.replay({ actor: 'operator', eventIds: ['held-1'], authorized: true })).toEqual([
      { event_id: 'held-1', replayed: true, status: 'pending' },
    ])
    recovery.close()
    await rm(dir, { recursive: true, force: true })
  })
})
