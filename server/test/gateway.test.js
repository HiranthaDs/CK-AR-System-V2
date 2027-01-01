// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { SupabaseGateway } from '../gateway.js'

const gateway = new SupabaseGateway({
  supabaseUrl: 'https://example.supabase.co',
  publishableKey: 'test-publishable-key',
}, { authClient: { auth: {} } })

describe('Supabase error mapping', () => {
  it('distinguishes a cancelled statement from an unavailable database', async () => {
    const error = await gateway.mapError(globalThis.Response.json({ code: '57014' }, { status: 500 }))
    expect(error).toMatchObject({ status: 504, code: 'database_query_cancelled', upstreamStatus: 500, databaseCode: '57014' })
  })
  it('identifies an outdated ERP operation dispatcher', async () => {
    const error = await gateway.mapError(new globalThis.Response(JSON.stringify({
      code: '22023',
      message: 'Unsupported ERP operation: conversion_type.upsert',
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }))

    expect(error.status).toBe(503)
    expect(error.code).toBe('supabase_schema_unavailable')
    expect(error.message).toContain('apply all pending migrations')
  })

  it('keeps safe database details and hints for accounting failures', async () => {
    const error = await gateway.mapError(new globalThis.Response(JSON.stringify({
      code: '23514',
      message: 'Journal debits and credits must balance',
      details: 'Debit total is 1500.00 while credit total is 1400.00.',
      hint: 'Correct the journal lines before posting again.',
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }))

    expect(error.status).toBe(422)
    expect(error.code).toBe('business_rule_violation')
    expect(error.message).toBe('Journal debits and credits must balance')
    expect(error.errors).toEqual([
      { type: 'database_detail', loc: ['database'], msg: 'Debit total is 1500.00 while credit total is 1400.00.' },
      { type: 'database_detail', loc: ['database'], msg: 'Correct the journal lines before posting again.' },
    ])
  })
})

it.each([
  ['production_options', 'id.desc', 'id.desc'],
  ['machine_output_yearly', 'year_start.desc', 'year_start.desc,machine_id.desc'],
])('allows and scopes %s with stable pagination', (source, order, expected) => {
  gateway.assertSource(source)
  expect(gateway.stableOrder(source, order).stable).toBe(expected)
  expect(gateway.scopeFilters(source, 'ck', [])).toEqual([
    expect.objectContaining({ column: 'company_id', operator: 'eq', value: 'ck' }),
  ])
})
