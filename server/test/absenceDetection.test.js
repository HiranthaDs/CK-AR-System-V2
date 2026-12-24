// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { dispatch } from '../routes.js'
const principal = { companyId: 'company', userId: 'user', permissions: ['employees.write'] }
it('only reports readiness for the company device and withholds private monitor data', async () => {
  const selectPage = vi.fn().mockResolvedValue({ items: [{ device_id: 'A' }] })
  const stamp = new Date().toISOString()
  const health = { lastTraffic: stamp, configured: true, enabled: true, pending: 0, failed: 0 }
  const serviceRpc = vi.fn().mockResolvedValue([
    { device: 'B', reported: stamp, health },
    { device: 'A', reported: stamp, health, paused: true },
  ])
  const ctx = { method: 'GET', path: '/attendance/sync-status', principal, gateway: { selectPage, serviceRpc } }
  expect(await dispatch(ctx)).toEqual({ body: { ready: false } })
  expect(selectPage).toHaveBeenCalledWith('fingerprint_sync_settings', expect.objectContaining({ companyId: 'company' }))
  serviceRpc.mockResolvedValue([{ device: 'A', reported: stamp, health }])
  expect(await dispatch(ctx)).toEqual({ body: { ready: true } })
  health.pending = 1
  expect(await dispatch(ctx)).toEqual({ body: { ready: false } })
})
it('rejects a bulk absence when a scan arrived before confirmation', async () => {
  const execute = vi.fn()
  const ctx = {
    method: 'POST',
    path: '/attendance/bulk-absence',
    principal,
    headers: { 'idempotency-key': 'attendance-test' },
    body: {
      employee_ids: ['00000000-0000-4000-8000-000000000001'],
      work_date: '2026-12-24',
      attendance_choice: 'absent',
      absence_notice: false,
    },
    gateway: { selectPage: vi.fn().mockResolvedValue({ items: [{ id: 'scan' }] }), execute },
  }
  await expect(dispatch(ctx)).rejects.toMatchObject({ code: 'attendance_changed' })
  expect(execute).not.toHaveBeenCalled()
})
