import { createServer } from 'node:http'
import { loadEnvFile } from 'node:process'
import { resolve } from 'node:path'
import { createStaticHandler } from '../server/static.js'
import { attachListenError, resolveListenPort } from '../server/listen.js'

for (const file of ['.env.local', '.env', 'backend/.env']) {
  try {
    loadEnvFile(resolve(file))
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

const { default: handler } = await import('../server/app.js')
let port
try {
  port = resolveListenPort(process.env.APP_PORT || process.env.PORT || '8000', 8000)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const host = process.env.APP_HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
const staticHandler = process.env.STATIC_DIR
  ? createStaticHandler(resolve(process.env.STATIC_DIR))
  : null

const collector = process.env.HOSTED_COLLECTOR_ENABLED === 'true'
  ? (await import('./hosted-collector.mjs')).createHostedCollector({ port }) : null

const server = createServer((request, response) => {
  const pathname = new URL(request.url || '/', 'http://localhost').pathname
  const requestHandler = (pathname.startsWith('/fingerprint/') || pathname.startsWith('/f/')) && collector
    ? (req, res) => collector.handle(req, res, pathname)
    : pathname.startsWith('/api/') ? handler : staticHandler
  const result = requestHandler
    ? requestHandler(request, response)
    : handler(request, response)

  Promise.resolve(result).catch((error) => {
    console.error('Fatal local API error', error)
    if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ detail: 'An unexpected error occurred.', code: 'internal_error' }))
  })
})

attachListenError(server, { host, port, service: 'CK SYS ERP' })
server.listen(port, host, () => {
  const mode = staticHandler ? 'application' : 'Node API'
  console.log(`CK SYS ${mode} listening on http://${host}:${port}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    collector?.close()
    server.close(() => process.exit(0))
  })
}
