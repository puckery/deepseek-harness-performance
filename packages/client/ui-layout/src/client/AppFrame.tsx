/**
 * Three-column shell frame, registered into the built-in 'root' slot (the web
 * shell renders only 'root'). Owns the grid tracks (sidebar | center |
 * rightbar), the drag handles (pointer capture + rAF throttle), the column
 * solve (columns.ts), and the child-slot render decisions: the sidebar slot
 * receives live parameters from that solve. The root-scoped main slot selects
 * the Conversation or a global panel. Each column occupant owns its Session
 * binding and reports the geometry it needs.
 *
 * The right column is a track, not a box: its occupant draws its panel anchored
 * to the frame's right edge at the resolved normal width, and the
 * track only decides whether the centre makes room for it. The occupant reports
 * shown/track/fullscreen through `ctx.layout`; fullscreen keeps the reported
 * track but hides the outer resize handle. Everything arrives through the framework
 * shares — zero cordis or framework imports, zero self-made hooks.
 */
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { CENTER_MIN, clampWidth, computeColumns, RIGHTBAR_DEFAULT_RATIO, RIGHTBAR_MAX_RATIO, RIGHTBAR_MIN, SIDEBAR_AUTO_COLLAPSE, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_DRAWER_BREAKPOINT, SIDEBAR_MAX, SIDEBAR_MIN } from './columns.ts'
import { DocumentTitle } from './DocumentTitle.tsx'
import { FpsCounter } from './FpsCounter.tsx'
import type { createLayoutStore } from './stores.ts'
import css from './AppFrame.module.css'

/** Browser posture supplied by the root registration. */
export interface AppFrameInjected {
  hooks: { foldedLandscape: HostObservable<boolean> }
}

/** Full composed props: runtime, child slots, store, locale, and injected posture. */
export type AppFrameProps =
  & PropsRuntime<'root'>
  & PropsRenderSlots<'sidebar' | 'main' | 'rightbar' | 'shell.bottom' | 'shell.overlay' | 'shell.leading'>
  & PropsStore<ReturnType<typeof createLayoutStore>>
  & PropsLocale<'common'>
  & InjectFace<AppFrameInjected>

/**
 * Inert attribute props. React 18 forwards `inert` only as a string, and React 19 treats an empty
 * string as false; a non-empty string sets the attribute under both. Typed `object` because React 18's
 * DOM types omit `inert` and React 19's declare it boolean.
 */
function inertProps(inert: boolean): object {
  return inert ? { inert: 'inert' } : {}
}

/** Center column grid item (session-body building block). */
function CenterColumn(props: { children?: ReactNode; inert: boolean }) {
  return <div className={css.centerCol} {...inertProps(props.inert)}>{props.children}</div>
}

/** Subscribe to the main key without subscribing the column frame to each panel id. */
function MainPanel({ usePanelInfo, renderSlot }: Pick<PropsRuntime<'root'>, 'usePanelInfo'> & PropsRenderSlots<'main'>) {
  const panelId = usePanelInfo(info => info.activePanelId)
  return <div className={css.mainPanel} data-global-panel={panelId !== null || undefined}>
    {renderSlot('main', {}, { entryKey: panelId ?? 'conversation' })}
  </div>
}

/**
 * Right column grid item. Zero-width unless the occupant asked for a track; the
 * occupant's panel is positioned against the column's right edge, which never
 * moves, so it can hang over the centre when there is no track.
 */
function RightbarColumn(props: {
  children?: ReactNode
  inert: boolean
  colRef: React.RefObject<HTMLDivElement | null>
  windowsSidebarWidth: number | undefined
}) {
  return (
    <div
      ref={props.colRef}
      className={css.rightbarCol}
      data-rightbar-col
      style={props.windowsSidebarWidth !== undefined
        ? { '--dsh-windows-sidebar-width': `${props.windowsSidebarWidth}px` } as React.CSSProperties
        : undefined}
      {...inertProps(props.inert)}
    >
      {props.children}
    </div>
  )
}

/**
 * One drag handle: pointer capture, rAF-throttled dx reports against the drag-start origin.
 * `side` keys the hover-reveal CSS to the owning column.
 */
function DragHandle(props: {
  side: 'sidebar' | 'rightbar'
  left: number
  onStart: () => void
  onDrag: (dx: number, element: HTMLDivElement) => void
  onCommit?: (dx: number) => void
  onEnd: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const origin = useRef(0)
  const latest = useRef(0)
  const frame = useRef<number | null>(null)
  const capture = useRef<{ element: HTMLDivElement; id: number } | null>(null)
  const callbacks = useRef({ onStart: props.onStart, onDrag: props.onDrag, onCommit: props.onCommit, onEnd: props.onEnd })
  callbacks.current = { onStart: props.onStart, onDrag: props.onDrag, onCommit: props.onCommit, onEnd: props.onEnd }

  const endDrag = useCallback(() => {
    const active = capture.current
    if (active === null) return
    capture.current = null
    if (frame.current !== null) { cancelAnimationFrame(frame.current); frame.current = null }
    if (active.element.hasPointerCapture(active.id)) active.element.releasePointerCapture(active.id)
    active.element.style.transform = ''
    setDragging(false)
    callbacks.current.onEnd()
  }, [])
  useEffect(() => endDrag, [endDrag])

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || capture.current !== null) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    capture.current = { element: e.currentTarget, id: e.pointerId }
    origin.current = e.clientX
    latest.current = e.clientX
    callbacks.current.onStart()
    setDragging(true)
  }, [])
  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    latest.current = e.clientX
    frame.current ??= requestAnimationFrame(() => {
      frame.current = null
      const active = capture.current
      if (active !== null) callbacks.current.onDrag(latest.current - origin.current, active.element)
    })
  }, [])
  const onPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id !== e.pointerId) return
    const dx = e.clientX - origin.current
    if (callbacks.current.onCommit !== undefined) callbacks.current.onCommit(dx)
    else callbacks.current.onDrag(dx, e.currentTarget)
    endDrag()
  }, [endDrag])
  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (capture.current?.id === e.pointerId) endDrag()
  }, [endDrag])

  return (
    <div
      className={css.handle}
      style={{ left: props.left }}
      data-side={props.side}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
    />
  )
}

/** The three-column frame (see module doc). */
export function AppFrame({
  useStore,
  useSessions,
  usePanelInfo,
  useFoldedLandscape,
  actions,
  renderSlot,
  t,
}: AppFrameProps) {
  const layoutInfo = useStore(state => state.layoutInfo)
  const frameRef = useRef<HTMLDivElement | null>(null)
  const sidebarColRef = useRef<HTMLDivElement | null>(null)
  const rightbarColRef = useRef<HTMLDivElement | null>(null)
  const viewport = layoutInfo.viewportWidth
  const foldedLandscape = useFoldedLandscape(matches => matches)
  const rightbarShownRef = useRef(layoutInfo.rightbarShown)
  rightbarShownRef.current = layoutInfo.rightbarShown

  // Track the frame's own box (not the window): rAF-throttled ResizeObserver.
  // During continuous OS window resizes (when no layout breakpoint flips and
  // the rightbar is closed), CSS Grid sizes the center column natively while
  // React store commits coalesce to settle, avoiding per-pixel React rerenders.
  useLayoutEffect(() => {
    const el = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (el === null) return
    let raf: number | null = null
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    let disposed = false
    let pendingWidth: number | null = null
    let lastWidth = 0
    let lastTickAt = 0
    let rapidCount = 0
    const breakpointBand = (w: number): number => (w < 700 ? 0 : w < SIDEBAR_DRAWER_BREAKPOINT ? 1 : w < SIDEBAR_AUTO_COLLAPSE ? 2 : 3)
    const commit = (width: number, transition: boolean) => {
      if (width <= 0 || width === lastWidth) return
      lastWidth = width
      if (transition) startTransition(() => { actions.setViewportWidth(width) })
      else actions.setViewportWidth(width)
    }
    const measure = () => {
      const width = pendingWidth !== null && pendingWidth > 0 ? pendingWidth : el.getBoundingClientRect().width
      pendingWidth = null
      commit(width, false)
    }
    measure()
    const observer = new ResizeObserver((entries) => {
      if (disposed) return
      const observed = entries[0]?.borderBoxSize[0]?.inlineSize
      const width = observed !== undefined && observed > 0 ? observed : el.getBoundingClientRect().width
      if (width <= 0 || width === lastWidth) return
      const now = performance.now()
      rapidCount = lastTickAt > 0 && now - lastTickAt <= 160 ? rapidCount + 1 : 0
      lastTickAt = now
      const bandChanged = breakpointBand(width) !== breakpointBand(lastWidth)
      if (rapidCount >= 2 && !bandChanged && !rightbarShownRef.current) {
        el.toggleAttribute('data-window-resizing', true)
        if (settleTimer !== null) clearTimeout(settleTimer)
        settleTimer = setTimeout(() => {
          settleTimer = null
          rapidCount = 0
          if (disposed) return
          el.toggleAttribute('data-window-resizing', false)
          commit(width, true)
        }, 120)
        return
      }
      if (settleTimer !== null) { clearTimeout(settleTimer); settleTimer = null; el.toggleAttribute('data-window-resizing', false) }
      pendingWidth = width
      raf ??= requestAnimationFrame(() => {
        raf = null
        measure()
      })
    })
    observer.observe(el)
    return () => {
      disposed = true
      observer.disconnect()
      if (raf !== null) cancelAnimationFrame(raf)
      if (settleTimer !== null) clearTimeout(settleTimer)
      el.toggleAttribute('data-window-resizing', false)
    }
  }, [actions])

  const narrow = viewport < SIDEBAR_AUTO_COLLAPSE
  const windowsTitlebar = document.documentElement.hasAttribute('data-windows-titlebar')
  const drawer = viewport < SIDEBAR_DRAWER_BREAKPOINT && !windowsTitlebar
  const centeredSidebar = foldedLandscape && viewport >= SIDEBAR_DRAWER_BREAKPOINT
  const sidebarCollapsed = narrow ? !layoutInfo.narrowExpanded : layoutInfo.sidebar === 0
  const drawerOpen = drawer && !sidebarCollapsed
  // Entering drawer mode from a collapsed rail hides the backing immediately.
  const [sidebarTransition, setSidebarTransition] = useState({ drawer, collapsed: sidebarCollapsed, instant: true })
  if (sidebarTransition.drawer !== drawer || sidebarTransition.collapsed !== sidebarCollapsed) {
    setSidebarTransition({ drawer, collapsed: sidebarCollapsed, instant: drawer && sidebarCollapsed && sidebarTransition.collapsed })
  }
  const sidebarPreference = sidebarCollapsed
    ? 0
    : layoutInfo.sidebar === 0 ? SIDEBAR_DEFAULT : layoutInfo.sidebar
  const rightbarPreference = layoutInfo.rightbar ?? viewport * RIGHTBAR_DEFAULT_RATIO
  // Desktop reopen controls occupy the frame's shell.leading seat (macOS) or
  // the Windows caption row; neither platform keeps an icon rail.
  const darwin = document.documentElement.dataset.platform === 'darwin'
  const collapsedWidth = drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED
  // Opening on a narrow frame collapses the left sidebar. Eligibility must
  // include that space before the occupant's first shown report arrives.
  const normal = computeColumns(
    viewport, !layoutInfo.rightbarShown && narrow ? 0 : sidebarPreference, rightbarPreference, collapsedWidth, centeredSidebar,
  )
  const cols = computeColumns(
    viewport, drawer ? 0 : sidebarPreference, layoutInfo.rightbarTrack ? rightbarPreference : 0, collapsedWidth, centeredSidebar,
  )
  const colsRef = useRef(cols)
  colsRef.current = cols
  const rightbarWidth = useRef(normal.rightbar)
  rightbarWidth.current = normal.rightbar

  // The drag base is the rendered width captured at drag start (grabbing a
  // concession-clamped panel must not jump back to the stored preference);
  // it stays frozen for the whole gesture so dx deltas do not compound.
  const sidebarBase = useRef(0)
  const rightbarBase = useRef(0)
  // Track-level transitions pause for the whole gesture: eased tracks would
  // detach the column edge from the pointer (AppFrame.module.css).
  const [dragging, setDragging] = useState(false)
  // Track easing is scoped to discrete open/close and fold changes: data-animating
  // goes up when the sidebar presentation or the rightbar track flips and comes down
  // at transition end (timeout as the reduced-motion/covered-frame fallback).
  // Steady-state viewport updates stay instant (AppFrame.module.css), and so
  // does a toggle arriving together with a viewport change — that is the
  // responsive auto-collapse firing mid window-resize, where easing would
  // chase the live window edge. The counter restarts the settle window when a
  // re-toggle interrupts a running transition.
  const [animating, setAnimating] = useState(0)
  const [sidebarSlide, setSidebarSlide] = useState<'collapse' | 'expand' | null>(null)
  const trackToggle = `${sidebarCollapsed}:${layoutInfo.rightbarTrack}:${centeredSidebar}`
  const previousToggle = useRef(trackToggle)
  const previousToggleParts = useRef({
    sidebarCollapsed,
    rightbarTrack: layoutInfo.rightbarTrack,
    centeredSidebar,
    drawer,
  })
  const previousViewport = useRef(viewport)
  // Arm the transition before child layout effects measure the new column widths.
  const animateTracks = previousViewport.current === viewport && (animating > 0 || previousToggle.current !== trackToggle)
  const pureSidebarToggle = previousViewport.current === viewport
    && !drawer && !previousToggleParts.current.drawer
    && previousToggleParts.current.rightbarTrack === layoutInfo.rightbarTrack
    && previousToggleParts.current.centeredSidebar === centeredSidebar
    && previousToggleParts.current.sidebarCollapsed !== sidebarCollapsed
  const activeSidebarSlide: 'collapse' | 'expand' | null = pureSidebarToggle
    ? (sidebarCollapsed ? 'collapse' : 'expand')
    : (animateTracks ? sidebarSlide : null)
  useLayoutEffect(() => {
    const viewportChanged = previousViewport.current !== viewport
    previousViewport.current = viewport
    if (viewportChanged) {
      previousToggle.current = trackToggle
      previousToggleParts.current = {
        sidebarCollapsed,
        rightbarTrack: layoutInfo.rightbarTrack,
        centeredSidebar,
        drawer,
      }
      setAnimating(0)
      setSidebarSlide(null)
      return
    }
    if (previousToggle.current === trackToggle) return
    const nextSlide = !drawer && !previousToggleParts.current.drawer
      && previousToggleParts.current.rightbarTrack === layoutInfo.rightbarTrack
      && previousToggleParts.current.centeredSidebar === centeredSidebar
      && previousToggleParts.current.sidebarCollapsed !== sidebarCollapsed
      ? (sidebarCollapsed ? 'collapse' : 'expand')
      : null
    previousToggle.current = trackToggle
    previousToggleParts.current = {
      sidebarCollapsed,
      rightbarTrack: layoutInfo.rightbarTrack,
      centeredSidebar,
      drawer,
    }
    setSidebarSlide(nextSlide)
    setAnimating(token => token + 1)
  }, [trackToggle, viewport, sidebarCollapsed, layoutInfo.rightbarTrack, centeredSidebar, drawer])
  useEffect(() => {
    if (animating === 0) return
    const frame = frameRef.current
    /* v8 ignore next -- the ref is always attached by effect time: the frame div renders unconditionally. */
    if (frame === null) return
    const settle = () => {
      setAnimating(0)
      setSidebarSlide(null)
    }
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === frame && event.propertyName === 'grid-template-columns') settle()
    }
    frame.addEventListener('transitionend', onTransitionEnd)
    const timer = setTimeout(settle, sidebarSlide !== null ? 200 : 600)
    return () => {
      frame.removeEventListener('transitionend', onTransitionEnd)
      clearTimeout(timer)
    }
  }, [animating, sidebarSlide])
  const rightbarMaxRef = useRef(0)
  const rightbarDragContext = useRef({
    viewport: 0,
    sidebarPreference: 0,
    collapsedWidth: 0,
    centeredSidebar: false,
    drawer: false,
    rightbarTrack: false,
    rightbarFullscreen: false,
  })
  rightbarDragContext.current = {
    viewport,
    sidebarPreference,
    collapsedWidth,
    centeredSidebar,
    drawer,
    rightbarTrack: layoutInfo.rightbarTrack,
    rightbarFullscreen: layoutInfo.rightbarFullscreen,
  }
  const sidebarDraggingRef = useRef(false)
  const rightbarSidebarBase = useRef(0)
  const rightbarPanelRef = useRef<HTMLElement | null>(null)
  const scrollDragRef = useRef<{
    scroll: HTMLElement
    body: HTMLElement
    prevBodyOverflow: string
    prev: {
      position: string
      top: string
      left: string
      width: string
      height: string
      marginRight: string
      contain: string
      willChange: string
      transform: string
    }
  } | null>(null)
  const unlockScrollBody = useCallback(() => {
    const locked = scrollDragRef.current
    if (locked === null) return
    scrollDragRef.current = null
    const { scroll, body, prevBodyOverflow, prev } = locked
    scroll.style.position = prev.position
    scroll.style.top = prev.top
    scroll.style.left = prev.left
    scroll.style.width = prev.width
    scroll.style.height = prev.height
    scroll.style.marginRight = prev.marginRight
    scroll.style.contain = prev.contain
    scroll.style.willChange = prev.willChange
    scroll.style.transform = prev.transform
    body.style.overflow = prevBodyOverflow
  }, [])
  useEffect(() => unlockScrollBody, [unlockScrollBody])
  const lockScrollBody = useCallback(() => {
    unlockScrollBody()
    const scroll = frameRef.current?.querySelector<HTMLElement>('[data-conversation-scroll]') ?? null
    const body = scroll?.parentElement ?? null
    if (scroll === null || body === null) return
    const rect = scroll.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    scrollDragRef.current = {
      scroll,
      body,
      prevBodyOverflow: body.style.overflow,
      prev: {
        position: scroll.style.position,
        top: scroll.style.top,
        left: scroll.style.left,
        width: scroll.style.width,
        height: scroll.style.height,
        marginRight: scroll.style.marginRight,
        contain: scroll.style.contain,
        willChange: scroll.style.willChange,
        transform: scroll.style.transform,
      },
    }
    // Pin the scrollport at its exact pre-drag pixel box and move it on the GPU
    // compositor during sash drags so Blink never repaints/re-rasters the
    // 7000px+ scroll cull rect per pixel of pointer motion.
    body.style.overflow = 'hidden'
    scroll.style.position = 'absolute'
    scroll.style.top = '0px'
    scroll.style.left = '0px'
    scroll.style.width = `${rect.width}px`
    scroll.style.height = `${rect.height}px`
    scroll.style.marginRight = '0px'
    scroll.style.contain = 'strict'
    scroll.style.willChange = 'transform'
    scroll.style.transform = 'translate3d(0px, 0, 0)'
  }, [unlockScrollBody])
  const shiftScrollBody = useCallback((deltaSidebar: number, deltaRightbar: number) => {
    const locked = scrollDragRef.current
    if (locked === null) return
    locked.scroll.style.transform = `translate3d(${-(deltaSidebar + deltaRightbar) / 2}px, 0, 0)`
  }, [])
  const onDragEnd = useCallback(() => {
    unlockScrollBody()
    if (rightbarPanelRef.current !== null) {
      rightbarPanelRef.current.style.setProperty('--dsh-sidebar-right-panel-width', `${rightbarWidth.current}px`)
      rightbarPanelRef.current = null
    }
    if (sidebarDraggingRef.current) {
      sidebarDraggingRef.current = false
      if (windowsTitlebar && rightbarDragContext.current.rightbarFullscreen) {
        rightbarColRef.current?.style.setProperty('--dsh-windows-sidebar-width', `${colsRef.current.sidebar}px`)
      }
    }
    setDragging(false)
  }, [unlockScrollBody, windowsTitlebar])
  const onSidebarStart = useCallback(() => {
    sidebarBase.current = colsRef.current.sidebar
    sidebarDraggingRef.current = true
    lockScrollBody()
    setDragging(true)
  }, [lockScrollBody])
  const onSidebarDrag = useCallback((dx: number, handle: HTMLDivElement) => {
    const next = clampWidth(sidebarBase.current + dx, SIDEBAR_MIN, SIDEBAR_MAX)
    const delta = next - sidebarBase.current
    const frame = frameRef.current
    const rightbarActive = colsRef.current.rightbar > 0
    if (frame !== null) {
      const centerMin = rightbarActive ? CENTER_MIN : 0
      frame.style.gridTemplateColumns = `${next}px minmax(${centerMin}px, 1fr) minmax(0px, ${rightbarMaxRef.current}px)`
    }
    if (windowsTitlebar && rightbarDragContext.current.rightbarFullscreen) {
      rightbarColRef.current?.style.setProperty('--dsh-windows-sidebar-width', `${next}px`)
    }
    handle.style.transform = `translate3d(${delta}px, 0, 0)`
    const deltaRightbar = rightbarActive
      ? Math.max(0, Math.min(rightbarMaxRef.current, rightbarDragContext.current.viewport - next - CENTER_MIN)) - colsRef.current.rightbar
      : 0
    shiftScrollBody(delta, deltaRightbar)
  }, [windowsTitlebar, shiftScrollBody])
  const onSidebarCommit = useCallback((dx: number) => {
    sidebarDraggingRef.current = false
    const next = clampWidth(sidebarBase.current + dx, SIDEBAR_MIN, SIDEBAR_MAX)
    const frame = frameRef.current
    if (frame !== null) {
      const centerMin = colsRef.current.rightbar === 0 ? 0 : CENTER_MIN
      frame.style.gridTemplateColumns = `${next}px minmax(${centerMin}px, 1fr) minmax(0px, ${rightbarMaxRef.current}px)`
    }
    actions.setSidebar(sidebarBase.current + dx)
  }, [actions])
  const onRightbarStart = useCallback(() => {
    rightbarBase.current = rightbarWidth.current
    rightbarSidebarBase.current = colsRef.current.sidebar
    rightbarPanelRef.current = rightbarColRef.current?.querySelector<HTMLElement>('[data-sidebar-right-panel]') ?? null
    if (rightbarDragContext.current.rightbarTrack) lockScrollBody()
    setDragging(true)
  }, [lockScrollBody])
  const onRightbarDrag = useCallback((dx: number, handle: HTMLDivElement) => {
    const ctx = rightbarDragContext.current
    const pref = clampWidth(rightbarBase.current - dx, RIGHTBAR_MIN, ctx.viewport * RIGHTBAR_MAX_RATIO)
    const nextNormal = computeColumns(
      ctx.viewport, ctx.sidebarPreference, pref, ctx.collapsedWidth, ctx.centeredSidebar,
    )
    const nextWidth = nextNormal.rightbar
    const nextSidebar = ctx.drawer ? 0 : nextNormal.sidebar
    const frame = frameRef.current
    if (frame !== null) {
      const trackMax = ctx.rightbarTrack ? pref : 0
      const centerMin = ctx.rightbarTrack && nextWidth > 0 ? CENTER_MIN : 0
      frame.style.gridTemplateColumns = `${nextSidebar}px minmax(${centerMin}px, 1fr) minmax(0px, ${trackMax}px)`
    }
    if (windowsTitlebar && ctx.rightbarFullscreen) {
      rightbarColRef.current?.style.setProperty('--dsh-windows-sidebar-width', `${nextSidebar}px`)
    }
    rightbarPanelRef.current?.style.setProperty('--dsh-sidebar-right-panel-width', `${nextWidth}px`)
    handle.style.transform = `translate3d(${rightbarBase.current - nextWidth}px, 0, 0)`
    if (ctx.rightbarTrack) {
      shiftScrollBody(nextSidebar - rightbarSidebarBase.current, nextWidth - rightbarBase.current)
    }
  }, [windowsTitlebar, shiftScrollBody])
  const onRightbarCommit = useCallback((dx: number) => {
    const ctx = rightbarDragContext.current
    const pref = clampWidth(rightbarBase.current - dx, RIGHTBAR_MIN, ctx.viewport * RIGHTBAR_MAX_RATIO)
    const nextNormal = computeColumns(
      ctx.viewport, ctx.sidebarPreference, pref, ctx.collapsedWidth, ctx.centeredSidebar,
    )
    const nextWidth = nextNormal.rightbar
    const nextSidebar = ctx.drawer ? 0 : nextNormal.sidebar
    const frame = frameRef.current
    if (frame !== null) {
      const trackMax = ctx.rightbarTrack ? pref : 0
      const centerMin = ctx.rightbarTrack && nextWidth > 0 ? CENTER_MIN : 0
      frame.style.gridTemplateColumns = `${nextSidebar}px minmax(${centerMin}px, 1fr) minmax(0px, ${trackMax}px)`
    }
    rightbarPanelRef.current?.style.setProperty('--dsh-sidebar-right-panel-width', `${nextWidth}px`)
    rightbarPanelRef.current = null
    actions.setRightbar(rightbarBase.current - dx)
  }, [actions])
  const productTitle = process.env.DSH_CLIENT_TITLE ?? t('brand.localBuild')
  // The rendered template lets the grid solve the squeeze natively: the centre
  // declares its protected minimum and the right column bids up to the clamped
  // preference, so a window resize lands in the same layout pass as the frame
  // edge. The JS solve lags the viewport by a ResizeObserver + rAF frame; when
  // it priced the squeeze itself, the centre column absorbed each width change
  // whole and was corrected two frames later — visible jitter. cols keeps only
  // the discrete decisions (track present, collapse state) and the drag base.
  const rightbarMax = cols.rightbar === 0 ? 0 : clampWidth(rightbarPreference, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO)
  rightbarMaxRef.current = rightbarMax
  const sidebarWidth = drawer
    ? Math.min(layoutInfo.sidebar || SIDEBAR_DEFAULT, Math.max(0, viewport - 48))
    : cols.sidebar
  const sidebarAnimating = animateTracks && !dragging
  const sidebar = useMemo(() => renderSlot('sidebar', {
    collapsed: sidebarCollapsed,
    width: sidebarWidth,
    drawer,
    animating: sidebarAnimating,
  }), [renderSlot, sidebarCollapsed, sidebarWidth, drawer, sidebarAnimating])
  const main = useMemo(() => (
    <MainPanel usePanelInfo={usePanelInfo} renderSlot={renderSlot} />
  ), [usePanelInfo, renderSlot])
  const rightbar = useMemo(() => renderSlot('rightbar', {
    width: normal.rightbar, viewportWidth: viewport, canShow: normal.rightbar > 0,
  }), [renderSlot, normal.rightbar, viewport])
  const bottom = useMemo(() => renderSlot('shell.bottom', {}), [renderSlot])
  const overlays = useMemo(() => renderSlot('shell.overlay', {}), [renderSlot])
  // The leading seat serves drawers and fully hidden macOS sidebars.
  // Windows native captions keep their controls in the caption row instead.
  // AppFrame.module.css reserves clearance for the seat's rendered controls.
  const leading = useMemo(() => renderSlot('shell.leading', {}), [renderSlot])
  const leadingMounted = drawer || darwin && sidebarCollapsed

  return (
    <div
      ref={frameRef}
      className={css.frame}
      style={{
        gridTemplateColumns:
          `${cols.sidebar}px minmax(${cols.rightbar === 0 ? 0 : CENTER_MIN}px, 1fr) minmax(0px, ${rightbarMax}px)`,
      }}
      data-sidebar-collapsed={sidebarCollapsed || undefined}
      data-sidebar-drawer={drawer || undefined}
      data-sidebar-instant={drawer && sidebarCollapsed && sidebarTransition.instant || undefined}
      data-rightbar-collapsed={cols.rightbar === 0 || undefined}
      data-rightbar-fullscreen={layoutInfo.rightbarFullscreen || undefined}
      data-rightbar-instant={layoutInfo.rightbarInstant || undefined}
      data-dragging={dragging || undefined}
      data-animating={animateTracks || undefined}
      data-sidebar-slide={activeSidebarSlide ?? undefined}
    >
      <DocumentTitle
        productTitle={productTitle}
        useSessions={useSessions}
        usePanelInfo={usePanelInfo}
      />
      {drawer && <div className={css.drawerMask} data-sidebar-mask aria-hidden="true"
        onClick={drawerOpen ? () => { actions.toggleSidebar() } : undefined} />}
      <div ref={sidebarColRef} className={css.sidebarCol}
        data-sidebar-reveal={activeSidebarSlide === 'expand' || undefined}
        style={drawer ? { width: sidebarWidth } : undefined}
        {...inertProps(drawer && sidebarCollapsed)}>
        {sidebar}
      </div>
      <>
        <CenterColumn inert={drawerOpen}>{main}</CenterColumn>
        <RightbarColumn
          colRef={rightbarColRef}
          inert={drawerOpen}
          windowsSidebarWidth={windowsTitlebar ? cols.sidebar : undefined}
        >
          {rightbar}
        </RightbarColumn>
      </>
      <div className={css.bottomRow} data-shell-bottom {...inertProps(drawerOpen)}>
        {bottom}
      </div>
      <div className={css.overlayLayer} data-shell-overlay>
        {overlays}
      </div>
      <FpsCounter />
      {leadingMounted && (
        <div className={css.leadingSeat} data-shell-leading {...inertProps(drawerOpen)}>
          {leading}
        </div>
      )}
      {/* The collapsed rail is fixed-width: no resize handle while closed. */}
      {!drawer && !centeredSidebar && !sidebarCollapsed && (
        <DragHandle side="sidebar" left={cols.sidebar} onStart={onSidebarStart}
          onDrag={onSidebarDrag} onCommit={onSidebarCommit} onEnd={onDragEnd} />
      )}
      {layoutInfo.rightbarShown && !layoutInfo.rightbarFullscreen && normal.rightbar > 0 && (
        <DragHandle side="rightbar" left={viewport - normal.rightbar} onStart={onRightbarStart}
          onDrag={onRightbarDrag} onCommit={onRightbarCommit} onEnd={onDragEnd} />
      )}
    </div>
  )
}
