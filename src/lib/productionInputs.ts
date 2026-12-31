export function productionHours(start: string, end: string) {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
  return Number((((minutes(end) - minutes(start) + 1440) % 1440) / 60).toFixed(2))
}

// Keep all six decimals of stock when the crew size does not divide the batch evenly.
export function splitKilograms(input: number, count: number) {
  const total = Math.round(input * 1e6)
  const share = Math.floor(total / count)
  return Array.from({ length: count }, (_, i) => (share + (i < total % count ? 1 : 0)) / 1e6)
}
