import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { loadEnvFile } from 'node:process'
import { pathToFileURL } from 'node:url'
import { clearInterval, setInterval } from 'node:timers'
import { createRs9nProfileSync } from './rs9n-profile-sync.mjs'
import { handleDeviceRequest } from './rs9n-protocol.mjs'
export { parsePunch } from './rs9n-protocol.mjs'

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
    if (source !== deviceIp) {
      response.writeHead(403).end()
      return
    }
    await handleDeviceRequest(request, response, {
      deviceId, provisioning, drain,
      traffic: () => { lastTraffic = new Date().toISOString() },
      enqueue: (event) => {
        try {
          enqueue.run(event.event_id, JSON.stringify(event), Date.now(), event.event_id)
          lastPunch = event.punch_at
          storageError = false
        } catch (error) {
          storageError = true
          throw error
        }
      },
    })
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
