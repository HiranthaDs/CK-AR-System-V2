import { useQuery } from '@tanstack/react-query'
import { api } from '../lib/api'
import { fingerprintConnection, type FingerprintDeviceReport } from '../lib/attendance'
import { Badge } from './UI'

export function FingerprintConnectionStatus({ company }: { company: string }) {
  const monitor = useQuery({
    queryKey: ['attendance-monitor', company],
    queryFn: async ({ signal }) => ({
      reports: await api.get<FingerprintDeviceReport[]>('/attendance/monitor', undefined, signal),
      checkedAt: Date.now(),
    }),
    refetchInterval: 15_000,
  })

  return (
    <div className="row-actions" role="status" aria-label="Fingerprint machine connection">
      {monitor.isError ? <Badge tone="warning">Machine status unavailable</Badge>
        : !monitor.data ? <Badge>Checking fingerprint machine…</Badge>
        : !monitor.data.reports.length ? <Badge>No fingerprint machine registered</Badge>
        : monitor.data.reports.map((report) => {
          const status = fingerprintConnection(report, monitor.data.checkedAt)
          const lastTraffic = report.health?.lastTraffic
          return (
            <span key={report.device}>
              <Badge tone={status.tone}>{report.device} · {status.label}</Badge>
              {lastTraffic && <> · <time dateTime={lastTraffic}>Last response {new Date(lastTraffic).toLocaleString()}</time></>}
            </span>
          )
        })}
    </div>
  )
}
