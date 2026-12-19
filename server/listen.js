export function resolveListenPort(value, fallback) {
  const text = value == null || value === '' ? String(fallback) : String(value)
  const port = Number(text)
  if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid listen port "${text}". Use an integer from 1 to 65535.`)
  }
  return port
}

export function attachListenError(server, { host, port, service = 'Service' }) {
  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE') {
      console.error(`${service} could not bind ${host}:${port}: port is already in use. Stop the conflicting process or set a different port. No automatic process termination was attempted.`)
      process.exitCode = 1
      return
    }
    if (error?.code === 'EACCES') {
      console.error(`${service} could not bind ${host}:${port}: permission denied. Choose an allowed port or run with the required network permissions.`)
      process.exitCode = 1
      return
    }
    console.error(`${service} could not start on ${host}:${port}: ${error?.message || 'Unknown bind error'}`)
    process.exitCode = 1
  })
}
