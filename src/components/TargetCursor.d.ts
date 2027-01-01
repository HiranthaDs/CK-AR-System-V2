import type { ReactPortal, RefObject } from 'react'

type TargetCursorProps = {
  targetSelector?: string
  targetsOnly?: boolean
  cursorColor?: string
  cursorColorOnTarget?: string
  spinDuration?: number
  hoverDuration?: number
  parallaxOn?: boolean
  hideDefaultCursor?: boolean
  size?: number
  cornerSize?: number
  thickness?: number
  padding?: number
  matchRadius?: boolean
  dotSize?: number
  blendMode?: React.CSSProperties['mixBlendMode']
  showLabel?: boolean
  clickEffect?: boolean
  container?: HTMLElement | RefObject<HTMLElement | null>
}

export default function TargetCursor(props: TargetCursorProps): ReactPortal | null
