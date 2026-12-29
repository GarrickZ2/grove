// Orbit desktop workspace: where each panel docks and how toolbar toggles
// change the layout state. Pure, so the IDE container and tests share it.
//
//   aux    — left of the Agent (Review, Editor, Artifacts, Sketch, left plugins)
//   dock   — the right dock, one panel at a time (Info, Git, Notes, Comments,
//            Agent graph, right plugins)
//   bottom — the terminal, docked under the Agent. A setting can move it to
//            the left column instead, where it takes turns with the other
//            left panels.
//
// A phone keeps one surface at a time instead.

import type { PanelCategory } from "../PanelSystem/panelRegistry";

export type OrbitSlot = "aux" | "dock" | "bottom";

/** Where the terminal docks; the `web.terminal_position` setting. */
export type TerminalPosition = "bottom" | "left";

export function terminalPositionOf(value: string | undefined): TerminalPosition {
  return value === "left" ? "left" : "bottom";
}

export function orbitSlotFor(key: string, category: PanelCategory, terminal: TerminalPosition = "bottom"): OrbitSlot {
  if (key === "terminal") return terminal === "left" ? "aux" : "bottom";
  if (key === "graph") return "dock";
  return category === "info" ? "dock" : "aux";
}

/** The slice of IDE layout state the Orbit toggles touch. */
export interface OrbitDockState {
  auxType: string | null;
  auxVisible: boolean;
  chatVisible: boolean;
  infoType: string | null;
  infoVisible: boolean;
  bottomVisible: boolean;
  /** Without room for every open surface: the panel opened last, and whether
   *  the Agent is in front of it. */
  panelFront?: "aux" | "dock";
  agentFront?: boolean;
}

export const AUX_FRONT = { panelFront: "aux", agentFront: false } as const;
export const DOCK_FRONT = { panelFront: "dock", agentFront: false } as const;

/** No room for a panel beside the Agent: one of them at a time. */
export function isOrbitSingle(shellWidth: number): boolean {
  return shellWidth > 0 && shellWidth < ORBIT_CHAT_MIN + ORBIT_SIDE_MIN;
}

/** Which of the open surfaces the shell has room for. The others stay open and
 *  come back when it is wider. */
export function fitOrbitSurfaces(
  shellWidth: number,
  open: { aux: boolean; dock: boolean; chat: boolean; bottom?: boolean },
  { panelFront = "aux", agentFront = true }: Pick<OrbitDockState, "panelFront" | "agentFront">,
): { aux: boolean; dock: boolean; chat: boolean } {
  const front = open.aux && open.dock ? panelFront : open.aux ? "aux" : open.dock ? "dock" : null;
  if (isOrbitSingle(shellWidth)) {
    const chat = open.chat && (!front || agentFront);
    // The terminal without the Agent above it, in front of a right panel.
    if (!open.chat && open.bottom && agentFront && front === "dock") return { chat, aux: false, dock: false };
    return { chat, aux: !chat && front === "aux", dock: !chat && front === "dock" };
  }
  if (shellWidth > 0 && shellWidth < ORBIT_CHAT_MIN + ORBIT_SIDE_MIN * 2 && open.chat && open.aux && open.dock) {
    return { chat: true, aux: front === "aux", dock: front === "dock" };
  }
  return { aux: open.aux, dock: open.dock, chat: open.chat };
}

/** The surfaces of this state that show in a shell this wide. */
export function shownOrbitSurfaces(state: OrbitDockState, shellWidth: number) {
  const aux = state.auxVisible && !!state.auxType;
  const dock = state.infoVisible && !!state.infoType;
  const bottom = state.bottomVisible;
  return fitOrbitSurfaces(shellWidth, { aux, dock, bottom, chat: state.chatVisible || !(aux || dock || bottom) }, state);
}

/** Brings what a change opened to the front, and the Agent when it closed the panel in front. */
export function withOrbitFront<S extends OrbitDockState>(prev: S, next: S): S {
  const opened = (visible: "auxVisible" | "infoVisible", type: "auxType" | "infoType") =>
    next[visible] && !!next[type] && (!prev[visible] || prev[type] !== next[type]);
  if (opened("infoVisible", "infoType")) return { ...next, ...DOCK_FRONT };
  if (opened("auxVisible", "auxType")) return { ...next, ...AUX_FRONT };
  const closed = (prev.auxVisible && !next.auxVisible) || (prev.infoVisible && !next.infoVisible);
  // The terminal sits under the Agent and a left panel, so a right one covers it.
  const terminalCovered = next.bottomVisible && !prev.bottomVisible && next.panelFront === "dock";
  return closed || terminalCovered || (next.chatVisible && !prev.chatVisible) ? { ...next, agentFront: true } : next;
}

/** Open and, in a shell this wide, on screen. */
export function isOrbitPanelOpen(state: OrbitDockState, key: string, slot: OrbitSlot, shellWidth = 0): boolean {
  const shown = shownOrbitSurfaces(state, shellWidth);
  if (slot === "bottom") return state.bottomVisible && !(isOrbitSingle(shellWidth) && shown.dock);
  if (slot === "dock" && !shown.dock) return false;
  if (slot === "aux" && !shown.aux) return false;
  if (slot === "dock") return state.infoVisible && state.infoType === key;
  return state.auxVisible && state.auxType === key;
}

/** Toolbar / shortcut toggle: opens the panel in its slot, brings it back if another one took its place, or closes it if it is the one showing. */
export function toggleOrbitPanel<S extends OrbitDockState>(state: S, key: string, slot: OrbitSlot, shellWidth = 0): S {
  const open = isOrbitPanelOpen(state, key, slot, shellWidth);
  if (!open && isOrbitPanelOpen(state, key, slot)) {
    return { ...state, ...(slot === "bottom" ? { agentFront: true } : slot === "dock" ? DOCK_FRONT : AUX_FRONT) };
  }
  if (slot === "bottom") return { ...state, bottomVisible: !open };
  if (slot === "dock") return open ? { ...state, infoVisible: false } : { ...state, infoType: key, infoVisible: true };
  // Closing the left panel brings the Agent back: the centre is never empty.
  return open
    ? { ...state, auxVisible: false, chatVisible: true }
    : { ...state, auxType: key, auxVisible: true };
}

/** Opens (never closes) the panel in its slot. */
export function openOrbitPanel<S extends OrbitDockState>(state: S, key: string, slot: OrbitSlot, shellWidth = 0): S {
  return isOrbitPanelOpen(state, key, slot, shellWidth) ? state : toggleOrbitPanel(state, key, slot, shellWidth);
}

/** Layout state moved to the Orbit slots: a saved layout with the terminal or
 *  graph in the left column (older versions, or a phone), or an open terminal
 *  when its position setting changed. */
export function migrateToOrbitSlots<S extends OrbitDockState>(state: S, terminal: TerminalPosition = "bottom"): S {
  if (terminal === "left") {
    if (state.bottomVisible && !(state.auxVisible && state.auxType)) return { ...state, bottomVisible: false, auxType: "terminal", auxVisible: true };
    if (state.auxType === "terminal") return state;
  } else if (state.auxType === "terminal") {
    return { ...state, auxType: null, auxVisible: false, bottomVisible: state.bottomVisible || state.auxVisible };
  }
  if (state.auxType === "graph") {
    const showGraph = state.auxVisible;
    return {
      ...state,
      auxType: null,
      auxVisible: false,
      ...(showGraph ? { infoType: "graph", infoVisible: true } : {}),
    };
  }
  return state;
}

export const ORBIT_CHAT_MIN = 420;
export const ORBIT_SIDE_MIN = 280;
export const ORBIT_DOCK_MAX = 760;
export const ORBIT_BOTTOM_MIN = 140;
/** Room the Agent keeps above the terminal. */
export const ORBIT_BOTTOM_RESERVE = 220;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, value));

/** Widths that fit the shell: the Agent keeps ORBIT_CHAT_MIN while it is shown. */
export function fitOrbitWidths(
  shellWidth: number,
  wanted: { aux: number; dock: number },
  shown: { aux: boolean; dock: boolean; chat: boolean },
): { aux: number; dock: number } {
  if (shellWidth <= 0) return wanted;
  const centre = shown.chat ? ORBIT_CHAT_MIN : 0;
  const dock = shown.dock
    ? clamp(wanted.dock, ORBIT_SIDE_MIN, Math.min(ORBIT_DOCK_MAX, shellWidth - centre - (shown.aux ? ORBIT_SIDE_MIN : 0)))
    : clamp(wanted.dock, ORBIT_SIDE_MIN, ORBIT_DOCK_MAX);
  const aux = clamp(wanted.aux, ORBIT_SIDE_MIN, shellWidth - centre - (shown.dock ? dock : 0));
  return { aux, dock };
}

export function fitOrbitBottom(shellHeight: number, wanted: number): number {
  if (shellHeight <= 0) return wanted;
  return clamp(wanted, ORBIT_BOTTOM_MIN, shellHeight - ORBIT_BOTTOM_RESERVE);
}

/** Orbit: the Agent can only be hidden while another panel is open — never leave the workspace empty. */
export function withAgentRule<S extends SurfaceVisibility & { bottomVisible?: boolean }>(state: S): S {
  return state.chatVisible || (state.auxVisible && state.auxType) || (state.infoVisible && state.infoType) || state.bottomVisible ? state : { ...state, chatVisible: true };
}

export type SurfaceVisibility = Pick<OrbitDockState, "auxType" | "auxVisible" | "chatVisible" | "infoVisible"> & { infoType?: string | null; bottomVisible?: boolean };

/**
 * What the layout saves. While the window is stacked (narrow), surfaces are
 * collapsed to one automatically — that is not the user's choice, so the
 * last desktop arrangement is saved instead. The Agent rule applies.
 */
export function visibilityToPersist(
  current: SurfaceVisibility,
  lastDesktop: SurfaceVisibility,
  stacked: boolean,
): SurfaceVisibility {
  return withAgentRule(stacked ? lastDesktop : current);
}
