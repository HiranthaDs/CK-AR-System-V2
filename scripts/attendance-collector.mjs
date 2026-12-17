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

export function createCollector({ file, deviceId, deviceIp, baseUrl, token, enabled, monitor = false, profileSync = false, fetcher = fetch }) {
  const queue = new DatabaseSync(file)
  queue.exec(`pragma busy_timeout=3000; pragma journal_mode=wal; pragma synchronous=full;
    create table if not exists pending (id text primary key,json text not null,queued integer not null);
    create index if not exists pending_age on pending(queued,id);
    create table if not exists delivery (id text primary key,status text not null,reason text,at integer not null);
    create table if not exists history (id text,status text,reason text,at integer);
    create table if not exists control (device text primary key,paused integer default 0,command text);`)
  const owner = queue.prepare('select device from control').get()
  if (owner && owner.device !== deviceId) throw new Error('Queue belongs to another device')
  queue.prepare('insert or ignore into control(device) values (?)').run(deviceId)
  const enqueue = queue.prepare('insert or ignore into pending select ?,?,? where not exists(select 1 from delivery where id=?)')
  const pending = queue.prepare(`select p.* from pending p left join delivery d on d.id=p.id
    where d.status is null or d.status in ('failed','pending') order by coalesce(d.at,0),p.queued,p.id limit 100`)
  const remove = queue.prepare('delete from pending where id=?')
  const record = queue.prepare('insert or replace into delivery values (?,?,?,?)')
  const audit = queue.prepare('insert into history values (?,?,?,?)')
  let busy = false
  let closed = false
  let nextAttempt = 0
  let delay = 2000
  let lastTraffic = null
  let lastPunch = null
  let lastAttempt = null
  let lastHeartbeat = null
  let lastError = null
  let storageError = false
  const provisioning = profileSync ? createRs9nProfileSync({ deviceId, apiUrl: baseUrl, token, fetcher }) : null
  const control = () => queue.prepare('select * from control').get()
  function health() {
    const counts = Object.fromEntries(queue.prepare('select status,count(*) n from delivery group by status').all().map(r => [r.status,r.n]))
    const { total, oldest } = queue.prepare('select count(*) total,min(queued) oldest from pending').get()
    const saved = queue.prepare("select max(at) at from delivery where status='saved'").get().at
    const synced = (counts.saved || 0) + (counts.duplicate || 0) + (counts.unmapped || 0)
    return { enabled: !!enabled && !control().paused, configured: !!enabled, lastTraffic, lastPunch, lastAttempt, lastHeartbeat,
      lastUpload: saved ? new Date(saved).toISOString() : null, lastError: storageError ? 'SQLite write failed' : lastError,
      received: total + synced, synced, pending: total, oldest: oldest ? new Date(oldest).toISOString() : null,
      failed: counts.failed || 0, duplicate: counts.duplicate || 0, skipped: counts.skipped || 0,
      unmapped: counts.unmapped || 0, rejected: counts.rejected || 0, needs_review: counts.needs_review || 0 }
  }
  function transaction(fn) {
    queue.exec('begin immediate')
    try { fn(); queue.exec('commit') }
    catch (error) { if (queue.isTransaction) queue.exec('rollback'); throw error }
  }
  async function post(path, data) {
    const response = await fetcher(baseUrl + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ device_id: deviceId, ...data }),
    })
    if (!response.ok) throw new Error('ERP HTTP ' + response.status)
    return response.json()
  }
  let reportAt = 0
  async function drain() {
    if (closed || busy) return
    busy = true
    let batch = []
    try {
      if (monitor && Date.now() >= reportAt) {
        reportAt = Date.now() + 15000
        try {
          const { paused, command } = await post('/attendance/heartbeat', { health: health() })
          if (typeof paused !== 'boolean') throw new Error()
          if (command && command !== control().command) nextAttempt = 0
          queue.prepare('update control set paused=?,command=?').run(Number(paused), command ?? null)
          lastHeartbeat = new Date().toISOString()
        } catch { lastError = 'Heartbeat failed' }
      }
      if (!enabled || control().paused || Date.now() < nextAttempt) return
      batch = pending.all()
      if (!batch.length) return
      lastAttempt = new Date().toISOString()
      const { receipts } = await post('/attendance/import', { events: batch.map(({ json }) => JSON.parse(json)) })
      if (!Array.isArray(receipts)) throw new Error()
      let incomplete = false
      transaction(() => {
        for (const { id } of batch) {
          const matches = receipts.filter(r => r?.event_id === id)
          const receipt = matches.length === 1 ? matches[0] : null
          const confirmed = ['saved','duplicate','unmapped'].includes(receipt?.status)
          const held = ['skipped','rejected','needs_review'].includes(receipt?.status)
          const status = confirmed || held || receipt?.status === 'pending' ? receipt.status : 'failed'
          const reason = ['company_off','before_effective_date','identity_conflict','invalid_timestamp'].includes(receipt?.reason)
            ? receipt.reason : held ? 'review_required' : null
          record.run(id,status,reason,Date.now())
          if (confirmed) remove.run(id)
          if (held || confirmed) audit.run(id,status,reason,Date.now())
          if (!confirmed && !held) incomplete = true
        }
      })
      batch = []
      if (incomplete) throw new Error('Incomplete ERP receipts')
      delay = 2000
      lastError = null
    } catch (error) {
      lastError = /^(ERP HTTP \d{3}|Incomplete ERP receipts)$/.test(error.message) ? error.message : 'Delivery failed'
      try {
        if (batch.length) transaction(() => {
          for (const { id } of batch) record.run(id,'failed',lastError,Date.now())
        })
      } catch { storageError = true }
      nextAttempt = Date.now() + delay
      delay = Math.min(delay * 2, 60000)
    } finally {
      busy = false
      if (closed) queue.close()
    }
  }

  const server = createServer(async (request, response) => {
    const source = request.socket.remoteAddress?.replace(/^::ffff:/, '')
    if (request.method === 'GET' && request.url === '/health' && (source === '127.0.0.1' || source === hostAddress(request))) {
      response.setHeader('Content-Type', 'application/json')
      try { response.end(JSON.stringify(health())) } catch { response.writeHead(503).end() }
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
        if (!event) throw new Error('Missing punch metadata')
        try {
          enqueue.run(event.event_id, JSON.stringify(event), Date.now(), event.event_id)
          lastPunch = event.punch_at
          storageError = false
        } catch {
          storageError = true
          response.writeHead(503, { response_code: 'ERROR' }).end()
          return
        }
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
    closed = true
    if (!busy) queue.close()
  })
  return { server, drain, health }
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
  if ((enabled || profileSync || (baseUrl && token)) && (!baseUrl || !/^[a-f0-9]{64}$/.test(token ?? '') || !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(baseUrl)))
    throw new Error('ERP delivery requires a collector token and HTTPS or a loopback API URL')
  const { server } = createCollector({ file: env.ATTENDANCE_QUEUE_FILE || './attendance-queue.sqlite', deviceId, deviceIp, baseUrl, token, enabled, monitor: !!baseUrl && !!token, profileSync })
  server.listen(port, host, () => console.log('Attendance collector listening on ' + host + ':' + port))
  process.on('SIGTERM', () => server.close())
  process.on('SIGINT', () => server.close())
}
