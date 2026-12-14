import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import { loadEnvFile } from 'node:process'
import { pathToFileURL } from 'node:url'
import { clearInterval, setInterval } from 'node:timers'
import { createRs9nProfileSync } from './rs9n-profile-sync.mjs'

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
  const readable = packed ? packed.slice(1, 4).join('-') + 'T' + packed.slice(4).join(':') : rawTime.replace(' ', 'T')
  const timestamp = /(?:Z|[+-]\d\d:\d\d)$/.test(readable) ? readable : readable + localOffset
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

function hostAddress(request) {
  return request.socket.localAddress?.replace(/^::ffff:/, '')
}

export function createCollector({ file, deviceId, deviceIp, baseUrl, token, enabled, profileSync = false, fetcher = fetch }) {
  const queue = new DatabaseSync(file)
  queue.exec('pragma journal_mode = wal; pragma synchronous = full; create table if not exists pending (id text primary key, json text not null, queued integer not null)')
  const enqueue = queue.prepare('insert into pending values (?, ?, ?) on conflict do nothing')
  const pending = queue.prepare('select id, json from pending order by queued limit 100')
  const remove = queue.prepare('delete from pending where id = ?')
  let busy = false
  let nextAttempt = 0
  let delay = 2000
  let lastUpload = null
  let lastTraffic = null
  const provisioning = profileSync ? createRs9nProfileSync({ deviceId, apiUrl: baseUrl, token, fetcher }) : null

  async function drain() {
    if (!enabled || busy || Date.now() < nextAttempt) return
    const batch = pending.all()
    busy = true
    try {
      const response = await fetcher(baseUrl + '/attendance/import', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ device_id: deviceId, events: batch.map(({ json }) => JSON.parse(json)) }),
      })
      if (!response.ok) throw new Error('ERP HTTP ' + response.status)
      const { receipts } = await response.json()
      if (!Array.isArray(receipts)) throw new Error('Invalid ERP receipt')
      const delivered = new Set(receipts.filter((r) => ['saved', 'duplicate', 'unmapped', 'skipped'].includes(r.status)).map((r) => r.event_id))
      for (const { id } of batch) if (delivered.has(id)) remove.run(id)
      if (batch.some(({ id }) => !delivered.has(id))) throw new Error('Incomplete ERP receipts')
      delay = 2000
      lastUpload = new Date().toISOString()
      if (!batch.length) nextAttempt = Date.now() + 30000
    } catch (error) {
      console.error('Attendance delivery pending:', error.message)
      nextAttempt = Date.now() + delay
      delay = Math.min(delay * 2, 60000)
    } finally {
      busy = false
    }
  }

  const server = createServer(async (request, response) => {
    const source = request.socket.remoteAddress?.replace(/^::ffff:/, '')
    if (request.method === 'GET' && request.url === '/health' && (source === '127.0.0.1' || source === hostAddress(request))) {
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ lastTraffic, lastUpload, pending: queue.prepare('select count(*) as n from pending').get().n }))
      return
    }
    const suppliedId = request.headers.dev_id
    if (source !== deviceIp || (suppliedId !== undefined && suppliedId !== deviceId) || request.method !== 'POST') {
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
        if (event) enqueue.run(event.event_id, JSON.stringify(event), Date.now())
      }
      if (code === 'send_cmd_result') provisioning?.receive(request.headers, Buffer.concat(chunks))
      lastTraffic = new Date().toISOString()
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
  })
  server.requestTimeout = 10000
  const timer = setInterval(() => {
    void drain()
    void provisioning?.drain()
  }, 4000)
  timer.unref()
  server.on('close', () => {
    clearInterval(timer)
    provisioning?.close()
    if (!busy) queue.close()
  })
  return { server, drain }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077)
  try { loadEnvFile(process.env.ATTENDANCE_ENV_FILE || '.env') } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const env = process.env
  const deviceId = env.RS9N_DEVICE_ID
  const deviceIp = env.RS9N_DEVICE_IP
  const host = env.RS9N_COLLECTOR_HOST || '127.0.0.1'
  const port = Number(env.RS9N_COLLECTOR_PORT || 8080)
  const enabled = env.ATTENDANCE_IMPORT_ENABLED === 'true'
  const profileSync = env.FINGERPRINT_PROFILE_SYNC_ENABLED === 'true'
  const baseUrl = env.ATTENDANCE_ERP_BASE_URL?.replace(/\/$/, '')
  const token = env.ATTENDANCE_IMPORT_TOKEN
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(deviceId ?? '') || !deviceIp || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Configure the RS9n device ID, IP and collector port')
  if (env.RS9N_TIMEZONE && env.RS9N_TIMEZONE !== 'Asia/Colombo') throw new Error('Set the RS9n clock to Asia/Colombo')
  if ((enabled || profileSync) && (!baseUrl || !/^[a-f0-9]{64}$/.test(token ?? '') || !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(baseUrl)))
    throw new Error('ERP delivery requires a collector token and HTTPS or a loopback API URL')
  const { server } = createCollector({ file: env.ATTENDANCE_QUEUE_FILE || './attendance-queue.sqlite', deviceId, deviceIp, baseUrl, token, enabled, profileSync })
  server.listen(port, host, () => console.log('Attendance collector listening on ' + host + ':' + port))
  process.on('SIGTERM', () => server.close())
  process.on('SIGINT', () => server.close())
}
