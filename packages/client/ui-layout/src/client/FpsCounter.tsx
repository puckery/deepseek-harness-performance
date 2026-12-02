/**
 * Lightweight bottom-right FPS and peak frame-time indicator.
 * Writes directly to its contained DOM node every 250ms without React re-renders,
 * pauses while the document is hidden, and stays unmounted in headless/jsdom tests.
 */
import { memo, useEffect, useRef } from 'react'
import { FPS_IDLE_LABEL, formatFpsReading } from './locales.ts'
import css from './FpsCounter.module.css'

const SAMPLE_WINDOW_MS = 250

type FpsTier = 'good' | 'warn' | 'low'

function classifyTier(fps: number, peakMs: number): FpsTier {
  if (fps < 30 || peakMs >= 50) return 'low'
  if (fps < 55 || peakMs >= 25) return 'warn'
  return 'good'
}

/** Fixed bottom-right frame rate badge. */
export const FpsCounter = memo(function FpsCounter() {
  const active = typeof document !== 'undefined'
    && typeof requestAnimationFrame === 'function'
    && document.documentElement.clientHeight > 0
  const rootRef = useRef<HTMLDivElement | null>(null)
  const labelRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    if (!active) return
    const root = rootRef.current
    const label = labelRef.current
    if (root === null || label === null) return

    let rafId: number | null = null
    let windowStart = 0
    let lastTime = 0
    let frames = 0
    let maxDelta = 0
    let prevText = ''
    let prevTier: FpsTier | '' = ''

    const reset = (): void => {
      windowStart = 0
      lastTime = 0
      frames = 0
      maxDelta = 0
    }

    const tick = (now: number): void => {
      rafId = null
      if (document.hidden) return
      if (windowStart === 0) {
        windowStart = now
        lastTime = now
      } else {
        const dt = now - lastTime
        if (dt > maxDelta) maxDelta = dt
        lastTime = now
        frames++
        const elapsed = now - windowStart
        if (elapsed >= SAMPLE_WINDOW_MS) {
          const fps = Math.round((frames * 1000) / elapsed)
          const text = formatFpsReading(fps, maxDelta)
          const tier = classifyTier(fps, maxDelta)
          if (text !== prevText) {
            label.textContent = text
            prevText = text
          }
          if (tier !== prevTier) {
            root.dataset.fpsTier = tier
            prevTier = tier
          }
          windowStart = now
          frames = 0
          maxDelta = 0
        }
      }
      rafId = requestAnimationFrame(tick)
    }

    const start = (): void => {
      if (rafId !== null || document.hidden) return
      reset()
      rafId = requestAnimationFrame(tick)
    }

    const stop = (): void => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
    }

    const onVisibility = (): void => {
      if (document.hidden) stop()
      else start()
    }

    document.addEventListener('visibilitychange', onVisibility)
    start()
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [active])

  if (!active) return null
  return (
    <div ref={rootRef} className={css.badge} data-fps-counter="" data-fps-tier="good" aria-hidden="true">
      <span className={css.dot} />
      <span ref={labelRef} className={css.label}>{FPS_IDLE_LABEL}</span>
    </div>
  )
})
