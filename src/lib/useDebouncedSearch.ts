import { useEffect, useState } from 'react'

export function useDebouncedSearch(search: string) {
  const value = search.trim()
  const [term, setTerm] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(value), 250)
    return () => window.clearTimeout(timer)
  }, [value])
  return value ? term : ''
}
