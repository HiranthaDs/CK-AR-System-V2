import { useQuery } from '@tanstack/react-query'
import type { AttendanceSettings } from '../types/api'
import { api } from './api'

export const refreshOptions = [10, 15, 30, 60]
export function attendanceInterval(seconds = 15) {
  return seconds === 0 ? false : (refreshOptions.includes(seconds) ? seconds : 15) * 1000
}

export function useAttendanceSettings(company: string, enabled = true) {
  return useQuery({
    queryKey: ['attendance-settings', company],
    queryFn: ({ signal }) => api.list<AttendanceSettings>('/attendance/settings', { page_size: 1 }, signal),
    select: result => result.items[0],
    enabled,
    refetchOnMount: true,
  })
}

// React Query shares in-flight requests per key and pauses intervals in hidden tabs.
export function useAttendanceRefresh(company: string, enabled = true) {
  const settings = useAttendanceSettings(company, enabled)
  return enabled && settings.isSuccess ? attendanceInterval(settings.data?.refresh_seconds) : false
}
