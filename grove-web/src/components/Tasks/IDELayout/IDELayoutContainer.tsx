import { useState, useCallback, useRef, forwardRef, useImperativeHandle, useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { OPEN_CALLS_EVENT, type OpenCallsDetail } from "../TaskView/call/callStore";
import { createPortal } from "react-dom";
import {
  Terminal,
  BarChart3,
  Puzzle,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import "./ide-layout.css";
import type {
  IDELayoutContainerProps,
  IDELayoutHandle,
  AuxPanelType,
  InfoTabType,
  ArtifactPreviewRequest,
} from "./IDELayout.types";
import { AUX_PANEL_TYPES } from "./IDELayout.types";
import { MultiTabTerminalPanel } from "./MultiTabTerminalPanel";
import { LaptopBenchContext, type LaptopBench } from "./LaptopBenchContext";
import { OrbitFoldPanelPicker, OrbitLaptopStrip, OrbitPhonePanels, type OrbitPhonePanel } from "./OrbitPhonePanels";
import { ORBIT_FOLD_MENU_EVENT, useBookFold, useLaptopFold } from "../../../hooks/useBookFold";
import { newSessionEnd, useNewSession } from "../../Orbit/newSessionDrafts";
import { OrbitWorkspaceBar, OrbitDock, OrbitGrip, OrbitFoldDeck, type OrbitToolItem } from "./OrbitWorkspace";
import { useSlotElement } from "./useSlotElement";
import { ORBIT_DUO_RAIL_SLOT, rightInset, useDuoRail } from "../../../hooks/useDuoRail";
import { OrbitDuoRailTools } from "../../Layout/OrbitDuoRail";
import {
  orbitSlotFor,
  toggleOrbitPanel,
  openOrbitPanel,
  isOrbitPanelOpen,
  migrateToOrbitSlots,
  terminalPositionOf,
  withAgentRule,
  visibilityToPersist,
  type SurfaceVisibility,
  fitOrbitWidths,
  fitOrbitBottom,
  ORBIT_SIDE_MIN,
  ORBIT_DOCK_MAX,
  ORBIT_CHAT_MIN,
  ORBIT_BOTTOM_MIN,
  ORBIT_BOTTOM_RESERVE,
  type OrbitSlot,
  AUX_FRONT,
  DOCK_FRONT,
  fitOrbitSurfaces,
  isOrbitSingle,
  shownOrbitSurfaces,
  withOrbitFront,
} from "./orbitDock";
import type { PanelMenuItem } from "../../../orbit/ui";
import { ORBIT_PHONE_ACTIONS_SLOT, ORBIT_PHONE_SHOW_CHAT_EVENT } from "../../Layout/OrbitPhoneHeader";
import type { FileNavRequest } from "../../Review";
import { OPEN_SKETCH_EVENT, type OpenSketchDetail } from "../../ui/sketchChipCache";
import { OPEN_DESIGN_EVENT, type OpenDesignDetail } from "../../Studio/DesignPage/designModel";
import { OPEN_BROWSER_EVENT, type OpenBrowserDetail } from "../../../api/browser";
import { useOpenReviewRequests, type OpenReviewRequest } from "../../../orbit/workspace/openReview";
import { useConfig, useProject } from "../../../context";
import { usePanelOrder } from "../PanelSystem/usePanelOrder";
import { useIsMobile } from "../../../hooks";
import { useLinkedReviewProjects } from "../../../hooks/useLinkedReviewProjects";
import { routeFileLink } from "../PanelSystem/fileLinkRoute";
import type { EditorOpenRequest } from "../TaskView/TaskEditor";
import { listActivePlugins, type Plugin } from "../../../api/plugins";
import {
  OPEN_PLUGIN_PANEL_EVENT,
  PLUGINS_CHANGED_EVENT,
  type OpenPluginPanelDetail,
} from "../../Plugins/pluginPanelCommands";
import {
  renderPanel,
  renderOrbitPanel,
  panelGlyph,
  panelShortLabel,
  getPanelDescriptor,
  buildPanelCatalog,
  panelShortcutDisplay,
  PLUGIN_PANEL_PREFIX,
  FILE_PANEL,
  type PanelRenderCtx,
  type HostFileRequest,
  type PanelDescriptor,
} from "../PanelSystem/panelRegistry";

const CHAT_COL_MIN = 420;
const AUX_COL_FLOOR = 280;
const INFO_COL_FLOOR = 320;
/** Hairline resizers between a phone's split / fold panes. */
const RESIZER_PX = 1;
// Orbit desktop dock defaults (Workspace board).
const ORBIT_AUX_DEFAULT = 520;
const ORBIT_DOCK_DEFAULT = 384;
const ORBIT_BOTTOM_DEFAULT = 260;

function ideLayoutStorageKey(projectId: string, taskId: string) {
  return `grove-idelayout-${projectId}-${taskId}`;
}

interface PersistedIDEState {
  auxType: string | null;
  auxVisible: boolean;
  chatVisible: boolean;
  infoType: string | null;
  infoVisible: boolean;
  terminalTabs: TerminalTab[];
  terminalActiveId: string;
  auxWidth: number;
  infoWidth: number;
  /** Orbit: the terminal docked under the Agent. */
  bottomVisible?: boolean;
  bottomHeight?: number;
}

function loadPersistedState(projectId: string, taskId: string): Partial<PersistedIDEState> {
  try {
    const raw = localStorage.getItem(ideLayoutStorageKey(projectId, taskId));
    if (!raw) return {};
    return JSON.parse(raw) as Partial<PersistedIDEState>;
  } catch {
    return {};
  }
}

function savePersistedState(projectId: string, taskId: string, state: PersistedIDEState) {
  try {
    localStorage.setItem(ideLayoutStorageKey(projectId, taskId), JSON.stringify(state));
  } catch {
    // ignore storage errors
  }
}

function readStoredWidth(fallback: number, persisted?: number): number {
  return typeof persisted === "number" && Number.isFinite(persisted) ? persisted : fallback;
}

function clampWidth(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

interface TerminalTab {
  id: string;
  label: string;
}

interface IDELayoutInternalState {
  // Built-in aux panel (AuxPanelType) or a plugin panel (`plugin:<id>`).
  auxType: string | null;
  auxVisible: boolean;
  chatVisible: boolean;
  // Built-in info panel (InfoTabType) or a right-side plugin (`plugin:<id>`).
  infoType: string | null;
  infoVisible: boolean;
  fileNavRequest: FileNavRequest | null;
  artifactPreviewRequest: ArtifactPreviewRequest | null;
  editorOpenRequest: EditorOpenRequest | null;
  hostFileRequest: HostFileRequest | null;
  lastChatIdleAt: number | undefined;
  isChatBusy: boolean;
  terminalTabs: TerminalTab[];
  terminalActiveId: string;
  // Keep-alive: panel types the user has opened at least once. Once a type
  // is in this list it stays mounted (hidden via display:none) so re-opening
  // is instant and doesn't re-fetch data.
  visitedAux: string[];
  visitedInfo: string[];
  /** Orbit desktop: the bottom terminal dock is open / has been opened once. */
  bottomVisible: boolean;
  visitedBottom: boolean;
  /** Orbit desktop, without room for every open surface: which one shows (fitOrbitSurfaces). */
  panelFront: "aux" | "dock";
  agentFront: boolean;
}

function PanelSlot({
  title,
  icon: Icon,
  side,
  children,
}: {
  title: string;
  icon: typeof Terminal;
  side: "left" | "right";
  children: React.ReactNode;
}) {
  return (
    <div className={`ide-panel-slot ide-panel-slot--${side}`}>
      <div className="ide-panel-slot__header">
        <Icon size={14} className="text-[var(--color-text-muted)]" />
        <span className="ide-panel-slot__title">{title}</span>
        <div className="ide-panel-slot__spacer" />
      </div>
      <div className="ide-panel-slot__body">{children}</div>
    </div>
  );
}

type SplitMode = "split" | "chat" | "panel";
const SPLIT_MODE_KEY = "grove:phone-split-mode";
const WIDE_SCREEN_QUERY = "(min-width: 760px)";
const SPLIT_RATIO_KEY = "grove:phone-split-ratio";
/** Each side keeps room for its own controls. */
const SPLIT_PANE_MIN = 320;
const clampSplit = (ratio: number, width = 0) => {
  const min = Math.min(.5, Math.max(.3, width ? SPLIT_PANE_MIN / width : 0));
  return Math.min(1 - min, Math.max(min, ratio));
};
function readSplitRatio(): number {
  try {
    const value = Number(localStorage.getItem(SPLIT_RATIO_KEY));
    if (value > 0 && value < 1) return clampSplit(value);
  } catch { /* private mode */ }
  return .5;
}
function readSplitMode(): SplitMode {
  try {
    const value = localStorage.getItem(SPLIT_MODE_KEY);
    if (value === "chat" || value === "panel") return value;
  } catch { /* private mode */ }
  return "split";
}
function subscribeWideScreen(onChange: () => void) {
  const query = window.matchMedia(WIDE_SCREEN_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
function readWideScreen() {
  return window.matchMedia(WIDE_SCREEN_QUERY).matches;
}

export const IDELayoutContainer = forwardRef<IDELayoutHandle, IDELayoutContainerProps>(
  function IDELayoutContainer({ task, projectId, toolbarLeading, toolbarTrailing, phoneActions, isActive = true, toolbarMenu }, ref) {
    const { selectedProject, projects } = useProject();
    const { terminalAvailable, config } = useConfig();
    const { isMobile } = useIsMobile();
    // A phone gets the header's panel sheet and one surface at a time.
    const orbitPhone = isMobile;
    // A desktop: Agent in the centre, a right dock, the terminal below.
    const orbitDesk = !isMobile;
    // A phone half-folded like a book keeps this desktop layout, split at the
    // crease. It has no room for a bottom dock, so the terminal takes the left
    // screen; the slot migration below moves it there and back.
    const bookFold = useBookFold();
    const foldable = orbitDesk ? bookFold : null;
    // Folded like a laptop: the Agent or a panel above, the toolbar and Composer below.
    const laptopFold = useLaptopFold();
    const foldLaptop = orbitDesk ? laptopFold : null;
    // The same folds on a touch screen, which always has the phone layout: two
    // panes split at the crease instead of one at a time.
    const phoneBook = orbitPhone ? bookFold : null;
    const phoneLaptop = orbitPhone ? laptopFold : null;
    // Laptop fold, no panel open: the place on the lower screen the chat fills with its workbench.
    const [benchSlot, setBenchSlot] = useState<HTMLElement | null>(null);
    const terminalPosition = foldable || foldLaptop ? "left" : terminalPositionOf(config?.web?.terminal_position);
    // iPhone Duo in the iOS app: the panel toggles go onto the rail beside the
    // screen and the header keeps the Session's title. Not on a laptop fold,
    // whose bottom deck holds them.
    const duoRail = useDuoRail();
    // A phone's panel button sits in the header, or in iPhone Duo's column when there is one.
    const orbitSlotId = orbitPhone ? (duoRail ? ORBIT_DUO_RAIL_SLOT : ORBIT_PHONE_ACTIONS_SLOT) : "orbit-workspace-toolbar";
    // The header slot can mount after this layout (config / page transitions):
    // keep resolving it until it exists.
    const orbitToolbarSlot = useSlotElement(orbitSlotId, isActive);
    const orbitToolbarTarget = isActive ? orbitToolbarSlot : null;
    const duoRailSlot = useSlotElement(orbitDesk && duoRail ? ORBIT_DUO_RAIL_SLOT : null, isActive);
    const duoRailTarget = orbitDesk && duoRail && isActive && !foldLaptop ? duoRailSlot : null;
    // Resolve the project this task actually belongs to by its projectId,
    // not the globally-selected project. A task can be opened from a project
    // from any project while sidebar still shows a different one; using
    // `selectedProject` here mis-classifies Studio tasks as Coding and
    // surfaces Code Review / Git / Comments tabs that don't apply.
    const taskProject = projects.find((p) => p.id === projectId) ?? selectedProject;
    const isStudio = taskProject?.projectType === "studio";
    const isGitRepo = taskProject?.isGitRepo;
    const linkedReviewProjects = useLinkedReviewProjects(projectId, task.id);
    const panelOrder = usePanelOrder(isStudio);

    // Read persisted state once at mount via useState lazy initializer (avoids repeated localStorage reads)
    const [persisted] = useState<Partial<PersistedIDEState>>(() =>
      loadPersistedState(projectId, task.id),
    );

    // Installed plugins that contribute a workspace panel — rendered as extra
    // aux-panel toolbar buttons (`plugin:<id>`), same as FlexLayout's [+] menu.
    const [panelPlugins, setPanelPlugins] = useState<Plugin[]>([]);
    useEffect(() => {
      let cancelled = false;
      const load = () => {
        listActivePlugins()
          .then((ps) => { if (!cancelled) setPanelPlugins(ps.filter((p) => p.contributes?.panel)); })
          .catch(() => { if (!cancelled) setPanelPlugins([]); });
      };
      load();
      window.addEventListener(PLUGINS_CHANGED_EVENT, load);
      return () => {
        cancelled = true;
        window.removeEventListener(PLUGINS_CHANGED_EVENT, load);
      };
    }, []);

    const [state, setState] = useState<IDELayoutInternalState>(() => {
      const firstTabId = `term-init-${Date.now()}`;
      const terminalTabs = persisted.terminalTabs?.length
        ? persisted.terminalTabs
        : [{ id: firstTabId, label: "Terminal" }];
      const terminalActiveId =
        persisted.terminalActiveId && terminalTabs.some((t) => t.id === persisted.terminalActiveId)
          ? persisted.terminalActiveId
          : terminalTabs[0].id;
      // Orbit on a phone always opens on the chat.
      const auxVisible = !orbitPhone && (persisted.auxVisible ?? false);
      const infoVisible = !orbitPhone && (persisted.infoVisible ?? false);
      let initial: IDELayoutInternalState = {
        auxType: persisted.auxType ?? null,
        auxVisible,
        chatVisible: orbitPhone || (persisted.chatVisible ?? true),
        infoType: persisted.infoType ?? null,
        infoVisible,
        fileNavRequest: null,
        artifactPreviewRequest: null,
        editorOpenRequest: null,
        hostFileRequest: null,
        lastChatIdleAt: undefined,
        isChatBusy: false,
        terminalTabs,
        terminalActiveId,
        visitedAux: [],
        visitedInfo: [],
        bottomVisible: orbitDesk && (persisted.bottomVisible ?? false),
        visitedBottom: false,
        panelFront: "aux",
        agentFront: true,
      };
      if (orbitDesk) initial = withAgentRule(migrateToOrbitSlots(initial, terminalPosition));
      return {
        ...initial,
        visitedAux: initial.auxVisible && initial.auxType ? [initial.auxType] : [],
        visitedInfo: initial.infoVisible && initial.infoType ? [initial.infoType] : [],
        visitedBottom: initial.bottomVisible,
      };
    });
    const [auxWidth, setAuxWidth] = useState(() => readStoredWidth(520, persisted.auxWidth));
    const [infoWidth, setInfoWidth] = useState(() => readStoredWidth(orbitDesk ? ORBIT_DOCK_DEFAULT : 340, persisted.infoWidth));
    const [bottomHeight, setBottomHeight] = useState(() => readStoredWidth(ORBIT_BOTTOM_DEFAULT, persisted.bottomHeight));
    const [auxWasResized, setAuxWasResized] = useState(false);
    const [infoWasResized, setInfoWasResized] = useState(false);
    const navSeqRef = useRef(0);
    const shellRef = useRef<HTMLDivElement>(null);
    // Orbit desktop: the shell's size bounds the docks; a drag follows the pointer.
    const [shellSize, setShellSize] = useState({ w: 0, h: 0 });
    const shellWidthRef = useRef(0);
    const [orbitResizing, setOrbitResizing] = useState<"aux" | "dock" | "bottom" | null>(null);
    useLayoutEffect(() => {
      const el = shellRef.current;
      if (!orbitDesk || !el) return;
      const measure = () => setShellSize((prev) => {
        const w = Math.round(el.clientWidth);
        const h = Math.round(el.clientHeight);
        return prev.w === w && prev.h === h ? prev : { w, h };
      });
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }, [orbitDesk]);
    useLayoutEffect(() => { shellWidthRef.current = shellSize.w; }, [shellSize.w]);
    // Where the shell starts on screen, to place the crease inside it.
    const [shellOrigin, setShellOrigin] = useState({ x: 0, y: 0 });
    const phoneFolded = !!phoneBook || !!phoneLaptop;
    /** A phone not folded shows the chat or one panel, never both. */
    const phoneSingle = orbitPhone && !phoneFolded;
    // iPhone Duo opened flat (or any touch screen this wide): a panel opens
    // beside the conversation. One switch picks split, chat only or panel
    // only, and is remembered.
    const wideScreen = useSyncExternalStore(subscribeWideScreen, readWideScreen, () => false);
    const phoneWide = phoneSingle && wideScreen;
    const [splitMode, setSplitModeState] = useState<SplitMode>(readSplitMode);
    const setSplitMode = useCallback((mode: SplitMode) => {
      setSplitModeState(mode);
      try { localStorage.setItem(SPLIT_MODE_KEY, mode); } catch { /* private mode */ }
    }, []);
    // Split view: the panel's share of the width, dragged at the divider and remembered.
    const [splitRatio, setSplitRatio] = useState(readSplitRatio);
    const applySplit = useCallback((wanted: number) => {
      const el = shellRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const ratio = clampSplit(wanted, rect.width);
      el.style.setProperty("--split-at", `${ratio * 100}%`);
      el.style.setProperty("--split-left", `${ratio}fr`);
      el.style.setProperty("--split-right", `${1 - ratio}fr`);
      // Where the conversation's column starts, for the header over it. Only the
      // page on screen says so: sessions kept alive behind it have splits too.
      const stage = el.closest(".orbit-phone-stage")?.getBoundingClientRect();
      if (rect.width > 0) document.documentElement.style.setProperty("--grove-split-x", `${Math.round(rect.left - (stage?.left ?? 0) + rect.width * ratio)}px`);
    }, []);
    const startSplitDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
      const el = shellRef.current;
      if (!el) return;
      event.preventDefault();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      handle.classList.add("is-dragging");
      const rect = el.getBoundingClientRect();
      let ratio = splitRatio;
      const move = (e: PointerEvent) => {
        ratio = clampSplit((e.clientX - rect.left) / rect.width, rect.width);
        applySplit(ratio);
      };
      const end = () => {
        handle.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        handle.removeEventListener("lostpointercapture", end);
        handle.classList.remove("is-dragging");
        setSplitRatio(ratio);
        try { localStorage.setItem(SPLIT_RATIO_KEY, String(ratio)); } catch { /* private mode */ }
      };
      handle.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      handle.addEventListener("lostpointercapture", end);
    }, [applySplit, splitRatio]);
    useLayoutEffect(() => {
      const el = shellRef.current;
      if (!phoneFolded || !el) return;
      const measure = () => {
        const rect = el.getBoundingClientRect();
        const x = Math.round(rect.left);
        const y = Math.round(rect.top);
        setShellOrigin((prev) => (prev.x === x && prev.y === y ? prev : { x, y }));
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      window.addEventListener("resize", measure);
      return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
    }, [phoneFolded]);
    // A book fold keeps the floating header over the Agent's screen.
    const bookLeft = phoneBook ? Math.max(0, phoneBook.left - shellOrigin.x) : null;
    const bookGap = phoneBook?.gap ?? 0;
    useEffect(() => {
      if (bookLeft === null || !isActive) return;
      const root = document.documentElement;
      root.style.setProperty("--grove-fold-left", `${bookLeft + bookGap}px`);
      return () => { root.style.removeProperty("--grove-fold-left"); };
    }, [bookLeft, bookGap, isActive]);
    // Tracks which side panel was most recently focused so Cmd+W /
    // closeActiveTab closes *that* one instead of always preferring info.
    // Defaults to "info" so behavior matches the previous hardcoded rule
    // until the user explicitly interacts with the aux panel.
    const lastFocusedSideRef = useRef<"aux" | "info" | "bottom">("info");
    // Keep latest state accessible from imperative handle callbacks without
    // invalidating the useImperativeHandle cache on every state change.
    const stateRef = useRef(state);
    useEffect(() => {
      stateRef.current = state;
    }, [state]);

    // Wrap setState so every state transition tags the active panel as
    // "visited" — once visited a panel stays mounted (display:none when
    // hidden) so re-opening is instant and doesn't refetch data.
    // Orbit desktop: the Agent stays visible unless a left panel is open.
    const orbitDeskRef = useRef(orbitDesk);
    useEffect(() => { orbitDeskRef.current = orbitDesk; }, [orbitDesk]);
    const setStateTagged = useCallback(
      (updater: (prev: IDELayoutInternalState) => IDELayoutInternalState, { background = false } = {}) => {
        setState((prev) => {
          const updated = updater(prev);
          const ruled = orbitDeskRef.current ? withAgentRule(updated) : updated;
          const next = orbitDeskRef.current && !background ? withOrbitFront(prev, ruled) : ruled;
          let visitedAux = next.visitedAux;
          let visitedInfo = next.visitedInfo;
          if (next.auxVisible && next.auxType && !visitedAux.includes(next.auxType)) {
            visitedAux = [...visitedAux, next.auxType];
          }
          if (next.infoVisible && next.infoType && !visitedInfo.includes(next.infoType)) {
            visitedInfo = [...visitedInfo, next.infoType];
          }
          const visitedBottom = next.visitedBottom || next.bottomVisible;
          return visitedAux === next.visitedAux && visitedInfo === next.visitedInfo && visitedBottom === next.visitedBottom
            ? next
            : { ...next, visitedAux, visitedInfo, visitedBottom };
        });
      },
      [],
    );

    const update = useCallback(
      (partial: Partial<IDELayoutInternalState>) => {
        setStateTagged((prev) => {
          const next = { ...prev, ...partial };
          // On a desktop the terminal can stand alone too (withAgentRule).
          if (!orbitDesk && !next.auxVisible && !next.infoVisible && !next.chatVisible) {
            next.chatVisible = true;
          }
          return next;
        });
      },
      [setStateTagged, orbitDesk],
    );
    // A window made too narrow for a panel beside the Agent keeps the Agent. A
    // hidden page has no width and says nothing.
    const wasSingleRef = useRef(false);
    useLayoutEffect(() => {
      if (!shellSize.w) return;
      const single = isOrbitSingle(shellSize.w);
      if (single && !wasSingleRef.current) update({ agentFront: true });
      wasSingleRef.current = single;
    }, [shellSize.w, update]);
    // The last arrangement the user chose on a desktop-width window (seeded
    // from what was saved). The phone's single surface is automatic, so it is
    // never saved, and widening the window again brings that arrangement back.
    const desktopVisibilityRef = useRef<SurfaceVisibility>({
      auxType: persisted.auxType ?? null,
      auxVisible: persisted.auxVisible ?? false,
      chatVisible: persisted.chatVisible ?? true,
      infoType: persisted.infoType ?? null,
      infoVisible: persisted.infoVisible ?? false,
      bottomVisible: persisted.bottomVisible ?? false,
    });
    const wasMobileRef = useRef(isMobile);
    useEffect(() => {
      const wasMobile = wasMobileRef.current;
      wasMobileRef.current = isMobile;
      if (!isMobile && wasMobile) {
        const desktop = desktopVisibilityRef.current;
        setStateTagged((prev) => ({
          ...prev,
          auxVisible: desktop.auxVisible && !!prev.auxType,
          infoVisible: desktop.infoVisible && !!prev.infoType,
          chatVisible: desktop.chatVisible,
        }));
        return;
      }
      if (!isMobile || wasMobile) return;
      // A phone always comes back on the chat, as it opens. iOS can report a
      // wider window for a moment when the app is switched away and back; the
      // desktop arrangement restored meanwhile must not stick.
      setStateTagged((prev) => ({ ...prev, chatVisible: true, auxVisible: false, infoVisible: false }));
    }, [isMobile, setStateTagged]);

    useEffect(() => {
      if (!orbitPhone) return;
      const showChat = () => update({ chatVisible: true, auxVisible: false, infoVisible: false });
      window.addEventListener(ORBIT_PHONE_SHOW_CHAT_EVENT, showChat);
      return () => window.removeEventListener(ORBIT_PHONE_SHOW_CHAT_EVENT, showChat);
    }, [orbitPhone, update]);

    // Entering the Orbit desktop layout (e.g. widening from a phone width):
    // terminal / graph move out of the left column into their docks.
    // So does an open terminal when its position setting changes.
    const placedRef = useRef({ orbitDesk, terminalPosition });
    useEffect(() => {
      const placed = placedRef.current;
      placedRef.current = { orbitDesk, terminalPosition };
      if (!orbitDesk || (placed.orbitDesk && placed.terminalPosition === terminalPosition)) return;
      setStateTagged((prev) => migrateToOrbitSlots(prev, terminalPosition));
    }, [orbitDesk, terminalPosition, setStateTagged]);

    // A file link clicked in the chat: open it where it belongs (see
    // routeFileLink). False when there is nothing there to open.
    const handleNavigateToFile = useCallback(
      async (filePath: string, line?: number, mode?: "diff" | "full"): Promise<boolean> => {
        const route = await routeFileLink({ projectId, taskId: task.id, isStudio, linkedProjects: linkedReviewProjects }, filePath);
        if (route.kind === "missing") return false;
        if (route.kind === "handled") return true;
        navSeqRef.current += 1;
        const seq = navSeqRef.current;
        const target = (route.kind === "review" || route.kind === "editor") && route.target ? { target: route.target } : {};
        if (route.kind === "file") {
          update({ hostFileRequest: { path: route.path, seq } });
        } else if (route.kind === "artifacts") {
          update({ artifactPreviewRequest: { file: route.file, seq } });
        } else if (route.kind === "review") {
          update({ fileNavRequest: { file: route.file, line, mode, seq, ...target } });
        } else {
          update({ editorOpenRequest: { file: route.file, line, seq, ...target } });
        }
        setStateTagged((prev) => ({
          ...prev,
          auxType: route.kind,
          auxVisible: true,
          ...AUX_FRONT,
          ...(isMobile ? { chatVisible: false, infoVisible: false } : {}),
        }));
        return true;
      },
      [isStudio, isMobile, update, setStateTagged, projectId, task.id, linkedReviewProjects],
    );

    const handleChatBecameIdle = useCallback(() => {
      update({ lastChatIdleAt: Date.now() });
    }, [update]);

    // A new Session starts on the composer alone; panels already open when it
    // starts from this workspace stay. What was put away comes back (and is
    // what gets saved) unless the new Session is sent.
    const writingNew = useNewSession(projectId, task.id) && orbitDesk;
    const putAwayRef = useRef<Pick<IDELayoutInternalState, "auxVisible" | "infoVisible" | "bottomVisible" | "chatVisible"> | null>(null);
    const wasWritingRef = useRef(false);
    const wasActiveRef = useRef(false);
    useLayoutEffect(() => {
      const started = writingNew && !wasWritingRef.current;
      const ended = !writingNew && wasWritingRef.current;
      const alreadyHere = wasActiveRef.current;
      wasWritingRef.current = writingNew;
      wasActiveRef.current = isActive;
      if (started) {
        const { auxVisible, infoVisible, bottomVisible, chatVisible } = stateRef.current;
        if (alreadyHere) {
          update({ chatVisible: true, agentFront: true });
        } else {
          putAwayRef.current = { auxVisible, infoVisible, bottomVisible, chatVisible };
          update({ auxVisible: false, infoVisible: false, bottomVisible: false, chatVisible: true });
        }
      } else if (ended) {
        const putAway = putAwayRef.current;
        putAwayRef.current = null;
        if (putAway && newSessionEnd(projectId, task.id) === "left") update(putAway);
      }
    }, [writingNew, isActive, projectId, task.id, update]);

    // Global listener: a SketchChip click dispatches OPEN_SKETCH_EVENT. When
    // the target task is this one, open the Sketch aux panel so the chip
    // feels like navigation. Only Studio tasks have a sketch panel.
    useEffect(() => {
      if (!isStudio) return;
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<OpenSketchDetail>).detail;
        if (!detail) return;
        if (detail.projectId !== projectId || detail.taskId !== task.id) return;
        setStateTagged((prev) => {
          if (prev.auxVisible && prev.auxType === "sketch") return { ...prev, ...AUX_FRONT };
          return { ...prev, auxType: "sketch", auxVisible: true, ...(phoneSingle ? { chatVisible: false, infoVisible: false } : {}) };
        });
      };
      window.addEventListener(OPEN_SKETCH_EVENT, handler);
      return () => window.removeEventListener(OPEN_SKETCH_EVENT, handler);
    }, [isStudio, projectId, task.id, setStateTagged, phoneSingle]);

    // Likewise for a design:// chip and the Design panel; the panel itself
    // picks which design and page to show.
    useEffect(() => {
      if (!isStudio) return;
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<OpenDesignDetail>).detail;
        if (!detail || detail.projectId !== projectId || detail.taskId !== task.id) return;
        setStateTagged((prev) => {
          if (prev.auxVisible && prev.auxType === "design" && !(phoneSingle && prev.chatVisible)) return { ...prev, ...AUX_FRONT };
          // The phone shows one thing at a time: the design replaces the chat.
          return { ...prev, auxType: "design", auxVisible: true, ...(phoneSingle ? { chatVisible: false, infoVisible: false } : {}) };
        });
      };
      window.addEventListener(OPEN_DESIGN_EVENT, handler);
      return () => window.removeEventListener(OPEN_DESIGN_EVENT, handler);
    }, [isStudio, projectId, task.id, setStateTagged, phoneSingle]);

    // The call bar, a call card or a chip asked for the Calls panel.
    useEffect(() => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<OpenCallsDetail>).detail;
        if (detail?.projectId !== projectId || detail.taskId !== task.id) return;
        setStateTagged((prev) => {
          if (prev.infoVisible && prev.infoType === "calls") return { ...prev, ...DOCK_FRONT };
          return { ...prev, infoType: "calls", infoVisible: true, ...(isMobile ? { chatVisible: false, auxVisible: false } : {}) };
        });
      };
      window.addEventListener(OPEN_CALLS_EVENT, handler);
      return () => window.removeEventListener(OPEN_CALLS_EVENT, handler);
    }, [projectId, task.id, setStateTagged, isMobile]);

    // An agent started using the browser: show it unless another panel is open.
    // Where that would cover the conversation, it opens behind it.
    useEffect(() => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<OpenBrowserDetail>).detail;
        if (detail?.projectId !== projectId || detail.taskId !== task.id) return;
        setStateTagged((prev) => (prev.auxVisible ? prev : { ...prev, auxType: "browser", auxVisible: true, panelFront: "aux" }), { background: true });
      };
      window.addEventListener(OPEN_BROWSER_EVENT, handler);
      return () => window.removeEventListener(OPEN_BROWSER_EVENT, handler);
    }, [projectId, task.id, setStateTagged]);

    useEffect(() => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<{ chatId?: string }>).detail;
        // The phone shows one thing at a time (a fold shows a panel beside
        // the chat): unfolded, the chat replaces the panel that opened it.
        update(orbitPhone && !phoneFolded ? { chatVisible: true, auxVisible: false, infoVisible: false } : { chatVisible: true, agentFront: true });
        if (detail?.chatId) {
          setTimeout(() => {
            window.dispatchEvent(
              new CustomEvent("grove:select-chat", { detail: { chatId: detail.chatId } }),
            );
          }, 100);
        }
      };
      window.addEventListener("grove:open-chat", handler);
      return () => window.removeEventListener("grove:open-chat", handler);
    }, [update, orbitPhone, phoneFolded]);

    // Global listener: a plugin keybinding opens its panel in the column its
    // manifest chose (`side`: right → info column, else aux column).
    useEffect(() => {
      const handler = (e: Event) => {
        const detail = (e as CustomEvent<OpenPluginPanelDetail>).detail;
        if (!detail || detail.projectId !== projectId || detail.taskId !== task.id) return;
        const plugin = panelPlugins.find((p) => p.id === detail.pluginId);
        if (!plugin) return;
        const key = `${PLUGIN_PANEL_PREFIX}${plugin.id}`;
        if (plugin.contributes?.panel?.side === "right") {
          setStateTagged((prev) =>
            prev.infoVisible && prev.infoType === key ? { ...prev, ...DOCK_FRONT } : { ...prev, infoType: key, infoVisible: true });
        } else {
          setStateTagged((prev) =>
            prev.auxVisible && prev.auxType === key ? { ...prev, ...AUX_FRONT } : { ...prev, auxType: key, auxVisible: true });
        }
      };
      window.addEventListener(OPEN_PLUGIN_PANEL_EVENT, handler);
      return () => window.removeEventListener(OPEN_PLUGIN_PANEL_EVENT, handler);
    }, [projectId, task.id, panelPlugins, setStateTagged]);

    // "Open in Review" from elsewhere (Orbit Dashboard, Comments panel): see
    // orbit/workspace/openReview.ts. Taken on mount (the caller navigated here)
    // and on the event (this workspace was already showing).
    const openReviewPanel = useCallback((request: OpenReviewRequest) => {
      const showPanel = () => setStateTagged((prev) => (
        prev.auxVisible && prev.auxType === "review"
          ? { ...prev, ...AUX_FRONT }
          : { ...prev, auxType: "review", auxVisible: true, ...(isMobile ? { chatVisible: false, infoVisible: false } : {}) }
      ));
      // A Studio task's own files open in Artifacts, so only jump for coding tasks.
      if (!request.file || isStudio) {
        showPanel();
        return;
      }
      const mode = isGitRepo === false ? "full" : request.mode;
      // A file that no longer exists (deleted in the change) still opens the panel.
      void handleNavigateToFile(request.file, request.line, mode).then((opened) => { if (!opened) showPanel(); });
    }, [isStudio, isGitRepo, isMobile, setStateTagged, handleNavigateToFile]);

    useOpenReviewRequests(projectId, task.id, true, openReviewPanel);

    const handleBusyStateChange = useCallback((busy: boolean) => {
      update({ isChatBusy: busy });
    }, [update]);

    const startResize = useCallback((side: "aux" | "info", event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const sw = shellRef.current?.getBoundingClientRect().width ?? window.innerWidth;
      const s = stateRef.current;
      const otherSide = side === "aux" ? "info" : "aux";
      const otherVisible = otherSide === "info"
        ? Boolean(s.infoVisible && s.infoType)
        : Boolean(s.auxVisible && s.auxType);
      const otherFloor = otherSide === "info" ? INFO_COL_FLOOR : AUX_COL_FLOOR;
      const maxSide = otherVisible
        ? sw - CHAT_COL_MIN - RESIZER_PX * 2 - otherFloor
        : sw - CHAT_COL_MIN - RESIZER_PX;
      const maxSideWidth = Math.max(side === "aux" ? AUX_COL_FLOOR : INFO_COL_FLOOR, Math.floor(maxSide));

      // Use the actually-rendered panel width as the baseline. When the layout
      // is using the default fr-ratio (auxWasResized/infoWasResized = false),
      // auxWidth/infoWidth state doesn't match the visible width, so starting
      // from the state value would cause the panel to jump on first drag.
      // The aux/info side is wrapped in a `display: contents` div, which has
      // no layout box (getBoundingClientRect returns 0). Drill into the first
      // child (or fall back to the sibling itself for non-wrapped panels like
      // chat/terminal).
      const measureSibling = (el: Element | null): number | null => {
        if (!el) return null;
        const node = el as HTMLElement;
        const rect = node.getBoundingClientRect();
        if (rect.width > 0) return rect.width;
        const child = node.firstElementChild as HTMLElement | null;
        return child ? child.getBoundingClientRect().width : null;
      };
      const resizerEl = event.currentTarget;
      const startAuxWidth =
        side === "aux"
          ? measureSibling(resizerEl.previousElementSibling) ?? auxWidth
          : auxWidth;
      const startInfoWidth =
        side === "info"
          ? measureSibling(resizerEl.nextElementSibling) ?? infoWidth
          : infoWidth;

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (side === "aux") {
          setAuxWasResized(true);
          const next = clampWidth(startAuxWidth + moveEvent.clientX - startX, 280, maxSideWidth);
          setAuxWidth(next);
        } else {
          setInfoWasResized(true);
          const next = clampWidth(startInfoWidth + startX - moveEvent.clientX, 280, Math.min(maxSideWidth, 760));
          setInfoWidth(next);
        }
      };

      // While dragging, disable pointer events on iframes (plugin panels,
      // terminals) — otherwise the pointer crossing an iframe makes it swallow
      // mousemove and the drag stutters/sticks.
      document.body.classList.add("grove-resizing");

      const handlePointerUp = () => {
        document.body.classList.remove("grove-resizing");
        document.removeEventListener("pointermove", handlePointerMove);
        document.removeEventListener("pointerup", handlePointerUp);
        document.removeEventListener("pointercancel", handlePointerUp);
      };

      document.addEventListener("pointermove", handlePointerMove);
      document.addEventListener("pointerup", handlePointerUp);
      // A touch the system takes over ends in pointercancel, not pointerup.
      document.addEventListener("pointercancel", handlePointerUp);
    }, [auxWidth, infoWidth]);

    // Persist layout state whenever relevant fields change
    useEffect(() => {
      const current: SurfaceVisibility = {
        auxType: state.auxType, auxVisible: state.auxVisible, chatVisible: state.chatVisible,
        infoType: state.infoType, infoVisible: state.infoVisible, bottomVisible: orbitDesk && terminalAvailable && state.bottomVisible,
      };
      const putAway = putAwayRef.current;
      if (putAway) Object.assign(current, { auxVisible: putAway.auxVisible, infoVisible: putAway.infoVisible, chatVisible: putAway.chatVisible, bottomVisible: putAway.bottomVisible });
      if (!isMobile) desktopVisibilityRef.current = current;
      const saved = visibilityToPersist(current, desktopVisibilityRef.current, isMobile);
      // The File panel is opened by a chat link alone; it is not reopened on reload.
      const transient = state.auxType === "file";
      savePersistedState(projectId, task.id, {
        auxType: transient ? null : state.auxType,
        auxVisible: transient ? false : saved.auxVisible,
        chatVisible: transient ? true : saved.chatVisible,
        infoType: state.infoType,
        infoVisible: saved.infoVisible,
        terminalTabs: state.terminalTabs,
        terminalActiveId: state.terminalActiveId,
        auxWidth: Math.round(auxWidth),
        infoWidth: Math.round(infoWidth),
        bottomVisible: putAway ? putAway.bottomVisible : state.bottomVisible,
        bottomHeight: Math.round(bottomHeight),
      });
    }, [
      projectId, task.id,
      state.auxType, state.auxVisible, state.chatVisible,
      state.infoType, state.infoVisible,
      state.terminalTabs, state.terminalActiveId,
      auxWidth, infoWidth, state.bottomVisible, bottomHeight, isMobile, orbitDesk, terminalAvailable, writingNew,
    ]);

    const slotOf = useCallback((key: string): OrbitSlot =>
      orbitSlotFor(key, getPanelDescriptor(key, panelPlugins)?.category ?? "aux", terminalPosition), [panelPlugins, terminalPosition]);

    useImperativeHandle(
      ref,
      () => ({
        focusPanel: (type: AuxPanelType) => {
          if (orbitDesk) {
            setStateTagged((prev) => openOrbitPanel(prev, type, slotOf(type), shellWidthRef.current));
            return;
          }
          setStateTagged((prev) => {
            if (prev.auxType === type && prev.auxVisible) return prev;
            return { ...prev, auxType: type, auxVisible: true };
          });
        },
        focusAuxPanel: (type: AuxPanelType) => {
          if (orbitDesk) {
            // Terminal docks below, graph in the right dock.
            setStateTagged((prev) => toggleOrbitPanel(prev, type, slotOf(type), shellWidthRef.current));
            return;
          }
          // A phone's surfaces are stacked (chat overlays aux/info), so opening
          // one must hide the others.
          setStateTagged((prev) => {
            const active = prev.auxVisible && prev.auxType === type;
            return active
              ? { ...prev, auxVisible: false, chatVisible: true }
              : { ...prev, auxType: type, auxVisible: true, chatVisible: false, infoVisible: false };
          });
        },
        focusInfoPanel: (type: InfoTabType) => {
          if (orbitDesk) {
            setStateTagged((prev) => toggleOrbitPanel(prev, type, "dock", shellWidthRef.current));
            return;
          }
          setStateTagged((prev) => {
            const active = prev.infoVisible && prev.infoType === type;
            return active
              ? { ...prev, infoVisible: false, chatVisible: true }
              : { ...prev, infoType: type, infoVisible: true, chatVisible: false, auxVisible: false };
          });
        },
        focusChat: () => {
          // Same toggle rule for Chat: pressing `i` again hides it unless
          // that would leave the workbench with no visible surface (no aux,
          // no info), in which case we force it to stay visible.
          setStateTagged((prev) => {
            if (!prev.chatVisible) return { ...prev, chatVisible: true };
            if (orbitDesk && isOrbitSingle(shellWidthRef.current)) {
              return { ...prev, agentFront: !shownOrbitSurfaces(prev, shellWidthRef.current).chat };
            }
            const hasOtherSurface =
              (prev.auxVisible && !!prev.auxType) || (prev.infoVisible && !!prev.infoType) || (orbitDesk && prev.bottomVisible);
            if (!hasOtherSurface) return prev;
            return { ...prev, chatVisible: false };
          });
        },
        showChat: () => {
          setStateTagged((prev) => prev.chatVisible && prev.agentFront ? prev : { ...prev, chatVisible: true, agentFront: true });
        },
        selectTabByIndex: () => {
          // IDE Layout has no tab concept — Cmd+1..9 should fall through to
          // the outer sidebar navigation instead of trying to focus an aux
          // panel. Returning "no_tabs" tells TasksPage's Cmd+1..9 handler to
          // delegate to onNavByIndex.
          return "no_tabs" as const;
        },
        selectAdjacentTab: (delta: number) => {
          const auxTypes = AUX_PANEL_TYPES.filter((type) =>
            (type !== "artifacts" || isStudio) &&
            (type !== "sketch" || isStudio) &&
            (type !== "design" || isStudio) &&
            (type !== "terminal" || terminalAvailable) &&
            // The desktop docks these outside the left column.
            (!orbitDesk || slotOf(type) === "aux")
          );
          if (auxTypes.length === 0) return false;
          setStateTagged((prev) => {
            if (!prev.auxVisible || !prev.auxType) {
              const idx = delta > 0 ? 0 : auxTypes.length - 1;
              return { ...prev, auxType: auxTypes[idx], auxVisible: true };
            }
            const currentIdx = auxTypes.indexOf(prev.auxType as AuxPanelType);
            const nextIdx = (currentIdx + delta + auxTypes.length) % auxTypes.length;
            return { ...prev, auxType: auxTypes[nextIdx] };
          });
          return true;
        },
        addTerminalTab: () => {
          const current = stateRef.current;
          if (orbitDesk && terminalPosition === "bottom") {
            // Orbit: the terminal is the bottom dock. Reuse the first tab the
            // first time it opens; otherwise add a tab next to what's running.
            if (!current.bottomVisible && current.terminalTabs.length > 0) {
              const reusedId = current.terminalTabs[0].id;
              setStateTagged((prev) => ({ ...prev, bottomVisible: true, terminalActiveId: reusedId }));
              return reusedId;
            }
            const id = `term-run-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
            setStateTagged((prev) => ({
              ...prev,
              terminalTabs: [...prev.terminalTabs, { id, label: `Terminal (${prev.terminalTabs.length + 1})` }],
              terminalActiveId: id,
              bottomVisible: true,
            }));
            return id;
          }
          const terminalWasOpen =
            current.auxVisible && current.auxType === "terminal";

          // First-time use (user hasn't opened Terminal yet): reuse the
          // auto-created empty tab instead of spawning a second one.
          if (!terminalWasOpen && current.terminalTabs.length > 0) {
            const reusedId = current.terminalTabs[0].id;
            setStateTagged((prev) => ({
              ...prev,
              auxType: "terminal",
              auxVisible: true,
              terminalActiveId: reusedId,
            }));
            return reusedId;
          }

          // Terminal is already open — spawn a new tab so we don't clobber
          // whatever the user has running.
          const newId = `term-run-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
          setStateTagged((prev) => ({
            ...prev,
            terminalTabs: [...prev.terminalTabs, { id: newId, label: `Terminal (${prev.terminalTabs.length + 1})` }],
            terminalActiveId: newId,
            auxType: "terminal",
            auxVisible: true,
          }));
          return newId;
        },
        closeActiveTab: () => {
          if (orbitDesk && lastFocusedSideRef.current === "bottom" && stateRef.current.bottomVisible) {
            setStateTagged((prev) => ({ ...prev, bottomVisible: false }));
            lastFocusedSideRef.current = "info";
            return;
          }
          setStateTagged((prev) => {
            // Prefer closing the side that was most recently focused. Fall
            // back to whichever side is visible if the recorded side isn't.
            const shown = shownOrbitSurfaces(prev, shellWidthRef.current);
            const single = orbitDesk && isOrbitSingle(shellWidthRef.current);
            if (single && shown.chat) return prev;
            const covered = orbitDesk && prev.auxVisible && prev.infoVisible && shown.aux !== shown.dock;
            const preferAux = covered ? shown.aux :
              (lastFocusedSideRef.current === "aux" && prev.auxVisible) ||
              (lastFocusedSideRef.current === "info" && !prev.infoVisible && prev.auxVisible);
            const next = preferAux
              ? { ...prev, auxVisible: false }
              : prev.infoVisible
                ? { ...prev, infoVisible: false }
                : { ...prev, auxVisible: false };
            if (!orbitDesk && !next.auxVisible && !next.infoVisible && !next.chatVisible) {
              next.chatVisible = true;
            }
            return next;
          });
        },
      }),
      [isStudio, terminalAvailable, setStateTagged, orbitDesk, terminalPosition, slotOf],
    );

    // Shared render context (registry-driven). onClose differs per column;
    // terminal is injected because IDE Layout uses a multi-tab terminal slot
    // rather than FlexLayout's per-tab terminal.
    const buildCtx = useCallback((onClose: () => void): PanelRenderCtx => ({
      projectId,
      task,
      isStudio,
      isGitRepo,
      terminalAvailable,
      orbitHeader: true,
      isActive,
      onClose,
      fileNavRequest: state.fileNavRequest,
      artifactPreviewRequest: state.artifactPreviewRequest,
      editorOpenRequest: state.editorOpenRequest,
      hostFileRequest: state.hostFileRequest,
      lastChatIdleAt: state.lastChatIdleAt,
      isChatBusy: state.isChatBusy,
      onChatBecameIdle: handleChatBecameIdle,
      onUserMessageSent: handleChatBecameIdle,
      onBusyStateChange: handleBusyStateChange,
      renderTerminal: () => (
        <MultiTabTerminalPanel
          projectId={projectId}
          task={task}
          side="left"
          tabs={state.terminalTabs}
          activeId={state.terminalActiveId}
          onTabsChange={(tabs, activeId) => update({ terminalTabs: tabs, terminalActiveId: activeId })}
          onClose={orbitPhone ? undefined : () => update({ auxVisible: false })}
        />
      ),
      plugins: panelPlugins,
      linkedReviewProjects,
    }), [projectId, task, isStudio, isGitRepo, terminalAvailable, isActive, state.fileNavRequest, state.artifactPreviewRequest, state.editorOpenRequest, state.hostFileRequest, state.lastChatIdleAt, state.isChatBusy, handleChatBecameIdle, handleBusyStateChange, state.terminalTabs, state.terminalActiveId, update, panelPlugins, linkedReviewProjects, orbitPhone]);

    // Aux column. Terminal renders its own multi-tab header (no slot);
    // everything else is wrapped in PanelSlot with the registry's label/icon.
    const renderAuxContent = useCallback((type: string) => {
      const closeAux = () => update({ auxVisible: false });
      if (type === "terminal") return renderPanel("terminal", buildCtx(closeAux));
      const d = getPanelDescriptor(type, panelPlugins);
      return (
        <PanelSlot
          title={d?.label ?? "Panel"}
          icon={(d?.icon ?? Puzzle) as typeof Terminal}
          side="left"
        >
          {renderPanel(type, buildCtx(closeAux))}
        </PanelSlot>
      );
    }, [buildCtx, panelPlugins, update]);

    // Chat is the only panel that needs file navigation — inject it here (kept
    // out of the shared ctx so aux/info panels don't capture the ref-reader).
    const renderChat = useCallback(
      () => renderPanel("chat", { ...buildCtx(() => {}), navigateToFile: handleNavigateToFile }),
      [buildCtx, handleNavigateToFile],
    );

    const renderInfoContent = useCallback((type: string) => {
      const closeInfo = () => update({ infoVisible: false });
      const d = getPanelDescriptor(type, panelPlugins);
      return (
        <PanelSlot
          title={d?.label ?? "Panel"}
          icon={(d?.icon ?? BarChart3) as typeof Terminal}
          side="right"
        >
          <div className="ide-info-content">{renderPanel(type, buildCtx(closeInfo))}</div>
        </PanelSlot>
      );
    }, [buildCtx, panelPlugins, update]);

    const panelAux = Boolean(state.auxVisible && state.auxType);
    const panelInfo = Boolean(state.infoVisible && state.infoType);
    const wideSplit = phoneWide && (panelAux || panelInfo);
    const showAux = panelAux && !(wideSplit && splitMode === "chat");
    const showInfo = panelInfo && !(wideSplit && splitMode === "chat");
    const showChat = wideSplit ? splitMode !== "panel" : state.chatVisible || (!showAux && !showInfo);
    const splitOn = wideSplit && showChat && (showAux || showInfo);
    useLayoutEffect(() => {
      if (!splitOn || !isActive) return;
      applySplit(splitRatio);
      const el = shellRef.current;
      if (!el) return;
      const ro = new ResizeObserver(() => applySplit(splitRatio));
      ro.observe(el);
      return () => ro.disconnect();
    }, [splitOn, isActive, splitRatio, applySplit]);
    const isAuxChatPair = showAux && showChat && !showInfo;
    const isChatInfoPair = !showAux && showChat && showInfo;
    const useDefaultAuxPairRatio = isAuxChatPair && !auxWasResized;
    const useDefaultInfoPairRatio = isChatInfoPair && !infoWasResized;

    const auxMaxCSS = (() => {
      if (useDefaultAuxPairRatio || !showChat) return `${auxWidth}px`;
      const reserved = CHAT_COL_MIN + RESIZER_PX + (showInfo ? RESIZER_PX + INFO_COL_FLOOR : 0);
      return `min(${auxWidth}px, calc(100% - ${reserved}px))`;
    })();
    const infoMaxCSS = (() => {
      if (useDefaultInfoPairRatio || !showChat) return `${infoWidth}px`;
      const reserved = CHAT_COL_MIN + RESIZER_PX + (showAux ? RESIZER_PX + AUX_COL_FLOOR : 0);
      return `min(${infoWidth}px, calc(100% - ${reserved}px))`;
    })();

    const auxColumn = useDefaultAuxPairRatio
      ? "minmax(360px, 7fr)"
      : showChat
        ? `minmax(${AUX_COL_FLOOR}px, ${auxMaxCSS})`
        : "minmax(360px, 1fr)";
    const chatColumn = useDefaultAuxPairRatio
      ? `minmax(${CHAT_COL_MIN}px, 3fr)`
      : useDefaultInfoPairRatio
        ? `minmax(${CHAT_COL_MIN}px, 6fr)`
        : `minmax(${CHAT_COL_MIN}px, 1fr)`;
    const infoColumn = useDefaultInfoPairRatio
      ? "minmax(320px, 4fr)"
      : showChat
        ? `minmax(${INFO_COL_FLOOR}px, ${infoMaxCSS})`
        : "minmax(360px, 1fr)";
    const gridColumns = [
      showAux ? auxColumn : null,
      showAux && (showChat || showInfo) ? `${RESIZER_PX}px` : null,
      showChat ? chatColumn : null,
      showChat && showInfo ? `${RESIZER_PX}px` : null,
      showInfo ? infoColumn : null,
    ].filter(Boolean).join(" ");
    // Panel buttons come straight from the shared catalog, split by column.
    const catalog = buildPanelCatalog(panelPlugins, { isStudio, terminalAvailable });
    const auxPanels = catalog.filter((d) => d.category === "aux");
    const infoPanels = catalog.filter((d) => d.category === "info");

    const phonePanelList: OrbitPhonePanel[] = panelOrder
      .order([...auxPanels, ...infoPanels])
      .map((d) => ({ d, kind: d.category === "info" ? "info" : "aux" }));
    const phoneOpenPanel = phonePanelList.find((panel) => panel.kind === "aux"
      ? state.auxVisible && state.auxType === panel.d.key
      : state.infoVisible && state.infoType === panel.d.key)
      // The File panel has no button of its own, but it is the one showing.
      ?? (state.auxVisible && state.auxType === FILE_PANEL.key ? { d: FILE_PANEL, kind: "aux" } : null);
    // One surface at a time.
    const openPhonePanel = (panel: OrbitPhonePanel) => update(panel.kind === "aux"
      ? { auxType: panel.d.key, auxVisible: true, chatVisible: false, infoVisible: false }
      : { infoType: panel.d.key, infoVisible: true, chatVisible: false, auxVisible: false });
    const phonePanels = (
      <OrbitPhonePanels
        panels={phonePanelList}
        openPanel={phoneOpenPanel}
        actions={phoneActions}
        onShowChat={() => update({ chatVisible: true, auxVisible: false, infoVisible: false })}
        onOpen={openPhonePanel}
        compact={duoRail}
        layout={wideSplit ? { mode: splitMode, onChange: setSplitMode } : undefined}
      />
    );

    if (orbitDesk) {
      const dockable = panelOrder.order(catalog.filter((d) => d.category !== "chat"));
      const toolFor = (d: PanelDescriptor): OrbitToolItem => {
        const slot = slotOf(d.key);
        return {
          key: d.key,
          label: d.label,
          name: panelShortLabel(d),
          icon: panelGlyph(d),
          shortcut: panelShortcutDisplay(d.key),
          active: (foldBook || foldLaptop) && slot === "dock" ? orbitShowDock && state.infoType === d.key : isOrbitPanelOpen(state, d.key, slot, foldBook || foldLaptop ? 0 : shellSize.w),
          onToggle: () => {
            if (slot === "bottom") lastFocusedSideRef.current = "bottom";
            // Beside the Agent a book fold has one screen for panels, so the
            // panel just asked for takes it.
            const oneScreen = foldLaptop || (foldBook && state.chatVisible);
            if (oneScreen && slot === "dock" && !(orbitShowDock && state.infoType === d.key)) {
              update({ infoType: d.key, infoVisible: true, auxVisible: false });
              return;
            }
            if (oneScreen && slot === "aux" && orbitShowDock && !orbitShowAux) {
              update({ auxType: d.key, auxVisible: true, infoVisible: false });
              return;
            }
            setStateTagged((prev) => toggleOrbitPanel(prev, d.key, slot, foldBook || foldLaptop ? 0 : shellSize.w));
          },
        };
      };
      // The terminal draws its own tab bar in whichever dock it sits.
      const orbitTerminal = (onClose: () => void) => (
        <MultiTabTerminalPanel
          orbit
          projectId={projectId}
          task={task}
          side="left"
          tabs={state.terminalTabs}
          activeId={state.terminalActiveId}
          onTabsChange={(tabs, activeId) => update({ terminalTabs: tabs, terminalActiveId: activeId })}
          onClose={onClose}
        />
      );
      const auxOpen = Boolean(state.auxVisible && state.auxType && slotOf(state.auxType) === "aux");
      // With the sidebar open the workspace no longer starts at the screen's
      // edge, so the crease means nothing to it: back to the plain layout.
      // Spans the page (sidebar closed); the page itself stops short of iPhone Duo's column.
      const foldBook = foldable && shellSize.w >= window.innerWidth - rightInset() - 1 ? foldable : null;
      const terminalOpen = terminalPosition === "bottom" && state.bottomVisible && terminalAvailable;
      const dockOpen = Boolean(state.infoVisible && state.infoType);
      const fitting = foldBook || foldLaptop ? null : fitOrbitSurfaces(shellSize.w, {
        aux: auxOpen,
        dock: dockOpen,
        bottom: terminalOpen,
        chat: writingNew || state.chatVisible || !(auxOpen || dockOpen || terminalOpen),
      }, state);
      const single = !!fitting && isOrbitSingle(shellSize.w);
      const orbitShowAux = fitting ? fitting.aux : auxOpen;
      // Two screens show two of the three: the Agent keeps its place if it was
      // open, and the hidden dock returns when the phone flattens.
      const orbitShowDock = fitting ? fitting.dock : dockOpen
        && !(foldBook && orbitShowAux && state.chatVisible)
        && !(foldLaptop && orbitShowAux);
      // The Composer lives in the Agent's surface, so a laptop fold always keeps it; a panel covers the transcript.
      const orbitShowChat = fitting ? fitting.chat : !!foldLaptop || writingNew || state.chatVisible || !orbitShowAux;
      // Panels on the left screen, the Agent on the right, as with a left panel.
      const foldDockLeft = !!foldBook && orbitShowDock && !orbitShowAux;
      const foldPicker = !!foldBook && !orbitShowAux && !orbitShowDock;
      const orbitShowBottom = terminalOpen && !(single && orbitShowDock);
      const chatDescriptor = getPanelDescriptor("chat");
      // The Agent leads the strip. It can be hidden while another panel is
      // open; without one it reads as on and does nothing.
      const agentAlone = foldBook ? !orbitShowAux : !orbitShowAux && !orbitShowDock && !orbitShowBottom;
      // Without the Agent and a left panel, the terminal and the dock take the centre.
      const centreEmpty = !orbitShowChat && !orbitShowAux;
      const agentTool: OrbitToolItem | null = chatDescriptor && !writingNew ? {
        key: "chat",
        label: "Agent",
        tip: foldLaptop || single ? "Agent" : agentAlone ? "Agent · open a panel to hide it" : orbitShowChat ? "Hide Agent" : "Show Agent",
        icon: panelGlyph(chatDescriptor),
        shortcut: panelShortcutDisplay("chat"),
        active: foldLaptop ? !orbitShowAux && !orbitShowDock : orbitShowChat,
        disabled: foldLaptop ? false : single ? orbitShowChat : agentAlone,
        primary: true,
        onToggle: () => update(foldLaptop ? { auxVisible: false, infoVisible: false, chatVisible: true } : single ? { chatVisible: true, agentFront: true } : { chatVisible: !orbitShowChat }),
      } : null;
      const fitted = fitOrbitWidths(shellSize.w, { aux: auxWidth, dock: infoWidth }, { aux: orbitShowAux, dock: orbitShowDock, chat: orbitShowChat || centreEmpty });
      // With the Agent hidden the left panel takes the whole centre.
      const auxSize = foldBook
        ? foldBook.left
        : orbitShowChat ? fitted.aux : Math.max(ORBIT_SIDE_MIN, shellSize.w - (orbitShowDock ? fitted.dock : 0));
      const dockSize = foldBook
        ? (foldDockLeft ? foldBook.left : shellSize.w - foldBook.left)
        : single || (centreEmpty && !orbitShowBottom) ? shellSize.w : fitted.dock;
      const bottomSize = centreEmpty && shellSize.h ? shellSize.h : fitOrbitBottom(shellSize.h, bottomHeight);

      // Workspace-level rows live in the toolbar's ⋯, never in a panel's.
      const workspaceMenu: PanelMenuItem[] = [
        ...(!agentAlone && !writingNew && !single
          ? [orbitShowChat
            ? { id: "hide-agent", label: "Hide Agent", icon: PanelLeftOpen, onSelect: () => update({ chatVisible: false }) }
            : { id: "show-agent", label: "Show Agent", icon: PanelLeftClose, onSelect: () => update({ chatVisible: true }) }]
          : []),
      ];
      const toolbarRows = (writingNew ? [] : toolbarMenu ?? []).map((row, i) => (i === 0 && workspaceMenu.length ? { ...row, separator: true } : row));

      const startOrbitResize = (which: "aux" | "dock" | "bottom", event: React.PointerEvent<HTMLDivElement>) => {
        event.preventDefault();
        const startX = event.clientX;
        const startY = event.clientY;
        const centre = orbitShowChat || centreEmpty ? ORBIT_CHAT_MIN : 0;
        const startAux = fitted.aux;
        const startDock = fitted.dock;
        const startBottom = bottomSize;
        const auxMax = shellSize.w - centre - (orbitShowDock ? fitted.dock : 0);
        const dockMax = Math.min(ORBIT_DOCK_MAX, shellSize.w - centre - (orbitShowAux ? fitted.aux : 0));
        const bottomMax = shellSize.h - ORBIT_BOTTOM_RESERVE;
        setOrbitResizing(which);
        document.body.classList.add("grove-resizing");
        const onMove = (e: PointerEvent) => {
          if (which === "aux") setAuxWidth(clampWidth(startAux + e.clientX - startX, ORBIT_SIDE_MIN, Math.max(ORBIT_SIDE_MIN, auxMax)));
          else if (which === "dock") setInfoWidth(clampWidth(startDock + startX - e.clientX, ORBIT_SIDE_MIN, Math.max(ORBIT_SIDE_MIN, dockMax)));
          else setBottomHeight(clampWidth(startBottom + startY - e.clientY, ORBIT_BOTTOM_MIN, Math.max(ORBIT_BOTTOM_MIN, bottomMax)));
        };
        const onUp = () => {
          document.body.classList.remove("grove-resizing");
          setOrbitResizing(null);
          document.removeEventListener("pointermove", onMove);
          document.removeEventListener("pointerup", onUp);
          document.removeEventListener("pointercancel", onUp);
        };
        document.addEventListener("pointermove", onMove);
        document.addEventListener("pointerup", onUp);
        // A touch the system takes over ends in pointercancel, not pointerup.
        document.addEventListener("pointercancel", onUp);
      };

      const foldPickerPanels: OrbitPhonePanel[] = dockable.filter((d) => slotOf(d.key) !== "bottom").map((d) => ({ d, kind: slotOf(d.key) === "aux" ? "aux" : "info" }));
      const openFoldPanel = ({ d, kind }: OrbitPhonePanel) => update(kind === "aux"
        ? { auxType: d.key, auxVisible: true }
        : { infoType: d.key, infoVisible: true });

      const agentGroup = agentTool ? [agentTool] : [];
      const { shown, more } = panelOrder.split(dockable);
      const bar = (
        <OrbitWorkspaceBar
          title={writingNew ? undefined : task.name}
          branch={writingNew ? undefined : task.branch || undefined}
          state={writingNew ? undefined : state.isChatBusy ? "working" : task.status === "archived" ? "archived" : undefined}
          leading={toolbarLeading}
          groups={duoRailTarget ? [] : [agentGroup, shown.map(toolFor)]}
          more={duoRailTarget ? [] : panelOrder.group(more).map((group) => group.map(toolFor))}
          onMove={(move) => panelOrder.move(dockable.map((d) => d.key), move)}
          trailing={writingNew ? undefined : toolbarTrailing}
          menu={[...workspaceMenu, ...toolbarRows]}
          foldRight={foldBook ? shellSize.w - foldBook.left : undefined}
          quiet={writingNew}
        />
      );

      return (
        <div className="ide-workbench is-orbit is-orbit-desk">
          {orbitToolbarTarget && !foldLaptop && createPortal(bar, orbitToolbarTarget)}
          {duoRailTarget && createPortal(<OrbitDuoRailTools groups={[agentGroup, dockable.map(toolFor)]} />, duoRailTarget)}
          <div
            ref={shellRef}
            className={`ows-shell orbit-ui${foldBook ? " is-fold" : ""}${writingNew && !foldBook && !foldLaptop ? " is-new" : ""}${foldDockLeft ? " is-fold-dock-left" : ""}${foldLaptop ? " is-fold-laptop" : ""}`}
            style={foldLaptop ? ({ "--fold-top": `${foldLaptop.top + foldLaptop.gap}px` } as React.CSSProperties) : undefined}
          >
            {foldLaptop && (
              <OrbitFoldDeck
                title={task.name}
                branch={task.branch || undefined}
                state={state.isChatBusy ? "working" : undefined}
                tools={[
                  ...(agentTool ? [agentTool] : []),
                  ...dockable.map(toolFor),
                ]}
                menu={[...workspaceMenu.filter((item) => item.id !== "hide-agent" && item.id !== "show-agent"), ...toolbarRows]}
                onOpenSidebar={() => window.dispatchEvent(new Event(ORBIT_FOLD_MENU_EVENT))}
              />
            )}
            <div className="ows-main">
              <div className="ows-row">
                <OrbitDock open={orbitShowAux || foldPicker} axis="x" size={auxSize} resizing={orbitResizing === "aux" || !shellSize.w || single} className="is-left">
                  <div
                    className="ows-pane"
                    onFocusCapture={() => { lastFocusedSideRef.current = "aux"; }}
                    onMouseDownCapture={() => { lastFocusedSideRef.current = "aux"; }}
                  >
                    {state.visitedAux.filter((type) => slotOf(type) === "aux").map((type) => (
                      <div key={type} className="ows-pane" style={{ display: state.auxType === type ? "flex" : "none" }}>
                        {type === "terminal"
                          ? orbitTerminal(() => update({ auxVisible: false, chatVisible: true }))
                          : renderOrbitPanel(type, buildCtx(() => update({ auxVisible: false, chatVisible: true })))}
                      </div>
                    ))}
                    {foldPicker && <OrbitFoldPanelPicker panels={foldPickerPanels} onOpen={openFoldPanel} />}
                  </div>
                </OrbitDock>
                {orbitShowAux && orbitShowChat && !foldBook && !foldLaptop && (
                  <OrbitGrip axis="x" label="Resize panel" onPointerDown={(e) => startOrbitResize("aux", e)} onDoubleClick={() => setAuxWidth(ORBIT_AUX_DEFAULT)} />
                )}
                <div
                  className="ide-chat-surface"
                  style={{ display: orbitShowChat ? "block" : "none" }}
                >
                  {renderChat()}
                </div>
              </div>
              {orbitShowBottom && !centreEmpty && (
                <OrbitGrip axis="y" label="Resize terminal" onPointerDown={(e) => startOrbitResize("bottom", e)} onDoubleClick={() => setBottomHeight(ORBIT_BOTTOM_DEFAULT)} />
              )}
              <OrbitDock open={orbitShowBottom} axis="y" size={bottomSize} resizing={orbitResizing === "bottom" || !shellSize.h} className="is-bottom">
                <div
                  className="ows-pane"
                  onFocusCapture={() => { lastFocusedSideRef.current = "bottom"; }}
                  onMouseDownCapture={() => { lastFocusedSideRef.current = "bottom"; }}
                >
                  {state.visitedBottom && terminalAvailable && terminalPosition === "bottom" && (
                    orbitTerminal(() => update({ bottomVisible: false }))
                  )}
                </div>
              </OrbitDock>
            </div>
            {orbitShowDock && !foldBook && !foldLaptop && !single && !(centreEmpty && !orbitShowBottom) && (
              <OrbitGrip axis="x" label="Resize dock" onPointerDown={(e) => startOrbitResize("dock", e)} onDoubleClick={() => setInfoWidth(ORBIT_DOCK_DEFAULT)} />
            )}
            <OrbitDock open={orbitShowDock} axis="x" size={dockSize} resizing={orbitResizing === "dock" || !shellSize.w || single} className="is-right">
              <div
                className="ows-pane"
                onFocusCapture={() => { lastFocusedSideRef.current = "info"; }}
                onMouseDownCapture={() => { lastFocusedSideRef.current = "info"; }}
              >
                {state.visitedInfo.map((type) => (
                  <div key={type} className="ows-pane" style={{ display: state.infoType === type ? "flex" : "none" }}>
                    {renderOrbitPanel(type, buildCtx(() => update({ infoVisible: false })))}
                  </div>
                ))}
              </div>
            </OrbitDock>
          </div>
        </div>
      );
    }

    const laptopBench: LaptopBench | null = phoneLaptop && benchSlot && !showAux && !showInfo
      ? { slot: benchSlot, projectId, taskId: task.id, branch: task.branch, actions: phoneActions ?? [] }
      : null;

    return (
      <LaptopBenchContext.Provider value={laptopBench}>
      <div
        className={`ide-workbench is-orbit is-phone is-stacked${duoRail ? " is-rail" : ""}${phoneBook ? " is-fold-book" : ""}${phoneLaptop ? " is-fold-laptop" : ""}${phoneLaptop && !showAux && !showInfo ? " is-laptop-idle" : ""}${splitOn ? " is-split" : ""}${isActive ? " is-shown" : ""}`}
        style={phoneBook
          ? ({ "--fold-left": `${Math.max(0, phoneBook.left - shellOrigin.x)}px`, "--fold-gap": `${phoneBook.gap}px` } as React.CSSProperties)
          : phoneLaptop
            ? ({ "--fold-top": `${Math.max(0, phoneLaptop.top - shellOrigin.y)}px`, "--fold-gap": `${phoneLaptop.gap}px`, "--fold-deck-top": `${phoneLaptop.top + phoneLaptop.gap}px` } as React.CSSProperties)
            : undefined}
      >
        {/* The panel sheet lives in the header; a hidden page renders none. */}
        {/* Laptop fold: the panels live in the lower screen's work bar, not the header. */}
        {orbitToolbarTarget && !phoneLaptop && createPortal(phonePanels, orbitToolbarTarget)}
        <div
          ref={shellRef}
          className="ide-layout"
          style={{
            gridTemplateColumns: gridColumns,
          } as React.CSSProperties}
        >
          {state.visitedAux.length > 0 && (
            <div
              className="ide-aux-host"
              style={{ display: showAux ? "flex" : "none" }}
              onFocusCapture={() => { lastFocusedSideRef.current = "aux"; }}
              onMouseDownCapture={() => { lastFocusedSideRef.current = "aux"; }}
            >
              {state.visitedAux.map((type) => {
                const isActive = state.auxType === type;
                return (
                  <div
                    key={type}
                    className="ide-aux-pane"
                    style={{ display: isActive ? "flex" : "none" }}
                  >
                    {renderAuxContent(type)}
                  </div>
                );
              })}
            </div>
          )}
          {showAux && (showChat || showInfo) && (
            <div className="ide-resizer ide-resizer--aux" onPointerDown={(event) => startResize("aux", event)} />
          )}
          {/* A fold's panel screen while no panel is open: pick one for it. */}
          {phoneBook && !showAux && !showInfo && <OrbitFoldPanelPicker panels={phonePanelList} onOpen={openPhonePanel} />}
          {phoneLaptop && (
            <OrbitLaptopStrip
              panels={phonePanelList}
              openPanel={phoneOpenPanel}
              onOpen={openPhonePanel}
              onClose={() => update({ chatVisible: true, auxVisible: false, infoVisible: false })}
              actions={phoneActions}
            />
          )}
          {phoneLaptop && !showAux && !showInfo && <div ref={setBenchSlot} className="orbit-laptop-bench" />}
          {splitOn && (
            <div className="orbit-split-handle" data-no-swipe="" role="separator" aria-orientation="vertical" aria-label="Resize" onPointerDown={startSplitDrag}>
              <i />
            </div>
          )}
          <div
            className="ide-chat-surface"
            style={{ display: showChat || phoneFolded ? "block" : "none" }}
          >
            {renderChat()}
          </div>
          {showChat && showInfo && (
            <div className="ide-resizer ide-resizer--info" onPointerDown={(event) => startResize("info", event)} />
          )}
          {state.visitedInfo.length > 0 && (
            <div
              className="ide-info-host"
              style={{ display: showInfo ? "flex" : "none" }}
              onFocusCapture={() => { lastFocusedSideRef.current = "info"; }}
              onMouseDownCapture={() => { lastFocusedSideRef.current = "info"; }}
            >
              {state.visitedInfo.map((type) => {
                const isActive = state.infoType === type;
                return (
                  <div
                    key={type}
                    className="ide-info-pane"
                    style={{ display: isActive ? "flex" : "none" }}
                  >
                    {renderInfoContent(type)}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      </LaptopBenchContext.Provider>
    );
  },
);
