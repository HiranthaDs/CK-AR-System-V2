import { attendancePolling, useAttendanceRefresh } from '../lib/attendanceRefresh'
import { useQuery } from '@tanstack/react-query'
import { Fingerprint } from 'lucide-react'
import { api } from '../lib/api'
import { fingerprintConnection, type FingerprintDeviceReport } from '../lib/attendance'
import { Badge } from './UI'

const compactStatuses = {
  'Machine connected': { label: 'Fingerprint connected', tone: 'success' },
  'Machine not responding': { label: 'Fingerprint offline', tone: 'danger' },
  'Collector offline': { label: 'Fingerprint offline', tone: 'danger' },
  'Waiting for machine': { label: 'Fingerprint waiting', tone: 'warning' },
} as const

export function FingerprintConnectionStatus({ company, compact = false, online = true }: {
  company: string
  compact?: boolean
  online?: boolean
}) {
  const monitor = useQuery({
    queryKey: ['attendance-monitor', company],
    queryFn: async ({ signal }) => ({
      reports: await api.get<FingerprintDeviceReport[]>('/attendance/monitor', { fields: 'status' }, signal),
      checkedAt: Date.now(),
    }),
    ...attendancePolling(useAttendanceRefresh(company), 30000),
    staleTime: 60000,
  })

  const notice = !online || monitor.isError || monitor.isPaused
    ? { label: 'Machine status unavailable', compactLabel: 'Fingerprint unavailable', tone: 'warning' } as const
    : !monitor.data ? { label: 'Checking fingerprint machine…', compactLabel: 'Checking fingerprint…', tone: 'neutral' } as const
    : monitor.isStale ? { label: 'Refresh to check machine status', compactLabel: 'Refresh fingerprint status', tone: 'neutral' } as const
    : !monitor.data.reports.length ? { label: 'No fingerprint machine registered', compactLabel: 'No fingerprint machine', tone: 'neutral' } as const
    : null
  const reports = monitor.data?.reports.map((report) => ({
    report,
    status: fingerprintConnection(report, monitor.data.checkedAt),
  })) ?? []

  if (compact) {
    const statuses = reports.map(({ status }) => compactStatuses[status.label])
    const issue = statuses.find((status) => status.tone === 'danger')
      ?? statuses.find((status) => status.tone === 'warning')
    const summary = issue ?? compactStatuses['Machine connected']
    const label = notice?.compactLabel ?? (issue && reports.length > 1 ? 'Fingerprint issue' : summary.label)
    const tone = notice?.tone ?? summary.tone
    const detail = notice?.label ?? reports.map(({ report, status }) => `${report.device} · ${status.label}`).join('\n')
    return (
      <span className="fingerprint-nav-status" role="status" aria-label="Fingerprint machine connection" title={detail}>
        <Badge tone={tone}><Fingerprint size={14} aria-hidden="true" />{label}</Badge>
      </span>
    )
  }

  return (
    <div className="row-actions" role="status" aria-label="Fingerprint machine connection">
      {notice ? <Badge tone={notice.tone}>{notice.label}</Badge>
        : reports.map(({ report, status }) => {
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
