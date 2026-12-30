import { expect, it } from 'vitest'
import { buildPlan, canSeeOwner, planProduct, type OwnerData, type ProductPosition } from '../lib/ownerPlan'
const today = '2026-12-31'
const line = {
  customer: 'Buyer',
  no: 'A',
  units: 25,
  price: 100,
  reserved: 5,
  status: 'confirmed',
  due: '2026-12-30',
  reviewed: true,
}
const product: ProductPosition = {
  id: 'first',
  name: 'Clips',
  sku: 'C',
  active: true,
  total: 30,
  packed: 20,
  unpacked: 10,
  unclassified: 0,
  verified: true,
  reserved: 10,
  minimum: 5,
  orders: [line, { ...line, no: 'B', due: '2027-01-03' }],
  waiting: 8,
  oldest_qc: today,
  input: 0,
  produced: 0,
  passed: 0,
  damaged: 0,
  sold: 0,
}
const data: OwnerData = {
  company: 'ck',
  staged: true,
  today,
  generated: today,
  products: [product],
  daily: [],
  machines: [],
  materials: [],
  processes: [],
}
it('uses packed stock and reservations once across orders and keeps QC conditional', () => {
  expect(planProduct(product, today)).toMatchObject({
    demand: 50,
    available: 20,
    pack: 10,
    shortage: 20,
    afterQC: 12,
    replenish: 5,
    overdue: true,
    due: '2026-12-30',
  })
})
it('never applies surplus or QC from a different product, and counts one multi-line order once', () => {
  const other = {
    ...product,
    id: 'second',
    total: 100,
    packed: 90,
    waiting: 300,
    reserved: 5,
    orders: [line, { ...line, status: 'pending', units: 100, no: 'C', reserved: 0 }],
  }
  expect(buildPlan({ ...data, products: [product, other] })).toMatchObject({
    confirmed: 2,
    pending: 1,
    overdue: 1,
    demand: 75,
    short: 20,
    afterQC: 12,
    toPack: 10,
  })
})
it('requires verification before giving a make quantity on legacy sales or unclassified stock', () => {
  for (const p of [
    { ...product, verified: false },
    { ...product, unclassified: 1 },
    { ...product, reserved: 11 },
    { ...product, orders: [{ ...line, reviewed: false, reserved: 10 }] },
  ]) {
    expect(buildPlan({ ...data, products: [p] })).toMatchObject({
      review: 1,
      short: 0,
      toPack: 0,
      afterQC: 0,
    })
  }
})
it('keeps the dashboard restricted to users with cross-module read permissions', () => {
  expect(canSeeOwner(['dashboard.read', 'reports.read'])).toBe(false)
  expect(canSeeOwner(['system.admin'])).toBe(true)
  expect(
    canSeeOwner(['dashboard.read', 'reports.read', 'sales.read', 'production.read', 'inventory.read']),
  ).toBe(true)
})
