import { startTransition, useCallback, useEffect, useState } from 'react'
import type { RefObject } from 'react'
import { supportsHighlighting } from './highlight.ts'

const noop = (): void => {}
const SCROLL_QUIET_MS = 220
const MAX_ACTIVATIONS_PER_FRAME = 1

/**
 * One document-wide observer; activated elements leave it permanently.
 * When the user is actively scrolling, intersecting code surfaces queue up
 * and drain one block per idle/animation frame after scrolling settles so
 * synchronous TextMate/Shiki tokenization never spikes a scroll frame.
 */
class HighlightViewport {
  private observer: IntersectionObserver | undefined
  private readonly activators = new Map<Element, () => void>()
  private readonly pendingQueue: (() => void)[] = []
  private lastScrollAt = 0
  private scrollListening = false
  private drainTimer: ReturnType<typeof setTimeout> | null = null
  private drainFrame: number | null = null
  private drainIdle: number | null = null

  private readonly onScroll = (): void => {
    this.lastScrollAt = performance.now()
    if (this.pendingQueue.length > 0) this.scheduleDrain()
  }

  private ensureScrollListener(): void {
    if (this.scrollListening || typeof window === 'undefined') return
    this.scrollListening = true
    window.addEventListener('wheel', this.onScroll, { passive: true, capture: true })
    window.addEventListener('scroll', this.onScroll, { passive: true, capture: true })
  }

  private cancelDrainHandles(): void {
    if (this.drainTimer !== null) {
      clearTimeout(this.drainTimer)
      this.drainTimer = null
    }
    if (this.drainFrame !== null) {
      cancelAnimationFrame(this.drainFrame)
      this.drainFrame = null
    }
    if (this.drainIdle !== null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(this.drainIdle)
      this.drainIdle = null
    }
  }

  private scheduleDrain(): void {
    this.cancelDrainHandles()
    const elapsed = performance.now() - this.lastScrollAt
    const wait = Math.max(0, SCROLL_QUIET_MS - elapsed)
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null
      this.scheduleNextBatch()
    }, wait)
  }

  private scheduleNextBatch(): void {
    if (this.pendingQueue.length === 0) return
    if (typeof requestIdleCallback === 'function') {
      this.drainIdle = requestIdleCallback(() => {
        this.drainIdle = null
        this.drainStep()
      }, { timeout: 250 })
    } else if (typeof requestAnimationFrame === 'function') {
      this.drainFrame = requestAnimationFrame(() => {
        this.drainFrame = null
        this.drainStep()
      })
    } else {
      this.drainStep()
    }
  }

  private drainStep(): void {
    if (this.pendingQueue.length === 0) return
    if (performance.now() - this.lastScrollAt < SCROLL_QUIET_MS) {
      this.scheduleDrain()
      return
    }
    const batch = this.pendingQueue.splice(0, MAX_ACTIVATIONS_PER_FRAME)
    startTransition(() => {
      for (const activate of batch) activate()
    })
    if (this.pendingQueue.length > 0) this.scheduleNextBatch()
  }

  observe(element: Element, activate: () => void): () => void {
    if (typeof IntersectionObserver === 'undefined') {
      activate()
      return noop
    }
    this.ensureScrollListener()
    this.observer ??= new IntersectionObserver((entries) => {
      const scrolling = this.lastScrollAt > 0 && performance.now() - this.lastScrollAt < SCROLL_QUIET_MS
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const current = this.activators.get(entry.target)
        /* v8 ignore next -- the observer reports only elements still registered with it. */
        if (current === undefined) continue
        this.activators.delete(entry.target)
        this.observer?.unobserve(entry.target)
        if (scrolling) {
          this.pendingQueue.push(current)
          this.scheduleDrain()
        } else {
          current()
        }
      }
      this.releaseEmptyObserver()
    }, { rootMargin: '400px 0px' })
    this.activators.set(element, activate)
    this.observer.observe(element)
    return () => {
      this.activators.delete(element)
      const queuedAt = this.pendingQueue.indexOf(activate)
      if (queuedAt >= 0) this.pendingQueue.splice(queuedAt, 1)
      this.observer?.unobserve(element)
      this.releaseEmptyObserver()
    }
  }

  private releaseEmptyObserver(): void {
    if (this.activators.size > 0) return
    this.observer?.disconnect()
    this.observer = undefined
    if (this.pendingQueue.length === 0 && this.scrollListening && typeof window !== 'undefined') {
      window.removeEventListener('wheel', this.onScroll, true)
      window.removeEventListener('scroll', this.onScroll, true)
      this.scrollListening = false
      this.cancelDrainHandles()
    }
  }
}

const highlightViewport = new HighlightViewport()

/**
 * Activate one supported code surface when it first intersects the viewport.
 * Activation lasts for the component lifetime; browsers without
 * IntersectionObserver activate immediately.
 * @param target - Code surface whose plain rendering reserves its geometry.
 * @param lang - Optional language hint.
 * @returns Whether this component may build highlighted output.
 */
export function useViewportHighlighting(
  target: RefObject<Element | null>,
  lang: string | undefined,
): boolean {
  const supported = supportsHighlighting(lang)
  const [activated, setActivated] = useState(false)
  const activate = useCallback(() => { setActivated(true) }, [])

  useEffect(() => {
    if (activated || !supported) return
    const element = target.current
    /* v8 ignore next -- React attaches the host ref before running effects. */
    if (element === null) return
    return highlightViewport.observe(element, activate)
  }, [activate, activated, supported, target])

  return activated && supported
}
