import { day, type Activity, type Machine } from './machineOperations'

// Only loaded by the development preview. No company identifiers or API calls.
export function machineDemo(now: number) {
  const activity: Activity[] = []
  const machines: Machine[] = []
  const hour = 3600000
  function add(name: string, kind: string, location: string, state: string, category = 'Production') {
    const id = 'MC-00' + (machines.length + 1)
    machines.push({
      id,
      name,
      kind,
      category,
      location,
      operational_state: state,
      status: ['Breakdown', 'Testing', 'Maintenance'].includes(state) ? 'Under Repair' : 'Active',
      notes: 'Sample equipment',
      model: '',
      capacity: '',
      image_url: '',
    })
    let revision = 0
    function record(
      hours: number,
      status: string | null,
      details: Activity['details'],
      ticket_status: string | null = null,
      linked = false,
    ) {
      activity.push({
        id: id + '-' + ++revision,
        machine_id: id,
        machine_name: name,
        revision,
        actor: 'Demo operator',
        recorded_at: new Date(now - hours * hour).toISOString(),
        state: status,
        details,
        ticket_id: ticket_status || linked ? 'Service ' + id : null,
        ticket_status,
      })
    }
    record(960, 'Operational', { note: 'Initial inspection passed' })
    return record
  }
  const press = add('Injection Molding Machine 01', 'Injection Molding Machine', 'Block A', 'Operational')
  press(
    32,
    null,
    {
      title: 'Clean mould and check lubrication',
      note: 'Routine service',
      priority: 'Normal',
      kind: 'Preventive',
      due: day(now + 72 * hour),
      repeat: 30,
    },
    'Open',
  )
  const crusher = add('Crusher Machine 01', 'Crusher Machine', 'Block B', 'Breakdown', 'Conversions')
  crusher(3, 'Breakdown', {
    note: 'Motor stopped during startup',
    reason: 'Motor failure',
    priority: 'Critical',
  })
  crusher(
    2,
    null,
    {
      title: 'Diagnose motor failure',
      note: 'Check windings',
      kind: 'Corrective',
      priority: 'Critical',
      due: day(now),
    },
    'Open',
  )
  const packing = add('Packing Machine 01', 'Packing Machine', 'Block C', 'Maintenance')
  const test = add('Assembly Machine 01', 'Assembly Machine', 'Block D', 'Testing')
  for (const record of [packing, test]) {
    const technician = record === packing ? 'Kasun' : 'Nimal'
    const title = record === packing ? 'Replace bearing' : 'Inspect fan drive'
    const task = { title, kind: 'Corrective', priority: 'High', due: day(now - 24 * hour) }
    record(54, 'Breakdown', { note: title, reason: 'Excessive vibration', priority: 'High' })
    record(53, null, { ...task, note: title }, 'Open')
    record(50, null, { ...task, technician, note: 'Work allocated' }, 'Assigned')
    record(48, null, { ...task, technician, note: 'Service started' }, 'In Progress')
    record(
      47,
      'Maintenance',
      { note: title, technician, kind: 'Corrective', expected: new Date(now + hour * 4).toISOString() },
      null,
      true,
    )
    if (record === test) {
      record(5, null, { ...task, technician, note: 'Drive realigned' }, 'Resolved')
      record(
        4,
        'Testing',
        { note: 'Drive realigned', requirements: 'Check vibration under load', cost: 4500 },
        null,
        true,
      )
    }
  }
  add(
    'Grinder Machine 01',
    'Grinder Machine',
    'Block E',
    'Idle',
    'Conversions',
  )(8, 'Idle', { note: 'Awaiting production' })
  return { machines, activity }
}
