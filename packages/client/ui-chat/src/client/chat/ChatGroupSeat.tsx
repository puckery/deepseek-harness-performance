/** Stable process container; display policy changes visibility, never member parents. */
import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import { observeElementRect, useVirtualizer } from '@tanstack/react-virtual'
import {
  IconAgentPresetOutlineRegular, IconApiOutlineRegular, IconBrowseOutlineRegular, IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular, IconCodeOutlineRegular, IconContextInjectionOutlineRegular, IconEditOutlineRegular,
  IconGlobeOutlineRegular, IconPlanOutlineRegular, IconQuestionOutlineRegular, IconSearchOutlineRegular, IconSparkleRegular,
  IconThinkOutlineRegular, TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { GroupKey, NodeReference } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ProcessActivity, RunningProcessActivity } from '../contract/process-groups.ts'
import type { ChatStoreState } from '../contract/store.ts'
import type { ChatFlowSlotProps } from '../contract/slots.ts'
import { turnProcessOpen } from '../stores.ts'
import { ChatNodeSeat } from './ChatNodeSeat.tsx'
import { hiddenOrCollapsing } from './flow-motion.ts'
import { chatRenderKey } from './render-entry.ts'
import { processTitle, stepRunsGrouped, thinkingTitle } from './step-process.ts'
import { useDisclosure } from './use-disclosure.ts'
import { useProcessScroll } from './use-process-scroll.ts'
import { ChatFlowViewportContext } from './use-chat-flow-window.ts'
import css from './ChatGroupSeat.module.css'

type SeatProps = Omit<ComponentProps<typeof ChatNodeSeat>, 'nodeKey' | 'groupPart' | 'virtualIndex' | 'measureElement'>
type ChatGroupSeatProps = SeatProps & {
  readonly groupKey: GroupKey
  readonly useChatGroup: ChatFlowSlotProps['useChatGroup']
  readonly useGroupHeaderAction: ChatFlowSlotProps['useGroupHeaderAction']
  readonly virtualIndex?: number
  readonly measureElement?: (element: HTMLElement | null) => void
}
const PROCESS_TITLE_MINIMUM_MS = 150
/**
 * Closed historical process groups above this member count mount their hidden
 * body lazily on first reveal, preventing long agent sessions from hydrating
 * tens of thousands of collapsed DOM nodes up front.
 */
const DEFER_COLLAPSED_GROUP_MEMBERS = 4
/**
 * Capped (400px scrollable) process groups above this member count virtualize
 * their visible window so expanding a 200+ step agent run mounts only ~30 rows
 * instead of tens of thousands of DOM nodes synchronously.
 */
const VIRTUALIZE_GROUP_MEMBERS = 32
const VIRTUAL_MEMBER_ESTIMATE_PX = 28
const VIRTUAL_MEMBER_OVERSCAN = 10
const RECLAIM_COLLAPSED_DELAY_MS = 260

type ProcessTitleActivity = ProcessActivity | 'thinking'

interface LiveProcessTitle {
  readonly activity: RunningProcessActivity | 'thinking'
  readonly detail: string
  readonly preparing: boolean
  /** Thinking title composed from the counts when this title was desired; empty while a tool is live. */
  readonly thinking: string
}

const PROCESS_ICONS: Record<ProcessTitleActivity, ReactNode> = {
  thinking: <IconThinkOutlineRegular />,
  read: <IconBrowseOutlineRegular size={14} />,
  readImage: <IconBrowseOutlineRegular size={14} />,
  search: <IconSearchOutlineRegular size={14} />,
  edit: <IconEditOutlineRegular size={14} />,
  write: <IconEditOutlineRegular size={14} />,
  commands: <IconApiOutlineRegular />,
  code: <IconCodeOutlineRegular size={14} />,
  webSearch: <IconGlobeOutlineRegular />,
  webFetch: <IconBrowseOutlineRegular size={14} />,
  subagents: <IconAgentPresetOutlineRegular size={14} />,
  plan: <IconPlanOutlineRegular />,
  questions: <IconQuestionOutlineRegular />,
  tools: <IconSparkleRegular size={14} />,
  context: <IconContextInjectionOutlineRegular size={14} />,
}

function sameLiveProcessTitle(left: LiveProcessTitle, right: LiveProcessTitle): boolean {
  return left.activity === right.activity && left.detail === right.detail && left.preparing === right.preparing
    && left.thinking === right.thinking
}

function useStableLiveProcessTitle(desired: LiveProcessTitle, active: boolean): LiveProcessTitle {
  const [displayed, setDisplayed] = useState(desired)
  const displayedRef = useRef(displayed)
  const desiredRef = useRef(desired)
  const displayedAtRef = useRef(Date.now())
  useEffect(() => {
    desiredRef.current = desired
    if (!active || sameLiveProcessTitle(displayedRef.current, desired)) return
    const remaining = PROCESS_TITLE_MINIMUM_MS - (Date.now() - displayedAtRef.current)
    const commit = (): void => {
      const next = desiredRef.current
      displayedRef.current = next
      displayedAtRef.current = Date.now()
      setDisplayed(next)
    }
    if (remaining <= 0) {
      commit()
      return
    }
    const timer = setTimeout(commit, remaining)
    return () => { clearTimeout(timer) }
  }, [active, desired.activity, desired.detail, desired.preparing, desired.thinking])
  return active ? displayed : desired
}


const GroupMembers = memo(function GroupMembers({ members, ...props }: SeatProps & {
  readonly members: readonly NodeReference[]
}) {
  return members.map(member => <ChatNodeSeat {...props} key={chatRenderKey(member)} nodeKey={member.key}
    {...member.groupPart === undefined ? {} : { groupPart: member.groupPart }} />)
})

const VirtualizedGroupMembers = memo(function VirtualizedGroupMembers({ members, bodyRef, ...props }: SeatProps & {
  readonly members: readonly NodeReference[]
  readonly bodyRef: RefObject<HTMLDivElement | null>
}) {
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: members.length,
    getScrollElement: useCallback(() => bodyRef.current, [bodyRef]),
    getItemKey: useCallback((index: number) => {
      const member = members[index]
      return member === undefined ? index : chatRenderKey(member)
    }, [members]),
    estimateSize: () => VIRTUAL_MEMBER_ESTIMATE_PX,
    overscan: VIRTUAL_MEMBER_OVERSCAN,
    initialRect: { width: 640, height: 400 },
    observeElementRect: (instance, notify) => observeElementRect(instance, (rect) => {
      // Ignore transient 0px readings while the disclosure body is still unhiding
      // so the initial 400px window stays mounted and gives the auto-height body
      // its natural scrollHeight on the first frame.
      if (rect.height > 0) notify(rect)
    }),
  })
  const items = virtualizer.getVirtualItems()
  const totalSize = virtualizer.getTotalSize()
  const topPad = items[0]?.start ?? 0
  const last = items.at(-1)
  const bottomPad = last === undefined ? totalSize : Math.max(0, totalSize - last.end)
  return (
    <>
      {topPad > 0 && <div className={css.virtualSpacer} style={{ height: topPad }} aria-hidden="true" />}
      {items.map((item) => {
        const member = members[item.index]
        if (member === undefined) return null
        return (
          <div
            key={item.key}
            data-index={item.index}
            ref={virtualizer.measureElement}
            className={css.virtualItem}
          >
            <ChatNodeSeat {...props} nodeKey={member.key}
              {...member.groupPart === undefined ? {} : { groupPart: member.groupPart }} />
          </div>
        )
      })}
      {bottomPad > 0 && <div className={css.virtualSpacer} style={{ height: bottomPad }} aria-hidden="true" />}
    </>
  )
})

const ProcessGroupHeader = memo(function ProcessGroupHeader({ groupKey, useChatGroup, usePresentation, t, open, bodyId, toggle }: {
  readonly groupKey: GroupKey
  readonly useChatGroup: ChatFlowSlotProps['useChatGroup']
  readonly usePresentation: ChatFlowSlotProps['usePresentation']
  readonly t: ChatFlowSlotProps['t']
  readonly open: boolean
  readonly bodyId: string
  readonly toggle: () => void
}) {
  const data = useChatGroup(groupKey, group => group?.data)
  const detailed = usePresentation(policy => data?.closed === false && policy.liveProcessDetail)
  const live = useStableLiveProcessTitle({
    activity: data?.summary.running ?? 'thinking',
    detail: data?.summary.runningDetail ?? '',
    preparing: data?.summary.preparing === true,
    thinking: data === undefined || data.closed || data.summary.running !== undefined ? '' : thinkingTitle(data.summary, t),
  }, data !== undefined && !data.closed)
  if (data === undefined) return null
  const label = data.closed ? processTitle(data.summary, t)
    : live.preparing ? t(`message.stepProcess.prepare.${live.activity === 'thinking' ? 'tools' : live.activity}`)
      : live.activity === 'thinking' ? live.thinking : t(`message.stepProcess.${live.activity}`)
  const detail = detailed && !data.closed ? live.detail : ''
  const title = detail === '' ? label : `${label}${t('message.turnProcess.separator')}${detail}`
  const activity = data.closed ? data.summary.counts[0]?.kind ?? 'thinking' : live.activity
  return (
    <button type="button" className={css.title} aria-expanded={open} aria-controls={bodyId}
      data-process-activity={activity} onClick={(event) => { event.currentTarget.focus(); toggle() }}>
      <span className={css.leading} aria-hidden="true">
        <span className={css.activityIcon} data-step-process-icon>{PROCESS_ICONS[activity]}</span>
        <span className={css.chevron} data-step-process-chevron>
          {open ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
        </span>
      </span>
      <TextShimmer active={!data.closed}>
        <TextShimmer className={css.label}>{title}</TextShimmer>
      </TextShimmer>
    </button>
  )
})

/** Render a process group with local disclosure and the existing outer-Turn visibility. */
export const ChatGroupSeat = memo(function ChatGroupSeat({
  groupKey, useChatGroup, useGroupHeaderAction, virtualIndex, measureElement, ...props
}: ChatGroupSeatProps) {
  const viewportCtx = useContext(ChatFlowViewportContext)
  const members = useChatGroup(groupKey, group => group?.members)
  const turn = useChatGroup(groupKey, group => group?.data.turn)
  const closed = useChatGroup(groupKey, group => group?.data.closed)
  const foldCompleted = props.usePresentation(policy => policy.foldCompletedTurns)
  const { expanded: rawOpen, setExpanded: setRawOpen } = useDisclosure()
  const initiallyRemembered = viewportCtx?.openedGroups.has(groupKey) === true
  const [restoredOpen, setRestoredOpen] = useState(initiallyRemembered)
  const open = rawOpen || restoredOpen
  const setOpen = useCallback((next: boolean) => {
    setRestoredOpen(next)
    setRawOpen(next)
    if (viewportCtx !== null) {
      if (next) viewportCtx.openedGroups.add(groupKey)
      else viewportCtx.openedGroups.delete(groupKey)
    }
  }, [groupKey, setRawOpen, viewportCtx])
  const firstKey = members?.[0]?.key ?? ''
  const bottom = props.useChatNodeBottom(firstKey)
  const deferCollapse = bottom === true && props.deferCollapse
  const presentation = props.useChatNodeProcess(firstKey)
  const turnLocation = props.useChatNode(firstKey, (node) => {
    const location = node?.location
    return location?.kind === 'turn' || location?.kind === 'step' ? location.turn : undefined
  })
  // Detailed keeps the latest completed Turn flat, like a running one, until the next input.
  const grouped = props.usePresentation(policy =>
    stepRunsGrouped(policy.stepGrouping, turnLocation?.status === 'open', deferCollapse))
  const reason = turnLocation?.end?.data.reason.kind
  const alwaysOpen = presentation?.turnClosed === false || presentation?.hasInterleavedInput === true
    || reason === 'aborted' || reason === 'interrupted' || reason === 'error'
  const spec = presentation?.spec
  const selectOpen = useCallback((state: Readonly<ChatStoreState>) => spec !== undefined
    && turnProcessOpen(state, spec, deferCollapse), [spec, deferCollapse])
  const storedOpen = props.useStore(selectOpen)
  const outerHidden = foldCompleted && presentation?.turnClosed === true && spec !== undefined
    && !alwaysOpen && !storedOpen
  const revealOuter = useCallback(() => {
    if (spec !== undefined && !alwaysOpen) props.actions.setTurnProcessOpen(spec.turn, spec.answerStep ?? 0, true)
  }, [props.actions, spec, alwaysOpen])
  const rootRef = props.useGroupAction(outerHidden, revealOuter)
  // The header appears when a flat latest Turn becomes historical; it grows on the fold clock while the
  // body closes. A group whose whole Turn is folding never shows one in the frame it starts closing.
  const headerRef = useRef<HTMLDivElement>(null)
  const deferCompletedTurns = props.usePresentation(policy => policy.collapseTiming === 'next-input')
  useGroupHeaderAction(headerRef, !grouped || (deferCompletedTurns && outerHidden))
  useEffect(() => {
    if (outerHidden && rootRef.current !== null && hiddenOrCollapsing(rootRef.current)) setOpen(false)
  }, [outerHidden, rootRef, setOpen])
  const reveal = useCallback(() => { setOpen(true) }, [setOpen])
  const bodyRef = props.useGroupAction(grouped && !open, reveal)
  const contentRef = useRef<HTMLDivElement>(null)
  const bodyId = useId()
  const { edges, events, initialize } = useProcessScroll(bodyRef, contentRef, open, grouped)
  const toggle = useCallback(() => {
    if (!open) initialize(closed === false ? 'bottom' : 'top')
    setOpen(!open)
  }, [closed, initialize, open, setOpen])
  // With next-input timing the height cap applies only to a group the reader opened. A closing body keeps
  // the cap it was last shown with, so the transition starts from what is on screen: a reader-opened group
  // closes from its cap, and a flat latest Turn becoming historical closes from its flat height.
  const shownCap = !grouped ? false : open ? true : undefined
  const [closingCap, setClosingCap] = useState(shownCap ?? true)
  if (shownCap !== undefined && shownCap !== closingCap) setClosingCap(shownCap)
  const collapsed = outerHidden || (grouped && !open)
  const canDefer = closed === true
    && turnLocation?.status === 'closed'
    && members !== undefined
    && members.length > DEFER_COLLAPSED_GROUP_MEMBERS
  const [mountedMembers, setMountedMembers] = useState(() => !collapsed)
  if (!collapsed && !mountedMembers) setMountedMembers(true)
  useEffect(() => {
    if (!collapsed || !canDefer || !mountedMembers) return
    const timer = setTimeout(() => { setMountedMembers(false) }, RECLAIM_COLLAPSED_DELAY_MS)
    return () => { clearTimeout(timer) }
  }, [collapsed, canDefer, mountedMembers])
  useLayoutEffect(() => {
    if (measureElement === undefined || rootRef.current === null) return
    measureElement(rootRef.current)
    return () => { measureElement(null) }
  }, [measureElement, rootRef, virtualIndex, open, outerHidden, grouped])
  if (members === undefined) return null
  const deferMembers = collapsed && !mountedMembers && canDefer
  const capped = grouped && (!deferCompletedTurns || (shownCap ?? closingCap))
  const virtualizeMembers = capped && open && members.length > VIRTUALIZE_GROUP_MEMBERS
  const contentVisibility = virtualIndex !== undefined
    ? undefined
    : closed === true && !outerHidden && turnLocation?.status === 'closed' && bottom !== true
      ? (open || !grouped ? 'group-open' : 'group-closed')
      : undefined
  const classes = [css.body, !capped ? css.expandedBody : '',
    capped && edges.canScrollUp ? css.fadeTop : '', capped && edges.canScrollDown ? css.fadeBottom : '']
  return (
    <div ref={rootRef} className={css.root} data-index={virtualIndex} data-chat-group-key={groupKey}
      data-chat-flow-key={groupKey} data-chat-anchor-key={`group:${groupKey}`} data-chat-turn={turn}
      data-chat-cv={contentVisibility}
      data-chat-paging-anchor={grouped && !open || undefined}
      data-step-process data-group-expanded-mode={!grouped || undefined}>
      <div ref={headerRef}>
        <ProcessGroupHeader groupKey={groupKey} useChatGroup={useChatGroup}
          usePresentation={props.usePresentation} t={props.t} open={open} bodyId={bodyId} toggle={toggle} />
      </div>
      <div ref={bodyRef} id={bodyId} className={classes.join(' ')} data-step-process-body
        data-scroll-up={edges.canScrollUp || undefined} data-scroll-down={edges.canScrollDown || undefined}
        {...events}>
        <div ref={contentRef} className={css.content} data-step-process-content data-chat-flow="">
          {!deferMembers && (virtualizeMembers
            ? <VirtualizedGroupMembers {...props} members={members} bodyRef={bodyRef} suppressCv />
            : <GroupMembers {...props} members={members} suppressCv={collapsed} />)}
        </div>
      </div>
    </div>
  )
})
