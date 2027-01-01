import { createServer } from 'node:http'
import { randomInt, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { loadEnvFile } from 'node:process'
import { pathToFileURL } from 'node:url'
import { clearInterval, setInterval } from 'node:timers'
import { createRs9nProfileSync } from './rs9n-profile-sync.mjs'
import { handleDeviceRequest } from './rs9n-protocol.mjs'
import { attachListenError, resolveListenPort } from '../server/listen.js'
export { parsePunch } from './rs9n-protocol.mjs'

function hostAddress(request) {
  return request.socket.localAddress?.replace(/^::ffff:/, '')
}

export function createCollector({ file, deviceId, deviceIp, baseUrl, token, enabled, monitor = false, profileSync = false, historicalRecovery = false, recoveryStart = null, clockSync = false, inventorySync = false, fetcher = fetch }) {
  const queue = new DatabaseSync(file)
  queue.exec(`pragma busy_timeout=3000; pragma journal_mode=wal; pragma synchronous=full;
    create table if not exists pending (id text primary key,json text not null,queued integer not null);
    create index if not exists pending_age on pending(queued,id);
    create table if not exists delivery (id text primary key,status text not null,reason text,at integer not null);
    create index if not exists delivery_status_at on delivery(status,at);
    create table if not exists history (id text,status text,reason text,at integer);
    create table if not exists control (device text primary key,paused integer default 0,command text);
    create table if not exists worker_claim (id text primary key,owner text not null,claimed_at integer not null);
    create table if not exists recovery_audit (id text primary key,event_id text not null,action text not null,actor text not null,result text not null,at integer not null);`)
  const owner = queue.prepare('select device from control').get()
  if (owner && owner.device !== deviceId) throw new Error('Queue belongs to another device')
  queue.prepare('insert or ignore into control(device) values (?)').run(deviceId)
  const enqueue = queue.prepare('insert or ignore into pending select ?,?,? where not exists(select 1 from delivery where id=?)')
  const workerId = randomUUID()
  const hasPending = queue.prepare('select 1 from pending limit 1')
  const pending = queue.prepare(`select p.* from pending p
    left join delivery d on d.id=p.id
    left join worker_claim c on c.id=p.id
    where c.id is null and (d.status is null or d.status in ('failed','pending'))
    order by coalesce(d.at,0),p.queued,p.id limit 100`)
  const claim = queue.prepare('insert or ignore into worker_claim(id,owner,claimed_at) values (?,?,?)')
  const release = queue.prepare('delete from worker_claim where id=?')
  const releaseOwner = queue.prepare('delete from worker_claim where owner=?')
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
  let heartbeatFailed = false
  let lastError = null
  let storageError = false
  const expireClaims = () => {
    transaction(() => queue.prepare('delete from worker_claim where claimed_at<?').run(Date.now() - 120000))
  }
  queue.exec('create table if not exists historical_checkpoint (device text primary key, next_day text not null)')
  const localDay = (time) => new Date(time + 19800000).toISOString().slice(0, 10)
  const nextDay = (day) => new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  const readCheckpoint = queue.prepare('select next_day from historical_checkpoint where device=?')
  const writeCheckpoint = queue.prepare('insert or replace into historical_checkpoint values (?,?)')
  if (historicalRecovery && !readCheckpoint.get(deviceId))
    writeCheckpoint.run(deviceId, recoveryStart ?? localDay(Date.now() - 86400000))
  let nextRecovery = 0
  let lastRecovery = null
  let recoveryError = null
  async function recoverHistory(retrieveDay) {
    if (!enabled || control().paused || Date.now() < nextRecovery) return
    nextRecovery = Date.now() + 60000
    const today = localDay(Date.now())
    const day = readCheckpoint.get(deviceId)?.next_day ?? recoveryStart ?? localDay(Date.now() - 86400000)
    if (day > today) return
    try {
      const events = await retrieveDay(day.replaceAll('-', ''))
      if (closed) return
      transaction(() => {
        for (const event of events) enqueue.run(event.event_id, JSON.stringify(event), Date.now(), event.event_id)
        // Keep the current day open for later punches. Only a complete historical
        // response and durable queue write can advance a completed calendar day.
        writeCheckpoint.run(deviceId, day < today ? nextDay(day) : day)
      })
      lastRecovery = new Date().toISOString()
      recoveryError = null
      nextRecovery = Date.now() + (day < today ? 4000 : 300000)
      void drain()
    } catch (error) {
      recoveryError = error.message.slice(0, 300)
      throw error
    }
  }
  const provisioning = profileSync || historicalRecovery || clockSync || inventorySync ? createRs9nProfileSync({
    deviceId, apiUrl: baseUrl, token, fetcher, profileSync, clockSync, inventorySync,
    historicalRecoveryEnabled: historicalRecovery, recoverHistory: historicalRecovery ? recoverHistory : null,
  }) : null
  const control = () => queue.prepare('select * from control').get()
  // total_changes covers this connection, data_version covers other workers.
  const revision = queue.prepare('select total_changes() as local, data_version as external from pragma_data_version')
  let cachedStats
  function queueStats() {
    const version = revision.get()
    if (cachedStats && cachedStats.local === version.local && cachedStats.external === version.external) return cachedStats
    const counts = Object.fromEntries(queue.prepare('select status,count(*) n from delivery group by status').all().map(r => [r.status,r.n]))
    const { total, oldest } = queue.prepare(`select count(*) total,min(p.queued) oldest
      from pending p left join delivery d on d.id=p.id
      where d.status is null or d.status in ('failed','pending')`).get()
    const saved = queue.prepare("select max(at) at from delivery where status='saved'").get().at
    cachedStats = { ...version, counts, total, oldest, saved }
    return cachedStats
  }
  function health(includeRecovery = true) {
    const { counts, total, oldest, saved } = queueStats()
    const synced = (counts.saved || 0) + (counts.duplicate || 0) + (counts.unmapped || 0)
    return { enabled: !!enabled && !control().paused, configured: !!enabled, lastTraffic, lastPunch, lastAttempt, lastHeartbeat,
      lastUpload: saved ? new Date(saved).toISOString() : null,
      lastError: storageError ? 'SQLite write failed' : lastError ?? (heartbeatFailed ? 'Heartbeat failed' : null),
      ...(includeRecovery ? { ...provisioning?.diagnostics(), historicalRecovery, lastRecovery, recoveryError, recoveryNextDay: readCheckpoint.get(deviceId)?.next_day ?? null } : {}),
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
  let retryExtendedHeartbeatAt = 0
  let acknowledgedInventory = null
  async function reportHealth() {
    // Keep a margin below the ERP's 60-second offline threshold.
    reportAt = Date.now() + 30000
    try {
      const extended = Date.now() >= retryExtendedHeartbeatAt
      const packet = health(extended)
      if (packet.inventory && packet.inventory.checkedAt === acknowledgedInventory) delete packet.inventory
      const result = await post('/attendance/heartbeat', { health: packet }).catch(error => {
        if (closed || !extended || error.message !== 'ERP HTTP 422') throw error
        retryExtendedHeartbeatAt = Date.now() + 300000
        return post('/attendance/heartbeat', { health: health(false) })
      })
      if (closed) return
      const { paused, command, jobsPending, inventoryCheckedAt } = result
      if (typeof paused !== 'boolean') throw new Error('Invalid heartbeat response')
      acknowledgedInventory = inventoryCheckedAt ?? null
      provisioning?.reportJobs(jobsPending)
      if (command && command !== control().command) {
        nextAttempt = 0
        provisioning?.requestInventory()
      }
      queue.prepare('update control set paused=?,command=? where paused<>? or command is not ?')
        .run(Number(paused), command ?? null, Number(paused), command ?? null)
      lastHeartbeat = new Date().toISOString()
      heartbeatFailed = false
    } catch {
      heartbeatFailed = true
      reportAt = Date.now() + 10000
    }
  }
  async function drain() {
    if (monitor && !closed && Date.now() >= reportAt) void reportHealth()
    if (closed || busy) return
    busy = true
    let batch = []
    try {
      if (!enabled || Date.now() < nextAttempt || !hasPending.get() || control().paused) return
      expireClaims()
      batch = pending.all()
      if (!batch.length) return
      transaction(() => {
        for (const row of batch) claim.run(row.id, workerId, Date.now())
      })
      batch = batch.filter(row => queue.prepare('select 1 from worker_claim where id=? and owner=?').get(row.id, workerId))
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
          release.run(id)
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
          for (const { id } of batch) {
            record.run(id,'failed',lastError,Date.now())
            release.run(id)
          }
        })
      } catch { storageError = true }
      const jitter = randomInt(Math.floor(delay * 0.75), Math.floor(delay * 1.25) + 1)
      nextAttempt = Date.now() + jitter
      delay = Math.min(delay * 2, 60000)
    } finally {
      busy = false
      if (closed) queue.close()
    }
  }

  let lastVerified = null
  let lastRejected = null
  let lastAccepted = null
  const server = createServer(async (request, response) => {
    const source = request.socket.remoteAddress?.replace(/^::ffff:/, '')
    if (request.method === 'GET' && request.url === '/health' && (source === '127.0.0.1' || source === hostAddress(request))) {
      response.setHeader('Content-Type', 'application/json')
      try { response.end(JSON.stringify({ ...health(), lastVerified, lastRejected, lastAccepted })) } catch { response.writeHead(503).end() }
      return
    }
    if (source !== deviceIp) {
      lastRejected = { at: new Date().toISOString(), reason: 'Source IP mismatch' }
      response.writeHead(403).end()
      return
    }
    response.once('finish', () => {
      const at = new Date().toISOString()
      if (response.statusCode === 200) {
        lastAccepted = at
        if (request.headers.dev_id === deviceId) lastVerified = at
      } else {
        const mismatch = request.headers.dev_id && request.headers.dev_id !== deviceId
        lastRejected = { at, reason: mismatch ? 'Device ID mismatch' : 'Protocol HTTP ' + response.statusCode }
      }
    })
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
    try { releaseOwner.run(workerId) } catch (error) { void error }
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
  const port = resolveListenPort(env.RS9N_COLLECTOR_PORT || 8080, 8080)
  const enabled = env.ATTENDANCE_IMPORT_ENABLED === 'true'
  const profileSync = env.FINGERPRINT_PROFILE_SYNC_ENABLED === 'true'
  const historicalRecovery = env.ATTENDANCE_HISTORICAL_RECOVERY === 'true'
  const clockSync = env.RS9N_CLOCK_SYNC_ENABLED === 'true'
  const inventorySync = env.RS9N_INVENTORY_SYNC_ENABLED === 'true'
  const recoveryStart = env.ATTENDANCE_RECOVERY_START || null
  if (recoveryStart && (!/^\d{4}-\d{2}-\d{2}$/.test(recoveryStart) || !Number.isFinite(Date.parse(recoveryStart)) || new Date(recoveryStart).toISOString().slice(0, 10) !== recoveryStart))
    throw new Error('Invalid ATTENDANCE_RECOVERY_START')
  const baseUrl = env.ATTENDANCE_ERP_BASE_URL?.replace(/\/$/, '')
  const token = env.ATTENDANCE_IMPORT_TOKEN
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(deviceId ?? '') || !deviceIp || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Configure the RS9n device ID, IP and collector port')
  if (env.RS9N_TIMEZONE && env.RS9N_TIMEZONE !== 'Asia/Colombo') throw new Error('Set the RS9n clock to Asia/Colombo')
  if ((enabled || profileSync || (baseUrl && token)) && (!baseUrl || !/^[a-f0-9]{64}$/.test(token ?? '') || !/^https:\/\/|^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(baseUrl)))
    throw new Error('ERP delivery requires a collector token and HTTPS or a loopback API URL')
  const { server } = createCollector({ file: env.ATTENDANCE_QUEUE_FILE || './attendance-queue.sqlite', deviceId, deviceIp, baseUrl, token, enabled, monitor: !!baseUrl && !!token, profileSync, historicalRecovery, recoveryStart, clockSync, inventorySync })
  attachListenError(server, { host, port, service: 'Attendance collector' })
  server.listen(port, host, () => console.log('Attendance collector listening on ' + host + ':' + port))
  process.on('SIGTERM', () => server.close())
  process.on('SIGINT', () => server.close())
}
