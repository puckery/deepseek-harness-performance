/** Ordered Chat rows, local echoes, and running status share the flow slot's parent. */
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { measureElement as defaultMeasureElement, observeElementOffset, observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import type { PendingSubmission } from '@deepseek-ai/dsh-api-session-controller/client'
import type { RenderEntry } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { ChatFlowSlotProps } from '../contract/slots.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatNodeStore } from '../contract/snapshot.ts'
import { ChatNodeSeat } from './ChatNodeSeat.tsx'
import { ChatGroupSeat } from './ChatGroupSeat.tsx'
import { PendingSteeringBubble, PendingSubmissionBubble } from './MessageItem.tsx'
import { chatRenderKey } from './render-entry.ts'
import { RunningStatus } from './RunningStatus.tsx'
import { ChatFlowViewportContext } from './use-chat-flow-window.ts'
import css from './ChatView.module.css'

/** Virtualize top-level historical entries once a transcript exceeds this many rows. */
const VIRTUAL_FLOW_THRESHOLD = 24
/** Keep the latest rows mounted directly so streaming, folds, and tail CSS rules stay exact. */
const TAIL_PIN_COUNT = 4
/** Overscan rows above and below the scrollport (~1.5 viewports of smooth buffer). */
const VIRTUAL_FLOW_OVERSCAN = 6
const INITIAL_VIRTUAL_RECT = { width: 760, height: 700 } as const
const INTERACTIVE_RESIZE_SELECTOR = '[data-dragging], [data-width-dragging], [data-window-resizing], [data-sidebar-slide], [data-rightbar-slide]'

/** A local submission echo, or a Host-pending steering item without a local submission. */
type PendingInput = ChatFlowSlotProps['pendingInputs'][number]

/** Whether the echo is a local submission rather than a Host-pending steering item. */
function isLocalSubmission(item: PendingInput): item is PendingSubmission {
  return 'requestId' in item
}

/** Whether the echo is a local submission that opens a new Turn. */
function isTranscriptEcho(item: PendingInput): boolean {
  return isLocalSubmission(item) && item.placement === 'transcript'
}

function estimateEntryHeight(entry: RenderEntry, nodeStore: ChatNodeStore): number {
  if (entry.kind === 'group') return 32
  const node = nodeStore.get(entry.key) as ChatNode | undefined
  if (node === undefined) return 48
  switch (node.kind) {
    case 'turn-process':
      return 28
    case 'turn-tail':
      return 44
    case 'user':
    case 'steering':
      return 76
    case 'assistant-step':
      return 180
    default:
      return 48
  }
}

function entryAnchorKey(entry: RenderEntry): string {
  if (entry.kind === 'group') return `group:${entry.key}`
  return entry.groupPart === undefined || entry.groupPart === 'response'
    ? entry.key
    : JSON.stringify([entry.key, entry.groupPart])
}

function entryTurn(entry: RenderEntry, nodeStore: ChatNodeStore): number | undefined {
  if (entry.kind !== 'node') return undefined
  const node = nodeStore.get(entry.key) as ChatNode | undefined
  const location = node?.location
  return location?.kind === 'turn' || location?.kind === 'step' ? location.turn.turn : undefined
}

/** Render the flow without adding a DOM parent or changing keyed row positions. */
export const ChatFlow = memo(function ChatFlow({
  entries, pendingInputs, lastInputTurn, deferCollapse,
  useSession, useChat, useChatNode, useChatNodeBottom, useChatNodeProcess, useChatGroup, usePresentation, useConnectionState,
  useStore, actions, renderSlot, renderFactorySlot, t, useGroupAction, useGroupHeaderAction,
  cwd, openFile, inspectCall, inspectRequest, forkAt, loadImage,
}: ChatFlowSlotProps) {
  const viewportCtx = useContext(ChatFlowViewportContext)
  const nodeStore = useChat(snapshot => snapshot.nodes)
  const running = useSession(snapshot => snapshot.running)
  const disconnected = useConnectionState(state => state === 'disconnected' || state === 'connecting')
  const latestTurnAnchor = useChat(snapshot => snapshot.navigation.items().at(-1)?.anchorKey)
  const runningStartTime = useChatNode(latestTurnAnchor ?? '', (node) => {
    const location = node?.location
    return location?.kind === 'turn' || location?.kind === 'step'
      ? location.turn.status === 'open' ? location.turn.start?.time : undefined
      : undefined
  })
  const latestTurnOpen = useChatNode(latestTurnAnchor ?? '', (node) => {
    const location = node?.location
    return (location?.kind === 'turn' || location?.kind === 'step') && location.turn.status === 'open'
  })
  const holding = !running && latestTurnOpen

  const virtualizableCount = Math.max(0, entries.length - TAIL_PIN_COUNT)
  const virtualize = viewportCtx !== null
    && viewportCtx.enabled
    && virtualizableCount > VIRTUAL_FLOW_THRESHOLD

  const entriesRef = useRef(entries)
  entriesRef.current = entries
  const nodeStoreRef = useRef(nodeStore)
  nodeStoreRef.current = nodeStore

  const [scrollMargin, setScrollMargin] = useState(0)
  useLayoutEffect(() => {
    if (!virtualize) return
    const scroller = viewportCtx.getScrollElement()
    const column = viewportCtx.getColumnElement()
    if (scroller === null || column === null) return
    const older = column.querySelector<HTMLElement>('[data-chat-history]')
    const padTop = Number.parseFloat(getComputedStyle(column).paddingTop) || 0
    const nextMargin = Math.max(0, Math.round(padTop + (older?.offsetHeight ?? 0)))
    setScrollMargin(current => current === nextMargin ? current : nextMargin)
  }, [virtualize, viewportCtx, entries.length])

  const getScrollElement = useCallback(
    () => viewportCtx?.getScrollElement() ?? null,
    [viewportCtx],
  )
  const getItemKey = useCallback((index: number) => {
    const entry = entriesRef.current[index]
    return entry === undefined ? index : chatRenderKey(entry)
  }, [])
  const estimateSize = useCallback((index: number) => {
    const entry = entriesRef.current[index]
    if (entry === undefined) return 64
    return estimateEntryHeight(entry, nodeStoreRef.current)
  }, [])
  const deferredMeasureElementsRef = useRef<Set<HTMLElement>>(new Set())
  const deferredMeasureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deferredMeasureFrameRef = useRef<number | null>(null)
  const cancelDeferredMeasure = useCallback((): void => {
    if (deferredMeasureTimerRef.current !== null) {
      clearTimeout(deferredMeasureTimerRef.current)
      deferredMeasureTimerRef.current = null
    }
    if (deferredMeasureFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(deferredMeasureFrameRef.current)
      deferredMeasureFrameRef.current = null
    }
  }, [])
  useEffect(() => () => {
    cancelDeferredMeasure()
    deferredMeasureElementsRef.current.clear()
  }, [cancelDeferredMeasure])
  const scheduleDeferredMeasure = useCallback((): void => {
    cancelDeferredMeasure()
    deferredMeasureTimerRef.current = setTimeout(() => {
      deferredMeasureTimerRef.current = null
      const instance = virtualizerRef.current
      if (instance.scrollElement?.closest(INTERACTIVE_RESIZE_SELECTOR) !== null) {
        scheduleDeferredMeasure()
        return
      }
      const flush = (): void => {
        deferredMeasureFrameRef.current = null
        const pending = [...deferredMeasureElementsRef.current]
        deferredMeasureElementsRef.current.clear()
        for (const el of pending) {
          if (el.isConnected) virtualizerRef.current.measureElement(el)
        }
      }
      if (typeof requestAnimationFrame === 'function') {
        deferredMeasureFrameRef.current = requestAnimationFrame(() => {
          deferredMeasureFrameRef.current = requestAnimationFrame(flush)
        })
      } else {
        flush()
      }
    }, 100)
  }, [cancelDeferredMeasure])

  const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
    count: virtualize ? virtualizableCount : 0,
    enabled: virtualize,
    getScrollElement,
    getItemKey,
    estimateSize,
    measureElement: (element, entry, instance) => {
      if (entry !== undefined && instance.scrollElement?.closest(INTERACTIVE_RESIZE_SELECTOR) !== null) {
        const index = instance.indexFromElement(element)
        const cached = instance.itemSizeCache.get(instance.options.getItemKey(index))
        if (cached !== undefined) {
          deferredMeasureElementsRef.current.add(element)
          scheduleDeferredMeasure()
          return cached
        }
      }
      return defaultMeasureElement(element, entry, instance)
    },
    observeElementRect: (instance, cb) => {
      let lastHeight = -1
      return observeElementRect(instance, (rect) => {
        if (rect.height > 0 && rect.height !== lastHeight) {
          lastHeight = rect.height
          cb(rect)
        }
      })
    },
    observeElementOffset: (instance, cb) => {
      let initialized = false
      let settleTimer: ReturnType<typeof setTimeout> | null = null
      let pendingOffset: number | null = null
      const flush = (): void => {
        settleTimer = null
        if (pendingOffset === null) return
        if (instance.scrollElement?.closest(INTERACTIVE_RESIZE_SELECTOR) !== null) {
          settleTimer = setTimeout(flush, 80)
          return
        }
        const next = pendingOffset
        pendingOffset = null
        cb(next, false)
      }
      const stop = observeElementOffset(instance, (offset, isScrolling) => {
        if (initialized && instance.scrollElement?.closest(INTERACTIVE_RESIZE_SELECTOR) !== null) {
          pendingOffset = offset
          if (settleTimer !== null) clearTimeout(settleTimer)
          settleTimer = setTimeout(flush, 80)
          return
        }
        initialized = true
        if (settleTimer !== null) {
          clearTimeout(settleTimer)
          settleTimer = null
        }
        pendingOffset = null
        cb(offset, isScrolling)
      })
      return () => {
        if (settleTimer !== null) {
          clearTimeout(settleTimer)
          settleTimer = null
        }
        stop?.()
      }
    },
    overscan: VIRTUAL_FLOW_OVERSCAN,
    scrollMargin,
    gap: 4,
    initialRect: INITIAL_VIRTUAL_RECT,
  })
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const scroller = instance.scrollElement
    if (scroller?.closest(INTERACTIVE_RESIZE_SELECTOR) !== null) {
      return false
    }
    return item.start < (instance.scrollOffset ?? 0)
  }

  const measureElement = virtualizer.measureElement

  // Register virtual jump bridge so TurnNavigator and scroll restoration can reach off-screen rows.
  const virtualizerRef = useRef(virtualizer)
  virtualizerRef.current = virtualizer
  useEffect(() => {
    if (!virtualize) {
      viewportCtx?.setVirtualBridge(null)
      return
    }
    const bridge = {
      scrollToAnchor: (anchorKey: string, mode: 'any' | 'node' = 'any'): boolean => {
        const list = entriesRef.current
        const limit = Math.max(0, list.length - TAIL_PIN_COUNT)
        let match = -1
        for (let i = 0; i < limit; i++) {
          const entry = list[i]
          if (entry === undefined) continue
          if (mode === 'node') {
            if (entry.kind === 'node' && entry.key === anchorKey) { match = i; break }
          } else if (entryAnchorKey(entry) === anchorKey || (entry.kind === 'node' && entry.key === anchorKey)) {
            match = i
            break
          }
        }
        if (match < 0) return false
        virtualizerRef.current.scrollToIndex(match, { align: 'start' })
        return true
      },
      scrollToTurn: (turn: number, atOrAfter = false): boolean => {
        const list = entriesRef.current
        const limit = Math.max(0, list.length - TAIL_PIN_COUNT)
        let match = -1
        for (let i = 0; i < limit; i++) {
          const entry = list[i]
          if (entry === undefined) continue
          const t = entryTurn(entry, nodeStoreRef.current)
          if (t === undefined) continue
          if (atOrAfter ? t >= turn : t === turn) { match = i; break }
        }
        if (match < 0) return false
        virtualizerRef.current.scrollToIndex(match, { align: 'start' })
        return true
      },
    }
    viewportCtx.setVirtualBridge(bridge)
    return () => { viewportCtx.setVirtualBridge(null) }
  }, [virtualize, viewportCtx])

  const seatProps = useMemo(() => ({
    nodeStore, useChatNode, useChatNodeBottom, useChatNodeProcess, usePresentation,
    useStore, actions, renderSlot, t, useGroupAction, deferCollapse,
    cwd, openFile, inspectCall, inspectRequest, forkAt, loadImage,
  }), [
    nodeStore, useChatNode, useChatNodeBottom, useChatNodeProcess, usePresentation,
    useStore, actions, renderSlot, t, useGroupAction, deferCollapse,
    cwd, openFile, inspectCall, inspectRequest, forkAt, loadImage,
  ])

  const renderEntry = (entry: RenderEntry, virtualIndex?: number): ReactElement => {
    const vProps = virtualIndex === undefined ? {} : { virtualIndex, measureElement }
    switch (entry.kind) {
      case 'node':
        return <ChatNodeSeat {...seatProps} {...vProps} {...virtualIndex === undefined ? {} : { suppressCv: true }}
          key={chatRenderKey(entry)} nodeKey={entry.key}
          {...entry.groupPart === undefined ? {} : { groupPart: entry.groupPart }} />
      case 'group':
        return <ChatGroupSeat {...seatProps} {...vProps} key={chatRenderKey(entry)} groupKey={entry.key}
          useChatGroup={useChatGroup} useGroupHeaderAction={useGroupHeaderAction} />
      default:
        return assertNever(entry)
    }
  }

  let rows: ReactElement[]
  if (virtualize) {
    const virtualItems = virtualizer.getVirtualItems()
    const totalSize = virtualizer.getTotalSize()
    const first = virtualItems[0]
    const last = virtualItems.at(-1)
    const topPad = first === undefined ? 0 : Math.max(0, first.start - scrollMargin)
    const bottomPad = last === undefined ? totalSize : Math.max(0, totalSize - (last.end - scrollMargin))
    rows = []
    if (topPad > 0) {
      rows.push(<div key="__vtop" className={css.virtualSpacer} data-virtual-spacer="top" style={{ height: topPad }} aria-hidden="true" />)
    }
    for (const item of virtualItems) {
      const entry = entries[item.index]
      if (entry !== undefined) rows.push(renderEntry(entry, item.index))
    }
    if (bottomPad > 0) {
      rows.push(<div key="__vbot" className={css.virtualSpacer} data-virtual-spacer="bottom" style={{ height: bottomPad }} aria-hidden="true" />)
    }
    for (let i = virtualizableCount; i < entries.length; i++) {
      const entry = entries[i]
      if (entry !== undefined) rows.push(renderEntry(entry))
    }
  } else {
    rows = entries.map(entry => renderEntry(entry))
  }

  // Transcript echoes open the running Turn and precede the status; steering
  // and Inbox echoes follow it, so the status stays on the running Turn's tail.
  // The first transcript echo opens the next Turn, whose first claim takes the
  // steering already pending ahead of it before that prompt; those echoes lead
  // the same Turn in claim order.
  const firstTranscript = pendingInputs.findIndex(isTranscriptEcho)
  const leadingRows: ReactElement[] = []
  const openingRows: ReactElement[] = []
  const pendingRows: ReactElement[] = []
  for (const [index, item] of pendingInputs.entries()) {
    const row = isLocalSubmission(item)
      ? <PendingSubmissionBubble key={item.requestId} submission={item}
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
      : <PendingSteeringBubble key={item.id} content={item.content}
        loadImage={loadImage} renderFactorySlot={renderFactorySlot} t={t} />
    if (index <= firstTranscript) leadingRows.push(row)
    else if (isTranscriptEcho(item)) openingRows.push(row)
    else pendingRows.push(row)
  }
  const tail = entries.at(-1)
  const node = tail?.kind === 'node' ? nodeStore.get(tail.key) : undefined
  // An empty opening control follows the echoes that lead its Turn.
  // All rows share this keyed list so inserting the control keeps the echoes mounted.
  if (node?.kind === 'turn-process' && node.location.kind === 'turn'
    && node.location.turn.status === 'open' && node.location.turn.turn !== lastInputTurn) {
    rows.splice(rows.length - 1, 0, ...leadingRows.splice(0))
  }
  // Rows enter before the keyed status and echoes after it, so React never moves its DOM node. The
  // running bit and the Turn's end arrive separately: after the bit clears, an open latest Turn keeps
  // the status slot (hidden) until its actions row takes the slot in the same commit.
  return [
    ...rows, ...leadingRows, ...openingRows,
    ...running || holding ? [<RunningStatus key="running" startTime={runningStartTime} paused={disconnected}
      holding={holding} t={t} />] : [],
    ...pendingRows,
  ]
})
