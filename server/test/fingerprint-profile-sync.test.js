// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { setTimeout } from 'node:timers/promises'
import { compareFingerprintEmployees, createRs9nProfileSync, encodeDeviceJson, readDeviceProfile, readEnrollmentSummary, readDeviceUsers, readHistoricalAttendance, readHistoricalLogBlock, RS9N_SAFE_COMMANDS } from '../../scripts/rs9n-profile-sync.mjs'

const deviceId = 'RS9N-PROFILE-TEST'
const replyJson = (data) => ({ ok: true, json: async () => data })
function roster(ids) {
  const rows = Buffer.concat(ids.map((id) => Buffer.from(String(id).padStart(8, '0').padEnd(28))))
  const length = Buffer.alloc(4)
  length.writeUInt32LE(rows.length)
  return Buffer.concat([encodeDeviceJson({ user_id_count: ids.length, one_user_id_size: 28, user_id_array: 'BIN_1' }), length, rows])
}

describe('RS9n profile sync', () => {
  it('keeps local command polls live while idle and wakes on job hints or legacy reconciliation', async () => {
    const fetcher = vi.fn(async () => replyJson({}))
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test', fetcher })
    const now = vi.spyOn(Date, 'now')
    let time = Date.now()
    async function tick(seconds) {
      time += seconds * 1000
      now.mockReturnValue(time)
      sync.take(deviceId)
      await sync.drain()
    }
    try {
      sync.reportJobs(false)
      await tick(0)
      for (let i = 0; i < 74; i++) await tick(4)
      expect(fetcher).toHaveBeenCalledTimes(1)
      await tick(4)
      expect(fetcher).toHaveBeenCalledTimes(2)
      sync.reportJobs(true)
      await tick(4)
      expect(fetcher).toHaveBeenCalledTimes(3)
      sync.reportJobs(undefined)
      for (let i = 0; i < 15; i++) await tick(4)
      expect(fetcher).toHaveBeenCalledTimes(4)
    } finally {
      now.mockRestore()
      sync.close()
    }
  })

  it('sets the clock at the command poll using Sri Lanka wall time', async () => {
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      clockSync: true, profileSync: false })
    try {
      sync.take(deviceId)
      const work = sync.drain()
      const cmd = sync.take(deviceId)
      expect(cmd.code).toBe('SET_TIME')
      expect(JSON.parse(cmd.body.subarray(4).toString().replace(/\0$/, '')).time)
        .toBe(new Date(Date.now() + 19800000).toISOString().slice(0, 19).replace(/[-T:]/g, ''))
      sync.receive({ dev_id: deviceId, trans_id: cmd.transaction, cmd_return_code: 'OK' }, Buffer.alloc(0))
      await work
      expect(sync.diagnostics().lastClockSync).toBeTruthy()
    } finally { sync.close() }
  })

  it('summarizes enrollment without retaining templates, card numbers or PINs', () => {
    const metadata = encodeDeviceJson({ user_id: '00000502', enroll_data_array: [
      { backup_number: 0, enroll_data: 'BIN_1' }, { backup_number: 0 },
      { backup_number: 1 }, { backup_number: 10, enroll_data: 'PIN' },
      { backup_number: 11, enroll_data: 'CARD' }, { backup_number: 12 },
    ] })
    expect(readEnrollmentSummary(metadata)).toEqual({ uid: 502, fingerprints: 2, pin: true, card: true, face: true })
  })

  it('publishes a completed inventory after correlated read-only commands', async () => {
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      inventorySync: true, profileSync: false })
    try {
      sync.take(deviceId)
      const work = sync.drain()
      const inventory = sync.take(deviceId)
      expect(inventory.code).toBe('GET_USER_ID_LIST')
      sync.receive({ dev_id: deviceId, trans_id: inventory.transaction, cmd_return_code: 'OK' }, roster([502]))
      await setTimeout(0)
      const profile = sync.take(deviceId)
      expect(profile.code).toBe('GET_USER_INFO')
      expect(sync.diagnostics().inventory).toBeNull()
      sync.receive({ dev_id: deviceId, trans_id: profile.transaction, cmd_return_code: 'OK' }, encodeDeviceJson({
        user_id: '00000502', user_privilege: 'User', user_enabled: '1',
        enroll_data_array: [{ backup_number: 0, enroll_data: 'BIN_1' }],
      }))
      await work
      expect(sync.diagnostics().inventory.users).toEqual([
        { uid: 502, fingerprints: 1, face: false, card: false, pin: false, enabled: true, privilege: 'user' },
      ])
      sync.requestInventory()
      expect(sync.diagnostics().inventoryRefreshing).toBe(true)
      const refresh = sync.drain()
      const second = sync.take(deviceId)
      expect(second.code).toBe('GET_USER_ID_LIST')
      sync.receive({ dev_id: deviceId, trans_id: second.transaction, cmd_return_code: 'OK' }, roster([]))
      await refresh
      expect(sync.diagnostics().inventory.users).toEqual([])
      expect(sync.diagnostics().inventoryRefreshing).toBe(false)
    } finally { sync.close() }
  })

  it('compares device inventory with ERP mappings without guessing conflicts', () => {
    expect(compareFingerprintEmployees({
      deviceUsers: [1, 502],
      employees: [
        { id: 'emp-1', device_user_id: 1 },
        { id: 'emp-502', device_user_id: 502 },
        { id: 'emp-missing', device_user_id: 503 },
      ],
      assignments: [
        { employee_id: 'emp-502', device_user_id: 502 },
        { employee_id: 'emp-other', device_user_id: 501 },
      ],
    })).toEqual({
      missingInDevice: ['emp-missing'],
      unmatchedDeviceUsers: [1],
      conflictingMappings: [{ employee_id: 'emp-1', device_user_id: 1 }],
    })
  })

  it('parses complete user profiles but never returns enrollment payload bytes', () => {
    const tail = Buffer.from([3, 0, 0, 0, 10, 20, 30])
    const profile = Buffer.concat([encodeDeviceJson({
      user_id: '00000502', user_name: 'Staff', user_privilege: 'User',
      enroll_data_array: [{ backup_number: 0, enroll_data: 'BIN_1' }],
    }), tail])
    expect(readDeviceProfile(profile, true)).toMatchObject({
      user_id: '00000502', user_name: 'Staff', user_privilege: 'User',
    })
    expect(readDeviceProfile(profile, true)).not.toHaveProperty('enroll_data')
  })

  it('parses date-ranged historical punch JSON and rejects malformed records', () => {
    const valid = JSON.stringify({
      dev_id: deviceId, user_id: '00000502', io_time: '20261219191229', io_mode: 1, verify_mode: 2,
    })
    const malformed = JSON.stringify({ dev_id: deviceId, user_id: '502' })
    expect(readHistoricalAttendance(Buffer.concat([
      Buffer.from(valid), Buffer.from([0xff]), Buffer.from(malformed),
    ]), deviceId, '20261219000000', '20261219235959')).toHaveLength(1)
  })

  it('waits for the complete physical RS9n log array and deduplicates with realtime parsing', () => {
    const metadata = encodeDeviceJson({ log_count: 1, one_log_size: 32, log_array: 'BIN_1' })
    const row = Buffer.from('3030303030353034000000000000000000000000000000000001021df9c114a2', 'hex')
    const length = Buffer.alloc(4)
    length.writeUInt32LE(row.length)
    const payload = Buffer.concat([metadata, length, row])
    expect(readHistoricalLogBlock(payload.subarray(0, -1), deviceId, '20261220')).toBeNull()
    expect(readHistoricalLogBlock(payload, deviceId, '20261220')).toEqual(
      readHistoricalAttendance(Buffer.from(JSON.stringify({
        user_id: '504', io_time: '20261220164029', io_mode: 1, verify_mode: 2,
      })), deviceId),
    )
    expect(() => readHistoricalLogBlock(payload, deviceId, '20261219')).toThrow('outside')
    const empty = Buffer.concat([
      encodeDeviceJson({ log_count: 0, one_log_size: 32, log_array: 'BIN_1' }),
      Buffer.alloc(4),
    ])
    expect(readHistoricalLogBlock(empty.subarray(0, -1), deviceId, '20261218')).toBeNull()
    expect(readHistoricalLogBlock(empty, deviceId, '20261218')).toEqual([])
  })

  it('recovers logs and then claims pending employee changes through the same command poll', async () => {
    const calls = []
    const sync = createRs9nProfileSync({
      deviceId, apiUrl: 'http://localhost', token: 'test', historicalRecoveryEnabled: true,
      recoverHistory: async retrieveDay => {
        const events = await retrieveDay('20261220')
        calls.push(events.length)
      },
      fetcher: async (_url, { body }) => {
        calls.push(JSON.parse(body).action)
        return replyJson({})
      },
    })
    try {
      sync.take(deviceId)
      const work = sync.drain()
      const cmd = sync.take(deviceId)
      expect(cmd.code).toBe('GET_LOG_DATA')
      const header = { dev_id: deviceId, trans_id: cmd.transaction, cmd_return_code: 'OK' }
      const metadata = encodeDeviceJson({ log_count: 0, one_log_size: 32, log_array: 'BIN_1' })
      sync.receive(header, metadata.subarray(0, 4))
      sync.receive(header, metadata.subarray(4))
      expect(calls).toEqual([])
      sync.receive(header, Buffer.alloc(4))
      await work
      expect(calls).toEqual([0, 'claim'])
    } finally {
      sync.close()
    }
  })

  it('allows only the safe RS9n command set and correlates command responses', async () => {
    expect(RS9N_SAFE_COMMANDS).toEqual([
      'GET_USER_ID_LIST', 'GET_USER_INFO', 'SET_USER_INFO', 'GET_LOG_DATA', 'SET_TIME',
    ])
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      fetcher: async () => replyJson({}), commandTimeout: 20, historicalRecoveryEnabled: true,
    })
    sync.take(deviceId)
    const recovery = sync.retrieveHistoricalAttendance('20261219000000', '20261219235959')
    await setTimeout(0)
    const command = sync.take(deviceId)
    expect(command.code).toBe('GET_LOG_DATA')
    sync.receive({
      dev_id: deviceId, trans_id: command.transaction, cmd_code: 'GET_USER_INFO', cmd_return_code: 'ok',
    }, Buffer.from(JSON.stringify({ user_id: '502', io_time: '20261219191229' })))
    await expect(recovery).rejects.toThrow('No terminal response for GET_LOG_DATA')
  })

  it('keeps historical recovery disabled until firmware compatibility is verified', async () => {
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      fetcher: async () => replyJson({}), historicalRecoveryEnabled: false,
    })
    await expect(sync.retrieveHistoricalAttendance('20261219000000', '20261219235959'))
      .rejects.toThrow('Historical recovery is disabled')
    sync.close()
  })
  it('leaves the lease recoverable when ERP becomes unavailable during a job', async () => {
    const calls = []
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      fetcher: async (_url, { body }) => {
        const { action } = JSON.parse(body)
        calls.push(action)
        if (action === 'claim') return replyJson({ id: 'job', lease_id: 'lease', name: 'Staff' })
        throw new Error('network unavailable')
      },
    })
    try {
      sync.take(deviceId)
      const job = sync.drain()
      await setTimeout(0)
      const command = sync.take(deviceId)
      expect(command.code).toBe('GET_USER_ID_LIST')
      sync.receive({ dev_id: deviceId, trans_id: command.transaction, cmd_return_code: 'ok' }, roster([]))
      await job
      expect(calls).toEqual(['claim', 'prepare'])
    } finally {
      sync.close()
    }
  })

  it('leaves a timed-out terminal command for lease recovery after reconnect', async () => {
    const calls = []
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test', commandTimeout: 10,
      fetcher: async (_url, { body }) => {
        const request = JSON.parse(body)
        calls.push(request.action)
        return replyJson(request.action === 'claim' ? { id: 'job', lease_id: 'lease', name: 'Staff' } : {})
      },
    })
    try {
      sync.take(deviceId)
      await sync.drain()
      expect(calls).toEqual(['claim'])
    } finally {
      sync.close()
    }
  })

  it('requires the complete segmented inventory and rejects duplicate IDs', () => {
    const payload = roster([1, 42, 501])
    expect(readDeviceUsers(payload.subarray(0, payload.length - 1))).toBeNull()
    expect(readDeviceUsers(payload)).toEqual([1, 42, 501])
    expect(() => readDeviceUsers(roster([501, 501]))).toThrow('repeated user IDs')
  })

  it('renames a linked profile without replacing its enrollment blocks', async () => {
    const calls = []
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      fetcher: async (_url, { body }) => {
        const request = JSON.parse(body)
        calls.push(request.action)
        if (request.action === 'claim') return replyJson({ id: 'job', lease_id: 'lease', name: 'New name' })
        if (request.action === 'prepare') return replyJson({ device_user_id: 502, create: false, already_linked: true })
        return replyJson({ ok: true })
      },
    })
    const tail = Buffer.from([3, 0, 0, 0, 10, 20, 30])
    const profile = name => Buffer.concat([encodeDeviceJson({ user_id: '00000502', user_name: name,
      user_privilege: 'User', enroll_data_array: [{ backup_number: 0, enroll_data: 'BIN_1' }] }), tail])
    async function poll(code) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const cmd = sync.take(deviceId)
        if (cmd) { expect(cmd.code).toBe(code); return cmd }
        await setTimeout(5)
      }
      throw new Error('Expected terminal command ' + code)
    }
    function reply(cmd, bytes) {
      sync.receive({ dev_id: deviceId, trans_id: cmd.transaction, cmd_return_code: 'ok' }, bytes)
    }
    try {
      sync.take(deviceId)
      const job = sync.drain()
      reply(await poll('GET_USER_ID_LIST'), roster([502]))
      reply(await poll('GET_USER_INFO'), profile('Old name'))
      const read = await poll('GET_USER_INFO')
      const old = profile('Old name')
      reply(read, old.subarray(0, old.length - 2))
      expect(sync.take(deviceId)).toBeNull()
      reply(read, old.subarray(old.length - 2))
      const write = await poll('SET_USER_INFO')
      expect(write.body).toEqual(profile('New name'))
      reply(write, Buffer.alloc(0))
      reply(await poll('GET_USER_INFO'), profile('New name'))
      await job
      expect(calls).toEqual(['claim', 'prepare', 'verify'])
    } finally { sync.close() }
  })

  it('creates a standard user and verifies readback before completing the lease', async () => {
    const calls = []
    const sync = createRs9nProfileSync({ deviceId, apiUrl: 'http://localhost', token: 'test',
      fetcher: async (_url, { body }) => {
        const request = JSON.parse(body)
        calls.push(request)
        if (request.action === 'claim') return replyJson({ id: 'job', lease_id: 'lease', name: 'Staff Profile' })
        if (request.action === 'prepare') return replyJson({ device_user_id: 502, create: true, already_linked: false })
        return replyJson({ ok: true })
      },
    })

    async function poll(code) {
      for (let attempt = 0; attempt < 30; attempt++) {
        const cmd = sync.take(deviceId)
        if (cmd) {
          expect(cmd.code).toBe(code)
          return cmd
        }
        await setTimeout(5)
      }
      throw new Error('Expected terminal command ' + code)
    }
    function reply(cmd, part) {
      sync.receive({ dev_id: deviceId, trans_id: cmd.transaction, cmd_return_code: 'ok' }, part)
    }

    try {
      sync.take(deviceId)
      const job = sync.drain()
      const list = await poll('GET_USER_ID_LIST')
      const entries = roster([1, 501])
      reply(list, entries.subarray(0, 4))
      reply(list, entries.subarray(4))
      const create = await poll('SET_USER_INFO')
      expect(JSON.parse(create.body.subarray(4, -1))).toEqual({
        user_id: '00000502', user_name: 'Staff Profile', user_privilege: 'User', enroll_data_array: [],
      })
      reply(create, Buffer.alloc(0))
      const readback = await poll('GET_USER_INFO')
      reply(readback, encodeDeviceJson({ user_id: '00000502', user_name: 'Staff Profile', user_privilege: 'User' }))
      await job
      expect(calls.map((call) => call.action)).toEqual(['claim', 'prepare', 'verify'])
      expect(calls[1].occupied).toEqual([1, 501])
      expect(calls[2]).toMatchObject({ device_user_id: 502, lease_id: 'lease' })
    } finally {
      sync.close()
    }
  })
})
