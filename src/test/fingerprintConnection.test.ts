import { describe, expect, it } from 'vitest'
import { fingerprintConnection } from '../lib/attendance'

describe('fingerprint connection', () => {
  const now = Date.parse('2026-12-17T10:00:00Z')
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString()

  it('requires both a fresh collector heartbeat and recent RS9N traffic', () => {
    const report = { device: 'terminal', reported: ago(10), health: { lastTraffic: ago(30) } }
    expect(fingerprintConnection(report, now).label).toBe('Machine connected')
    expect(fingerprintConnection({ ...report, health: { lastTraffic: ago(95) } }, now).label).toBe('Machine not responding')
    expect(fingerprintConnection({ ...report, reported: ago(65) }, now).label).toBe('Collector offline')
    expect(fingerprintConnection({ ...report, health: null }, now).label).toBe('Waiting for machine')
  })
})
