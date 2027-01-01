'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './TargetCursor.css'

const CORNER_ANGLES = [0, 90, 180, 270]
const QUARTER = Math.PI / 2
const OVERFLOW_CLIPS = /^(auto|scroll|hidden|clip)$/
const NATIVE_CURSOR = [
  ':disabled',
  '[aria-disabled="true"]',
  '[data-disabled]',
].join(', ')

const spring = (state, goal, stiffness, damping, dt) => {
  const steps = Math.max(1, Math.ceil(dt * 120))
  const h = dt / steps
  for (let i = 0; i < steps; i++) {
    state.v += (stiffness * (goal - state.x) - damping * state.v) * h
    state.x += state.v * h
  }
}

const resolveElement = (value) => (value && 'current' in value ? value.current : value) || null

function isPickerOption(target) {
  return target instanceof HTMLOptionElement &&
    CSS.supports('selector(select:open)') && Boolean(target.closest('select:open'))
}

function clippingAncestors(target) {
  const ancestors = []
  for (let parent = target.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(parent)
    const clipX = OVERFLOW_CLIPS.test(overflowX)
    const clipY = OVERFLOW_CLIPS.test(overflowY)
    if (clipX || clipY) ancestors.push({ parent, clipX, clipY })
  }
  return ancestors
}

function visibleBounds(target, ancestors) {
  const rect = target.getBoundingClientRect()
  let left = Math.max(0, rect.left)
  let top = Math.max(0, rect.top)
  let right = Math.min(document.documentElement.clientWidth, rect.right)
  let bottom = Math.min(document.documentElement.clientHeight, rect.bottom)

  for (const { parent, clipX, clipY } of ancestors) {
    const box = parent.getBoundingClientRect()
    if (clipX) {
      left = Math.max(left, box.left)
      right = Math.min(right, box.right)
    }
    if (clipY) {
      top = Math.max(top, box.top)
      bottom = Math.min(bottom, box.bottom)
    }
  }

  return right > left && bottom > top ? { left, top, right, bottom } : null
}

const TargetCursor = ({
  targetSelector = '.cursor-target',
  targetsOnly = false,
  cursorColor = '#ffffff',
  cursorColorOnTarget,
  spinDuration = 2,
  hoverDuration = 0.2,
  parallaxOn = true,
  hideDefaultCursor = true,
  size = 36,
  cornerSize = 12,
  thickness = 3,
  padding = 6,
  matchRadius = true,
  dotSize = 4,
  blendMode = 'difference',
  showLabel = true,
  clickEffect = true,
  container,
}) => {
  const [host, setHost] = useState(null)
  const rootRef = useRef(null)
  const cornerRefs = useRef([])
  const dotRef = useRef(null)
  const labelRef = useRef(null)
  const wakeRef = useRef(null)
  const settings = {
    targetSelector,
    targetsOnly,
    cursorColor,
    cursorColorOnTarget,
    spinDuration,
    hoverDuration: Math.max(0.05, hoverDuration),
    parallaxOn,
    hideDefaultCursor,
    size: Math.max(4, size),
    cornerSize: Math.max(2, cornerSize),
    thickness: Math.max(0.5, thickness),
    padding,
    matchRadius,
    dotSize: Math.max(0, dotSize),
    showLabel,
    clickEffect,
    container,
  }
  const settingsRef = useRef(settings)

  useEffect(() => {
    if (!window.matchMedia) return
    const motionPointer = window.matchMedia(
      '(any-hover: hover) and (any-pointer: fine) and (prefers-reduced-motion: no-preference)',
    )
    const update = () => setHost(motionPointer.matches ? document.body : null)
    update()
    motionPointer.addEventListener('change', update)
    return () => motionPointer.removeEventListener('change', update)
  }, [])

  useEffect(() => {
    const root = rootRef.current
    if (!host || !root) return undefined

    const pointer = { x: 0, y: 0, active: false, seen: false, pressed: false }
    const centerX = { x: 0, v: 0 }
    const centerY = { x: 0, v: 0 }
    const halfW = { x: 0, v: 0 }
    const halfH = { x: 0, v: 0 }
    const radius = { x: 0, v: 0 }
    const turn = { x: 0, v: 0 }
    const lock = { x: 0, v: 0 }
    const press = { x: 0, v: 0 }
    const presence = { x: 0, v: 0 }
    let target = null
    let ancestors = []
    let targetRadius = 0
    let quarter = 0
    let spinSpeed = 0
    let raf = 0
    let last = 0
    let lastLabel = ''
    let lastColor = ''
    let lastScope = null

    const updateCursorScope = (scope) => {
      if (scope === lastScope) return
      lastScope?.removeAttribute('data-target-cursor-active')
      scope?.setAttribute('data-target-cursor-active', '')
      lastScope = scope
    }

    const lockOn = (next) => {
      if (next === target) return
      // The picker lives above document stacking contexts. Lift the same cursor over it.
      if (root.showPopover && isPickerOption(next)) {
        root.popover = 'manual'
        root.showPopover()
      } else if (root.hasAttribute('popover')) {
        root.hidePopover()
        root.removeAttribute('popover')
      }
      target = next
      if (target) {
        const angle = turn.x
        quarter = Math.round(angle / QUARTER)
        const corner = parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0
        targetRadius = corner
        ancestors = isPickerOption(target) ? [] : clippingAncestors(target)
        spinSpeed = 0
      } else {
        ancestors = []
      }
    }

    const frame = (now) => {
      raf = 0
      const s = settingsRef.current
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60
      last = now

      // Hit-test again after scrolling, route changes and portalled menus open under the pointer.
      const scope = resolveElement(s.container)
      const node = pointer.active ? document.elementFromPoint(pointer.x, pointer.y) : null
      const native = node?.closest(NATIVE_CURSOR)
      const inside = Boolean(node && !native && (!scope || scope.contains(node)))
      const next = inside ? node.closest(s.targetSelector) : null
      lockOn(next && (!scope || scope.contains(next)) ? next : null)
      const rect = target ? visibleBounds(target, ancestors) : null
      const locked = Boolean(rect)
      const visible = inside && (!s.targetsOnly || locked)
      updateCursorScope(visible && s.hideDefaultCursor ? scope || document.documentElement : null)
      const snapW = 4.6 / s.hoverDuration
      const snapK = snapW * snapW
      const snapC = 2 * 0.62 * snapW

      spring(presence, visible ? 1 : 0, 260, 32, dt)
      spring(lock, locked ? 1 : 0, snapK, 2 * snapW, dt)
      spring(press, pointer.pressed && s.clickEffect ? 1 : 0, 900, 40, dt)

      let goalX = pointer.x
      let goalY = pointer.y
      let goalW = s.size / 2
      let goalH = s.size / 2
      let goalR = Math.min(2, s.cornerSize / 4)
      if (locked) {
        const cx = (rect.left + rect.right) / 2
        const cy = (rect.top + rect.bottom) / 2
        const lean = s.parallaxOn ? 0.08 : 0
        goalX = cx + Math.max(-5, Math.min(5, (pointer.x - cx) * lean))
        goalY = cy + Math.max(-5, Math.min(5, (pointer.y - cy) * lean))
        const odd = Math.abs(quarter) % 2 === 1
        const w = (rect.right - rect.left) / 2 + s.padding
        const h = (rect.bottom - rect.top) / 2 + s.padding
        goalW = odd ? h : w
        goalH = odd ? w : h
        goalR = s.matchRadius ? Math.min(targetRadius + Math.max(0, s.padding), s.cornerSize) : 0
      }

      if (!visible && presence.x < 0.01) pointer.seen = false
      if (!pointer.seen) {
        centerX.x = goalX
        centerY.x = goalY
        halfW.x = goalW
        halfH.x = goalH
        pointer.seen = visible
      }

      const follow = locked ? snapK : 2200
      const followC = locked ? snapC : 2 * Math.sqrt(2200)
      spring(centerX, goalX, follow, followC, dt)
      spring(centerY, goalY, follow, followC, dt)
      spring(halfW, goalW, snapK, snapC, dt)
      spring(halfH, goalH, snapK, snapC, dt)
      spring(radius, goalR, snapK, 2 * snapW, dt)

      if (locked) {
        spring(turn, quarter * QUARTER, snapK, snapC, dt)
      } else {
        const speed = !s.targetsOnly && s.spinDuration > 0 ? (Math.PI * 2) / s.spinDuration : 0
        spinSpeed += (speed - spinSpeed) * (1 - Math.exp(-dt * 3))
        turn.v = spinSpeed
        turn.x += spinSpeed * dt
      }

      const squeeze = 1 - press.x * 0.14
      const cos = Math.cos(turn.x)
      const sin = Math.sin(turn.x)
      const w = Math.max(0, halfW.x) * squeeze
      const h = Math.max(0, halfH.x) * squeeze
      const local = [
        [-w, -h],
        [w, -h],
        [w, h],
        [-w, h],
      ]
      const r = Math.max(0, Math.min(radius.x, s.cornerSize))
      const degrees = (turn.x * 180) / Math.PI
      let left = Infinity
      let top = Infinity
      cornerRefs.current.forEach((corner, i) => {
        if (!corner) return
        const [lx, ly] = local[i]
        const x = centerX.x + lx * cos - ly * sin
        const y = centerY.x + lx * sin + ly * cos
        left = Math.min(left, x)
        top = Math.min(top, y)
        corner.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) rotate(${(CORNER_ANGLES[i] + degrees).toFixed(2)}deg)`
        corner.style.width = `${s.cornerSize}px`
        corner.style.height = `${s.cornerSize}px`
        corner.style.borderWidth = `${s.thickness}px 0 0 ${s.thickness}px`
        corner.style.borderTopLeftRadius = `${r.toFixed(2)}px`
      })

      const dot = dotRef.current
      if (dot) {
        const dotScale = 1 - press.x * 0.35
        dot.style.transform = `translate3d(${pointer.x}px, ${pointer.y}px, 0) translate(-50%, -50%) scale(${dotScale.toFixed(3)})`
        dot.style.width = `${s.dotSize}px`
        dot.style.height = `${s.dotSize}px`
      }

      const label = labelRef.current
      if (label) {
        const text = s.showLabel && locked ? target.getAttribute('data-cursor-label') || '' : ''
        if (text !== lastLabel) {
          label.textContent = text
          lastLabel = text
        }
        const shown = text ? Math.max(0, Math.min(1, lock.x)) : 0
        label.style.transform = `translate3d(${left.toFixed(2)}px, ${(top - 8).toFixed(2)}px, 0) translateY(-100%) translateY(${((1 - shown) * 4).toFixed(2)}px)`
        label.style.opacity = shown.toFixed(3)
      }

      const mix = s.cursorColorOnTarget ? Math.round(Math.max(0, Math.min(1, lock.x)) * 100) : 0
      const color = mix
        ? `color-mix(in oklab, ${s.cursorColorOnTarget} ${mix}%, ${s.cursorColor})`
        : s.cursorColor
      if (color !== lastColor) {
        root.style.setProperty('--target-cursor-color', color)
        lastColor = color
      }
      root.style.opacity =
        native || (s.targetsOnly && !locked) ? '0' : Math.max(0, Math.min(1, presence.x)).toFixed(3)

      const resting =
        !visible &&
        presence.x < 0.002 &&
        Math.abs(presence.v) < 0.002 &&
        Math.abs(lock.x) < 0.002 &&
        Math.abs(press.x) < 0.002
      const spinning = visible && !locked && s.spinDuration > 0
      const moving =
        Math.abs(centerX.v) + Math.abs(centerY.v) + Math.abs(halfW.v) + Math.abs(halfH.v) + Math.abs(turn.v) >
          0.01 ||
        Math.abs(goalX - centerX.x) + Math.abs(goalY - centerY.x) > 0.05 ||
        Math.abs(lock.v) + Math.abs(press.v) + Math.abs(presence.v) > 0.001
      if (!resting && (spinning || moving || locked)) raf = requestAnimationFrame(frame)
      else last = 0
    }

    const wake = () => {
      if (!raf) raf = requestAnimationFrame(frame)
    }
    wakeRef.current = wake

    const onPointerMove = (event) => {
      if (event.pointerType !== 'mouse') {
        onLeave()
        return
      }
      pointer.active = true
      pointer.x = event.clientX
      pointer.y = event.clientY
      wake()
    }

    const onPointerDown = (event) => {
      onPointerMove(event)
      if (event.pointerType === 'mouse' && event.button === 0) pointer.pressed = true
    }

    const onPointerUp = () => {
      pointer.pressed = false
      wake()
    }

    const onLeave = () => {
      pointer.active = false
      pointer.pressed = false
      updateCursorScope(null)
      wake()
    }

    const onViewportChange = () => {
      if (pointer.active) wake()
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointercancel', onLeave, { passive: true })
    window.addEventListener('scroll', onViewportChange, { passive: true, capture: true })
    window.addEventListener('resize', onViewportChange, { passive: true })
    document.documentElement.addEventListener('pointerleave', onLeave)
    window.addEventListener('blur', onLeave)

    return () => {
      cancelAnimationFrame(raf)
      wakeRef.current = null
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onLeave)
      window.removeEventListener('scroll', onViewportChange, { capture: true })
      window.removeEventListener('resize', onViewportChange)
      document.documentElement.removeEventListener('pointerleave', onLeave)
      window.removeEventListener('blur', onLeave)
      updateCursorScope(null)
    }
  }, [host])

  useEffect(() => {
    settingsRef.current = settings
    wakeRef.current?.()
  })

  if (!host) return null

  return createPortal(
    <div
      ref={rootRef}
      className="target-cursor"
      style={{ mixBlendMode: blendMode, opacity: 0 }}
      aria-hidden="true"
    >
      {CORNER_ANGLES.map((angle, i) => (
        <span
          key={angle}
          ref={(element) => {
            cornerRefs.current[i] = element
          }}
          className="target-cursor__corner"
        />
      ))}
      {dotSize > 0 && <span ref={dotRef} className="target-cursor__dot" />}
      <span ref={labelRef} className="target-cursor__label" />
    </div>,
    host,
  )
}

export default TargetCursor
