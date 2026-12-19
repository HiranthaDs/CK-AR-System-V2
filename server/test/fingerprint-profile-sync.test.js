// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { setTimeout } from 'node:timers/promises'
import { createRs9nProfileSync, encodeDeviceJson, readDeviceUsers } from '../../scripts/rs9n-profile-sync.mjs'

const deviceId = 'RS9N-PROFILE-TEST'
const replyJson = (data) => ({ ok: true, json: async () => data })
function roster(ids) {
  const rows = Buffer.concat(ids.map((id) => Buffer.from(String(id).padStart(8, '0').padEnd(28))))
  const length = Buffer.alloc(4)
  length.writeUInt32LE(rows.length)
  return Buffer.concat([encodeDeviceJson({ user_id_count: ids.length, one_user_id_size: 28, user_id_array: 'BIN_1' }), length, rows])
}

describe('RS9n profile sync', () => {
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
