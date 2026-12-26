import { useId, useLayoutEffect, useRef } from 'react'

export function useRecordDetails(selectedId: string | undefined, clear: () => void) {
  const panelId = useId()
  const activeButton = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    // A lower row may move outside the shortened table when the panel opens.
    const button = activeButton.current
    button?.focus({ preventScroll: true })
    button?.closest('tr')?.scrollIntoView?.({ block: 'nearest' })
    button?.closest('.record-list')?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId])

  function closeDetails() {
    activeButton.current?.focus()
    clear()
  }

  function rowProps(id: string) {
    const expanded = id === selectedId
    return {
      ref: expanded ? activeButton : undefined,
      'aria-expanded': expanded,
      'aria-controls': expanded ? panelId : undefined,
    }
  }

  return { panelId, rowProps, closeDetails }
}
