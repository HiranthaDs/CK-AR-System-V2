// A batch may pass through multiple tasks. Compare kg within a task only.
// Match the database's six-decimal stock quantities.
export function allocationError(input, workers) {
  const allocated = new Map()
  const seen = new Set()
  const daily = new Set()
  for (const [i, row] of workers.entries()) {
    const employee = row.employee_id.toLowerCase()
    const task = row.task?.trim().toLowerCase().replace(/\s+/g, ' ') || row.rate_id
    const key = employee + '/' + task
    if (seen.has(key)) return 'Combine the same worker and task into one allocation.'
    seen.add(key)
    if (row.daily ?? (row.daily_pay != null)) {
      if (daily.has(employee)) return 'Enter only one daily payment per worker.'
      daily.add(employee)
    }
    const kg = Math.round(row.quantity_kg * 1e6)
    if (!kg) return 'Check worker ' + (i + 1) + ' quantity.'
    const total = (allocated.get(task) ?? 0) + kg
    if (total > Math.round(input * 1e6)) return 'Worker allocations for a task cannot exceed batch input kg.'
    allocated.set(task, total)
  }
  return null
}
