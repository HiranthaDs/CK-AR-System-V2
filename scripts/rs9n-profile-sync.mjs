import { randomInt } from 'node:crypto'
import { setTimeout, clearTimeout } from 'node:timers'
import { gunzipSync, constants } from 'node:zlib'

const maxMetadata = 64 * 1024
const maxResponse = 1024 * 1024

class TerminalTimeoutError extends Error {}
class TransientApiError extends Error {}

export function encodeDeviceJson(data) {
  const json = Buffer.from(JSON.stringify(data) + '\0', 'utf8')
  const size = Buffer.alloc(4)
  size.writeUInt32LE(json.length)
  return Buffer.concat([size, json])
}

function readMetadata(buffer) {
  if (buffer.length < 4) return null
  const length = buffer.readUInt32LE(0)
  if (!length || length > maxMetadata) throw new Error('Terminal returned invalid metadata length')
  const end = length + 4
  if (buffer.length < end) return null
  const value = JSON.parse(buffer.subarray(4, end).toString('utf8').replace(/\0+$/, ''))
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Terminal returned invalid metadata')
  return { value, end }
}

export function readDeviceUsers(buffer) {
  const metadata = readMetadata(buffer)
  if (!metadata) return null
  const { value, end } = metadata
  const count = Number(value.user_id_count)
  const recordSize = Number(value.one_user_id_size)
  if (value.user_id_count == null || !Number.isInteger(count) || count < 0 || count > 5000 ||
      recordSize !== 28 || !Object.hasOwn(value, 'user_id_array'))
    throw new Error('Terminal returned invalid user-list metadata')
  if (buffer.length < end + 4) return null
  const length = buffer.readUInt32LE(end)
  if (length !== count * recordSize || buffer.length > end + 4 + length)
    throw new Error('Terminal user-list size does not match its record count')
  if (buffer.length < end + 4 + length) return null
  const users = new Set()
  for (let offset = end + 4; offset < buffer.length; offset += recordSize) {
    const id = buffer.toString('latin1', offset, offset + 8)
    if (!/^\d{8}$/.test(id) || users.has(Number(id))) throw new Error('Terminal returned invalid or repeated user IDs')
    users.add(Number(id))
  }
  return [...users]
}

function readDeviceProfile(buffer, complete = false) {
  const decoded = buffer.length >= 2 && buffer[0] === 31 && buffer[1] === 139
    ? gunzipSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: maxResponse })
    : buffer
  const metadata = readMetadata(decoded)
  if (!metadata) return null
  const { user_id, user_name, user_privilege } = metadata.value
  if (!complete) return { user_id, user_name, user_privilege }
  // SDK profiles contain BIN_N references to length-prefixed enrollment blocks.
  // Preserve the entire original binary tail when changing a linked user's name.
  const refs = JSON.stringify(metadata.value).match(/"BIN_\d+"/g) ?? []
  const count = Math.max(0, ...refs.map(ref => Number(ref.slice(5, -1))))
  let end = metadata.end
  for (let n = 0; n < count; n++) {
    if (decoded.length < end + 4) return null
    const length = decoded.readUInt32LE(end)
    end += 4 + length
    if (end > maxResponse) throw new Error('Invalid enrollment block length')
    if (decoded.length < end) return null
  }
  if (decoded.length !== end) throw new Error('Unexpected enrollment data; profile update requires review')
  return { user_id, user_name, user_privilege, metadata: metadata.value, tail: decoded.subarray(metadata.end) }
}

export function createRs9nProfileSync({ deviceId, apiUrl, token, fetcher = fetch, commandTimeout = 20000 }) {
  let command = null
  let busy = false
  let closed = false
  let lastPoll = 0

  async function call(action, payload = {}) {
    let response
    try {
      response = await fetcher(apiUrl + '/attendance/fingerprint/collector', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ ...payload, device_id: deviceId, action }),
      })
    } catch {
      throw new TransientApiError('Fingerprint sync API unavailable')
    }
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500)
        throw new TransientApiError('Fingerprint sync HTTP ' + response.status)
      const error = await response.json().catch(() => null)
      throw new Error(error?.detail || 'Fingerprint sync HTTP ' + response.status)
    }
    return response.json()
  }

  function send(code, body, parse) {
    return new Promise((resolve, reject) => {
      if (closed || command) {
        reject(new Error('Fingerprint collector is unavailable'))
        return
      }
      const timer = setTimeout(() => {
        command = null
        reject(new TerminalTimeoutError('No terminal response for ' + code))
      }, commandTimeout)
      command = { code, body, parse, timer, resolve, reject, chunks: [], size: 0, transaction: null }
    })
  }

  function take(suppliedId) {
    if (suppliedId !== deviceId) return null
    lastPoll = Date.now()
    if (!command || command.transaction) return null
    command.transaction = String(randomInt(100000000, 1000000000))
    return { code: command.code, body: command.body, transaction: command.transaction }
  }

  function finish(error, result) {
    const pending = command
    command = null
    clearTimeout(pending.timer)
    if (error) pending.reject(error)
    else pending.resolve(result)
  }

  function receive(headers, bytes) {
    if (!command?.transaction || command.transaction !== headers.trans_id ||
        headers.dev_id !== deviceId) return
    try {
      if (String(headers.cmd_return_code).trim().toLowerCase() !== 'ok')
        throw new Error('The terminal refused ' + command.code)
      if (!command.parse) {
        finish(null, true)
        return
      }
      command.size += bytes.length
      if (command.size > maxResponse) throw new Error('Terminal response exceeded the allowed size')
      command.chunks.push(bytes)
      const result = command.parse(Buffer.concat(command.chunks, command.size))
      if (result !== null) finish(null, result)
    } catch (error) {
      finish(error)
    }
  }

  async function drain() {
    if (closed || busy || Date.now() - lastPoll > 30000) return
    busy = true
    let lease
    try {
      const job = await call('claim')
      if (!job.id) return
      lease = { id: job.id, lease_id: job.lease_id }
      const occupied = await send('GET_USER_ID_LIST', Buffer.alloc(0), readDeviceUsers)
      const reservation = await call('prepare', { ...lease, occupied })
      const id = String(reservation.device_user_id).padStart(8, '0')
      if (reservation.already_linked) {
        const profile = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), readDeviceProfile)
        if (String(profile.user_id).padStart(8, '0') !== id)
          throw new Error('Linked terminal user ID differs from assignment')
        if (profile.user_name !== job.name) {
          const full = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), bytes => readDeviceProfile(bytes, true))
          if (String(full.user_id).padStart(8, '0') !== id || full.user_name !== profile.user_name)
            throw new Error('Terminal profile changed during readback')
          await send('SET_USER_INFO', Buffer.concat([encodeDeviceJson({ ...full.metadata, user_name: job.name }), full.tail]), null).catch(() => {})
          const verified = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), bytes => readDeviceProfile(bytes, true))
          if (String(verified.user_id).padStart(8, '0') !== id || verified.user_name !== job.name ||
              verified.user_privilege !== full.user_privilege || !verified.tail.equals(full.tail))
            throw new Error('Updated terminal profile could not be verified')
        }
      } else {
        if (reservation.create) {
          // A lost write response is resolved by readback before the ID can be retried.
          await send('SET_USER_INFO', encodeDeviceJson({
            user_id: id, user_name: job.name, user_privilege: 'User', enroll_data_array: [],
          }), null).catch(() => {})
        }
        const profile = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), readDeviceProfile)
        if (String(profile.user_id).padStart(8, '0') !== id || profile.user_name !== job.name ||
            String(profile.user_privilege).toLowerCase() !== 'user')
          throw new Error('The terminal profile differs from the requested name or user ID')
      }
      await call('verify', { ...lease, device_user_id: reservation.device_user_id })
    } catch (error) {
      // Leave a timed-out lease to expire. The database will reclaim it after
      // reconnect, preserving any reserved ID and the readback-before-retry rule.
      if (lease && !closed && !(error instanceof TerminalTimeoutError) && !(error instanceof TransientApiError)) {
        await call('fail', { ...lease, detail: error.message.slice(0, 300) }).catch(() => {})
      }
      if (!closed) console.error('Fingerprint employee sync:', error.message)
    } finally {
      busy = false
    }
  }

  function close() {
    closed = true
    if (command) finish(new Error('Fingerprint collector stopped'))
  }

  return { take, receive, drain, close }
}
