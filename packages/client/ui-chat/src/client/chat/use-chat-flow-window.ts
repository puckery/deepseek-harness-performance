/**
 * Shared viewport and persistence context for top-level virtualized ChatFlow.
 *
 * Supplies the active scroll container, column element, virtual jump bridge
 * (so TurnNavigator and scroll restoration reach unmounted off-screen rows),
 * and per-session disclosure memory for user-opened process groups that scroll
 * out of the virtual window and later remount.
 */
import { createContext } from 'react'

/** Bridge registered by a virtualized ChatFlow so ChatViewport can reach off-screen rows. */
export interface VirtualFlowBridge {
  /** Scroll an off-screen entry matching `anchorKey` into the virtual window. */
  readonly scrollToAnchor: (anchorKey: string, mode?: 'any' | 'node') => boolean
  /** Scroll an off-screen entry matching `turn` (or the first turn >= `turn`) into the virtual window. */
  readonly scrollToTurn: (turn: number, atOrAfter?: boolean) => boolean
}

/** Shared context provided by ChatView and consumed by ChatFlow and ChatGroupSeat. */
export interface ChatFlowViewportContextValue {
  readonly getScrollElement: () => HTMLElement | null
  readonly getColumnElement: () => HTMLElement | null
  readonly setVirtualBridge: (bridge: VirtualFlowBridge | null) => void
  readonly enabled: boolean
  readonly openedGroups: Set<string>
}

/** React context providing scrollport, jump bridge, and disclosed-group memory to ChatFlow. */
export const ChatFlowViewportContext = createContext<ChatFlowViewportContextValue | null>(null)
