import { quantity } from '../lib/format'
import { useMaster } from '../lib/productionMaster'
import { Card, TableWrap } from './UI'

type AnnualOutput = {
  machine_id: string
  name: string
  location: string
  batches: number
  input_kg: number
  output: number
}

export function flowLabel(input: number | undefined, output: number, conversion: boolean) {
  return (
    'Input ' +
    (input == null ? 'unavailable' : quantity(input, 6) + ' kg') +
    ' · Output ' +
    quantity(output, 6) +
    (conversion ? ' kg' : ' units')
  )
}

export function MachineOutput({
  company,
  year,
  conversion,
}: {
  company: string
  year: number
  conversion: boolean
}) {
  const path = conversion ? '/conversion-machine-output' : '/production-machine-output'
  const { data, error } = useMaster<AnnualOutput>(company, path, true, year)
  if (error) return <p role="alert">Machine totals unavailable. {error.message}</p>
  if (!data) return <p role="status">Loading machine totals…</p>
  if (!data.length) return <Card>No machine output recorded for {year}.</Card>
  return (
    <Card>
      <details open>
        <summary style={{ cursor: 'pointer' }}>
          <strong>Input &amp; output by machine · {year}</strong> · {data.length}{' '}
          {data.length === 1 ? 'machine' : 'machines'}
        </summary>
        <p>
          All posted {conversion ? 'conversions' : 'production runs'} linked to machines for {year}. Log
          search does not change these totals.
        </p>
        <TableWrap>
          <table>
            <thead>
              <tr>
                <th>Machine</th>
                <th className="numeric">Batches</th>
                <th className="numeric">{conversion ? 'Bulk' : 'Chip'} input (kg)</th>
                <th className="numeric">{conversion ? 'Chip output (kg)' : 'Finished output (units)'}</th>
              </tr>
            </thead>
            <tbody>
              {[...data]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((row) => (
                  <tr key={row.machine_id}>
                    <td>
                      <strong>{row.name}</strong> · {row.location}
                    </td>
                    <td className="numeric">{row.batches}</td>
                    <td className="numeric">{quantity(row.input_kg, 6)}</td>
                    <td className="numeric">{quantity(row.output, 6)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </TableWrap>
      </details>
    </Card>
  )
}
