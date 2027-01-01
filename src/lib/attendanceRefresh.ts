import { useQuery } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { AttendanceSettings } from '../types/api'
import { api } from './api'

export const refreshOptions = [10, 15, 30, 60]
export function attendanceInterval(seconds = 15) {
  return seconds === 0 ? false : (refreshOptions.includes(seconds) ? seconds : 15) * 1000
}

const hour = 60 * 60 * 1000
const boundaries = [6, 10, 16, 23]

function colomboTime(now: number) {
  return (now + 5.5 * hour) % (24 * hour)
}

export function inAttendanceWindow(now = Date.now()) {
  const time = colomboTime(now)
  return (time >= 6 * hour && time < 10 * hour) || (time >= 16 * hour && time < 23 * hour)
}

function watchWindow(notify: () => void) {
  let timer: number
  function schedule() {
    window.clearTimeout(timer)
    const time = colomboTime(Date.now())
    const boundary = boundaries.find(value => value * hour > time) ?? 24 + 6
    timer = window.setTimeout(schedule, boundary * hour - time)
    notify()
  }
  schedule()
  document.addEventListener('visibilitychange', schedule)
  return () => {
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', schedule)
  }
}

export function attendancePolling(interval: number | false, minimumMs = 0) {
  return {
    refetchInterval: interval === false ? false : Math.max(interval, minimumMs),
    refetchOnMount: true,
    refetchOnWindowFocus: Boolean(interval),
    refetchOnReconnect: Boolean(interval),
  } as const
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
  const scheduled = useSyncExternalStore(watchWindow, inAttendanceWindow)
  return scheduled && enabled && settings.isSuccess ? attendanceInterval(settings.data?.refresh_seconds) : false
}
