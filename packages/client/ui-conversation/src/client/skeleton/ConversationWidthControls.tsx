import { useCallback, useLayoutEffect, useRef } from 'react'
import type { ConversationWidthControlsProps } from '../contract/slots.ts'
import css from './ConversationRoot.module.css'

/** localStorage key for the dragged transcript width preference (px). */
const WIDTH_PREF_KEY = 'dsh.conversation.contentWidth'
/** Floor for a dragged content width; matches the layout center-column minimum. */
const CONTENT_MIN = 640
/** Horizontal room reserved for both handles and their safe edge zones. */
const CONTENT_EDGE_BUDGET = 176
const WHEEL_DELTA_LINE = 1
const WHEEL_DELTA_PAGE = 2
const FALLBACK_WHEEL_LINE_PX = 16

/** Read a valid persisted width preference, or null when absent or corrupt. */
function readWidthPreference(): number | null {
  const raw = localStorage.getItem(WIDTH_PREF_KEY)
  if (raw === null) return null
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : null
}

/** Resolve the width displayed for one measured Conversation column. */
function resolveContentWidth(columnWidth: number, preference: number | null): number {
  const max = Math.max(CONTENT_MIN, columnWidth - CONTENT_EDGE_BUDGET)
  if (preference !== null) return Math.min(Math.max(preference, CONTENT_MIN), max)
  return Math.max(680, Math.min(columnWidth * 0.64, 880))
}

/**
 * How much the content width changes per pixel the pointer travels outward.
 * The centered column grows about its center, so both edges move and the
 * width changes by twice the travel. While the body keeps an end reserve
 * free, the column's end edge stays where the reserve holds it and only its
 * start edge moves, by the pointer's travel.
 * @param body - the Conversation body that holds the handles and the scrollport.
 * @returns 1 while the scrollport pads its end for a reserve, otherwise 2.
 */
function widthPerPixel(body: HTMLElement, cachedScrollport?: HTMLElement | null): number {
  const scrollport = cachedScrollport ?? body.querySelector<HTMLElement>('[data-conversation-scroll]')
  /* v8 ignore next -- the Conversation body always contains its scroll element. */
  if (scrollport === null) return 2
  return Number.parseFloat(getComputedStyle(scrollport).paddingInlineEnd) > 0 ? 1 : 2
}

/** Convert a wheel event's vertical delta to scrollport pixels. */
function wheelDeltaY(event: React.WheelEvent, scrollport: HTMLElement): number {
  if (event.deltaMode === WHEEL_DELTA_LINE) {
    const lineHeight = Number.parseFloat(getComputedStyle(scrollport).lineHeight)
    return event.deltaY * (Number.isFinite(lineHeight) ? lineHeight : FALLBACK_WHEEL_LINE_PX)
  }
  if (event.deltaMode === WHEEL_DELTA_PAGE) return event.deltaY * scrollport.clientHeight
  return event.deltaY
}

/** One pointer-captured transcript width handle. */
function WidthHandle(props: {
  side: 'left' | 'right'
  onStart: () => number
  /** Content-width change per pixel of outward pointer travel, read as the drag advances. */
  scale: () => number
  onDrag: (width: number) => void
  onCommit: (width: number) => void
  onEnd: () => void
}) {
  const dragging = useRef(false)
  /** The width the drag has reached, before the layout's limits apply. */
  const width = useRef(0)
  const origin = useRef(0)
  const latest = useRef(0)
  /** Handle top cached at drag start so pointermove avoids forced layout reads. */
  const handleTop = useRef(0)
  /** Last pointer-y written to the handle glow property to avoid redundant style writes. */
  const lastPointerY = useRef<number | null>(null)
  /** Pointer X the width was last advanced to. */
  const applied = useRef(0)
  const frame = useRef<number | null>(null)
  const callbacks = useRef(props)
  callbacks.current = props

  const outwardWidth = () => {
    const dx = latest.current - applied.current
    applied.current = latest.current
    const outward = callbacks.current.side === 'right' ? dx : -dx
    width.current += outward * callbacks.current.scale()
    return width.current
  }
  const cancelFrame = () => {
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null }
  }
  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    const target = event.currentTarget
    target.setPointerCapture(event.pointerId)
    origin.current = event.clientX
    latest.current = event.clientX
    applied.current = event.clientX
    handleTop.current = target.getBoundingClientRect().top
    lastPointerY.current = null
    width.current = callbacks.current.onStart()
    dragging.current = true
    target.toggleAttribute('data-dragging', true)
  }, [])
  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    const target = event.currentTarget
    if (!target.hasPointerCapture(event.pointerId)) return
    const pointerY = event.clientY - handleTop.current
    if (pointerY !== lastPointerY.current) {
      lastPointerY.current = pointerY
      target.style.setProperty('--dsh-width-handle-pointer-y', `${pointerY}px`)
    }
    latest.current = event.clientX
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      callbacks.current.onDrag(outwardWidth())
    })
  }, [])
  const onPointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    dragging.current = false
    event.currentTarget.toggleAttribute('data-dragging', false)
    event.currentTarget.releasePointerCapture(event.pointerId)
    cancelFrame()
    latest.current = event.clientX
    // A press-only gesture must not overwrite a wider preference with its window-clamped display value.
    if (latest.current !== origin.current) callbacks.current.onCommit(outwardWidth())
    callbacks.current.onEnd()
  }, [])
  const onPointerCancel = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return
    dragging.current = false
    event.currentTarget.toggleAttribute('data-dragging', false)
    // Cancellation abandons persistence and restores the saved width through onEnd.
    cancelFrame()
    callbacks.current.onEnd()
  }, [])
  const onWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const body = event.currentTarget.closest('[data-conversation-content]')
    /* v8 ignore next -- a width handle renders only inside the Conversation body. */
    if (body === null) return
    const scrollport = body.querySelector<HTMLElement>('[data-conversation-scroll]')
    /* v8 ignore next -- the Conversation body always contains its scroll element. */
    if (scrollport === null) return
    if (event.ctrlKey || event.deltaY === 0) return
    scrollport.scrollBy({ top: wheelDeltaY(event, scrollport) })
  }, [])

  return (
    <div
      className={css.widthHandle}
      data-side={props.side}
      data-width-handle={props.side}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onWheel={onWheel}
    />
  )
}

/**
 * Install the main Conversation width axis and render its drag handles.
 * @param props - Mounted Conversation body and current presentation phase.
 * @returns two active-phase width handles, or no controls outside the active phase.
 */
export function ConversationWidthControls({ container, phase }: ConversationWidthControlsProps) {
  const published = useRef<{ column: number | null; userWidth: number | null }>({ column: null, userWidth: null })
  const publishWidths = useCallback((container: HTMLDivElement, column: number): void => {
    // The axis registers these inputs without inheritance, so they belong on the body that derives from them.
    if (published.current.column !== column) {
      published.current.column = column
      container.style.setProperty('--dsh-conversation-column-width', `${column}px`)
    }
    const preference = readWidthPreference()
    const nextUserWidth = preference === null ? null : resolveContentWidth(column, preference)
    if (published.current.userWidth !== nextUserWidth) {
      published.current.userWidth = nextUserWidth
      if (nextUserWidth === null) container.style.removeProperty('--dsh-chat-user-width')
      else container.style.setProperty('--dsh-chat-user-width', `${nextUserWidth}px`)
    }
  }, [])

  useLayoutEffect(() => {
    if (container === null) return
    published.current = { column: null, userWidth: null }
    const interactiveSelector = '[data-dragging], [data-window-resizing], [data-sidebar-slide], [data-rightbar-slide]'
    let lastResizeAt = 0
    let rapidCount = 0
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    let settleFrame: number | null = null
    let pendingColumn: number | null = null
    const cancelSettle = (): void => {
      if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null }
      if (settleFrame !== null) { cancelAnimationFrame(settleFrame); settleFrame = null }
    }
    const flushPending = (): void => {
      cancelSettle()
      if (pendingColumn === null) return
      if (container.closest(interactiveSelector) !== null) {
        settleTimer = setTimeout(flushPending, 50)
        return
      }
      const finalColumn = pendingColumn
      pendingColumn = null
      rapidCount = 0
      settleFrame = requestAnimationFrame(() => {
        settleFrame = null
        publishWidths(container, finalColumn)
      })
    }
    const observer = new ResizeObserver((entries) => {
      let nextColumn: number | null = null
      for (const entry of entries) {
        for (const size of entry.borderBoxSize) nextColumn = Math.round(size.inlineSize)
      }
      if (nextColumn === null || nextColumn === published.current.column) return
      const now = performance.now()
      rapidCount = lastResizeAt > 0 && now - lastResizeAt <= 160 ? rapidCount + 1 : 0
      lastResizeAt = now
      const interactiveResize = container.closest(interactiveSelector) !== null
      // During continuous OS window/sidebar resize bursts, hold the inherited
      // --dsh-chat-content-width steady so every pixel does not restyle and
      // reflow the transcript; .column's width:100% still shrinks naturally
      // and the exact adaptive width commits once the gesture settles.
      if (interactiveResize || rapidCount >= 2) {
        pendingColumn = nextColumn
        cancelSettle()
        settleTimer = setTimeout(flushPending, 50)
        return
      }
      pendingColumn = null
      cancelSettle()
      publishWidths(container, nextColumn)
    })
    const onPointerRelease = (): void => {
      if (pendingColumn !== null) requestAnimationFrame(flushPending)
    }
    window.addEventListener('pointerup', onPointerRelease, { passive: true, capture: true })
    window.addEventListener('pointercancel', onPointerRelease, { passive: true, capture: true })
    observer.observe(container, { box: 'border-box' })
    publishWidths(container, container.offsetWidth)
    return () => {
      observer.disconnect()
      window.removeEventListener('pointerup', onPointerRelease, true)
      window.removeEventListener('pointercancel', onPointerRelease, true)
      cancelSettle()
    }
  }, [container, publishWidths])

  const dragColumnWidth = useRef(0)
  const dragScrollport = useRef<HTMLElement | null>(null)
  const dragHasEndReserve = useRef(false)
  const onStart = useCallback((): number => {
    if (container === null) return 680
    dragColumnWidth.current = container.offsetWidth
    dragScrollport.current = container.querySelector<HTMLElement>('[data-conversation-scroll]')
    const reserve = Number.parseFloat(getComputedStyle(container).getPropertyValue('--dsh-chat-end-reserve'))
    dragHasEndReserve.current = Number.isFinite(reserve) && reserve > 0
      || (dragScrollport.current !== null
        && Number.parseFloat(getComputedStyle(dragScrollport.current).paddingInlineEnd) > 0)
    container.toggleAttribute('data-width-dragging', true)
    return resolveContentWidth(dragColumnWidth.current, readWidthPreference())
  }, [container])
  const onDrag = useCallback((width: number): void => {
    if (container === null) return
    const columnWidth = dragColumnWidth.current > 0 ? dragColumnWidth.current : container.offsetWidth
    const next = resolveContentWidth(columnWidth, width)
    if (published.current.userWidth === next) return
    published.current.userWidth = next
    container.style.setProperty('--dsh-chat-user-width', `${next}px`)
  }, [container])
  const onCommit = useCallback((width: number): void => {
    if (container === null) return
    const columnWidth = dragColumnWidth.current > 0 ? dragColumnWidth.current : container.offsetWidth
    localStorage.setItem(WIDTH_PREF_KEY, `${resolveContentWidth(columnWidth, width)}`)
  }, [container])
  const onEnd = useCallback((): void => {
    dragColumnWidth.current = 0
    dragScrollport.current = null
    dragHasEndReserve.current = false
    if (container !== null) {
      container.toggleAttribute('data-width-dragging', false)
      publishWidths(container, container.offsetWidth)
    }
  }, [container, publishWidths])
  const scale = useCallback((): number => {
    if (container === null || !dragHasEndReserve.current) return 2
    return widthPerPixel(container, dragScrollport.current)
  }, [container])

  if (container === null || phase !== 'active') return null
  return (['left', 'right'] as const).map(side => (
    <WidthHandle
      key={side}
      side={side}
      onStart={onStart}
      scale={scale}
      onDrag={onDrag}
      onCommit={onCommit}
      onEnd={onEnd}
    />
  ))
}
