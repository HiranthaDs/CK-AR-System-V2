import { ChevronDown } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Button } from './UI'

export function ActionMenu({ children, accessibleLabel, label = 'Actions' }: { children: ReactNode; accessibleLabel?: string; label?: string | undefined }) {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuId = useId()

  const placeMenu = useCallback(() => {
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return
    const triggerRect = trigger.getBoundingClientRect()
    const menuRect = menu.getBoundingClientRect()
    const width = Math.max(menuRect.width, 176)
    const height = menuRect.height
    const left = Math.max(8, Math.min(triggerRect.right - width, window.innerWidth - width - 8))
    const roomBelow = window.innerHeight - triggerRect.bottom
    const top = roomBelow >= height + 14
      ? triggerRect.bottom + 6
      : Math.max(8, triggerRect.top - height - 6)
    setPosition({ top, left })
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    placeMenu()
  }, [open, placeMenu])

  const visible = open && position !== null
  useLayoutEffect(() => {
    if (visible) menuRef.current?.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true })
  }, [visible])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: Event) => {
      const target = event.target as Node
      if (!triggerRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && menuRef.current?.contains(event.target as Node)) {
        const actions = Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>('button:enabled'))
        const index = actions.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? actions.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + actions.length) % actions.length
        event.preventDefault()
        actions[next]?.focus()
      }
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('focusin', closeOutside)
    window.addEventListener('pointerdown', closeOutside)
    window.addEventListener('resize', placeMenu)
    window.addEventListener('scroll', placeMenu, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('focusin', closeOutside)
      window.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('resize', placeMenu)
      window.removeEventListener('scroll', placeMenu, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, placeMenu])

  const closeAfterAction = (event: MouseEvent<HTMLDivElement>) => {
    const button = (event.target as Element).closest('button')
    if (button && !button.disabled) setOpen(false)
  }

  return (
    <div className="action-menu">
      <Button
        ref={triggerRef}
        type="button"
        size="small"
        variant="secondary"
        className="action-menu__trigger"
        aria-label={accessibleLabel}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
      >
        {label}<ChevronDown size={15} aria-hidden="true" />
      </Button>
      {open ? createPortal(
        <div
          ref={menuRef}
          id={menuId}
          className="action-menu__popover"
          role="group"
          aria-label={accessibleLabel ?? label}
          style={{ maxHeight:'calc(100dvh - 16px)', overflowY:'auto', maxWidth:'calc(100vw - 16px)', top: position?.top ?? 0, left: position?.left ?? 0, visibility: position ? 'visible' : 'hidden' }}
          onClick={closeAfterAction}
        >
          {children}
        </div>,
        document.body,
      ) : null}
    </div>
  )
}
