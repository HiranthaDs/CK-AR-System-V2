export type OrderNeed = {
  no: string
  customer: string
  due: string | null
  units: number
  price: number
  status: string
  reviewed: boolean
  reserved: number
}
export type ProductPosition = {
  id: string
  sku: string
  name: string
  active: boolean
  verified: boolean
  total: number
  packed: number
  unpacked: number
  reserved: number
  unclassified: number
  minimum: number
  orders: OrderNeed[]
  waiting: number
  oldest_qc: string | null
  input: number
  produced: number
  passed: number
  damaged: number
  sold: number
}
export type MaterialPosition = {
  id: string
  rm_id: string
  rm_type: string
  detail: string | null
  store: string
  qty: number
  minimum: number
}
export type OwnerData = {
  company: string
  today: string
  generated: string
  staged: boolean
  products: ProductPosition[]
  materials: MaterialPosition[]
  machines: {
    id: string
    name: string
    status: string
    state: string | null
    location: string
    category: string
    activity: string | null
    batches: number | null
    input: number | null
    output: number | null
    last_used: string | null
  }[]
  processes: { process: string; batches: number; input: number; output: number; loss: number }[]
  daily: { day: string; input: number; output: number }[]
}

export const canSeeOwner = (permissions: string[]) =>
  permissions.includes('system.admin') ||
  ['dashboard.read', 'reports.read', 'production.read', 'inventory.read', 'sales.read'].every((p) =>
    permissions.includes(p),
  )

export function sum<T>(rows: T[], value: (r: T) => number) {
  return rows.reduce((n, r) => n + value(r), 0)
}

export function planProduct(p: ProductPosition, today: string) {
  const committed = p.orders.filter((o) => ['confirmed', 'in_progress', 'ready'].includes(o.status))
  const demand = sum(committed, (o) => o.units)
  const due = committed
    .map((o) => o.due)
    .filter((d): d is string => !!d)
    .sort()[0]
  const overdue = !!due && due < today
  // Reservations are already part of packed stock. Allocate free stock only once per SKU.
  const held = sum(committed, (o) => o.reserved)
  const review =
    p.unclassified > 0 ||
    (!p.verified && p.total > 0) ||
    held !== p.reserved ||
    committed.some((o) => !o.reviewed)
  const available = Math.max(0, p.packed - p.reserved) + held
  const deficit = Math.max(0, demand - available)
  const pack = Math.min(deficit, p.unpacked)
  const shortage = Math.max(0, deficit - pack)
  const afterQC = Math.max(0, shortage - p.waiting)
  const replenish = Math.max(0, p.minimum - Math.max(0, p.total - demand))
  return { ...p, committed, demand, due, overdue, review, available, pack, shortage, afterQC, replenish }
}
export function buildPlan(data: OwnerData) {
  const rows = data.products
    .map((p) => planProduct(p, data.today))
    .sort(
      (a, b) =>
        Number(b.overdue) - Number(a.overdue) ||
        (a.due ?? '9999').localeCompare(b.due ?? '9999') ||
        b.shortage - a.shortage ||
        b.demand - a.demand,
    )
  const orders = rows.flatMap((p) => p.committed)
  const machines = [...new Map(data.machines.map((m) => [m.id, m])).values()]
  const distinct = (lines: OrderNeed[]) => new Set(lines.map((o) => o.no)).size
  return {
    rows,
    orders,
    confirmed: distinct(orders),
    overdue: distinct(orders.filter((o) => o.due && o.due < data.today)),
    pending: distinct(rows.flatMap((r) => r.orders.filter((o) => o.status === 'pending'))),
    demand: sum(rows, (r) => r.demand),
    short: sum(rows, (r) => (r.review ? 0 : r.shortage)),
    afterQC: sum(rows, (r) => (r.review ? 0 : r.afterQC)),
    toPack: sum(rows, (r) => (r.review ? 0 : r.pack)),
    review: rows.filter((r) => r.review).length,
    waiting: sum(rows, (r) => r.waiting),
    low: data.materials.filter((m) => m.qty < m.minimum),
    repairs: machines.filter(
      (m) => m.status === 'Under Repair' || ['Breakdown', 'Maintenance', 'Testing'].includes(m.state ?? ''),
    ),
  }
}
