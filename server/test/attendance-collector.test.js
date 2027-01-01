// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import { gzipSync } from 'node:zlib'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCollector, parsePunch } from '../../scripts/attendance-collector.mjs'

const terminal = 'TEST-RS9N'
const punch = Buffer.from(JSON.stringify({
  dev_id: terminal, user_id: '00000501', io_time: '20261213083500', verify_mode: 1, io_mode: 0,
}))

describe('RS9n attendance collector', () => {
  it('delivers a punch during a slow heartbeat and reuses current queue statistics', async () => {
    const heartbeat = Promise.withResolvers()
    const fetcher = vi.fn(async (url, options) => {
      if (url.endsWith('/heartbeat')) return heartbeat.promise
      const { events } = JSON.parse(options.body)
      return globalThis.Response.json({ receipts: events.map(event => ({ event_id: event.event_id, status: 'saved' })) })
    })
    const collector = createCollector({ file: ':memory:', deviceId: terminal, deviceIp: '127.0.0.1',
      enabled: true, monitor: true, baseUrl: 'http://localhost', fetcher })
    const { server } = collector
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      await collector.drain()
      expect(collector.health()).toMatchObject({ pending: 0, synced: 0 })
      const result = await fetch('http://127.0.0.1:' + server.address().port, {
        method: 'POST', headers: { dev_id: terminal, request_code: 'realtime_glog' }, body: punch,
      })
      expect(await result.text()).toBe('OK')
      await vi.waitFor(() => expect(collector.health()).toMatchObject({ pending: 0, synced: 1, lastHeartbeat: null }))
      heartbeat.resolve(globalThis.Response.json({ paused: true, command: 'pause' }))
      await vi.waitFor(() => expect(collector.health().enabled).toBe(false))
      await collector.drain()
      expect(fetcher).toHaveBeenCalledTimes(2)
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  it('reads compressed punch metadata without retaining a binary tail', () => {
    const packet = Buffer.concat([punch, Buffer.from([0xff, 0xd8, 0xff])])
    expect(parsePunch(gzipSync(packet), terminal)).toEqual(parsePunch(punch, terminal))
    expect(parsePunch(packet, terminal)).toMatchObject({ device_user_id: 501, punch_at: '2026-12-13T03:05:00.000Z' })
    expect(parsePunch(Buffer.from([0xff, 0xd8, 0xff]), terminal)).toBeNull()
    expect(() => parsePunch(punch, 'OTHER')).toThrow('terminal identity')
  })

  it('reads the terminal’s length-prefixed JSON framing', () => {
    const length = Buffer.alloc(4)
    length.writeUInt32LE(punch.length)
    const packet = Buffer.concat([length, punch, Buffer.from([0xff, 0xd8, 0xff])])
    expect(parsePunch(packet, terminal)).toEqual(parsePunch(punch, terminal))
    expect(() => parsePunch(packet.subarray(0, 12), terminal)).toThrow('Incomplete framed punch metadata')
  })

  it('treats terminal wall-clock timestamps with Z or offsets as Asia/Colombo', () => {
    const withZ = Buffer.from(JSON.stringify({
      dev_id: terminal, user_id: '00000502', io_time: '2026-12-19T19:12:29Z', io_mode: 1, verify_mode: 2,
    }))
    const withOffset = Buffer.from(JSON.stringify({
      dev_id: terminal, user_id: '00000502', io_time: '2026-12-19 19:12:29+05:30', io_mode: 1, verify_mode: 2,
    }))
    expect(parsePunch(withZ, terminal)).toMatchObject({ punch_at: '2026-12-19T13:42:29.000Z' })
    expect(parsePunch(withOffset, terminal)).toMatchObject({ punch_at: '2026-12-19T13:42:29.000Z' })
  })

  it('acknowledges retries with a stable queue entry and excludes enrollment callbacks', async () => {
    const fetcher = vi.fn()
    const { server } = createCollector({ file: ':memory:', deviceId: terminal, deviceIp: '127.0.0.1', enabled: false, fetcher })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    try {
      for (const code of ['realtime_enroll_data', 'realtime_glog', 'realtime_glog']) {
        const response = await fetch(origin, { method: 'POST', headers: { dev_id: terminal, request_code: code }, body: punch })
        expect(response.headers.get('response_code')).toBe(code === 'realtime_glog' ? 'OK' : null)
        expect(await response.text()).toBe('OK')
      }
      const poll = await fetch(origin, { method: 'POST', headers: { request_code: 'receive_cmd' } })
      expect(poll.status).toBe(200)
      expect(poll.headers.get('response_code')).toBeNull()
      const status = await fetch(origin + '/health')
      expect(await status.json()).toMatchObject({ pending: 1 })
      expect(fetcher).not.toHaveBeenCalled()
    } finally {
      server.close()
      await once(server, 'close')
    }
  })

  it('persists a failed delivery across restart and confirms a duplicate without losing it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'attendance-queue-'))
    const file = join(dir, 'queue.sqlite')
    const failing = vi.fn(async () => ({ ok: false, status: 503 }))
    let first = createCollector({ file, deviceId: terminal, deviceIp: '127.0.0.1', enabled: true,
      baseUrl: 'http://127.0.0.1:8000/api/v1', token: 'a'.repeat(64), fetcher: failing })
    first.server.listen(0, '127.0.0.1')
    await once(first.server, 'listening')
    const origin = 'http://127.0.0.1:' + first.server.address().port
    try {
      const response = await fetch(origin, { method: 'POST',
        headers: { dev_id: terminal, request_code: 'realtime_glog' }, body: punch })
      expect(response.status).toBe(200)
      await first.drain()
      expect(first.health()).toMatchObject({ pending: 1, failed: 1 })
    } finally {
      first.server.close()
      await once(first.server, 'close')
    }

    const recovering = vi.fn(async () => ({
      ok: true,
      json: async () => ({ receipts: [{ event_id: parsePunch(punch, terminal).event_id, status: 'saved' }] }),
    }))
    let second
    try {
      second = createCollector({ file, deviceId: terminal, deviceIp: '127.0.0.1', enabled: true,
        baseUrl: 'http://127.0.0.1:8000/api/v1', token: 'a'.repeat(64), fetcher: recovering })
      second.server.listen(0, '127.0.0.1')
      await once(second.server, 'listening')
      await second.drain()
      expect(second.health()).toMatchObject({ pending: 0, synced: 1 })
      await second.drain()
      expect(recovering).toHaveBeenCalledTimes(1)
    } finally {
      if (second?.server.listening) {
        second.server.close()
        await once(second.server, 'close')
      }
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('allows concurrent collector workers to claim a delivery only once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'attendance-workers-'))
    const file = join(dir, 'queue.sqlite')
    const fetcher = vi.fn(async () => ({
      ok: true,
      json: async () => ({ receipts: [{ event_id: parsePunch(punch, terminal).event_id, status: 'saved' }] }),
    }))
    const first = createCollector({ file, deviceId: terminal, deviceIp: '127.0.0.1', enabled: true,
      baseUrl: 'http://127.0.0.1:8000/api/v1', token: 'a'.repeat(64), fetcher })
    const second = createCollector({ file, deviceId: terminal, deviceIp: '127.0.0.1', enabled: true,
      baseUrl: 'http://127.0.0.1:8000/api/v1', token: 'a'.repeat(64), fetcher })
    for (const collector of [first, second]) {
      collector.server.listen(0, '127.0.0.1')
      await once(collector.server, 'listening')
    }
    const origin = 'http://127.0.0.1:' + first.server.address().port
    try {
      await fetch(origin, { method: 'POST',
        headers: { dev_id: terminal, request_code: 'realtime_glog' }, body: punch })
      await Promise.all([first.drain(), second.drain()])
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(first.health()).toMatchObject({ pending: 0, synced: 1 })
    } finally {
      for (const collector of [first, second]) {
        collector.server.close()
        await once(collector.server, 'close')
      }
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('Hosted PostgreSQL collector', () => {
  it.each(['b'.repeat(64), 'AbCdEf0123456789_Z-xYQ', '123456789012'])('requires the private push URL (%s) and acknowledges only a durable queue write', async (secret) => {
    const { createServer } = await import('node:http')
    const { createHostedCollector } = await import('../../scripts/hosted-collector.mjs')
    const serviceRpc = vi.fn(async (name, args) => {
      if (args.p_action === 'status') return { paused: false, received: 1, pending: 1 }
      return {}
    })
    const collector = createHostedCollector({ env: {
      RS9N_DEVICE_ID: terminal, RS9N_PUSH_SECRET: secret, ATTENDANCE_IMPORT_TOKEN: 'a'.repeat(64),
    }, gateway: { serviceRpc }, port: 8000 })
    const server = createServer((req, res) => void collector.handle(req, res, req.url))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = 'http://127.0.0.1:' + server.address().port
    const send = (path) => fetch(origin + path, { method: 'POST', headers: { dev_id: terminal, request_code: 'realtime_glog' }, body: punch })
    try {
      expect((await send('/fingerprint/wrong')).status).toBe(403)
      expect(serviceRpc).not.toHaveBeenCalled()
      const accepted = await send('/f/' + secret)
      expect(accepted.headers.get('response_code')).toBe('OK')
      expect(serviceRpc).toHaveBeenCalledWith('erp_hosted_collector_queue', expect.objectContaining({
        p_device: terminal, p_action: 'enqueue', p_event: parsePunch(punch, terminal),
      }), expect.any(Object))
      serviceRpc.mockImplementation(async (name, args) => {
        if (args.p_action === 'enqueue') throw new Error('Database unavailable')
        return {}
      })
      const failed = await send('/fingerprint/' + secret)
      expect(failed.status).toBe(503)
      expect(failed.headers.get('response_code')).toBe('ERROR')
      for (let attempt = 0; attempt < 29; attempt++) {
        expect((await send('/f/wrong')).status).toBe(403)
      }
      expect((await send('/f/' + secret)).status).toBe(429)
    } finally {
      collector.close()
      server.close()
      await once(server, 'close')
    }
  })
})
