import { useCallback, useEffect, useRef } from 'react'
import clsx from 'clsx'
import css from './StateDot.module.css'
import { IconCheckOutlineRegular } from './icons/index.tsx'

/**
 * State semantic: green done / amber user-attention / tertiary-grey loading /
 * red error / neutral-grey idle for a tracked subject with nothing in progress.
 */
export type StateDotState = 'done' | 'warning' | 'ongoing' | 'error' | 'idle'

/**
 * Pending spinners accumulated across one React commit so their animation
 * reads (`getAnimations`) finish before any `startTime = 0` write dirties
 * style, preventing O(N) synchronous style/layout flushes when many rows mount.
 */
const pendingSpinners = new Set<SVGSVGElement>()

function flushPendingSpinners(): void {
  if (pendingSpinners.size === 0) return
  const animations: Animation[] = []
  for (const element of pendingSpinners) {
    const spinner = element as { getAnimations?: SVGSVGElement['getAnimations'] }
    const found = spinner.getAnimations?.({ subtree: true })
    if (found !== undefined) {
      for (const animation of found) animations.push(animation)
    }
  }
  pendingSpinners.clear()
  for (const animation of animations) animation.startTime = 0
}

/**
 * Set every CSS animation in the loader's subtree to start at document time zero.
 * @param element - the mounted loader.
 */
function pinSpinner(element: SVGSVGElement): void {
  // jsdom (the unit lane) implements no Web Animations despite lib.dom's
  // non-optional typing; the optional call leaves that lane unsynced.
  const spinner = element as { getAnimations?: SVGSVGElement['getAnimations'] }
  for (const animation of spinner.getAnimations?.({ subtree: true }) ?? []) animation.startTime = 0
}

/**
 * Ongoing spinner SVG whose mount-time phase pinning is batched across all
 * sibling spinners committed in the same React pass.
 */
function OngoingSpinner({ size, className }: { size: number; className?: string | undefined }) {
  const elementRef = useRef<SVGSVGElement | null>(null)
  const attachRef = useCallback((element: SVGSVGElement | null) => {
    elementRef.current = element
    if (element !== null) pendingSpinners.add(element)
  }, [])
  useEffect(() => {
    flushPendingSpinners()
    const element = elementRef.current
    if (element === null) return
    const onAnimationStart = (): void => { pinSpinner(element) }
    element.addEventListener('animationstart', onAnimationStart)
    return () => {
      pendingSpinners.delete(element)
      element.removeEventListener('animationstart', onAnimationStart)
    }
  }, [])
  return (
    <svg
      ref={attachRef}
      className={clsx(css.spinner, className)}
      data-state="ongoing"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <g className={css.spinnerMotion}>
        <circle className={css.spinnerTrack} cx="12" cy="12" r="9.5" />
        <circle className={css.spinnerArc} cx="12" cy="12" r="9.5" />
      </g>
    </svg>
  )
}

/**
 * Render a state dot.
 * @param props.state - which of `done`, `warning`, `ongoing`, `error`, or `idle` to show.
 * @param props.size - outer diameter in px; defaults to 14 for ongoing and 10 for solid states.
 * @param props.className - extra class for layout placement.
 * @param props.appearance - compact dot by default; step uses a filled check or hollow pending circle.
 * @returns the dot element (aria-hidden; pair with text for accessibility).
 */
export function StateDot({ state, size, className, appearance = 'dot' }: {
  state: StateDotState
  size?: number | undefined
  className?: string | undefined
  appearance?: 'dot' | 'step'
}) {
  const edge = size ?? (state === 'ongoing' ? 14 : 10)
  if (state === 'ongoing') {
    return <OngoingSpinner size={edge} className={className} />
  }
  return (
    <span
      className={clsx(appearance === 'step' ? css.step : css.dot, className)}
      data-state={state}
      style={{ width: edge, height: edge }}
      aria-hidden="true"
    >{appearance === 'step' && state === 'done' && <IconCheckOutlineRegular size={edge - 2} />}</span>
  )
}
