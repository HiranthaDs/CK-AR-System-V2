import { useEffectEvent, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

// Portal so the menu can extend beyond a scrolling dialog, table or line card.
export function EntryMenu({
  anchor,
  children,
  onDismiss,
}: {
  anchor: RefObject<HTMLElement | null>
  children: ReactNode
  onDismiss: () => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useEffectEvent(onDismiss)
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    function position() {
      if (!anchor.current || !panel.current) return
      const rect = anchor.current.getBoundingClientRect()
      const left = viewport?.offsetLeft ?? 0
      const top = viewport?.offsetTop ?? 0
      const right = left + (viewport?.width ?? window.innerWidth)
      const bottom = top + (viewport?.height ?? window.innerHeight)
      const width = Math.min(Math.max(rect.width, 340), right - left - 20)
      const above = rect.top - top - 16
      const below = bottom - rect.bottom - 16
      const up = below < 260 && above > below
      const height = Math.min(390, Math.max(154, up ? above : below), bottom - top - 20)
      Object.assign(panel.current.style, {
        width: width + 'px',
        left: Math.max(left + 10, Math.min(rect.left, right - width - 10)) + 'px',
        top: (up ? Math.max(top + 10, rect.top - 6) : Math.min(rect.bottom + 6, bottom - height - 10)) + 'px',
        transform: up ? 'translateY(-100%)' : '',
        maxHeight: height + 'px',
      })
    }
    function outside(e: Event) {
      const target = e.target as Node
      if (!anchor.current?.contains(target) && !panel.current?.contains(target)) dismiss()
    }
    const field = anchor.current
    const body = field?.closest('.dialog__body')
    if (field && body) {
      const rect = field.getBoundingClientRect()
      const bounds = body.getBoundingClientRect()
      if (rect.bottom > bounds.bottom - 10 || rect.top < bounds.top + 10)
        field.scrollIntoView?.({ block: 'center', inline: 'nearest' })
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    viewport?.addEventListener('resize', position)
    viewport?.addEventListener('scroll', position)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
      viewport?.removeEventListener('resize', position)
      viewport?.removeEventListener('scroll', position)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [anchor])
  return createPortal(
    <div ref={panel} className="remote-select__popup entry-menu">
      {children}
    </div>,
    document.body,
  )
}
