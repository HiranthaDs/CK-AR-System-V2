// @vitest-environment node
import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { attachListenError, resolveListenPort } from '../listen.js'

describe('Server listen configuration', () => {
  it('rejects invalid ports and accepts valid explicit ports', () => {
    expect(resolveListenPort(undefined, 8000)).toBe(8000)
    expect(resolveListenPort('8080', 8000)).toBe(8080)
    expect(() => resolveListenPort('0', 8000)).toThrow('Invalid listen port')
    expect(() => resolveListenPort('65536', 8000)).toThrow('Invalid listen port')
  })

  it('reports EADDRINUSE without terminating another process', async () => {
    const occupied = createServer()
    await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve))
    const port = occupied.address().port
    const duplicate = createServer()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    attachListenError(duplicate, { host: '127.0.0.1', port, service: 'Attendance collector' })
    await new Promise(resolve => duplicate.listen(port, '127.0.0.1').once('error', resolve))
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('port is already in use'))
    expect(console.error.mock.calls.flat().join(' ')).not.toContain('terminated')
    await new Promise(resolve => occupied.close(resolve))
    process.exitCode = undefined
    vi.restoreAllMocks()
  })
})
