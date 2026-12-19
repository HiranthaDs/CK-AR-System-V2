import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

const maxBody = 1024 * 1024
const maxMetadata = 64 * 1024
const localOffset = '+05:30'

function firstObject(buffer) {
  const start = buffer.findIndex((value) => ![9, 10, 13, 32].includes(value))
  if (buffer[start] !== 123) return null
  let depth = 0
  let quoted = false
  let escape = false
  for (let index = start; index < buffer.length; index++) {
    const char = buffer[index]
    if (quoted) {
      if (escape) escape = false
      else if (char === 92) escape = true
      else if (char === 34) quoted = false
    } else if (char === 34) quoted = true
    else if (char === 123) depth++
    else if (char === 125 && --depth === 0) return JSON.parse(buffer.subarray(start, index + 1))
  }
  throw new Error('Incomplete punch metadata')
}

export function parsePunch(input, deviceId) {
  const buffer = input[0] === 31 && input[1] === 139
    ? gunzipSync(input, { maxOutputLength: maxBody })
    : input
  const prefixLength = buffer.length >= 4 ? buffer.readUInt32LE(0) : 0
  // Some RS9n firmware places a little-endian length before the JSON block.
  const framed = prefixLength > 0 && prefixLength <= maxMetadata
  if (framed && prefixLength > buffer.length - 4) throw new Error('Incomplete framed punch metadata')
  const record = firstObject(framed ? buffer.subarray(4, 4 + prefixLength) : buffer)
  if (framed && !record) throw new Error('Invalid framed punch metadata')
  if (!record) return null
  const user = String(record.user_id ?? '')
  if (!/^\d{1,8}$/.test(user) || (record.dev_id != null && String(record.dev_id) !== deviceId))
    throw new Error('Invalid user or terminal identity')
  const rawTime = String(record.io_time ?? '')
  const packed = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(rawTime)
  const wallClock = packed
    ? packed.slice(1, 4).join('-') + 'T' + packed.slice(4).join(':')
    : rawTime
      .replace(/^(\d{4})[-/](\d{2})[-/](\d{2})[T ](\d{2}):(\d{2}):(\d{2}).*$/, '$1-$2-$3T$4:$5:$6')
      .replace(/\s+/, 'T')
  const timestamp = wallClock.replace(/(?:Z|[+-]\d\d:\d\d)$/, '') + localOffset
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(timestamp))
    throw new Error('Invalid terminal timestamp')
  const localDateCheck = new Date(timestamp.slice(0, 19) + 'Z')
  if (!Number.isFinite(localDateCheck.valueOf()) || localDateCheck.toISOString().slice(0, 19) !== timestamp.slice(0, 19))
    throw new Error('Invalid terminal date')
  const punchAt = new Date(timestamp).toISOString()
  const mode = (value) => {
    const normalized = Number(value)
    return value != null && Number.isInteger(normalized) && normalized >= 0 && normalized <= 255 ? normalized : undefined
  }
  const verification = mode(record.verify_mode)
  const direction = mode(record.io_mode)
  const identity = record.log_id == null
    ? [Number(user), punchAt, direction, verification]
    : [String(record.log_id), Number(user), punchAt]
  const eventId = createHash('sha256').update(JSON.stringify([deviceId, identity])).digest('hex')
  return { event_id: eventId, device_user_id: Number(user), punch_at: punchAt, io_mode: direction, verify_mode: verification }
}

export async function handleDeviceRequest(request, response, { deviceId, enqueue, traffic, drain, provisioning }) {
  const suppliedId = request.headers.dev_id
  if ((suppliedId !== undefined && suppliedId !== deviceId) || request.method !== 'POST') {
    response.writeHead(403).end()
    return
  }
  try {
    const code = request.headers.request_code
    if (!['realtime_glog', 'receive_cmd', 'send_cmd_result', 'realtime_enroll_data'].includes(code)) {
      response.writeHead(400, { response_code: 'ERROR' }).end()
      return
    }
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > maxBody) throw new Error('Oversized device request')
      if (code === 'realtime_glog' || (provisioning && code === 'send_cmd_result')) chunks.push(chunk)
    }
    if (code === 'realtime_glog') {
      const event = parsePunch(Buffer.concat(chunks), deviceId)
      if (!event) throw new Error('Missing punch metadata')
      try {
        await enqueue(event)
      } catch {
        response.writeHead(503, { response_code: 'ERROR' }).end()
        return
      }
    }
    if (code === 'send_cmd_result') provisioning?.receive(request.headers, Buffer.concat(chunks))
    traffic()
    const deviceCommand = code === 'receive_cmd' ? provisioning?.take(suppliedId) : null
    if (deviceCommand) {
      response.writeHead(200, {
        response_code: 'OK', cmd_code: deviceCommand.code, trans_id: deviceCommand.transaction,
        'Content-Type': 'application/octet-stream', 'Content-Length': deviceCommand.body.length, Connection: 'close',
      }).end(deviceCommand.body)
      return
    }
    const headers = { 'Content-Type': 'text/plain', 'Content-Length': 2, Connection: 'close' }
    if (code === 'realtime_glog' || code === 'send_cmd_result') headers.response_code = 'OK'
    response.writeHead(200, headers).end('OK')
    if (code === 'realtime_glog') void drain()
  } catch {
    response.writeHead(400, { response_code: 'ERROR' }).end()
  }
}

