import { createHash, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import { clearInterval, setInterval } from 'node:timers'
import { SupabaseGateway } from '../server/gateway.js'
import { getConfig } from '../server/config.js'
import { handleDeviceRequest } from './rs9n-protocol.mjs'
import { createRs9nProfileSync } from './rs9n-profile-sync.mjs'

export function createHostedCollector({ env = process.env, port, gateway = new SupabaseGateway(getConfig(env)) }) {
  const deviceId = env.RS9N_DEVICE_ID
  const token = env.ATTENDANCE_IMPORT_TOKEN
  const pushSecret = env.RS9N_PUSH_SECRET
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(deviceId ?? '') || !/^[a-f0-9]{64}$/.test(token ?? '') ||
      !/^(?:[0-9]{12}|[A-Za-z0-9_-]{22}|[a-f0-9]{64})$/.test(pushSecret ?? '') || pushSecret === token) {
    throw new Error('Configure RS9N_DEVICE_ID, ATTENDANCE_IMPORT_TOKEN and a separate RS9N_PUSH_SECRET')
  }
  const enabled = env.ATTENDANCE_IMPORT_ENABLED === 'true'
  const hash = createHash('sha256').update(token).digest('hex')
  const expectedPaths = ['/f/', '/fingerprint/'].map((prefix) => Buffer.from(prefix + pushSecret))
  let failedAttempts = 0
  let attemptWindowEnds = 0
  const rpc = (name, args) => gateway.serviceRpc(name, args, { requestId: randomUUID(), retrySafe: true })
  const queue = (action, event = null) => rpc('erp_hosted_collector_queue', {
    p_device: deviceId, p_hash: hash, p_action: action, p_event: event,
  })
  const profileSync = env.FINGERPRINT_PROFILE_SYNC_ENABLED === 'true'
  const clockSync = env.RS9N_CLOCK_SYNC_ENABLED === 'true'
  const inventorySync = env.RS9N_INVENTORY_SYNC_ENABLED === 'true'
  const provisioning = profileSync || clockSync || inventorySync
    ? createRs9nProfileSync({ deviceId, token, apiUrl: `http://127.0.0.1:${port}/api/v1`, profileSync, clockSync, inventorySync }) : null
  let lastTraffic = null
  let lastPunch = null
  let lastAttempt = null
  let lastHeartbeat = null
  let lastError = null
  let busy = false
  let reportAt = 0
  let lastCommand = null
  let closed = false
  let nextDrainAttempt = 0
  let deliveryDelay = 2000

  async function drain() {
    if (busy || closed || Date.now() < nextDrainAttempt) return
    busy = true
    try {
      if (enabled) {
        lastAttempt = new Date().toISOString()
        try {
          await queue('drain')
          lastError = null
          deliveryDelay = 2000
        } catch {
          lastError = 'Delivery failed'
          const jitter = randomInt(Math.floor(deliveryDelay * 0.75), Math.floor(deliveryDelay * 1.25) + 1)
          nextDrainAttempt = Date.now() + jitter
          deliveryDelay = Math.min(deliveryDelay * 2, 60000)
        }
      }
      if (Date.now() >= reportAt) {
        const { paused, ...stats } = await queue('status')
        const report = await rpc('erp_collector_health', {
          p_device: deviceId, p_hash: hash,
          p_health: { ...stats, enabled: enabled && !paused, configured: enabled, lastTraffic,
            lastPunch, lastAttempt, lastHeartbeat, lastError, failed: 0, ...provisioning?.diagnostics() },
        })
        if (report?.command && report.command !== lastCommand) {
          lastCommand = report.command
          provisioning?.requestInventory()
        }
        lastHeartbeat = new Date().toISOString()
        reportAt = Date.now() + 15000
      }
    } catch {
      lastError = 'Heartbeat failed'
    } finally { busy = false }
  }

  const timer = setInterval(() => { void drain(); void provisioning?.drain() }, 4000)
  timer.unref()
  return {
    async handle(request, response, pathname) {
      const now = Date.now()
      if (now >= attemptWindowEnds) {
        failedAttempts = 0
        attemptWindowEnds = now + 60000
      }
      if (failedAttempts >= 30) {
        response.writeHead(429, { 'Retry-After': String(Math.ceil((attemptWindowEnds - now) / 1000)) }).end()
        return
      }
      const path = Buffer.from(pathname)
      if (!expectedPaths.some((expected) => path.length === expected.length && timingSafeEqual(path, expected))) {
        failedAttempts++
        response.writeHead(403).end()
        return
      }
      await handleDeviceRequest(request, response, {
        deviceId, provisioning, drain,
        traffic: () => { lastTraffic = new Date().toISOString() },
        enqueue: async (event) => {
          await queue('enqueue', event)
          lastPunch = event.punch_at
        },
      })
      void drain()
    },
    close() {
      closed = true
      clearInterval(timer)
      provisioning?.close()
    },
  }
}
