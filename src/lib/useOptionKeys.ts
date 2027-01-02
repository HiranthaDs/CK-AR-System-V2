import { useId, useState, type KeyboardEvent } from 'react'

export function useOptionKeys<T>(options: readonly T[], choose: (item: T) => void, close: () => void) {
  const id = useId()
  const [index, setIndex] = useState(-1)
  const active = index < options.length ? index : -1
  const reset = () => setIndex(-1)
  const optionId = (i: number) => id + '-' + i
  function keyDown(event: KeyboardEvent<HTMLInputElement>, first = false) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!options.length) return
      const next =
        event.key === 'ArrowDown'
          ? (active + 1) % options.length
          : active <= 0
            ? options.length - 1
            : active - 1
      setIndex(next)
      document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const item = options[active < 0 && first ? 0 : active]
      if (item !== undefined) choose(item)
      else return false
    } else return false
    return true
  }
  return { id, reset, active, optionId, activeId: active >= 0 ? optionId(active) : undefined, keyDown }
}
