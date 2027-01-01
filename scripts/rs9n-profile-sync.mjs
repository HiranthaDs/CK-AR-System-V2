import { randomInt } from 'node:crypto'
import { setTimeout, clearTimeout } from 'node:timers'
import { gunzipSync, constants } from 'node:zlib'
import { parsePunch } from './rs9n-protocol.mjs'

const maxMetadata = 64 * 1024
const maxResponse = 1024 * 1024

class TerminalTimeoutError extends Error {}
class TransientApiError extends Error {}

export const RS9N_SAFE_COMMANDS = Object.freeze([
  'GET_USER_ID_LIST',
  'GET_USER_INFO',
  'SET_USER_INFO',
  'GET_LOG_DATA',
  'SET_TIME',
])
const safeCommands = new Set(RS9N_SAFE_COMMANDS)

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

export function compareFingerprintEmployees({ deviceUsers = [], employees = [], assignments = [] }) {
  const occupied = new Set(deviceUsers.map(Number).filter(Number.isInteger))
  const mappings = new Map(assignments.map((row) => [Number(row.device_user_id), row]))
  const missingInDevice = []
  const unmatchedDeviceUsers = []
  const conflictingMappings = []

  for (const employee of employees) {
    const mapping = mappings.get(Number(employee.device_user_id))
    if (!occupied.has(Number(employee.device_user_id))) {
      missingInDevice.push(employee.id)
    } else if (!mapping || mapping.employee_id !== employee.id) {
      conflictingMappings.push({ employee_id: employee.id, device_user_id: employee.device_user_id })
    }
  }
  for (const uid of occupied) {
    const mapping = mappings.get(uid)
    if (!mapping) unmatchedDeviceUsers.push(uid)
  }
  return { missingInDevice, unmatchedDeviceUsers, conflictingMappings }
}

export function readHistoricalAttendance(buffer, deviceId, beginTime = '', endTime = '') {
  const decoded = buffer.length >= 2 && buffer[0] === 31 && buffer[1] === 139
    ? gunzipSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: maxResponse })
    : buffer
  const events = new Map()
  let offset = 0
  while (offset < decoded.length) {
    const start = decoded.indexOf(123, offset)
    if (start < 0) break
    let depth = 0
    let quoted = false
    let escape = false
    let end = -1
    for (let index = start; index < decoded.length; index++) {
      const byte = decoded[index]
      if (quoted) {
        if (escape) escape = false
        else if (byte === 92) escape = true
        else if (byte === 34) quoted = false
      } else if (byte === 34) quoted = true
      else if (byte === 123) depth++
      else if (byte === 125 && --depth === 0) { end = index + 1; break }
    }
    if (end < 0) break
    const json = decoded.subarray(start, end)
    try {
      const record = JSON.parse(json.toString('utf8'))
      if (record?.user_id != null && record?.io_time != null) {
        const event = parsePunch(json, deviceId)
        if (event) {
          const punch = Date.parse(event.punch_at)
          const from = beginTime ? new Date(`${beginTime.slice(0,4)}-${beginTime.slice(4,6)}-${beginTime.slice(6,8)}T${beginTime.slice(8,10)}:${beginTime.slice(10,12)}:${beginTime.slice(12,14)}+05:30`) : null
          const to = endTime ? new Date(`${endTime.slice(0,4)}-${endTime.slice(4,6)}-${endTime.slice(6,8)}T${endTime.slice(8,10)}:${endTime.slice(10,12)}:${endTime.slice(12,14)}+05:30`) : null
          if ((!from || punch >= from.valueOf()) && (!to || punch <= to.valueOf()))
            events.set(event.event_id, event)
        }
      }
    } catch {
      // Ignore unframed text blocks and malformed binary-adjacent records.
    }
    offset = end
  }
  return [...events.values()]
}

// RS9n firmware returns a length-prefixed metadata block followed by a
// length-prefixed array of fixed 32-byte attendance records.
export function readHistoricalLogBlock(buffer, deviceId, day) {
  const metadata = readMetadata(buffer)
  if (!metadata) return null
  const { value, end } = metadata
  const count = value.log_count
  if (!Number.isInteger(count) || count < 0 || count > Math.floor(maxResponse / 32) ||
      value.one_log_size !== 32 || !Object.hasOwn(value, 'log_array'))
    throw new Error('Invalid historical log metadata')
  if (buffer.length < end + 4) return null
  const length = buffer.readUInt32LE(end)
  if (length !== count * 32 || buffer.length > end + 4 + length)
    throw new Error('Historical log size does not match its record count')
  if (buffer.length < end + 4 + length) return null
  const events = []
  for (let offset = end + 4; offset < buffer.length; offset += 32) {
    const row = buffer.subarray(offset, offset + 32)
    const uid = row.toString('ascii', 0, 8)
    if (!/^\d{8}$/.test(uid)) throw new Error('Invalid historical employee ID')
    const packed = row.readUIntLE(27, 5)
    const field = (shift, bits) => Math.floor(packed / 2 ** shift) % 2 ** bits
    const month = field(20, 4)
    const date = field(24, 5)
    // This firmware returned a year field of 2020 for confirmed 2026 scans.
    // Use the requested single calendar day and reject out-of-range records.
    if (month !== Number(day.slice(4, 6)) || date !== Number(day.slice(6, 8)))
      throw new Error('Terminal returned logs outside the requested day')
    const time = [field(29, 5), field(34, 6), field(0, 6)]
    if (time[0] > 23 || time[1] > 59 || time[2] > 59)
      throw new Error('Invalid historical log time')
    const event = parsePunch(Buffer.from(JSON.stringify({
      user_id: uid, io_time: day + time.map(n => String(n).padStart(2, '0')).join(''),
      io_mode: row[25], verify_mode: row[26],
    })), deviceId)
    events.push(event)
  }
  return events
}

export function readDeviceProfile(buffer, complete = false) {
  const decoded = buffer.length >= 2 && buffer[0] === 31 && buffer[1] === 139
    ? gunzipSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: maxResponse })
    : buffer
  const metadata = readMetadata(decoded)
  if (!metadata) return null
  const { user_id, user_name, user_privilege, user_enabled } = metadata.value
  if (!complete) return { user_id, user_name, user_privilege, ...(user_enabled != null ? { user_enabled } : {}) }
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

export function readEnrollmentSummary(buffer) {
  const decoded = buffer.length >= 2 && buffer[0] === 31 && buffer[1] === 139
    ? gunzipSync(buffer, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: maxResponse })
    : buffer
  const metadata = readMetadata(decoded)
  if (!metadata) return null
  const { user_id, enroll_data_array } = metadata.value
  if (!/^\d{1,8}$/.test(String(user_id)) || !Array.isArray(enroll_data_array))
    throw new Error('Invalid enrollment metadata')
  const slots = new Set(enroll_data_array.filter(entry => entry?.backup_number != null).map(entry => Number(entry.backup_number)))
  return {
    uid: Number(user_id),
    fingerprints: [...slots].filter(slot => Number.isInteger(slot) && slot >= 0 && slot <= 9).length,
    face: slots.has(12), card: slots.has(11), pin: slots.has(10),
    ...(metadata.value.user_enabled != null ? {
      enabled: ['1', 'true', 'enable', 'enabled'].includes(String(metadata.value.user_enabled).toLowerCase()) ? true
        : ['0', 'false', 'disable', 'disabled'].includes(String(metadata.value.user_enabled).toLowerCase()) ? false : null,
    } : {}),
    ...(['user', 'manager', 'administrator'].includes(String(metadata.value.user_privilege).toLowerCase())
      ? { privilege: String(metadata.value.user_privilege).toLowerCase() } : {}),
  }
}

export function createRs9nProfileSync({ deviceId, apiUrl, token, fetcher = fetch, commandTimeout = 20000, historicalRecoveryEnabled = false, recoverHistory = null, profileSync = true, clockSync = false, inventorySync = false }) {
  let command = null
  let busy = false
  let closed = false
  let lastPoll = 0
  let nextClaim = 0
  let hasJobHints = false
  let nextClockSync = 0
  let lastClockSync = null
  let clockError = null
  let nextInventory = 0
  let inventoryPending = []
  let inventory = null
  let inventoryError = null
  let inventoryResults = []
  let inventoryStartedAt = null
  let inventoryRefreshRequested = false

  function requestInventory() {
    if (inventorySync) inventoryRefreshRequested = true
  }

  function reportJobs(pending) {
    hasJobHints = typeof pending === 'boolean'
    if (pending) nextClaim = 0
    if (!hasJobHints) nextClaim = Math.min(nextClaim, Date.now() + 60000)
  }

  function diagnostics() {
    return { clockSync, lastClockSync, clockError, inventory, inventoryError,
      inventorySync, inventoryRefreshing: inventorySync && (inventoryRefreshRequested || inventoryPending.length > 0) }
  }

  async function synchronizeClock() {
    if (!clockSync || Date.now() < nextClockSync) return
    nextClockSync = Date.now() + 60000
    try {
      // Generate wall time at dispatch, so a delayed command poll cannot use stale time.
      await send('SET_TIME', () => encodeDeviceJson({
        time: new Date(Date.now() + 19800000).toISOString().slice(0, 19).replace(/[-T:]/g, ''),
      }), null)
      lastClockSync = new Date().toISOString()
      clockError = null
      nextClockSync = Date.now() + 86400000
    } catch (error) {
      clockError = error.message.slice(0, 300)
    }
  }

  async function scanInventory() {
    if (inventoryRefreshRequested) {
      inventoryRefreshRequested = false
      inventoryPending = []
      nextInventory = 0
    }
    if (!inventorySync || Date.now() < nextInventory) return
    try {
      if (!inventoryPending.length) {
        inventoryStartedAt = new Date().toISOString()
        inventoryPending = await send('GET_USER_ID_LIST', Buffer.alloc(0), readDeviceUsers)
        inventoryResults = []
      }
      if (inventoryPending.length) {
        const uid = inventoryPending[0]
        const profile = await send('GET_USER_INFO', encodeDeviceJson({
          user_id: String(uid).padStart(8, '0'),
        }), readEnrollmentSummary)
        if (profile.uid !== uid) throw new Error('Inventory profile ID mismatch')
        inventoryResults.push(profile)
        inventoryPending.shift()
      }
      if (!inventoryPending.length) {
        inventory = { startedAt: inventoryStartedAt, checkedAt: new Date().toISOString(), users: inventoryResults }
        nextInventory = Date.now() + 1800000
      }
      inventoryError = null
    } catch (error) {
      inventoryError = error.message.slice(0, 300)
      nextInventory = Date.now() + 60000
      inventoryPending = []
    }
  }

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
      if (!safeCommands.has(code)) {
        reject(new Error('Unsupported fingerprint command'))
        return
      }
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
    const now = Date.now()
    if (lastPoll && now - lastPoll > 30000) {
      nextClaim = 0
      if (!lastClockSync || now - Date.parse(lastClockSync) > 900000) nextClockSync = 0
      if (inventorySync && !busy) { nextInventory = 0; inventoryPending = [] }
    }
    lastPoll = now
    if (!command || command.transaction) return null
    command.transaction = String(randomInt(100000000, 1000000000))
    return { code: command.code, body: typeof command.body === 'function' ? command.body() : command.body, transaction: command.transaction }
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
    if (headers.cmd_code && headers.cmd_code !== command.code) return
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
    if (closed || busy || command || Date.now() - lastPoll > 30000) return
    busy = true
    let lease
    try {
      if (clockSync) await synchronizeClock()
      if (recoverHistory && (!clockSync || lastClockSync)) await recoverHistory(retrieveDay).catch(error => {
        if (!closed) console.error('Historical attendance sync:', error.message)
      })
      if (closed || Date.now() - lastPoll > 30000) return
      if (!profileSync || Date.now() < nextClaim) {
        await scanInventory()
        return
      }
      // Idle claims reconcile every employee in the database. Check less
      // frequently between heartbeat hints, but keep draining real work.
      nextClaim = Date.now() + 30000
      const job = await call('claim').catch(async error => {
        await scanInventory()
        throw error
      })
      if (!job.id) {
        nextClaim = Date.now() + (hasJobHints ? 300000 : 60000)
        await scanInventory()
        return
      }
      nextClaim = 0
      lease = { id: job.id, lease_id: job.lease_id }
      const occupied = await send('GET_USER_ID_LIST', Buffer.alloc(0), readDeviceUsers)
      const reservation = await call('prepare', { ...lease, occupied })
      const id = String(reservation.device_user_id).padStart(8, '0')
      if (reservation.already_linked) {
        const profile = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), readDeviceProfile)
        if (String(profile.user_id).padStart(8, '0') !== id)
          throw new Error('Linked terminal user ID differs from assignment')
        if (['0', 'false', 'disable', 'disabled'].includes(String(profile.user_enabled).toLowerCase()))
          throw new Error('Enable this UID on the machine before retrying synchronization')
        if (profile.user_name !== job.name) {
          const full = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), bytes => readDeviceProfile(bytes, true))
          if (String(full.user_id).padStart(8, '0') !== id || full.user_name !== profile.user_name)
            throw new Error('Terminal profile changed during readback')
          if (['0', 'false', 'disable', 'disabled'].includes(String(full.metadata.user_enabled).toLowerCase()))
            throw new Error('Disabled device profile requires manual review before rename')
          await send('SET_USER_INFO', Buffer.concat([encodeDeviceJson({ ...full.metadata, user_name: job.name }), full.tail]), null).catch(() => {})
          const verified = await send('GET_USER_INFO', encodeDeviceJson({ user_id: id }), bytes => readDeviceProfile(bytes, true))
          if (String(verified.user_id).padStart(8, '0') !== id || verified.user_name !== job.name ||
              verified.user_privilege !== full.user_privilege || verified.metadata.user_enabled !== full.metadata.user_enabled ||
              verified.metadata.user_depart_id !== full.metadata.user_depart_id || !verified.tail.equals(full.tail))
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
            String(profile.user_privilege).toLowerCase() !== 'user' ||
            ['0', 'false', 'disable', 'disabled'].includes(String(profile.user_enabled).toLowerCase()))
          throw new Error('The terminal profile differs from the requested name or user ID')
      }
      await call('verify', { ...lease, device_user_id: reservation.device_user_id })
      if (inventorySync) { nextInventory = 0; inventoryPending = [] }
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

  async function retrieveHistoricalAttendance(beginTime, endTime, { verifiedComplete = false } = {}) {
    if (!historicalRecoveryEnabled)
      throw new Error('Historical recovery is disabled until firmware compatibility is verified')
    if (!/^\d{14}$/.test(beginTime) || !/^\d{14}$/.test(endTime) || endTime < beginTime)
      throw new Error('Invalid historical attendance range')
    return send(
      'GET_LOG_DATA',
      encodeDeviceJson({ begin_time: beginTime, end_time: endTime }),
      bytes => verifiedComplete
        ? readHistoricalAttendance(bytes, deviceId, beginTime, endTime)
        : null,
    )
  }

  function retrieveDay(day) {
    if (!historicalRecoveryEnabled || !/^\d{8}$/.test(day))
      throw new Error('Historical attendance recovery is disabled or date is invalid')
    return send('GET_LOG_DATA', encodeDeviceJson({
      begin_time: day + '000000', end_time: day + '235959',
    }), bytes => readHistoricalLogBlock(bytes, deviceId, day))
  }

  return { take, receive, drain, retrieveHistoricalAttendance, retrieveDay, diagnostics, requestInventory, reportJobs, close }
}
