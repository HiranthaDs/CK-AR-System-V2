export function allocationError(input: number, workers: {
  employee_id: string
  task?: string
  rate_id?: string | undefined
  quantity_kg: number
  daily?: boolean | undefined
  daily_pay?: number | undefined
}[]): string | null
